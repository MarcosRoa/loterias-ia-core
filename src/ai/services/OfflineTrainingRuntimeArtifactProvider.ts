// ============================================
// CAMINHO: src/ai/services/OfflineTrainingRuntimeArtifactProvider.ts
// DATA: 18/11/2026
// MOTIVO: Integrar no consumo do runtime as aprovações CP-11 vigentes e a autorização independente CP-8.
// RESPONSABILIDADE: Resolver artefato exato e exigir os ledgers CP-11 e CP-8 antes da entrega ao motor.
// INTEGRAÇÕES: BundleLoader, HumanPromotionAuthorizationLedger, EngineActivationAuthorizationLedger e PredictiveEngine.
// CONTRATOS: Aprovação CP-11 e ativação CP-8 devem corresponder à identidade/hashes exatos; revogação CP-11 bloqueia o consumo.
// DEPENDÊNCIAS FUTURAS: Checkpoint externo/WORM e rotas próprias para motores ainda bloqueados.
// RESTRIÇÕES: não publica, não cria autorização, não treina, não abre holdout e não ativa por conta própria.
// ============================================
// IMPLEMENTA:
// - Lê bundle explicitamente configurado e delega sua validação criptográfica ao loader 017-D.
// - Resolve uma única chave canônica loteria|período|motor, sem fallback.
// - Autoriza somente motores com contrato de calibração OOS efetivamente implementado.
// - Mantém os demais motores bloqueados até receberem adaptadores e perfis próprios.
// - Confere novamente a identidade do artefato selecionado antes de entregá-lo ao motor.
// - Aplica o perfil probabilístico validado aos scores brutos, sem recalibrar no runtime.
// - Não confunde aprovação para publicação com autorização para ativar o runtime.
// - Bloqueia fail-closed enquanto não existir autorização explícita e independente de ativação.
// - Não treina, não publica, não altera arquivos e não acessa banco/API.
// ============================================

import { normalizePeriod } from '../config/periods';
import { fingerprintDataset } from './DatasetFingerprint';
import { EngineActivationAuthorizationLedger } from './EngineActivationAuthorizationLedger';
import { EngineActivationTarget } from './EngineActivationAuthorization';
import { HumanPromotionAuthorizationLedger } from './HumanPromotionAuthorizationLedger';
import {
    OfflineTrainingDeploymentArtifact,
    OfflineTrainingDeploymentBundleLoadResult,
    OfflineTrainingDeploymentBundleLoader
} from './OfflineTrainingDeploymentBundleLoader';
import { ProbabilityCalibrationProfileService } from './ProbabilityCalibrationProfile';

type BundleLoader = Pick<typeof OfflineTrainingDeploymentBundleLoader, 'carregar'>;
type PromotionLedger = Pick<HumanPromotionAuthorizationLedger, 'exigirAprovacao'>;

export interface OfflineTrainingRuntimeArtifactRequest {
    bundleFilePath: string;
    lottery: string;
    period: unknown;
    engine: string;
}

function normalizeIdentifier(value: string, field: string): string {
    if (typeof value !== 'string' || !value.trim()) {
        throw new Error(`[OfflineTrainingRuntimeArtifactProvider] ${field} é obrigatório.`);
    }
    const normalized = value.trim().toLowerCase();
    if (!/^[a-z0-9+_-]+$/.test(normalized)) {
        throw new Error(`[OfflineTrainingRuntimeArtifactProvider] ${field} contém caracteres inválidos.`);
    }
    return normalized;
}

export class OfflineTrainingRuntimeArtifactProvider {
    constructor(
        private readonly loader: BundleLoader = OfflineTrainingDeploymentBundleLoader,
        private readonly activationLedger?: EngineActivationAuthorizationLedger,
        private readonly clock: () => string = () => new Date().toISOString(),
        private readonly promotionLedger?: PromotionLedger
    ) {}

    carregar(input: OfflineTrainingRuntimeArtifactRequest): OfflineTrainingDeploymentArtifact {
        if (!input || typeof input.bundleFilePath !== 'string' || !input.bundleFilePath.trim()) {
            throw new Error('[OfflineTrainingRuntimeArtifactProvider] bundleFilePath é obrigatório.');
        }

        const lottery = normalizeIdentifier(input.lottery, 'lottery');
        const period = normalizePeriod(input.period);
        const engine = normalizeIdentifier(input.engine, 'engine');

        // Até 12/11/2026, somente o motor predictive possui contrato de
        // calibração OOS integrado ao treinamento offline e ao runtime.
        // Não aceitar um perfil global de predictive para outro motor: cada
        // motor precisa de seu próprio adaptador, scores OOS e holdout.
        if (engine !== 'predictive') {
            throw new Error(
                `[OfflineTrainingRuntimeArtifactProvider] O motor "${engine}" ainda não possui contrato de calibração OOS aprovado para o runtime. ` +
                'É necessário implementar e validar um adaptador e perfil próprios antes de habilitar bundles.'
            );
        }

        const key = `${lottery}|${period}|${engine}`;

        let loaded: OfflineTrainingDeploymentBundleLoadResult;
        try {
            loaded = this.loader.carregar({
                bundleFilePath: input.bundleFilePath,
                requestedKeys: [key]
            });
        } catch (error) {
            throw new Error(
                `[OfflineTrainingRuntimeArtifactProvider] Bundle rejeitado para ${key}: ${error instanceof Error ? error.message : String(error)}`
            );
        }

        if (!Array.isArray(loaded.selectedArtifacts) || loaded.selectedArtifacts.length !== 1) {
            throw new Error(`[OfflineTrainingRuntimeArtifactProvider] Era esperado exatamente um artefato para ${key}.`);
        }

        const artifact = loaded.selectedArtifacts[0];
        if (!artifact || artifact.key !== key ||
            artifact.model?.lottery !== lottery || artifact.model?.period !== period || artifact.model?.engine !== engine ||
            artifact.model?.status !== 'approved' || artifact.calibration?.lottery !== lottery ||
            artifact.calibration?.period !== period || artifact.calibration?.dimension !== 'global') {
            throw new Error(`[OfflineTrainingRuntimeArtifactProvider] Identidade ou aprovação incompatível para ${key}.`);
        }

        // A decisão CP-6B autoriza publicação, não ativação. A ativação exige
        // autorização CP-8.1 registrada no ledger append-only e vinculada aos
        // hashes do arquivo, manifesto, artefato, pesos, dataset e publicação.
        if (!this.activationLedger) {
            throw new Error('[OfflineTrainingRuntimeArtifactProvider] ledger de autorização de ativação não configurado. Sem fallback.');
        }
        if (!artifact.model.promotionAuthorization) {
            throw new Error('[OfflineTrainingRuntimeArtifactProvider] autorização de publicação ausente; não é possível vincular a ativação.');
        }
        const bundleSha256 = loaded.bundleFileSha256;
        if (typeof bundleSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(bundleSha256)) {
            throw new Error('[OfflineTrainingRuntimeArtifactProvider] loader não forneceu SHA-256 dos bytes exatos do bundle validado.');
        }
        const target: EngineActivationTarget = {
            key,
            lottery,
            period,
            engine,
            modelVersion: artifact.modelVersion,
            bundleSha256,
            manifestSha256: loaded.bundle.manifestSha256,
            artifactSha256: artifact.sha256,
            weightsFingerprint: artifact.weightsFingerprint,
            datasetHash: artifact.datasetHash,
            publicationAuthorizationHash: fingerprintDataset(artifact.model.promotionAuthorization)
        };
        this.activationLedger.exigirAutorizacao(target, this.clock());

        // CP-11 é revalidado no ponto de consumo, não apenas na exportação
        // ou preparação do release. Uma revogação posterior deve bloquear
        // o runtime mesmo que a autorização CP-8 ainda esteja vigente.
        if (!this.promotionLedger) {
            throw new Error('[OfflineTrainingRuntimeArtifactProvider] ledger de promoção humana CP-11 não configurado. Sem fallback.');
        }
        const promotionAuthorization = artifact.model.promotionAuthorization;
        if (!promotionAuthorization) {
            throw new Error('[OfflineTrainingRuntimeArtifactProvider] autorização de promoção CP-11 ausente no artefato.');
        }
        const acceptedPromotion = this.promotionLedger.exigirAprovacao(promotionAuthorization);
        if (acceptedPromotion.authorizationHash !== promotionAuthorization.authorizationHash ||
            `${acceptedPromotion.stabilityDecision.lottery}|${acceptedPromotion.stabilityDecision.period}|${acceptedPromotion.stabilityDecision.engine}` !== key) {
            throw new Error(`[OfflineTrainingRuntimeArtifactProvider] aprovação CP-11 não corresponde à chave exata ${key}.`);
        }
        return artifact;
    }

    calibrarScore(score: number, artifact: OfflineTrainingDeploymentArtifact): number {
        if (!Number.isFinite(score) || score < 0 || score > 1) {
            throw new Error('[OfflineTrainingRuntimeArtifactProvider] Score bruto deve estar entre 0 e 1.');
        }
        if (!artifact || !artifact.calibration) {
            throw new Error('[OfflineTrainingRuntimeArtifactProvider] Perfil calibrado ausente.');
        }
        return ProbabilityCalibrationProfileService.prever(score, artifact.calibration);
    }
}

export default OfflineTrainingRuntimeArtifactProvider;
