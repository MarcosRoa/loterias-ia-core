// ============================================
// CAMINHO: src/ai/services/ControlledRailwayReleasePublisher.ts
// DATA: 18/11/2026
// MOTIVO: CP-11 conecta aprovações humanas individuais vigentes ao congelamento, verificação e transferência controlada de bundles CP-9.
// RESPONSABILIDADE: Exigir decisão CP-6 registrada e não revogada para cada artefato antes de preparar ou autorizar um release.
// INTEGRAÇÕES: RailwayDeploymentReleasePublisher, OfflineTrainingDeploymentBundleLoader, HumanPromotionAuthorizationLedger e EngineActivationAuthorizationLedger.
// CONTRATOS: CP-11 valida promoção/publicação; CP-8 continua sendo autorização separada de ativação/transferência; nenhuma etapa implica deploy ou ativação.
// DEPENDÊNCIAS FUTURAS: API Railway, telemetria remota, assinatura específica CP-6 e armazenamento WORM não estão incluídos.
// RESTRIÇÕES: Não cria aprovações, não publica pesos no WeightRegistry, não ativa engines, não executa treinamento e não acessa rede.
// ============================================

import fs from 'node:fs';
import { HumanPromotionAuthorizationLedger } from './HumanPromotionAuthorizationLedger';
import { OfflineTrainingDeploymentBundleLoader } from './OfflineTrainingDeploymentBundleLoader';
import { EngineActivationAuthorizationLedger } from './EngineActivationAuthorizationLedger';
import { RailwayDeploymentReleasePublisher, RailwayReleaseResult, RailwayReleaseAuthorizationDocument } from './RailwayDeploymentReleasePublisher';

export class ControlledRailwayReleasePublisher {
    constructor(
        private readonly promotionLedger: Pick<HumanPromotionAuthorizationLedger, 'exigirAprovacao'>,
        private readonly publisher: RailwayDeploymentReleasePublisher = new RailwayDeploymentReleasePublisher(),
        private readonly loader: Pick<typeof OfflineTrainingDeploymentBundleLoader, 'carregar'> = OfflineTrainingDeploymentBundleLoader
    ) {
        if (!promotionLedger) throw new Error('[ControlledRailwayReleasePublisher] Ledger CP-11 obrigatório.');
    }

    preparar(input: { bundleFilePath: string; releaseRoot: string; requestedKeys?: readonly string[]; now?: () => Date }): RailwayReleaseResult {
        this.assertBundleApprovals(input.bundleFilePath, input.requestedKeys);
        const before = fs.readFileSync(input.bundleFilePath);
        const result = this.publisher.preparar(input);
        const after = fs.readFileSync(input.bundleFilePath);
        if (!before.equals(after)) {
            throw new Error('[ControlledRailwayReleasePublisher] Bundle de origem mudou durante a preparação; release não pode ser considerado válido.');
        }
        this.assertReleaseApprovals(result.releaseDirectory);
        return result;
    }

    verificar(input: {
        releaseDirectory: string;
        activationLedger?: Pick<EngineActivationAuthorizationLedger, 'exigirAutorizacao'>;
        now?: () => string;
        requireActivationAuthorization?: boolean;
    }): RailwayReleaseResult {
        const result = this.publisher.verificar(input);
        this.assertReleaseApprovals(result.releaseDirectory);
        return result;
    }

    listarReleases(releaseRoot: string): RailwayReleaseResult[] {
        const releases = this.publisher.listarReleases(releaseRoot);
        for (const release of releases) this.assertReleaseApprovals(release.releaseDirectory);
        return releases;
    }

    autorizarTransferencia(input: {
        releaseDirectory: string;
        activationLedger: Pick<EngineActivationAuthorizationLedger, 'exigirAutorizacao'>;
        now?: () => string;
    }): RailwayReleaseAuthorizationDocument {
        if (!input?.activationLedger) throw new Error('[ControlledRailwayReleasePublisher] Ledger CP-8 é obrigatório para transferência.');
        this.verificar({ releaseDirectory: input.releaseDirectory, requireActivationAuthorization: false });
        return this.publisher.autorizarTransferencia(input);
    }

    private assertBundleApprovals(bundleFilePath: string, requestedKeys?: readonly string[]): void {
        const loaded = this.loader.carregar({
            bundleFilePath,
            ...(requestedKeys === undefined ? {} : { requestedKeys })
        });
        if (!loaded.selectedArtifacts.length) throw new Error('[ControlledRailwayReleasePublisher] Bundle sem artefatos selecionados.');
        for (const artifact of loaded.selectedArtifacts) {
            const authorization = artifact.model.promotionAuthorization;
            if (artifact.model.schemaVersion !== '2.5.0' || !authorization) {
                throw new Error(`[ControlledRailwayReleasePublisher] Artefato sem autorização de promoção CP-11 atual: ${artifact.key}.`);
            }
            const accepted = this.promotionLedger.exigirAprovacao(authorization);
            if (accepted.authorizationHash !== authorization.authorizationHash ||
                `${accepted.stabilityDecision.lottery}|${accepted.stabilityDecision.period}|${accepted.stabilityDecision.engine}` !== artifact.key) {
                throw new Error(`[ControlledRailwayReleasePublisher] Ledger CP-11 não confirma a aprovação exata: ${artifact.key}.`);
            }
        }
    }

    private assertReleaseApprovals(releaseDirectory: string): void {
        const verified = this.publisher.verificar({ releaseDirectory, requireActivationAuthorization: false });
        this.assertBundleApprovals(verified.bundleFilePath);
    }
}
