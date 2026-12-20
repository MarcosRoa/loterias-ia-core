// ============================================
// CAMINHO: src/ai/services/TrainingCampaignMatrixPreflight.ts
// DATA: 12/11/2026
// MOTIVO: Preparar a campanha-piloto 3 loterias × 8 motores × 6 períodos sem executar treinamento com perfis incompletos.
// PACOTE: 020-A — Preflight da campanha piloto.
// ============================================
// IMPLEMENTA:
// - Matriz explícita de 144 combinações do piloto.
// - Verificação de dataset, perfil aprovado, configuração, baseline e aprovação documentada.
// - Cálculo de treino, avaliação da campanha, reserva de calibração e holdout final sem executar modelos.
// - Verificação de suficiência de observações/eventos para calibração probabilística.
// - Geração de template draft, sem parâmetros inventados ou defaults silenciosos.
// - Nenhuma escrita em pesos, bundles, runtime ou Railway.
// ============================================

import { PERIOD_KEYS, PeriodKey, normalizePeriod } from '../config/periods';

export const PILOT_LOTTERIES = ['megasena', 'quina', 'lotofacil'] as const;
export const PILOT_ENGINES = [
    'conservative', 'balanced', 'aggressive', 'statistical',
    'specialist', 'hybrid', 'probability', 'smartrandom'
] as const;

const ADAPTIVE_ENGINES = new Set(['statistical', 'specialist', 'hybrid', 'probability', 'smartrandom']);
const REQUIRED_ADAPTIVE_KEYS = [
    'pesoMinimo', 'pesoMaximo', 'alteracaoMaxima', 'amostrasMinimas',
    'concursosMinimos', 'sensibilidade', 'suavizacao'
] as const;

export interface CampaignDatasetSnapshot {
    lottery: string;
    period: PeriodKey;
    sourceDraws: number;
    selectedDraws: number;
    firstDate: string | null;
    lastDate: string | null;
    datasetHash: string;
}

export interface EngineCampaignProfile {
    profileId: string;
    lottery: string;
    period: PeriodKey;
    engine: string;
    status: 'draft' | 'approved' | 'retired';
    evaluationSeed: number | null;
    calibrationConfig: Record<string, unknown> | null;
    campaignConfig: Record<string, unknown> | null;
    chanceBaseline: Record<string, unknown> | null;
    probabilityCalibrationConfig: Record<string, unknown> | null;
    approval: Record<string, unknown> | null;
}

export type CampaignPreflightStatus =
    | 'ready'
    | 'blocked-dataset-missing'
    | 'blocked-profile-missing'
    | 'blocked-profile-not-approved'
    | 'blocked-profile-incomplete'
    | 'blocked-insufficient-data'
    | 'blocked-adapter-missing';

export interface CampaignMatrixRow {
    key: string;
    lottery: string;
    period: PeriodKey;
    engine: string;
    status: CampaignPreflightStatus;
    reason?: string;
    dataset?: CampaignDatasetSnapshot;
    profileId?: string;
    split?: {
        trainingDraws: number;
        validationDraws: number;
        calibrationReserveDraws: number;
        calibrationDraws: number;
        holdoutDraws: number;
        calibrationObservations: number;
        expectedPositiveEvents: number;
        expectedNegativeEvents: number;
    };
}

export interface CampaignMatrixPreflightReport {
    schemaVersion: '1.0.0';
    reportType: 'engine-campaign-matrix-preflight';
    referenceDate: string;
    generatedAt: string;
    scope: {
        lotteries: readonly string[];
        engines: readonly string[];
        periods: readonly PeriodKey[];
        requested: number;
    };
    summary: {
        ready: number;
        blocked: number;
        missingDataset: number;
        missingProfile: number;
        profileNotApproved: number;
        profileIncomplete: number;
        insufficientData: number;
        missingAdapter: number;
    };
    datasets: CampaignDatasetSnapshot[];
    datasetErrors: Array<{ lottery: string; period: PeriodKey; error: string }>;
    rows: CampaignMatrixRow[];
    executionStarted: false;
    weightsPublished: false;
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function profileKey(lottery: string, period: string, engine: string): string {
    return `${lottery}|${period}|${engine}`;
}

function profileIssues(profile: EngineCampaignProfile, lottery: string, period: PeriodKey, engine: string): string[] {
    const issues: string[] = [];
    if (profile.profileId !== `${engine}:${lottery}:${period}`) issues.push('profileId não corresponde à chave canônica engine:lottery:period');
    if (profile.lottery !== lottery || profile.period !== period || profile.engine !== engine) issues.push('identidade do perfil diverge da combinação solicitada');
    if (!Number.isInteger(profile.evaluationSeed)) issues.push('evaluationSeed inteiro explícito ausente');

    const calibration = profile.calibrationConfig;
    if (!isRecord(calibration)) {
        issues.push('calibrationConfig ausente');
    } else {
        for (const key of ['maxNumero', 'quantidadeNumeros', 'minTreino', 'passo']) {
            if (!Number.isInteger(calibration[key]) || Number(calibration[key]) < 1) issues.push(`calibrationConfig.${key} ausente ou inválido`);
        }
        if (typeof calibration.incluirZero !== 'boolean') issues.push('calibrationConfig.incluirZero ausente ou inválido');
        if (ADAPTIVE_ENGINES.has(engine)) {
            const adaptive = calibration.adaptiveLearning;
            if (!isRecord(adaptive) || REQUIRED_ADAPTIVE_KEYS.some(key => !isFiniteNumber(adaptive[key]))) {
                issues.push('adaptiveLearning precisa declarar explicitamente os sete parâmetros');
            }
        }
    }

    const campaign = profile.campaignConfig;
    if (!isRecord(campaign)) {
        issues.push('campaignConfig ausente');
    } else {
        if (!isFiniteNumber(campaign.trainingFraction) || campaign.trainingFraction <= 0 || campaign.trainingFraction >= 1) issues.push('campaignConfig.trainingFraction inválida');
        if (!Number.isInteger(campaign.minValidationDraws) || Number(campaign.minValidationDraws) < 3) issues.push('campaignConfig.minValidationDraws inválido');
        if (!Number.isInteger(campaign.campaignEvaluationDraws) || Number(campaign.campaignEvaluationDraws) < Number(campaign.minValidationDraws)) issues.push('campaignConfig.campaignEvaluationDraws ausente ou abaixo do mínimo de avaliação');
        if (!isFiniteNumber(campaign.minAbsoluteGain) || Number(campaign.minAbsoluteGain) < 0) issues.push('campaignConfig.minAbsoluteGain inválido');
        if (!Number.isInteger(campaign.minimumStabilityDrawsPerWindow) || Number(campaign.minimumStabilityDrawsPerWindow) < 1) issues.push('campaignConfig.minimumStabilityDrawsPerWindow inválido');
        if (isFiniteNumber(campaign.minValidationDraws) && isFiniteNumber(campaign.minimumStabilityDrawsPerWindow) &&
            Number(campaign.minValidationDraws) < Number(campaign.minimumStabilityDrawsPerWindow) * 3) {
            issues.push('validação não cobre as três janelas de estabilidade');
        }
    }

    const baseline = profile.chanceBaseline;
    if (!isRecord(baseline) ||
        !Number.isInteger(baseline.populationSize) || Number(baseline.populationSize) < 1 ||
        !Number.isInteger(baseline.drawnNumbers) || Number(baseline.drawnNumbers) < 1 ||
        !Number.isInteger(baseline.selectedNumbers) || Number(baseline.selectedNumbers) < 1 ||
        Number(baseline.drawnNumbers) > Number(baseline.populationSize) ||
        Number(baseline.selectedNumbers) > Number(baseline.populationSize)) {
        issues.push('chanceBaseline ausente ou incompatível');
    }

    const probability = profile.probabilityCalibrationConfig;
    if (!isRecord(probability)) {
        issues.push('probabilityCalibrationConfig ausente');
    } else {
        if (!isFiniteNumber(probability.calibrationFraction) || probability.calibrationFraction < 0.1 || probability.calibrationFraction > 0.9) issues.push('probabilityCalibrationConfig.calibrationFraction inválida');
        for (const key of ['minObservations', 'minPositiveEvents', 'minNegativeEvents', 'reliabilityBinCount', 'minCalibrationDraws', 'minHoldoutDraws']) {
            if (!Number.isInteger(probability[key]) || Number(probability[key]) < 1) issues.push(`probabilityCalibrationConfig.${key} ausente ou inválido`);
        }
    }

    const approval = profile.approval;
    const requiredApproval = ['reviewedBy', 'reviewedAt', 'rationale', 'calibrationMethodVersion', 'campaignMethodVersion'];
    if (!isRecord(approval) || requiredApproval.some(key => typeof approval[key] !== 'string' || !String(approval[key]).trim()) ||
        !Array.isArray(approval.evidenceReferences) || approval.evidenceReferences.length === 0) {
        issues.push('aprovação documentada e referências de evidência ausentes');
    }
    return issues;
}

export class TrainingCampaignMatrixPreflight {
    static avaliar(input: {
        referenceDate: string;
        generatedAt?: string;
        datasets: readonly CampaignDatasetSnapshot[];
        datasetErrors?: readonly { lottery: string; period: PeriodKey; error: string }[];
        profiles: readonly EngineCampaignProfile[];
        availableAdapters?: readonly string[];
    }): CampaignMatrixPreflightReport {
        if (!input || !/^\d{4}-\d{2}-\d{2}$/.test(input.referenceDate) ||
            !Number.isFinite(Date.parse(`${input.referenceDate}T12:00:00.000Z`))) {
            throw new Error('[TrainingCampaignMatrixPreflight] referenceDate deve ser YYYY-MM-DD válido.');
        }
        if (!Array.isArray(input.datasets) || !Array.isArray(input.profiles)) {
            throw new Error('[TrainingCampaignMatrixPreflight] datasets e profiles devem ser listas.');
        }

        const datasets = new Map<string, CampaignDatasetSnapshot>();
        for (const dataset of input.datasets) {
            const lottery = dataset.lottery.trim().toLowerCase();
            const period = normalizePeriod(dataset.period);
            const key = `${lottery}|${period}`;
            if (datasets.has(key)) throw new Error(`[TrainingCampaignMatrixPreflight] Dataset duplicado: ${key}.`);
            if (!Number.isInteger(dataset.selectedDraws) || dataset.selectedDraws < 0 ||
                !Number.isInteger(dataset.sourceDraws) || dataset.sourceDraws < dataset.selectedDraws ||
                typeof dataset.datasetHash !== 'string' || !/^[a-f0-9]{64}$/i.test(dataset.datasetHash)) {
                throw new Error(`[TrainingCampaignMatrixPreflight] Snapshot inválido: ${key}.`);
            }
            datasets.set(key, { ...dataset, lottery, period });
        }

        const datasetErrors = new Map((input.datasetErrors ?? []).map(item => [`${item.lottery}|${item.period}`, item.error]));
        const profiles = new Map<string, EngineCampaignProfile>();
        for (const profile of input.profiles) {
            if (!profile || typeof profile !== 'object') throw new Error('[TrainingCampaignMatrixPreflight] Perfil inválido.');
            const lottery = profile.lottery.trim().toLowerCase();
            const period = normalizePeriod(profile.period);
            const engine = profile.engine.trim().toLowerCase();
            const key = profileKey(lottery, period, engine);
            if (profiles.has(key)) throw new Error(`[TrainingCampaignMatrixPreflight] Perfil duplicado: ${key}.`);
            profiles.set(key, profile);
        }

        const adapters = new Set((input.availableAdapters ?? PILOT_ENGINES).map(item => item.trim().toLowerCase()));
        const rows: CampaignMatrixRow[] = [];

        for (const lottery of PILOT_LOTTERIES) {
            for (const period of PERIOD_KEYS) {
                const dataset = datasets.get(`${lottery}|${period}`);
                for (const engine of PILOT_ENGINES) {
                    const key = profileKey(lottery, period, engine);
                    if (!adapters.has(engine)) {
                        rows.push({ key, lottery, period, engine, status: 'blocked-adapter-missing', reason: `Adaptador offline "${engine}" não foi declarado.`, dataset });
                        continue;
                    }
                    if (!dataset) {
                        rows.push({ key, lottery, period, engine, status: 'blocked-dataset-missing', reason: datasetErrors.get(`${lottery}|${period}`) ?? 'Dataset da modalidade/período não foi carregado.' });
                        continue;
                    }
                    const profile = profiles.get(key);
                    if (!profile) {
                        rows.push({ key, lottery, period, engine, status: 'blocked-profile-missing', reason: 'Perfil específico para motor, modalidade e período não existe.', dataset });
                        continue;
                    }
                    if (profile.status !== 'approved') {
                        rows.push({ key, lottery, period, engine, status: 'blocked-profile-not-approved', reason: `Perfil está em status "${profile.status}", não approved.`, dataset, profileId: profile.profileId });
                        continue;
                    }
                    const issues = profileIssues(profile, lottery, period, engine);
                    if (issues.length > 0) {
                        rows.push({ key, lottery, period, engine, status: 'blocked-profile-incomplete', reason: issues.join('; '), dataset, profileId: profile.profileId });
                        continue;
                    }

                    const calibration = profile.calibrationConfig!;
                    const campaign = profile.campaignConfig!;
                    const probability = profile.probabilityCalibrationConfig!;
                    const baseline = profile.chanceBaseline!;
                    const trainingDraws = Math.floor(dataset.selectedDraws * Number(campaign.trainingFraction));
                    const remainingAfterTraining = dataset.selectedDraws - trainingDraws;
                    const validationDraws = Number(campaign.campaignEvaluationDraws);
                    const calibrationReserveDraws = remainingAfterTraining - validationDraws;
                    const calibrationDraws = Math.floor(calibrationReserveDraws * Number(probability.calibrationFraction));
                    const holdoutDraws = calibrationReserveDraws - calibrationDraws;
                    const calibrationObservations = calibrationDraws * Number(baseline.populationSize);
                    const expectedPositiveEvents = calibrationDraws * Number(baseline.drawnNumbers);
                    const expectedNegativeEvents = calibrationDraws * (Number(baseline.populationSize) - Number(baseline.drawnNumbers));
                    const split = { trainingDraws, validationDraws, calibrationReserveDraws, calibrationDraws, holdoutDraws, calibrationObservations, expectedPositiveEvents, expectedNegativeEvents };
                    const reasons: string[] = [];
                    if (trainingDraws < Number(calibration.minTreino)) reasons.push(`treino ${trainingDraws} abaixo do mínimo ${calibration.minTreino}`);
                    if (validationDraws < Number(campaign.minValidationDraws)) reasons.push(`avaliação da campanha ${validationDraws} abaixo do mínimo ${campaign.minValidationDraws}`);
                    if (calibrationReserveDraws < 0) reasons.push(`reserva de calibração/holdout negativa (${calibrationReserveDraws}); reduza avaliação somente após revisão do perfil`);
                    if (calibrationDraws < Number(probability.minCalibrationDraws)) reasons.push(`calibração ${calibrationDraws} abaixo do mínimo ${probability.minCalibrationDraws}`);
                    if (holdoutDraws < Number(probability.minHoldoutDraws)) reasons.push(`holdout ${holdoutDraws} abaixo do mínimo ${probability.minHoldoutDraws}`);
                    if (calibrationObservations < Number(probability.minObservations)) reasons.push(`observações de calibração ${calibrationObservations} abaixo do mínimo ${probability.minObservations}`);
                    if (expectedPositiveEvents < Number(probability.minPositiveEvents)) reasons.push(`eventos positivos estimados ${expectedPositiveEvents} abaixo do mínimo ${probability.minPositiveEvents}`);
                    if (expectedNegativeEvents < Number(probability.minNegativeEvents)) reasons.push(`eventos negativos estimados ${expectedNegativeEvents} abaixo do mínimo ${probability.minNegativeEvents}`);

                    rows.push({
                        key, lottery, period, engine,
                        status: reasons.length ? 'blocked-insufficient-data' : 'ready',
                        reason: reasons.length ? reasons.join('; ') : undefined,
                        dataset,
                        profileId: profile.profileId,
                        split
                    });
                }
            }
        }

        const count = (status: CampaignPreflightStatus) => rows.filter(row => row.status === status).length;
        return {
            schemaVersion: '1.0.0',
            reportType: 'engine-campaign-matrix-preflight',
            referenceDate: input.referenceDate,
            generatedAt: input.generatedAt ?? new Date().toISOString(),
            scope: { lotteries: PILOT_LOTTERIES, engines: PILOT_ENGINES, periods: PERIOD_KEYS, requested: rows.length },
            summary: {
                ready: count('ready'),
                blocked: rows.length - count('ready'),
                missingDataset: count('blocked-dataset-missing'),
                missingProfile: count('blocked-profile-missing'),
                profileNotApproved: count('blocked-profile-not-approved'),
                profileIncomplete: count('blocked-profile-incomplete'),
                insufficientData: count('blocked-insufficient-data'),
                missingAdapter: count('blocked-adapter-missing')
            },
            datasets: [...datasets.values()],
            datasetErrors: [...(input.datasetErrors ?? [])].map(item => ({ ...item })),
            rows,
            executionStarted: false,
            weightsPublished: false
        };
    }

    static criarTemplateDraft(): EngineCampaignProfile[] {
        const profiles: EngineCampaignProfile[] = [];
        for (const lottery of PILOT_LOTTERIES) {
            for (const period of PERIOD_KEYS) {
                for (const engine of PILOT_ENGINES) {
                    profiles.push({
                        profileId: `${engine}:${lottery}:${period}`,
                        lottery,
                        period,
                        engine,
                        status: 'draft',
                        evaluationSeed: null,
                        calibrationConfig: null,
                        campaignConfig: null,
                        chanceBaseline: null,
                        probabilityCalibrationConfig: null,
                        approval: null
                    });
                }
            }
        }
        return profiles;
    }
}
