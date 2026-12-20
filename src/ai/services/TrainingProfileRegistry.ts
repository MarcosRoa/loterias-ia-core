// ============================================
// CAMINHO: src/ai/services/TrainingProfileRegistry.ts
// DATA: 16/11/2026
// MOTIVO: Centralizar perfis versionados por modalidade e período sem transformar parâmetros não validados em configurações de produção.
// ============================================
// IMPLEMENTA:
// - Catálogo independente de loteria × período × motor.
// - Regras do baseline documentadas por modalidade.
// - Perfis em rascunho até revisão formal de calibração e campanha.
// - Aprovação versionada com responsável, data e evidências.
// - Resolução estrita, sem fallback para outro período ou modalidade.
// - Verificação de suficiência do dataset antes de iniciar treinamento.
// - Aprovação somente após pré-registro congelado, vinculado a hash de configuração e dataset.
// ============================================

import fs from 'node:fs';
import path from 'node:path';
import { CsvLoader } from '../../services/CsvLoader';
import { PERIOD_KEYS, PeriodKey, normalizePeriod } from '../config/periods';
import { AdaptiveCalibrationConfig } from './AdaptiveCalibration';
import { AdaptiveLearningConfig } from './AdaptiveLearning';
import { HypergeometricBaselineConfig } from './HypergeometricBaseline';
import { TrainingCampaignConfig, TrainingContext } from './TrainingCampaign';
import { fingerprintDataset } from './DatasetFingerprint';
import { PredictiveCalibrationAdapterOptions } from './PredictiveCalibrationAdapter';
import { TrainingProfilePreRegistration, verifyTrainingProfilePreRegistration } from './TrainingProfilePreRegistration';

export const TRAINING_PROFILE_SCHEMA_VERSION = '1.1.0' as const;
const LEGACY_TRAINING_PROFILE_SCHEMA_VERSION = '1.0.0' as const;
export const PREDICTIVE_PROFILE_ENGINE = 'predictive' as const;

export interface PredictiveLotteryRuleDefinition {
    maxNumero: number;
    incluirZero: boolean;
    quantidadeNumerosBase: number;
    quantidadeSorteada: number;
    populationSize: number;
    sourceUrl: string;
    sourceLabel: string;
    verifiedAt: string;
    /** Refere-se à aposta mínima usada como unidade inicial de avaliação do modelo. */
    evaluationUnit: 'minimum-game';
}

export interface TrainingProfileApproval {
    reviewedBy: string;
    reviewedAt: string;
    rationale: string;
    evidenceReferences: string[];
    calibrationMethodVersion: string;
    campaignMethodVersion: string;
    preRegistrationId: string;
    preRegistrationHash: string;
}

export interface PredictiveTrainingProfile {
    schemaVersion: typeof TRAINING_PROFILE_SCHEMA_VERSION;
    profileId: string;
    profileVersion: number;
    engine: typeof PREDICTIVE_PROFILE_ENGINE;
    lottery: string;
    period: PeriodKey;
    status: 'draft' | 'approved' | 'retired';
    periodPolicy: 'rolling-calendar-years' | 'all-available';
    lotteryRules: PredictiveLotteryRuleDefinition;
    chanceBaseline: HypergeometricBaselineConfig;
    calibrationConfig: Omit<AdaptiveCalibrationConfig, 'loteria'> | null;
    campaignConfig: TrainingCampaignConfig | null;
    approval: TrainingProfileApproval | null;
    preRegistration: TrainingProfilePreRegistration | null;
    notes: string[];
}

export interface TrainingProfileManifest {
    schemaVersion: typeof TRAINING_PROFILE_SCHEMA_VERSION;
    registryVersion: string;
    generatedAt: string;
    profiles: PredictiveTrainingProfile[];
}

export interface ApproveTrainingProfileInput {
    calibrationConfig: Omit<AdaptiveCalibrationConfig, 'loteria'>;
    campaignConfig: TrainingCampaignConfig;
    approval: Omit<TrainingProfileApproval, 'preRegistrationId' | 'preRegistrationHash'>;
}

const LOTTERY_RULES: Readonly<Record<string, PredictiveLotteryRuleDefinition>> = {
    megasena: {
        maxNumero: 60,
        incluirZero: false,
        quantidadeNumerosBase: 6,
        quantidadeSorteada: 6,
        populationSize: 60,
        sourceUrl: 'https://loterias.caixa.gov.br/Paginas/regras-sorteios.aspx',
        sourceLabel: 'CAIXA — Regras dos Sorteios: Mega-Sena, 6 bolas de 01 a 60',
        verifiedAt: '2026-11-10',
        evaluationUnit: 'minimum-game'
    },
    quina: {
        maxNumero: 80,
        incluirZero: false,
        quantidadeNumerosBase: 5,
        quantidadeSorteada: 5,
        populationSize: 80,
        sourceUrl: 'https://loterias.caixa.gov.br/Paginas/regras-sorteios.aspx',
        sourceLabel: 'CAIXA — Regras dos Sorteios: Quina, 5 bolas de 01 a 80',
        verifiedAt: '2026-11-10',
        evaluationUnit: 'minimum-game'
    },
    lotofacil: {
        maxNumero: 25,
        incluirZero: false,
        quantidadeNumerosBase: 15,
        quantidadeSorteada: 15,
        populationSize: 25,
        sourceUrl: 'https://loterias.caixa.gov.br/Paginas/regras-sorteios.aspx',
        sourceLabel: 'CAIXA — Regras dos Sorteios: Lotofácil, 15 bolas de 01 a 25',
        verifiedAt: '2026-11-10',
        evaluationUnit: 'minimum-game'
    }
};

function normalizeLottery(value: string): string {
    return CsvLoader.normalizeLotteryType(value);
}

function profileId(lottery: string, period: PeriodKey): string {
    return `${PREDICTIVE_PROFILE_ENGINE}:${lottery}:${period}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertIsoTimestamp(value: string, field: string): void {
    if (typeof value !== 'string' || !value.includes('T') || Number.isNaN(Date.parse(value)) ||
        new Date(value).toISOString() !== value) {
        throw new Error(`[TrainingProfileRegistry] ${field} deve ser timestamp ISO-8601 canônico.`);
    }
}

function clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

function validateCalibration(
    profile: PredictiveTrainingProfile,
    config: Omit<AdaptiveCalibrationConfig, 'loteria'>
): void {
    if (!isRecord(config)) throw new Error(`[TrainingProfileRegistry] calibrationConfig ausente em ${profile.profileId}.`);
    if (config.maxNumero !== profile.lotteryRules.maxNumero ||
        config.incluirZero !== profile.lotteryRules.incluirZero ||
        config.quantidadeNumeros !== profile.lotteryRules.quantidadeNumerosBase) {
        throw new Error(`[TrainingProfileRegistry] Domínio ou tamanho de aposta incompatível com as regras de ${profile.lottery}.`);
    }
    if (!Number.isInteger(config.minTreino) || Number(config.minTreino) < 1 ||
        !Number.isInteger(config.passo) || Number(config.passo) < 1) {
        throw new Error(`[TrainingProfileRegistry] minTreino e passo devem ser inteiros positivos em ${profile.profileId}.`);
    }
    if (config.topPatternsCount !== undefined && (!Number.isInteger(config.topPatternsCount) || Number(config.topPatternsCount) < 1)) {
        throw new Error(`[TrainingProfileRegistry] topPatternsCount inválido em ${profile.profileId}.`);
    }
    if (config.numbersPerPattern !== undefined && (!Number.isInteger(config.numbersPerPattern) || Number(config.numbersPerPattern) < 1)) {
        throw new Error(`[TrainingProfileRegistry] numbersPerPattern inválido em ${profile.profileId}.`);
    }
    if (config.recentWindow !== undefined && (!Number.isInteger(config.recentWindow) || Number(config.recentWindow) < 1)) {
        throw new Error(`[TrainingProfileRegistry] recentWindow inválido em ${profile.profileId}.`);
    }
    const adaptive = config.adaptiveLearning as Partial<AdaptiveLearningConfig> | undefined;
    if (!adaptive || !isRecord(adaptive)) {
        throw new Error(`[TrainingProfileRegistry] adaptiveLearning explícito é obrigatório em ${profile.profileId}; defaults implícitos não são aceitos em perfis aprovados.`);
    }
    const requiredAdaptiveKeys: Array<keyof AdaptiveLearningConfig> = [
        'pesoMinimo', 'pesoMaximo', 'alteracaoMaxima', 'amostrasMinimas', 'sensibilidade', 'suavizacao'
    ];
    for (const key of requiredAdaptiveKeys) {
        if (typeof adaptive[key] !== 'number' || !Number.isFinite(adaptive[key])) {
            throw new Error(`[TrainingProfileRegistry] adaptiveLearning.${key} ausente ou inválido em ${profile.profileId}.`);
        }
    }
    const values = adaptive as AdaptiveLearningConfig;
    if (values.pesoMinimo <= 0 || values.pesoMaximo <= values.pesoMinimo ||
        values.alteracaoMaxima <= 0 || !Number.isInteger(values.amostrasMinimas) || values.amostrasMinimas < 1 ||
        values.sensibilidade < 0 || values.sensibilidade > 1 || values.suavizacao <= 0 || values.suavizacao > 1) {
        throw new Error(`[TrainingProfileRegistry] Parâmetros adaptiveLearning fora do domínio em ${profile.profileId}.`);
    }
}

function validateCampaign(
    profile: PredictiveTrainingProfile,
    config: TrainingCampaignConfig
): void {
    if (!isRecord(config)) throw new Error(`[TrainingProfileRegistry] campaignConfig ausente em ${profile.profileId}.`);
    if (typeof config.trainingFraction !== 'number' || !Number.isFinite(config.trainingFraction) ||
        config.trainingFraction <= 0 || config.trainingFraction >= 1) {
        throw new Error(`[TrainingProfileRegistry] trainingFraction inválida em ${profile.profileId}.`);
    }
    if (!Number.isInteger(config.minValidationDraws) || config.minValidationDraws < 3) {
        throw new Error(`[TrainingProfileRegistry] minValidationDraws deve permitir ao menos três observações em ${profile.profileId}.`);
    }
    if (typeof config.minAbsoluteGain !== 'number' || !Number.isFinite(config.minAbsoluteGain) || config.minAbsoluteGain < 0) {
        throw new Error(`[TrainingProfileRegistry] minAbsoluteGain inválido em ${profile.profileId}.`);
    }
    const minPerWindow = config.minimumStabilityDrawsPerWindow;
    if (!Number.isInteger(minPerWindow) || Number(minPerWindow) < 1 || config.minValidationDraws < Number(minPerWindow) * 3) {
        throw new Error(`[TrainingProfileRegistry] minValidationDraws deve cobrir ao menos três janelas com minimumStabilityDrawsPerWindow em ${profile.profileId}.`);
    }
    if (config.minRelativeGainPercent !== undefined &&
        (typeof config.minRelativeGainPercent !== 'number' || !Number.isFinite(config.minRelativeGainPercent) || config.minRelativeGainPercent < 0)) {
        throw new Error(`[TrainingProfileRegistry] minRelativeGainPercent inválido em ${profile.profileId}.`);
    }
}

function validateProfile(profile: PredictiveTrainingProfile): void {
    if (!isRecord(profile) || profile.schemaVersion !== TRAINING_PROFILE_SCHEMA_VERSION) {
        throw new Error('[TrainingProfileRegistry] Perfil ausente ou schemaVersion incompatível.');
    }
    const lottery = normalizeLottery(profile.lottery);
    const period = normalizePeriod(profile.period);
    if (profile.engine !== PREDICTIVE_PROFILE_ENGINE || profile.lottery !== lottery || profile.period !== period) {
        throw new Error(`[TrainingProfileRegistry] Identificadores não canônicos em ${String(profile.profileId)}.`);
    }
    if (profile.profileId !== profileId(lottery, period)) {
        throw new Error(`[TrainingProfileRegistry] profileId incompatível em ${profile.profileId}.`);
    }
    if (!Number.isInteger(profile.profileVersion) || profile.profileVersion < 1) {
        throw new Error(`[TrainingProfileRegistry] profileVersion inválida em ${profile.profileId}.`);
    }
    if (!['draft', 'approved', 'retired'].includes(profile.status)) {
        throw new Error(`[TrainingProfileRegistry] status inválido em ${profile.profileId}.`);
    }
    const expectedPolicy = period === 'all' ? 'all-available' : 'rolling-calendar-years';
    if (profile.periodPolicy !== expectedPolicy) {
        throw new Error(`[TrainingProfileRegistry] periodPolicy incompatível em ${profile.profileId}.`);
    }
    const expectedRules = LOTTERY_RULES[lottery];
    if (!expectedRules || fingerprintDataset(profile.lotteryRules) !== fingerprintDataset(expectedRules)) {
        throw new Error(`[TrainingProfileRegistry] Regras de modalidade não correspondem ao catálogo verificado em ${profile.profileId}.`);
    }
    const expectedBaseline: HypergeometricBaselineConfig = {
        populationSize: expectedRules.populationSize,
        drawnNumbers: expectedRules.quantidadeSorteada,
        selectedNumbers: expectedRules.quantidadeNumerosBase
    };
    if (fingerprintDataset(profile.chanceBaseline) !== fingerprintDataset(expectedBaseline)) {
        throw new Error(`[TrainingProfileRegistry] Baseline não corresponde às regras de modalidade em ${profile.profileId}.`);
    }
    if (profile.preRegistration !== null) {
        verifyTrainingProfilePreRegistration(profile.preRegistration);
        const prereg = profile.preRegistration;
        if (prereg.profileId !== profile.profileId || prereg.engine !== profile.engine ||
            prereg.lottery !== profile.lottery || prereg.period !== profile.period ||
            prereg.sourceProfileVersion !== profile.profileVersion - (profile.status === 'approved' ? 1 : 0) ||
            prereg.targetProfileVersion !== (profile.status === 'approved' ? profile.profileVersion : profile.profileVersion + 1) ||
            fingerprintDataset(prereg.chanceBaseline) !== fingerprintDataset(profile.chanceBaseline)) {
            throw new Error(`[TrainingProfileRegistry] Pré-registro não corresponde à identidade/versão/baseline de ${profile.profileId}.`);
        }
    }
    if (profile.status === 'approved') {
        if (!profile.calibrationConfig || !profile.campaignConfig || !profile.approval || !profile.preRegistration) {
            throw new Error(`[TrainingProfileRegistry] Perfil aprovado sem configurações, pré-registro congelado e evidências de revisão: ${profile.profileId}.`);
        }
        validateCalibration(profile, profile.calibrationConfig);
        validateCampaign(profile, profile.campaignConfig);
        if (profile.calibrationConfig.minTreino + profile.campaignConfig.minValidationDraws < 1) {
            throw new Error(`[TrainingProfileRegistry] Amostra mínima inválida em ${profile.profileId}.`);
        }
        if (fingerprintDataset(profile.calibrationConfig) !== fingerprintDataset(profile.preRegistration.calibrationConfig) ||
            fingerprintDataset(profile.campaignConfig) !== fingerprintDataset(profile.preRegistration.campaignConfig)) {
            throw new Error(`[TrainingProfileRegistry] Configuração aprovada diverge do pré-registro congelado em ${profile.profileId}.`);
        }
        if (typeof profile.approval.reviewedBy !== 'string' || !profile.approval.reviewedBy.trim() ||
            typeof profile.approval.rationale !== 'string' || !profile.approval.rationale.trim() ||
            !Array.isArray(profile.approval.evidenceReferences) || profile.approval.evidenceReferences.length === 0 ||
            profile.approval.evidenceReferences.some(reference => typeof reference !== 'string' || !reference.trim()) ||
            typeof profile.approval.calibrationMethodVersion !== 'string' || !profile.approval.calibrationMethodVersion.trim() ||
            typeof profile.approval.campaignMethodVersion !== 'string' || !profile.approval.campaignMethodVersion.trim() ||
            profile.approval.preRegistrationId !== profile.preRegistration.recordId ||
            profile.approval.preRegistrationHash !== profile.preRegistration.contentHash ||
            profile.approval.calibrationMethodVersion !== profile.preRegistration.methodVersions.calibration ||
            profile.approval.campaignMethodVersion !== profile.preRegistration.methodVersions.campaign) {
            throw new Error(`[TrainingProfileRegistry] Registro de aprovação/pré-registro incompleto ou divergente em ${profile.profileId}.`);
        }
        assertIsoTimestamp(profile.approval.reviewedAt, `approval.reviewedAt(${profile.profileId})`);
    } else if (profile.calibrationConfig !== null || profile.campaignConfig !== null || profile.approval !== null) {
        throw new Error(`[TrainingProfileRegistry] Perfil não aprovado não pode conter configuração aprovada: ${profile.profileId}.`);
    }
}

export class TrainingProfileRegistry {
    private readonly profiles = new Map<string, PredictiveTrainingProfile>();

    constructor(profiles: readonly PredictiveTrainingProfile[]) {
        if (!Array.isArray(profiles) || profiles.length !== 18) {
            throw new Error('[TrainingProfileRegistry] O catálogo preditivo deve conter exatamente 18 perfis (3 modalidades × 6 períodos).');
        }
        for (const incoming of profiles) {
            const profile = clone(incoming);
            validateProfile(profile);
            if (this.profiles.has(profile.profileId)) {
                throw new Error(`[TrainingProfileRegistry] Perfil duplicado: ${profile.profileId}.`);
            }
            this.profiles.set(profile.profileId, profile);
        }
    }

    static fromFile(filePath: string): TrainingProfileRegistry {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as (Omit<TrainingProfileManifest, 'schemaVersion'> & { schemaVersion: string }) | null;
        if (!parsed || typeof parsed !== 'object') {
            throw new Error('[TrainingProfileRegistry] Manifesto de perfis ausente ou inválido.');
        }
        const parsedSchemaVersion = parsed.schemaVersion;
        const supportedSchemas: readonly string[] = [TRAINING_PROFILE_SCHEMA_VERSION, LEGACY_TRAINING_PROFILE_SCHEMA_VERSION];
        if (!supportedSchemas.includes(parsedSchemaVersion) ||
            parsed.registryVersion !== '1.0.0' || !Array.isArray(parsed.profiles) || parsed.profiles.length !== 18) {
            throw new Error('[TrainingProfileRegistry] Manifesto inválido: esperados 18 perfis no schema 1.0.0 legado ou 1.1.0 atual.');
        }
        assertIsoTimestamp(parsed.generatedAt, 'generatedAt');
        const profiles = parsed.profiles.map((profile: any) => {
            if (parsedSchemaVersion === LEGACY_TRAINING_PROFILE_SCHEMA_VERSION) {
                if ((profile as { schemaVersion: string }).schemaVersion !== LEGACY_TRAINING_PROFILE_SCHEMA_VERSION || profile.status !== 'draft' || profile.calibrationConfig !== null || profile.campaignConfig !== null || profile.approval !== null) {
                    throw new Error('[TrainingProfileRegistry] Migração 1.0.0 permitida somente para catálogo integralmente draft e sem parâmetros aprovados.');
                }
                return { ...profile, schemaVersion: TRAINING_PROFILE_SCHEMA_VERSION, preRegistration: null } as PredictiveTrainingProfile;
            }
            return profile as PredictiveTrainingProfile;
        });
        const registry = new TrainingProfileRegistry(profiles);
        for (const lottery of Object.keys(LOTTERY_RULES)) {
            for (const period of PERIOD_KEYS) registry.get(lottery, period);
        }
        return registry;
    }

    static createDraftCatalog(): TrainingProfileRegistry {
        const profiles: PredictiveTrainingProfile[] = [];
        for (const lottery of Object.keys(LOTTERY_RULES).sort()) {
            const rules = LOTTERY_RULES[lottery];
            for (const period of PERIOD_KEYS) {
                profiles.push({
                    schemaVersion: TRAINING_PROFILE_SCHEMA_VERSION,
                    profileId: profileId(lottery, period),
                    profileVersion: 1,
                    engine: PREDICTIVE_PROFILE_ENGINE,
                    lottery,
                    period,
                    status: 'draft',
                    periodPolicy: period === 'all' ? 'all-available' : 'rolling-calendar-years',
                    lotteryRules: clone(rules),
                    chanceBaseline: {
                        populationSize: rules.populationSize,
                        drawnNumbers: rules.quantidadeSorteada,
                        selectedNumbers: rules.quantidadeNumerosBase
                    },
                    calibrationConfig: null,
                    campaignConfig: null,
                    approval: null,
                    preRegistration: null,
                    notes: [
                        'Perfil de estrutura criado; parâmetros de calibração e campanha ainda não foram aprovados.',
                        'Amostras mínimas e hiperparâmetros não podem ser copiados de fixtures de teste.',
                        'A unidade de avaliação inicial é a aposta mínima; apostas ampliadas exigem perfis/baselines próprios.'
                    ]
                });
            }
        }
        return new TrainingProfileRegistry(profiles);
    }

    list(): PredictiveTrainingProfile[] {
        return [...this.profiles.values()].map(profile => clone(profile));
    }

    get(lotteryValue: string, periodValue: unknown): PredictiveTrainingProfile {
        const lottery = normalizeLottery(lotteryValue);
        const period = normalizePeriod(periodValue);
        const id = profileId(lottery, period);
        const profile = this.profiles.get(id);
        if (!profile) throw new Error(`[TrainingProfileRegistry] Perfil inexistente: ${id}. Não há fallback para outro período.`);
        return clone(profile);
    }

    getProfileFingerprint(lottery: string, period: unknown): string {
        return fingerprintDataset(this.get(lottery, period));
    }

    /**
     * Gate obrigatório antes de qualquer execução offline disparada por CSV.
     * Não infere parâmetros, não aceita perfis draft/retired e não faz fallback.
     */
    assertRunnable(lotteries: readonly string[], periods: readonly (string | number)[]): void {
        if (!Array.isArray(lotteries) || lotteries.length === 0 ||
            !Array.isArray(periods) || periods.length === 0) {
            throw new Error('[TrainingProfileRegistry] Escopo de execução vazio. Informe modalidades e períodos explicitamente.');
        }
        const failures: string[] = [];
        for (const lottery of [...new Set(lotteries)]) {
            for (const period of [...new Set(periods)]) {
                const profile = this.get(lottery, period);
                if (profile.status !== 'approved' || !profile.calibrationConfig || !profile.campaignConfig || !profile.approval) {
                    failures.push(`${profile.profileId} (${profile.status})`);
                }
            }
        }
        if (failures.length > 0) {
            throw new Error(`[TrainingProfileRegistry] Execução bloqueada. Perfis sem aprovação/configuração completa: ${failures.join(', ')}.`);
        }
    }

    getChanceBaselineConfig(context: TrainingContext): HypergeometricBaselineConfig {
        return clone(this.get(context.lottery, context.period).chanceBaseline);
    }

    getCalibrationConfig(context: TrainingContext): Omit<AdaptiveCalibrationConfig, 'loteria'> {
        const profile = this.get(context.lottery, context.period);
        if (profile.status !== 'approved' || !profile.calibrationConfig) {
            throw new Error(`[TrainingProfileRegistry] Perfil ${profile.profileId} está ${profile.status}; calibração bloqueada até aprovação formal.`);
        }
        this.assertDatasetFeasible(context, context.dataset?.selectedDraws ?? -1);
        return clone(profile.calibrationConfig);
    }

    getCampaignConfig(context: TrainingContext): TrainingCampaignConfig {
        const profile = this.get(context.lottery, context.period);
        if (profile.status !== 'approved' || !profile.campaignConfig) {
            throw new Error(`[TrainingProfileRegistry] Perfil ${profile.profileId} está ${profile.status}; campanha bloqueada até aprovação formal.`);
        }
        this.assertDatasetFeasible(context, context.dataset?.selectedDraws ?? -1);
        return clone(profile.campaignConfig);
    }

    asPredictiveAdapterOptions(): PredictiveCalibrationAdapterOptions {
        return {
            getCalibrationConfig: context => this.getCalibrationConfig(context),
            getCampaignConfig: context => this.getCampaignConfig(context),
            getChanceBaselineConfig: context => this.getChanceBaselineConfig(context)
        };
    }

    registerPreRegistration(
        lotteryValue: string,
        periodValue: unknown,
        preRegistration: TrainingProfilePreRegistration
    ): TrainingProfileRegistry {
        const current = this.get(lotteryValue, periodValue);
        if (current.status !== 'draft' || current.preRegistration !== null) {
            throw new Error(`[TrainingProfileRegistry] Pré-registro só pode ser vinculado uma vez a um perfil draft sem pré-registro: ${current.profileId}.`);
        }
        verifyTrainingProfilePreRegistration(preRegistration);
        if (preRegistration.profileId !== current.profileId || preRegistration.engine !== current.engine ||
            preRegistration.lottery !== current.lottery || preRegistration.period !== current.period ||
            preRegistration.sourceProfileVersion !== current.profileVersion ||
            preRegistration.targetProfileVersion !== current.profileVersion + 1 ||
            fingerprintDataset(preRegistration.chanceBaseline) !== fingerprintDataset(current.chanceBaseline)) {
            throw new Error(`[TrainingProfileRegistry] Pré-registro incompatível com o perfil atual ${current.profileId}.`);
        }
        const updated = { ...current, preRegistration: clone(preRegistration) };
        validateProfile(updated);
        return new TrainingProfileRegistry(this.list().map(profile => profile.profileId === current.profileId ? updated : profile));
    }

    approveProfile(
        lotteryValue: string,
        periodValue: unknown,
        input: ApproveTrainingProfileInput
    ): PredictiveTrainingProfile {
        const current = this.get(lotteryValue, periodValue);
        if (current.status !== 'draft') {
            throw new Error(`[TrainingProfileRegistry] Somente perfis draft podem receber aprovação: ${current.profileId}.`);
        }
        if (!current.preRegistration) {
            throw new Error(`[TrainingProfileRegistry] Aprovação bloqueada: ${current.profileId} não possui pré-registro congelado.`);
        }
        verifyTrainingProfilePreRegistration(current.preRegistration);
        if (fingerprintDataset(input.calibrationConfig) !== fingerprintDataset(current.preRegistration.calibrationConfig) ||
            fingerprintDataset(input.campaignConfig) !== fingerprintDataset(current.preRegistration.campaignConfig)) {
            throw new Error(`[TrainingProfileRegistry] Parâmetros de aprovação divergem do pré-registro congelado em ${current.profileId}.`);
        }
        const approvalInput = clone(input.approval);
        if (!approvalInput || typeof approvalInput.reviewedBy !== 'string' || !approvalInput.reviewedBy.trim() ||
            typeof approvalInput.rationale !== 'string' || !approvalInput.rationale.trim()) {
            throw new Error('[TrainingProfileRegistry] Aprovação exige responsável e justificativa.');
        }
        const approval: TrainingProfileApproval = {
            ...approvalInput,
            preRegistrationId: current.preRegistration.recordId,
            preRegistrationHash: current.preRegistration.contentHash
        };
        const next: PredictiveTrainingProfile = {
            ...current,
            profileVersion: current.profileVersion + 1,
            status: 'approved',
            calibrationConfig: clone(input.calibrationConfig),
            campaignConfig: clone(input.campaignConfig),
            approval
        };
        validateProfile(next);
        return clone(next);
    }

    /**
     * Verifica se o período contém amostras suficientes para a configuração aprovada.
     * O piso de concursos vem do perfil; não é inferido nem reduzido automaticamente.
     */
    assertDatasetFeasible(context: TrainingContext, selectedDraws: number): void {
        const profile = this.get(context.lottery, context.period);
        if (profile.status !== 'approved' || !profile.calibrationConfig || !profile.campaignConfig || !profile.preRegistration) {
            throw new Error(`[TrainingProfileRegistry] Perfil ${profile.profileId} não aprovado ou sem pré-registro; dataset não pode iniciar treinamento.`);
        }
        verifyTrainingProfilePreRegistration(profile.preRegistration);
        const actualDatasetFingerprint = context.dataset?.datasetHash;
        if (typeof actualDatasetFingerprint !== 'string' || actualDatasetFingerprint !== profile.preRegistration.datasetFingerprint) {
            throw new Error(`[TrainingProfileRegistry] Fingerprint do dataset não corresponde ao pré-registro de ${profile.profileId}; treinamento bloqueado.`);
        }
        if (!Number.isInteger(selectedDraws) || selectedDraws < 0) {
            throw new Error('[TrainingProfileRegistry] selectedDraws deve ser inteiro não negativo.');
        }
        const trainingDraws = Math.floor(selectedDraws * profile.campaignConfig.trainingFraction);
        const validationDraws = selectedDraws - trainingDraws;
        const requiredTraining = profile.calibrationConfig.minTreino;
        const requiredValidation = profile.campaignConfig.minValidationDraws;
        if (trainingDraws < requiredTraining || validationDraws < requiredValidation) {
            throw new Error(`[TrainingProfileRegistry] Dataset insuficiente para ${profile.profileId}: ${selectedDraws} concursos produzem treino=${trainingDraws} e validação=${validationDraws}; exigidos treino>=${requiredTraining} e validação>=${requiredValidation}.`);
        }
    }

    /** Retorna um novo Registry com a versão aprovada; a instância atual permanece imutável. */
    withApprovedProfile(profile: PredictiveTrainingProfile): TrainingProfileRegistry {
        validateProfile(profile);
        if (profile.status !== 'approved') {
            throw new Error('[TrainingProfileRegistry] withApprovedProfile exige um perfil aprovado.');
        }
        const existing = this.get(profile.lottery, profile.period);
        if (profile.profileId !== existing.profileId || profile.profileVersion !== existing.profileVersion + 1) {
            throw new Error('[TrainingProfileRegistry] A versão aprovada deve incrementar exatamente uma versão do perfil atual.');
        }
        if (!existing.preRegistration || !profile.preRegistration ||
            existing.preRegistration.contentHash !== profile.preRegistration.contentHash) {
            throw new Error('[TrainingProfileRegistry] A versão aprovada não corresponde ao pré-registro previamente congelado no Registry atual.');
        }
        return new TrainingProfileRegistry(this.list().map(item =>
            item.profileId === profile.profileId ? profile : item
        ));
    }

    /** Persiste atomicamente um novo manifesto versionado, sem alterar o manifesto de origem. */
    saveToFile(filePath: string, generatedAt: string): void {
        const manifest = this.toManifest(generatedAt);
        const target = filePath;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
        let descriptor: number | undefined;
        try {
            descriptor = fs.openSync(temporary, 'wx', 0o600);
            fs.writeFileSync(descriptor, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
            fs.fsyncSync(descriptor);
            fs.closeSync(descriptor);
            descriptor = undefined;
            fs.renameSync(temporary, target);
        } catch (error) {
            if (descriptor !== undefined) fs.closeSync(descriptor);
            try { fs.unlinkSync(temporary); } catch { /* limpeza best effort */ }
            throw error;
        }
    }

    /** Retorna um novo manifesto; não modifica a instância atual nem o arquivo original. */
    toManifest(generatedAt: string): TrainingProfileManifest {
        assertIsoTimestamp(generatedAt, 'generatedAt');
        return {
            schemaVersion: TRAINING_PROFILE_SCHEMA_VERSION,
            registryVersion: '1.0.0',
            generatedAt,
            profiles: this.list().sort((a, b) => a.profileId.localeCompare(b.profileId))
        };
    }
}
