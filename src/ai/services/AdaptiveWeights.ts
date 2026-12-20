// ============================================
// CAMINHO: src/ai/services/AdaptiveWeights.ts
// DATA DE CRIAÇÃO: 2026-10-25
// DATA DE ATUALIZAÇÃO: 18/11/2026
// MOTIVO DA ATUALIZAÇÃO: Exigir também o ledger CP-11 vigente no consumo offline, além do ledger assinado e checkpoint CP-8.
// PACOTE: 017-E.
// VERSÃO: 2.0.0
// RESPONSABILIDADE: carregar pesos legados e resolver pesos por loteria/período/motor.
// A seleção por período só é ativada explicitamente após a publicação dos pesos validados.
// INTEGRAÇÕES: WeightRegistry, OfflineTrainingRuntimeArtifactProvider, Ledger, SignatureService e CheckpointStore.
// CONTRATOS: bundle offline opt-in; exige CP-11 vigente + CP-8 assinado/checkpoint e caminhos explícitos, sem fallback.
// DEPENDÊNCIAS FUTURAS: âncora externa/WORM e custódia HSM exigem infraestrutura operacional independente.
// RESTRIÇÕES: não cria autorização, não publica pesos, não inicia treinamento e não ativa engines por conta própria.
// ============================================

import fs from 'fs';
import path from 'path';
import {validarPredictiveScoringWeights} from './PredictiveScoring';

import type {PredictiveScoringWeights} from './PredictiveScoring';
import { EngineRuntimeWeightResolver } from './EngineRuntimeWeightResolver';
import type { RuntimeResolvedWeightConfiguration } from './EngineRuntimeWeightResolver';
import { OfflineTrainingRuntimeArtifactProvider } from './OfflineTrainingRuntimeArtifactProvider';
import { EngineActivationAuthorizationLedger } from './EngineActivationAuthorizationLedger';
import { HumanPromotionAuthorizationLedger } from './HumanPromotionAuthorizationLedger';
import { EngineActivationSignatureService } from './EngineActivationSignature';
import { FileEngineActivationLedgerCheckpointStore } from './EngineActivationLedgerCheckpoint';
import type { OfflineTrainingDeploymentArtifact } from './OfflineTrainingDeploymentBundleLoader';

interface AdaptiveWeightsLotteryConfig {
    pesos: PredictiveScoringWeights;
    calibracao?: {
        minTreino?: number;
        passo?: number;
        recentWindow?: number;
        topPatternsCount?: number;
        numbersPerPattern?: number;
        holdoutPercentual?: number;
    };
}

interface AdaptiveWeightsFile {
    version: string;
    updatedAt: string;
    [loteria: string]: string | AdaptiveWeightsLotteryConfig;
}

export class AdaptiveWeights {

    private static cache: AdaptiveWeightsFile | null = null;

    private static carregarArquivo(): AdaptiveWeightsFile {
        if (this.cache) {
            return this.cache;
        }

        const filePath = path.join(
            process.cwd(),
            'src',
            'ai',
            'config',
            'adaptive-weights.json'
        );

        if (!fs.existsSync(filePath)) {
            throw new Error(
                `[AdaptiveWeights] Arquivo de pesos não encontrado: ${filePath}`
            );
        }

        let conteudo: string;

        try {
            conteudo = fs.readFileSync(filePath, 'utf-8');
        } catch (error) {
            throw new Error(
                `[AdaptiveWeights] Não foi possível ler o arquivo de pesos: ` +
                `${error instanceof Error ? error.message : String(error)}`
            );
        }

        let arquivo: AdaptiveWeightsFile;

        try {
            arquivo = JSON.parse(conteudo) as AdaptiveWeightsFile;
        } catch (error) {
            throw new Error(
                `[AdaptiveWeights] JSON de pesos inválido: ` +
                `${error instanceof Error ? error.message : String(error)}`
            );
        }

        if (!arquivo.version || typeof arquivo.version !== 'string') {
            throw new Error(
                '[AdaptiveWeights] Campo "version" ausente ou inválido.'
            );
        }

        if (!arquivo.updatedAt || typeof arquivo.updatedAt !== 'string') {
            throw new Error(
                '[AdaptiveWeights] Campo "updatedAt" ausente ou inválido.'
            );
        }

        this.cache = arquivo;
        return arquivo;
    }

    /**
     * Resolve pesos versionados por loteria + período + motor.
     * Não usa fallback entre períodos.
     */
    static getContextoPorPeriodo(
        loteria: string,
        periodo: string | number,
        motor: string,
        dimensao?: string
    ): RuntimeResolvedWeightConfiguration {
        // CP-17F: a dimensão numérica da +Milionária é explícita no caminho de runtime.
        // Para as demais modalidades, o resolver mantém os contratos dimensionais já definidos.
        const dimension = dimensao ?? (loteria.trim().toLowerCase() === 'milionaria' ? 'numbers' : undefined);
        return new EngineRuntimeWeightResolver().resolve(loteria, periodo, motor, undefined, dimension);
    }

    /**
     * Resolve o artefato imutável exportado pelo treinamento offline.
     * A flag é opt-in; quando ativa, ausência de caminho/chave é erro explícito, sem fallback.
     */
    static getArtefatoOfflinePorContexto(
        loteria: string,
        periodo: string | number,
        motor: string
    ): OfflineTrainingDeploymentArtifact {
        if (process.env.LOTTERY_OFFLINE_BUNDLE_ENABLED !== 'true') {
            throw new Error('[AdaptiveWeights] LOTTERY_OFFLINE_BUNDLE_ENABLED deve estar explicitamente ativo para carregar bundle offline.');
        }
        const bundleFilePath = process.env.LOTTERY_OFFLINE_BUNDLE_PATH;
        if (!bundleFilePath || !bundleFilePath.trim()) {
            throw new Error('[AdaptiveWeights] LOTTERY_OFFLINE_BUNDLE_PATH é obrigatório quando o bundle offline está ativo.');
        }
        const activationLedgerPath = process.env.LOTTERY_ENGINE_ACTIVATION_LEDGER_PATH;
        if (!activationLedgerPath || !activationLedgerPath.trim()) {
            throw new Error('[AdaptiveWeights] LOTTERY_ENGINE_ACTIVATION_LEDGER_PATH é obrigatório quando o bundle offline está ativo.');
        }
        const trustedKeyringPath = process.env.LOTTERY_ENGINE_ACTIVATION_KEYRING_PATH;
        if (!trustedKeyringPath || !trustedKeyringPath.trim()) {
            throw new Error('[AdaptiveWeights] LOTTERY_ENGINE_ACTIVATION_KEYRING_PATH é obrigatório quando o bundle offline está ativo.');
        }
        const checkpointPath = process.env.LOTTERY_ENGINE_ACTIVATION_CHECKPOINT_PATH;
        if (!checkpointPath || !checkpointPath.trim()) {
            throw new Error('[AdaptiveWeights] LOTTERY_ENGINE_ACTIVATION_CHECKPOINT_PATH é obrigatório quando o bundle offline está ativo.');
        }
        const promotionLedgerPath = process.env.LOTTERY_HUMAN_PROMOTION_LEDGER_PATH;
        if (!promotionLedgerPath || !promotionLedgerPath.trim()) {
            throw new Error('[AdaptiveWeights] LOTTERY_HUMAN_PROMOTION_LEDGER_PATH é obrigatório quando o bundle offline está ativo.');
        }
        const promotionLedger = new HumanPromotionAuthorizationLedger(promotionLedgerPath);
        const signatureVerifier = new EngineActivationSignatureService({
            publicKeyringPath: trustedKeyringPath
        });
        const checkpointStore = new FileEngineActivationLedgerCheckpointStore(checkpointPath);
        const activationLedger = new EngineActivationAuthorizationLedger(activationLedgerPath, signatureVerifier, checkpointStore);
        const artifact = new OfflineTrainingRuntimeArtifactProvider(undefined, activationLedger, undefined, promotionLedger).carregar({
            bundleFilePath,
            lottery: loteria,
            period: periodo,
            engine: motor
        });
        if (motor.trim().toLowerCase() === 'predictive') {
            validarPredictiveScoringWeights(artifact.model.weights as unknown as PredictiveScoringWeights);
        }
        return artifact;
    }

    static getPesosPorContexto(
        loteria: string,
        periodo: string | number,
        motor: string,
        dimensao?: string
    ): PredictiveScoringWeights {
        const resolved = this.getContextoPorPeriodo(
            loteria,
            periodo,
            motor,
            dimensao
        );

        const weights = resolved.weights;
        validarPredictiveScoringWeights(weights);

        return { ...weights };
    }

    static getPesos(loteria: string): PredictiveScoringWeights {
        if (!loteria || typeof loteria !== 'string') {
            throw new Error(
                '[AdaptiveWeights] Loteria inválida ao carregar pesos.'
            );
        }

        const arquivo = this.carregarArquivo();
        const configuracao = arquivo[loteria];

        if (
            !configuracao ||
            typeof configuracao !== 'object' ||
            !('pesos' in configuracao)
        ) {
            throw new Error(
                `[AdaptiveWeights] Pesos adaptativos não calibrados para a loteria "${loteria}".`
            );
        }

        const pesos = configuracao.pesos;

        if (!pesos || typeof pesos !== 'object') {
            throw new Error(
                `[AdaptiveWeights] Estrutura de pesos inválida para "${loteria}".`
            );
        }

        const entradas = Object.entries(pesos);

        if (entradas.length === 0) {
            throw new Error(
                `[AdaptiveWeights] Nenhum peso configurado para "${loteria}".`
            );
        }

        for (const [fator, valor] of entradas) {
            if (!Number.isFinite(valor) || valor < 0) {
                throw new Error(
                    `[AdaptiveWeights] Peso inválido para "${loteria}.${fator}": ${valor}`
                );
            }
        }

        const soma = entradas.reduce(
            (total, [, valor]) => total + valor,
            0
        );

        if (!Number.isFinite(soma) || soma <= 0) {
            throw new Error(
                `[AdaptiveWeights] Soma dos pesos inválida para "${loteria}": ${soma}`
            );
        }

        return { ...pesos };
    }

    static getVersao(): string {
        return this.carregarArquivo().version;
    }

    static getDataAtualizacao(): string {
        return this.carregarArquivo().updatedAt;
    }

    static limparCache(): void {
        this.cache = null;
    }
}

export default AdaptiveWeights;
