// ============================================
// CAMINHO: src/ai/services/TrainingCampaignSegmentSufficiency.ts
// DATA: 13/11/2026
// MOTIVO: Avaliar separadamente a suficiência de treino, validação, calibração e holdout nas 144 combinações do piloto.
// PACOTE: 020-C2 — Suficiência dos segmentos.
// ============================================
// IMPLEMENTA:
// - Recalcula segmentos somente com frações explicitamente presentes no perfil ou cenário diagnóstico informado.
// - Compara treino com o default auditado do adaptador e com minTreino configurado, sem permitir redução silenciosa do default.
// - Verifica validação total e cobertura de três janelas de estabilidade.
// - Verifica calibração/holdout, observações e eventos esperados usando regras matemáticas do catálogo 020-C1.
// - Separa suficiência estrutural de aprovação e autorização operacional.
// - Não altera perfis, não executa treinamento e não publica pesos.
// ============================================

import {
    CampaignDatasetSnapshot,
    CampaignMatrixPreflightReport,
    EngineCampaignProfile,
    PILOT_ENGINES,
    PILOT_LOTTERIES
} from './TrainingCampaignMatrixPreflight';
import { PERIOD_KEYS, PeriodKey } from '../config/periods';
import { EngineCampaignParameterCatalog } from './EngineCampaignParameterCatalog';

export type SegmentCheckStatus = 'pass' | 'fail' | 'not-assessable';
export type CampaignSegmentAssessmentStatus =
    | 'sufficient-draft-not-approved'
    | 'sufficient-approved-structurally'
    | 'insufficient-data'
    | 'not-assessable'
    | 'dataset-missing'
    | 'profile-missing'
    | 'retired';

export interface SegmentCheck {
    status: SegmentCheckStatus;
    observed: number | null;
    required: number | null;
    detail: string;
}

export interface CampaignSegmentSufficiencyRow {
    key: string;
    lottery: string;
    period: PeriodKey;
    engine: string;
    profileId: string | null;
    profileStatus: 'draft' | 'approved' | 'retired' | 'missing';
    datasetDraws: number | null;
    trainingFraction: number | null;
    trainingFractionSource: 'profile' | 'explicit-scenario' | 'not-provided';
    calibrationFraction: number | null;
    split: {
        trainingDraws: number | null;
        validationDraws: number | null;
        calibrationReserveDraws: number | null;
        calibrationDraws: number | null;
        holdoutDraws: number | null;
        calibrationObservations: number | null;
        expectedPositiveEvents: number | null;
        expectedNegativeEvents: number | null;
    };
    checks: {
        training: SegmentCheck;
        validation: SegmentCheck;
        stabilityWindows: SegmentCheck;
        calibrationDraws: SegmentCheck;
        holdoutDraws: SegmentCheck;
        calibrationObservations: SegmentCheck;
        positiveEvents: SegmentCheck;
        negativeEvents: SegmentCheck;
    };
    status: CampaignSegmentAssessmentStatus;
    blockers: string[];
    notes: string[];
};

export interface CampaignSegmentSufficiencyReport {
    schemaVersion: '1.0.0';
    reportType: 'engine-campaign-segment-sufficiency';
    referenceDate: string;
    generatedAt: string;
    trainingFractionScenario: number | null;
    scope: { lotteries: readonly string[]; engines: readonly string[]; periods: readonly PeriodKey[]; requested: number };
    summary: {
        total: number;
        sufficientApprovedStructural: number;
        sufficientDraftNotApproved: number;
        insufficientData: number;
        notAssessable: number;
        missingDataset: number;
        missingProfile: number;
        retiredProfiles: number;
        trainingBelowDefault: number;
        validationBelowMinimum: number;
        stabilityWindowsBelowMinimum: number;
        calibrationBelowMinimum: number;
        holdoutBelowMinimum: number;
        calibrationObservationsBelowMinimum: number;
        positiveEventsBelowMinimum: number;
        negativeEventsBelowMinimum: number;
    };
    rows: CampaignSegmentSufficiencyRow[];
    executionStarted: false;
    weightsPublished: false;
};

function record(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }
function positiveInt(value: unknown): value is number { return Number.isInteger(value) && Number(value) > 0; }
function check(observed: number | null, required: number | null, detail: string): SegmentCheck {
    if (observed === null || required === null) return { status: 'not-assessable', observed, required, detail };
    return { status: observed >= required ? 'pass' : 'fail', observed, required, detail };
}
function fraction(value: unknown): number | null {
    return finite(value) && value > 0 && value < 1 ? value : null;
}
function keyOf(lottery: string, period: string, engine: string): string { return `${lottery}|${period}|${engine}`; }

export class TrainingCampaignSegmentSufficiency {
    static avaliar(input: {
        preflight: CampaignMatrixPreflightReport;
        profiles: readonly EngineCampaignProfile[];
        generatedAt?: string;
        trainingFractionScenario?: number;
    }): CampaignSegmentSufficiencyReport {
        if (!input?.preflight || input.preflight.reportType !== 'engine-campaign-matrix-preflight' || !Array.isArray(input.preflight.datasets)) {
            throw new Error('[TrainingCampaignSegmentSufficiency] Relatório 020-A inválido.');
        }
        if (!Array.isArray(input.profiles)) throw new Error('[TrainingCampaignSegmentSufficiency] profiles deve ser uma lista.');
        const scenario = input.trainingFractionScenario;
        if (scenario !== undefined && (!finite(scenario) || scenario <= 0 || scenario >= 1)) {
            throw new Error('[TrainingCampaignSegmentSufficiency] trainingFractionScenario deve estar entre 0 e 1.');
        }

        const datasets = new Map<string, CampaignDatasetSnapshot>();
        for (const dataset of input.preflight.datasets) {
            const key = `${dataset.lottery}|${dataset.period}`;
            if (datasets.has(key)) throw new Error(`[TrainingCampaignSegmentSufficiency] Dataset duplicado: ${key}.`);
            datasets.set(key, dataset);
        }
        const profiles = new Map<string, EngineCampaignProfile>();
        for (const profile of input.profiles) {
            if (!profile || typeof profile.lottery !== 'string' || typeof profile.period !== 'string' || typeof profile.engine !== 'string' ||
                !['draft', 'approved', 'retired'].includes(profile.status)) {
                throw new Error('[TrainingCampaignSegmentSufficiency] Perfil com identidade ou status inválido.');
            }
            const key = keyOf(profile.lottery.trim().toLowerCase(), profile.period, profile.engine.trim().toLowerCase());
            if (profiles.has(key)) throw new Error(`[TrainingCampaignSegmentSufficiency] Perfil duplicado: ${key}.`);
            profiles.set(key, profile);
        }

        const rows: CampaignSegmentSufficiencyRow[] = [];
        for (const lottery of PILOT_LOTTERIES) for (const period of PERIOD_KEYS) for (const engine of PILOT_ENGINES) {
            const key = keyOf(lottery, period, engine);
            const dataset = datasets.get(`${lottery}|${period}`) ?? null;
            const profile = profiles.get(key) ?? null;
            const calibration = profile && record(profile.calibrationConfig) ? profile.calibrationConfig : null;
            const campaign = profile && record(profile.campaignConfig) ? profile.campaignConfig : null;
            const probability = profile && record(profile.probabilityCalibrationConfig) ? profile.probabilityCalibrationConfig : null;
            const baseline = profile && record(profile.chanceBaseline) ? profile.chanceBaseline : null;
            const trainingFraction = fraction(campaign?.trainingFraction) ?? scenario ?? null;
            const trainingFractionSource: CampaignSegmentSufficiencyRow['trainingFractionSource'] =
                fraction(campaign?.trainingFraction) !== null ? 'profile' : scenario !== undefined ? 'explicit-scenario' : 'not-provided';
            const rawCalibrationFraction = probability?.calibrationFraction;
            const calibrationFraction = finite(rawCalibrationFraction) && rawCalibrationFraction >= 0.1 && rawCalibrationFraction <= 0.9
                ? rawCalibrationFraction : null;
            const total = dataset?.selectedDraws ?? null;

            const trainingDraws = total !== null && trainingFraction !== null ? Math.floor(total * trainingFraction) : null;
            const validationDraws = total !== null && trainingDraws !== null && positiveInt(campaign?.campaignEvaluationDraws)
                ? Number(campaign!.campaignEvaluationDraws) : null;
            const calibrationReserveDraws = total !== null && trainingDraws !== null && validationDraws !== null
                ? total - trainingDraws - validationDraws : null;
            const calibrationDraws = calibrationReserveDraws !== null && calibrationFraction !== null
                ? Math.floor(calibrationReserveDraws * calibrationFraction) : null;
            const holdoutDraws = calibrationReserveDraws !== null && calibrationDraws !== null
                ? calibrationReserveDraws - calibrationDraws : null;
            const lotteryRules = EngineCampaignParameterCatalog.getLotteryRules(lottery as typeof import('./EngineCampaignParameterCatalog').CAMPAIGN_PILOT_LOTTERIES[number]);
            const baselineCompatible = positiveInt(baseline?.populationSize) && positiveInt(baseline?.drawnNumbers) &&
                positiveInt(baseline?.selectedNumbers) && Number(baseline!.populationSize) === lotteryRules.populationSize &&
                Number(baseline!.drawnNumbers) === lotteryRules.drawnNumbers && Number(baseline!.selectedNumbers) === lotteryRules.selectedNumbers;
            const population = baselineCompatible ? lotteryRules.populationSize : null;
            const drawn = baselineCompatible ? lotteryRules.drawnNumbers : null;
            const calibrationObservations = calibrationDraws !== null && population !== null ? calibrationDraws * population : null;
            const expectedPositiveEvents = calibrationDraws !== null && drawn !== null ? calibrationDraws * drawn : null;
            const expectedNegativeEvents = calibrationDraws !== null && population !== null && drawn !== null ? calibrationDraws * (population - drawn) : null;

            const contract = EngineCampaignParameterCatalog.getEngineContract(engine as typeof PILOT_ENGINES[number]);
            const configuredMin = positiveInt(calibration?.minTreino) ? Number(calibration!.minTreino) : null;
            const trainingRequired = Math.max(contract.adapterDefaultMinTrainingDraws, configuredMin ?? 0);
            const minValidation = positiveInt(campaign?.minValidationDraws) ? Number(campaign!.minValidationDraws) : null;
            const stabilityPerWindow = positiveInt(campaign?.minimumStabilityDrawsPerWindow) ? Number(campaign!.minimumStabilityDrawsPerWindow) : null;
            const validationRequired = minValidation !== null && stabilityPerWindow !== null
                ? Math.max(minValidation, stabilityPerWindow * 3)
                : minValidation;
            const minCalibrationDraws = positiveInt(probability?.minCalibrationDraws) ? Number(probability!.minCalibrationDraws) : null;
            const minHoldoutDraws = positiveInt(probability?.minHoldoutDraws) ? Number(probability!.minHoldoutDraws) : null;
            const minObservations = positiveInt(probability?.minObservations) ? Number(probability!.minObservations) : null;
            const minPositive = positiveInt(probability?.minPositiveEvents) ? Number(probability!.minPositiveEvents) : null;
            const minNegative = positiveInt(probability?.minNegativeEvents) ? Number(probability!.minNegativeEvents) : null;

            const checks = {
                training: check(trainingDraws, trainingRequired, `Treino comparado ao maior valor entre default auditado (${contract.adapterDefaultMinTrainingDraws}) e minTreino explícito (${configuredMin ?? 'não informado'}).`),
                validation: check(validationDraws, validationRequired, 'Validação comparada ao mínimo configurado; sem fração explícita, não é estimada.'),
                stabilityWindows: check(validationDraws, stabilityPerWindow === null ? null : stabilityPerWindow * 3, 'Cobertura agregada mínima de três janelas; não prova estabilidade temporal entre janelas.'),
                calibrationDraws: check(calibrationDraws, minCalibrationDraws, 'Concursos de calibração comparados ao mínimo explícito do perfil.'),
                holdoutDraws: check(holdoutDraws, minHoldoutDraws, 'Concursos de holdout comparados ao mínimo explícito do perfil.'),
                calibrationObservations: check(calibrationObservations, minObservations, 'Observações estimadas = concursos de calibração × população do jogo.'),
                positiveEvents: check(expectedPositiveEvents, minPositive, 'Eventos positivos esperados = concursos de calibração × números sorteados.'),
                negativeEvents: check(expectedNegativeEvents, minNegative, 'Eventos negativos esperados = concursos de calibração × (população − números sorteados).')
            };
            const blockers: string[] = [];
            for (const [name, result] of Object.entries(checks)) if (result.status === 'fail') blockers.push(`${name}: ${result.detail} Observado=${result.observed}; requerido=${result.required}.`);
            const unassessable = Object.entries(checks).filter(([, result]) => result.status === 'not-assessable').map(([name]) => name);
            const notes: string[] = [];
            if (trainingFractionSource === 'explicit-scenario') notes.push('Fração de treino fornecida apenas como cenário diagnóstico; não é política aprovada nem gravada no perfil.');
            if (profile && profile.status !== 'approved') notes.push(`Perfil ${profile.status}; suficiência estrutural não representa aprovação.`);
            if (profile?.status === 'approved') notes.push('O status aprovado é apenas registrado; esta avaliação não substitui o preflight 020-A nem a auditoria de campos 020-B.');
            if (configuredMin !== null && configuredMin < contract.adapterDefaultMinTrainingDraws) notes.push(`minTreino configurado (${configuredMin}) está abaixo do default auditado (${contract.adapterDefaultMinTrainingDraws}); o default foi preservado como piso desta avaliação.`);
            if (!baselineCompatible) notes.push('Baseline ausente ou incompatível com as regras matemáticas da loteria no catálogo 020-C1; observações/eventos não foram estimados.');
            if (unassessable.length) notes.push(`Segmentos não avaliáveis por falta de configuração/dados explícitos: ${unassessable.join(', ')}.`);
            if (validationDraws !== null && stabilityPerWindow !== null) notes.push('A avaliação da campanha é um segmento próprio; calibração e holdout usam somente a reserva posterior. A checagem de três janelas é apenas uma soma mínima; a distribuição cronológica exige avaliação walk-forward.');

            let status: CampaignSegmentAssessmentStatus;
            if (!dataset) status = 'dataset-missing';
            else if (!profile) status = 'profile-missing';
            else if (profile.status === 'retired') status = 'retired';
            else if (blockers.length) status = 'insufficient-data';
            else if (unassessable.length) status = 'not-assessable';
            else if (profile.status === 'draft') status = 'sufficient-draft-not-approved';
            else status = 'sufficient-approved-structurally';

            rows.push({ key, lottery, period, engine, profileId: profile?.profileId ?? null,
                profileStatus: profile?.status ?? 'missing', datasetDraws: total, trainingFraction,
                trainingFractionSource, calibrationFraction, split: { trainingDraws, validationDraws, calibrationReserveDraws, calibrationDraws,
                    holdoutDraws, calibrationObservations, expectedPositiveEvents, expectedNegativeEvents }, checks,
                status, blockers, notes });
        }
        const count = (predicate: (row: CampaignSegmentSufficiencyRow) => boolean) => rows.filter(predicate).length;
        return {
            schemaVersion: '1.0.0', reportType: 'engine-campaign-segment-sufficiency',
            referenceDate: input.preflight.referenceDate, generatedAt: input.generatedAt ?? new Date().toISOString(),
            trainingFractionScenario: scenario ?? null,
            scope: { lotteries: PILOT_LOTTERIES, engines: PILOT_ENGINES, periods: PERIOD_KEYS, requested: rows.length },
            summary: {
                total: rows.length,
                sufficientApprovedStructural: count(r => r.status === 'sufficient-approved-structurally'),
                sufficientDraftNotApproved: count(r => r.status === 'sufficient-draft-not-approved'),
                insufficientData: count(r => r.status === 'insufficient-data'),
                notAssessable: count(r => r.status === 'not-assessable'),
                missingDataset: count(r => r.status === 'dataset-missing'),
                missingProfile: count(r => r.status === 'profile-missing'),
                retiredProfiles: count(r => r.status === 'retired'),
                trainingBelowDefault: count(r => r.checks.training.status === 'fail'),
                validationBelowMinimum: count(r => r.checks.validation.status === 'fail'),
                stabilityWindowsBelowMinimum: count(r => r.checks.stabilityWindows.status === 'fail'),
                calibrationBelowMinimum: count(r => r.checks.calibrationDraws.status === 'fail'),
                holdoutBelowMinimum: count(r => r.checks.holdoutDraws.status === 'fail'),
                calibrationObservationsBelowMinimum: count(r => r.checks.calibrationObservations.status === 'fail'),
                positiveEventsBelowMinimum: count(r => r.checks.positiveEvents.status === 'fail'),
                negativeEventsBelowMinimum: count(r => r.checks.negativeEvents.status === 'fail')
            },
            rows, executionStarted: false, weightsPublished: false
        };
    }
}
