// ============================================
// CAMINHO: src/ai/services/CampaignProfileAdapterRegistry.ts
// DATA: 18/11/2026
// MOTIVO: Construir os oito adaptadores offline a partir dos perfis de campanha aprovados, sem parâmetros/defaults paralelos.
// RESPONSABILIDADE: Validar identidade/estado dos 144 perfis e fornecer configurações exatas por loteria × período × motor.
// INTEGRAÇÕES: TrainingCampaignMatrixPreflight; AllEngineCalibrationAdapterRegistry; TrainingAdapterRegistry; OfflineTrainingExecutor.
// CONTRATOS: Seeds, calibração, campanha, baseline e política probabilística são resolvidos pela chave exata do contexto.
// DEPENDÊNCIAS FUTURAS: Alterações no schema de perfis devem atualizar este adaptador e seus testes em conjunto.
// RESTRIÇÕES: Não aprova perfis, não inventa valores, não usa fallback, não publica pesos e não altera runtime.
// ============================================

import { CsvLoader } from '../../services/CsvLoader';
import { fingerprintDataset } from './DatasetFingerprint';
import { normalizePeriod, PERIOD_KEYS } from '../config/periods';
import { createAllEngineCalibrationAdapterRegistry } from './AllEngineCalibrationAdapterRegistry';
import { EngineCampaignProfile, PILOT_ENGINES, PILOT_LOTTERIES } from './TrainingCampaignMatrixPreflight';
import { TrainingAdapterRegistry } from './TrainingAdapterRegistry';
import { TrainingContext, TrainingCampaignConfig } from './TrainingCampaign';
import { HypergeometricBaselineConfig } from './HypergeometricBaseline';
import { OfflineProbabilityCalibrationOptions } from './OfflineTrainingExecutor';
import { ConservativeCalibrationConfig } from './ConservativeCalibrationAdapter';
import { BalancedCalibrationConfig } from './BalancedCalibrationAdapter';
import { AggressiveCalibrationConfig } from './AggressiveCalibrationAdapter';
import { AdaptiveEngineCalibrationConfig } from './AdaptiveEngineCalibrationSupport';

export interface CampaignProfileManifest {
    schemaVersion: '1.0.0';
    profiles: EngineCampaignProfile[];
}

export interface CampaignProfileAdapterRegistryResult {
    registry: TrainingAdapterRegistry;
    probabilityCalibrationByKey: Readonly<Record<string, OfflineProbabilityCalibrationOptions>>;
    profileFingerprints: Readonly<Record<string, string>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function keyOf(lottery: string, period: string, engine: string): string {
    return `${lottery}|${period}|${engine}`;
}

function canonicalContext(context: TrainingContext, engine: string): string {
    const lottery = CsvLoader.normalizeLotteryType(context.lottery);
    const period = normalizePeriod(context.period);
    return keyOf(lottery, period, engine);
}

function validateManifest(manifest: CampaignProfileManifest): Map<string, EngineCampaignProfile> {
    if (!manifest || manifest.schemaVersion !== '1.0.0' || !Array.isArray(manifest.profiles) || manifest.profiles.length !== 144) {
        throw new Error('[CampaignProfileAdapterRegistry] Manifesto deve conter exatamente 144 perfis no schema 1.0.0.');
    }
    const byKey = new Map<string, EngineCampaignProfile>();
    for (const profile of manifest.profiles) {
        if (!profile || typeof profile.lottery !== 'string' || typeof profile.period !== 'string' || typeof profile.engine !== 'string') {
            throw new Error('[CampaignProfileAdapterRegistry] Perfil sem identidade completa.');
        }
        const lottery = CsvLoader.normalizeLotteryType(profile.lottery);
        const period = normalizePeriod(profile.period);
        const engine = profile.engine.trim().toLowerCase();
        if (!(PILOT_LOTTERIES as readonly string[]).includes(lottery) ||
            !(PERIOD_KEYS as readonly string[]).includes(period) ||
            !(PILOT_ENGINES as readonly string[]).includes(engine) ||
            profile.profileId !== `${engine}:${lottery}:${period}`) {
            throw new Error(`[CampaignProfileAdapterRegistry] Identidade fora do piloto ou não canônica: ${profile.profileId}.`);
        }
        const key = keyOf(lottery, period, engine);
        if (byKey.has(key)) throw new Error(`[CampaignProfileAdapterRegistry] Perfil duplicado: ${key}.`);
        byKey.set(key, profile);
    }
    if (byKey.size !== 144) throw new Error('[CampaignProfileAdapterRegistry] Cobertura incompleta dos 144 perfis.');
    return byKey;
}

export function createCampaignProfileAdapterRegistry(manifest: CampaignProfileManifest): CampaignProfileAdapterRegistryResult {
    const profiles = validateManifest(manifest);
    const getProfile = (context: TrainingContext, engine: string): EngineCampaignProfile => {
        const key = canonicalContext(context, engine);
        const profile = profiles.get(key);
        if (!profile) throw new Error(`[CampaignProfileAdapterRegistry] Perfil exato ausente: ${key}.`);
        if (profile.status !== 'approved' || !profile.approval || !isRecord(profile.calibrationConfig) ||
            !isRecord(profile.campaignConfig) || !Number.isInteger(profile.campaignConfig.campaignEvaluationDraws) ||
            !Number.isInteger(profile.campaignConfig.minValidationDraws) ||
            Number(profile.campaignConfig.campaignEvaluationDraws) < Number(profile.campaignConfig.minValidationDraws) ||
            !isRecord(profile.chanceBaseline) || !Number.isInteger(profile.evaluationSeed) ||
            !isRecord(profile.probabilityCalibrationConfig)) {
            throw new Error(`[CampaignProfileAdapterRegistry] Perfil ${key} não está aprovado e completo.`);
        }
        return profile;
    };
    const calibration = <T>(engine: string, context: TrainingContext): T =>
        getProfile(context, engine).calibrationConfig as T;
    const campaign = (engine: string, context: TrainingContext): TrainingCampaignConfig =>
        getProfile(context, engine).campaignConfig as unknown as TrainingCampaignConfig;
    const baseline = (engine: string, context: TrainingContext): HypergeometricBaselineConfig =>
        getProfile(context, engine).chanceBaseline as unknown as HypergeometricBaselineConfig;
    const seed = (engine: string, context: TrainingContext): number =>
        getProfile(context, engine).evaluationSeed as number;

    const registry = createAllEngineCalibrationAdapterRegistry({
        conservative: {
            getCalibrationConfig: context => calibration<ConservativeCalibrationConfig>('conservative', context),
            getCampaignConfig: context => campaign('conservative', context),
            getChanceBaselineConfig: context => baseline('conservative', context),
            evaluationSeed: context => seed('conservative', context)
        },
        balanced: {
            getCalibrationConfig: context => calibration<BalancedCalibrationConfig>('balanced', context),
            getCampaignConfig: context => campaign('balanced', context),
            getChanceBaselineConfig: context => baseline('balanced', context),
            evaluationSeed: context => seed('balanced', context)
        },
        aggressive: {
            getCalibrationConfig: context => calibration<AggressiveCalibrationConfig>('aggressive', context),
            getCampaignConfig: context => campaign('aggressive', context),
            getChanceBaselineConfig: context => baseline('aggressive', context),
            evaluationSeed: context => seed('aggressive', context)
        },
        statistical: {
            getCalibrationConfig: context => calibration<AdaptiveEngineCalibrationConfig>('statistical', context),
            getCampaignConfig: context => campaign('statistical', context),
            getChanceBaselineConfig: context => baseline('statistical', context),
            evaluationSeed: context => seed('statistical', context)
        },
        specialist: {
            getCalibrationConfig: context => calibration<AdaptiveEngineCalibrationConfig>('specialist', context),
            getCampaignConfig: context => campaign('specialist', context),
            getChanceBaselineConfig: context => baseline('specialist', context),
            evaluationSeed: context => seed('specialist', context)
        },
        hybrid: {
            getCalibrationConfig: context => calibration<AdaptiveEngineCalibrationConfig>('hybrid', context),
            getCampaignConfig: context => campaign('hybrid', context),
            getChanceBaselineConfig: context => baseline('hybrid', context),
            evaluationSeed: context => seed('hybrid', context)
        },
        probability: {
            getCalibrationConfig: context => calibration<AdaptiveEngineCalibrationConfig>('probability', context),
            getCampaignConfig: context => campaign('probability', context),
            getChanceBaselineConfig: context => baseline('probability', context),
            evaluationSeed: context => seed('probability', context)
        },
        smartrandom: {
            getCalibrationConfig: context => calibration<AdaptiveEngineCalibrationConfig>('smartrandom', context),
            getCampaignConfig: context => campaign('smartrandom', context),
            getChanceBaselineConfig: context => baseline('smartrandom', context),
            evaluationSeed: context => seed('smartrandom', context)
        }
    });

    const probabilityCalibrationByKey: Record<string, OfflineProbabilityCalibrationOptions> = {};
    const profileFingerprints: Record<string, string> = {};
    for (const [key, profile] of profiles) {
        // Fingerprint da configuração integral para vincular a campanha ao manifesto efetivamente utilizado.
        profileFingerprints[key] = fingerprintDataset(profile);
        if (profile.status !== 'approved') continue;
        const policy = profile.probabilityCalibrationConfig;
        if (!isRecord(policy)) continue;
        const required = ['calibrationFraction', 'minObservations', 'minPositiveEvents', 'minNegativeEvents', 'reliabilityBinCount', 'minCalibrationDraws', 'minHoldoutDraws'];
        for (const field of required) {
            const value = policy[field];
            if (typeof value !== 'number' || !Number.isFinite(value)) {
                throw new Error(`[CampaignProfileAdapterRegistry] ${key}: probabilityCalibrationConfig.${field} ausente/inválido.`);
            }
        }
        probabilityCalibrationByKey[key] = {
            calibrationFraction: Number(policy.calibrationFraction),
            minObservations: Number(policy.minObservations),
            minPositiveEvents: Number(policy.minPositiveEvents),
            minNegativeEvents: Number(policy.minNegativeEvents),
            reliabilityBinCount: Number(policy.reliabilityBinCount),
            minCalibrationDraws: Number(policy.minCalibrationDraws),
            minHoldoutDraws: Number(policy.minHoldoutDraws)
        };
    }
    return { registry, probabilityCalibrationByKey, profileFingerprints };
}
