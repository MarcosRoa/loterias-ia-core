/**
 * Arquivo: src/ai/services/TrainingProfilePreRegistration.ts
 * Data: 2026-11-16
 * Motivo da criação: estabelecer um registro imutável e verificável dos parâmetros
 * de treinamento antes de permitir que um perfil preditivo seja aprovado.
 *
 * Responsabilidade:
 * - Congelar a configuração de calibração, campanha e baseline de um perfil.
 * - Vincular a configuração à identidade e à versão de origem/destino do perfil.
 * - Vincular a revisão humana, as versões metodológicas e o fingerprint do dataset
 *   de desenvolvimento.
 * - Impedir uso de holdout e execução antes do congelamento.
 *
 * Integrações:
 * - Consumido por TrainingProfileRegistry para registrar e aprovar perfis.
 * - Usa os contratos existentes de AdaptiveCalibration, TrainingCampaign e
 *   HypergeometricBaseline, sem duplicar seus tipos.
 * - Usa DatasetFingerprint para hash canônico.
 *
 * Dependências futuras:
 * - A família confirmatória global continua sendo congelada pelo
 *   HypothesisFamilyStore; este registro não substitui nem reduz essa família.
 * - Valores numéricos de delta, parâmetros confirmatórios de Bootstrap e
 *   estabilidade continuam sujeitos a seus próprios protocolos e ratificação.
 *
 * Restrições:
 * - Não aprova engine, hipótese ou desempenho estatístico.
 * - Não inicia treinamento/campanha, não acessa holdout e não publica pesos.
 * - Não fornece defaults para parâmetros ausentes.
 * - Hash de conteúdo não é assinatura digital nem prova de identidade do revisor.
 */

import { AdaptiveCalibrationConfig } from './AdaptiveCalibration';
import { AdaptiveLearningConfig } from './AdaptiveLearning';
import { TrainingCampaignConfig } from './TrainingCampaign';
import { HypergeometricBaselineConfig } from './HypergeometricBaseline';
import { fingerprintDataset } from './DatasetFingerprint';

export const TRAINING_PROFILE_PREREGISTRATION_SCHEMA = '1.0.0' as const;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export type TrainingProfileCalibrationConfig = Omit<AdaptiveCalibrationConfig, 'loteria'>;

export interface TrainingProfilePreRegistrationReview {
    reviewedBy: string;
    reviewedAt: string;
    rationale: string;
    evidenceReferences: string[];
}

export interface TrainingProfilePreRegistration {
    schemaVersion: typeof TRAINING_PROFILE_PREREGISTRATION_SCHEMA;
    recordType: 'training-configuration-preregistration';
    status: 'frozen';
    recordId: string;
    profileId: string;
    engine: 'predictive';
    lottery: string;
    period: string;
    sourceProfileVersion: number;
    targetProfileVersion: number;
    datasetFingerprint: string;
    calibrationConfig: TrainingProfileCalibrationConfig;
    campaignConfig: TrainingCampaignConfig;
    chanceBaseline: HypergeometricBaselineConfig;
    methodVersions: {
        calibration: string;
        campaign: string;
    };
    primaryMetric: 'mean-hits-per-game';
    evaluationUnit: 'minimum-game';
    dataGovernance: {
        dataPartition: 'development-only';
        holdoutStatus: 'not-opened';
        executionStatus: 'not-started';
    };
    review: TrainingProfilePreRegistrationReview;
    frozenAt: string;
    contentHash: string;
}

export interface FreezeTrainingProfilePreRegistrationInput {
    profileId: string;
    engine: 'predictive';
    lottery: string;
    period: string;
    sourceProfileVersion: number;
    targetProfileVersion: number;
    datasetFingerprint: string;
    calibrationConfig: TrainingProfileCalibrationConfig;
    campaignConfig: TrainingCampaignConfig;
    chanceBaseline: HypergeometricBaselineConfig;
    methodVersions: {
        calibration: string;
        campaign: string;
    };
    review: TrainingProfilePreRegistrationReview;
    frozenAt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

function assertTimestamp(value: string, field: string): void {
    if (typeof value !== 'string' || !TIMESTAMP_PATTERN.test(value) || Number.isNaN(Date.parse(value)) ||
        new Date(value).toISOString() !== value) {
        throw new Error(`[TrainingProfilePreRegistration] ${field} deve ser timestamp ISO-8601 canônico em UTC.`);
    }
}

function assertHash(value: string, field: string): void {
    if (typeof value !== 'string' || !HASH_PATTERN.test(value)) {
        throw new Error(`[TrainingProfilePreRegistration] ${field} deve ser SHA-256 hexadecimal.`);
    }
}

function validateConfig(input: FreezeTrainingProfilePreRegistrationInput): void {
    const c = input.calibrationConfig;
    if (!isRecord(c) || !Number.isInteger(c.maxNumero) || Number(c.maxNumero) < 1 ||
        !Number.isInteger(c.quantidadeNumeros) || Number(c.quantidadeNumeros) < 1 ||
        typeof c.incluirZero !== 'boolean' || !Number.isInteger(c.minTreino) || Number(c.minTreino) < 1 ||
        !Number.isInteger(c.passo) || Number(c.passo) < 1) {
        throw new Error('[TrainingProfilePreRegistration] calibrationConfig incompleta ou inválida.');
    }
    const adaptive = c.adaptiveLearning as Partial<AdaptiveLearningConfig> | undefined;
    const adaptiveKeys: Array<keyof AdaptiveLearningConfig> = [
        'pesoMinimo', 'pesoMaximo', 'alteracaoMaxima', 'amostrasMinimas', 'sensibilidade', 'suavizacao'
    ];
    if (!isRecord(adaptive) || adaptiveKeys.some(key => typeof adaptive[key] !== 'number' || !Number.isFinite(adaptive[key]))) {
        throw new Error('[TrainingProfilePreRegistration] adaptiveLearning precisa declarar todos os parâmetros explicitamente.');
    }
    const campaign = input.campaignConfig;
    const minimumStabilityDrawsPerWindow = Number(campaign?.minimumStabilityDrawsPerWindow);
    if (!isRecord(campaign) || typeof campaign.trainingFraction !== 'number' ||
        !Number.isFinite(campaign.trainingFraction) || campaign.trainingFraction <= 0 || campaign.trainingFraction >= 1 ||
        !Number.isInteger(campaign.minValidationDraws) || campaign.minValidationDraws < 3 ||
        typeof campaign.minAbsoluteGain !== 'number' || !Number.isFinite(campaign.minAbsoluteGain) || campaign.minAbsoluteGain < 0 ||
        !Number.isInteger(campaign.minimumStabilityDrawsPerWindow) || minimumStabilityDrawsPerWindow < 1 ||
        campaign.minValidationDraws < minimumStabilityDrawsPerWindow * 3) {
        throw new Error('[TrainingProfilePreRegistration] campaignConfig incompleta ou inválida; três janelas devem estar cobertas.');
    }
    const baseline = input.chanceBaseline;
    if (!isRecord(baseline) || !Number.isInteger(baseline.populationSize) || baseline.populationSize < 2 ||
        !Number.isInteger(baseline.drawnNumbers) || baseline.drawnNumbers < 1 || baseline.drawnNumbers > baseline.populationSize ||
        !Number.isInteger(baseline.selectedNumbers) || baseline.selectedNumbers < 1 || baseline.selectedNumbers > baseline.populationSize) {
        throw new Error('[TrainingProfilePreRegistration] chanceBaseline ausente ou inválido.');
    }
}

function canonicalPayload(input: FreezeTrainingProfilePreRegistrationInput) {
    return {
        schemaVersion: TRAINING_PROFILE_PREREGISTRATION_SCHEMA,
        recordType: 'training-configuration-preregistration' as const,
        status: 'frozen' as const,
        profileId: input.profileId,
        engine: input.engine,
        lottery: input.lottery,
        period: input.period,
        sourceProfileVersion: input.sourceProfileVersion,
        targetProfileVersion: input.targetProfileVersion,
        datasetFingerprint: input.datasetFingerprint,
        calibrationConfig: clone(input.calibrationConfig),
        campaignConfig: clone(input.campaignConfig),
        chanceBaseline: clone(input.chanceBaseline),
        methodVersions: clone(input.methodVersions),
        primaryMetric: 'mean-hits-per-game' as const,
        evaluationUnit: 'minimum-game' as const,
        dataGovernance: {
            dataPartition: 'development-only' as const,
            holdoutStatus: 'not-opened' as const,
            executionStatus: 'not-started' as const
        },
        review: clone(input.review),
        frozenAt: input.frozenAt
    };
}

export function freezeTrainingProfilePreRegistration(
    input: FreezeTrainingProfilePreRegistrationInput
): TrainingProfilePreRegistration {
    if (!input || typeof input !== 'object') throw new Error('[TrainingProfilePreRegistration] Entrada ausente.');
    if (!/^predictive:[a-z0-9-]+:(1y|3y|5y|7y|9y|all)$/.test(input.profileId) ||
        input.engine !== 'predictive' || input.profileId !== `${input.engine}:${input.lottery}:${input.period}`) {
        throw new Error('[TrainingProfilePreRegistration] Identidade profileId/engine/lottery/period incompatível.');
    }
    if (!Number.isInteger(input.sourceProfileVersion) || input.sourceProfileVersion < 1 ||
        !Number.isInteger(input.targetProfileVersion) || input.targetProfileVersion !== input.sourceProfileVersion + 1) {
        throw new Error('[TrainingProfilePreRegistration] targetProfileVersion deve incrementar exatamente uma versão.');
    }
    assertHash(input.datasetFingerprint, 'datasetFingerprint');
    assertTimestamp(input.frozenAt, 'frozenAt');
    validateConfig(input);
    if (!isRecord(input.methodVersions) || typeof input.methodVersions.calibration !== 'string' || !input.methodVersions.calibration.trim() ||
        typeof input.methodVersions.campaign !== 'string' || !input.methodVersions.campaign.trim()) {
        throw new Error('[TrainingProfilePreRegistration] Versões metodológicas explícitas são obrigatórias.');
    }
    const review = input.review;
    if (!isRecord(review) || typeof review.reviewedBy !== 'string' || !review.reviewedBy.trim() ||
        typeof review.rationale !== 'string' || !review.rationale.trim() || !Array.isArray(review.evidenceReferences) ||
        review.evidenceReferences.length === 0 || review.evidenceReferences.some(ref => typeof ref !== 'string' || !ref.trim())) {
        throw new Error('[TrainingProfilePreRegistration] Revisão exige responsável, justificativa e referências de evidência.');
    }
    assertTimestamp(review.reviewedAt, 'review.reviewedAt');
    if (Date.parse(review.reviewedAt) > Date.parse(input.frozenAt)) {
        throw new Error('[TrainingProfilePreRegistration] A revisão humana deve ocorrer antes ou no instante do congelamento.');
    }
    const payload = canonicalPayload(input);
    const contentHash = fingerprintDataset(payload);
    const result: TrainingProfilePreRegistration = {
        ...payload,
        recordId: `training-prereg-${contentHash.slice(0, 24)}`,
        contentHash
    };
    verifyTrainingProfilePreRegistration(result);
    return result;
}

export function verifyTrainingProfilePreRegistration(value: unknown): asserts value is TrainingProfilePreRegistration {
    if (!isRecord(value) || value.schemaVersion !== TRAINING_PROFILE_PREREGISTRATION_SCHEMA ||
        value.recordType !== 'training-configuration-preregistration' || value.status !== 'frozen' ||
        typeof value.recordId !== 'string' || typeof value.contentHash !== 'string') {
        throw new Error('[TrainingProfilePreRegistration] Registro de pré-registro inválido.');
    }
    const input: FreezeTrainingProfilePreRegistrationInput = {
        profileId: String(value.profileId),
        engine: value.engine as 'predictive',
        lottery: String(value.lottery),
        period: String(value.period),
        sourceProfileVersion: Number(value.sourceProfileVersion),
        targetProfileVersion: Number(value.targetProfileVersion),
        datasetFingerprint: String(value.datasetFingerprint),
        calibrationConfig: value.calibrationConfig as TrainingProfileCalibrationConfig,
        campaignConfig: value.campaignConfig as TrainingCampaignConfig,
        chanceBaseline: value.chanceBaseline as HypergeometricBaselineConfig,
        methodVersions: value.methodVersions as { calibration: string; campaign: string },
        review: value.review as TrainingProfilePreRegistrationReview,
        frozenAt: String(value.frozenAt)
    };
    if (!/^predictive:[a-z0-9-]+:(1y|3y|5y|7y|9y|all)$/.test(input.profileId) ||
        input.engine !== 'predictive' || input.profileId !== `${input.engine}:${input.lottery}:${input.period}` ||
        !Number.isInteger(input.sourceProfileVersion) || input.sourceProfileVersion < 1 ||
        input.targetProfileVersion !== input.sourceProfileVersion + 1) {
        throw new Error('[TrainingProfilePreRegistration] Identidade ou versão do pré-registro inválida.');
    }
    assertHash(input.datasetFingerprint, 'datasetFingerprint');
    assertTimestamp(input.frozenAt, 'frozenAt');
    validateConfig(input);
    if (!isRecord(input.methodVersions) || typeof input.methodVersions.calibration !== 'string' || !input.methodVersions.calibration.trim() ||
        typeof input.methodVersions.campaign !== 'string' || !input.methodVersions.campaign.trim()) {
        throw new Error('[TrainingProfilePreRegistration] Versões metodológicas inválidas.');
    }
    if (!isRecord(input.review) || typeof input.review.reviewedBy !== 'string' || !input.review.reviewedBy.trim() ||
        typeof input.review.rationale !== 'string' || !input.review.rationale.trim() || !Array.isArray(input.review.evidenceReferences) ||
        input.review.evidenceReferences.length === 0 || input.review.evidenceReferences.some(ref => typeof ref !== 'string' || !ref.trim())) {
        throw new Error('[TrainingProfilePreRegistration] Revisão humana ou evidências inválidas.');
    }
    assertTimestamp(input.review.reviewedAt, 'review.reviewedAt');
    if (Date.parse(input.review.reviewedAt) > Date.parse(input.frozenAt)) {
        throw new Error('[TrainingProfilePreRegistration] A revisão humana deve ocorrer antes ou no instante do congelamento.');
    }
    const payload = canonicalPayload(input);
    const expectedHash = fingerprintDataset(payload);
    const expected = {
        ...payload,
        recordId: `training-prereg-${expectedHash.slice(0, 24)}`,
        contentHash: expectedHash
    };
    if (expectedHash !== value.contentHash || expected.recordId !== value.recordId ||
        fingerprintDataset(value) !== fingerprintDataset(expected)) {
        throw new Error('[TrainingProfilePreRegistration] Hash ou conteúdo do pré-registro não confere.');
    }
}
