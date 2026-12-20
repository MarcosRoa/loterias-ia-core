// ============================================
// CAMINHO: src/ai/services/TrainingCampaignPreflightGate.ts
// DATA: 16/11/2026
// MOTIVO: Consolidar o preflight CP-7 com cobertura real de adaptadores, integridade dos datasets e governança dos 18 perfis preditivos.
// RESPONSABILIDADE: Aplicar gates adicionais sobre a matriz declarativa existente sem executar campanhas ou alterar registros.
// INTEGRAÇÕES: TrainingCampaignMatrixPreflight; TrainingCapabilityMatrix; TrainingProfileRegistry; TrainingProfilePreRegistration; DatasetFingerprint.
// CONTRATOS: Exige matriz 144 completa, cobertura declarada por motor/modalidade, 18 perfis preditivos e fingerprints reais dos 18 recortes.
// DEPENDÊNCIAS FUTURAS: CP-7 CLI poderá fornecer dados do CsvLoader/TrainingDatasetFactory e registro real de adaptadores.
// RESTRIÇÕES: Não carrega CSV, não prepara jobs, não treina, não abre holdout, não aprova perfis, não publica pesos e não altera runtime.
// ============================================

import { CampaignMatrixPreflightReport, CampaignMatrixRow, PILOT_ENGINES, PILOT_LOTTERIES } from './TrainingCampaignMatrixPreflight';
import { PERIOD_KEYS, PeriodKey } from '../config/periods';
import { TrainingCapabilityMatrix, TrainingCapabilityStatus } from './TrainingCapabilityMatrix';
import { PredictiveTrainingProfile, TrainingProfileRegistry } from './TrainingProfileRegistry';
import { verifyTrainingProfilePreRegistration } from './TrainingProfilePreRegistration';

export type Cp7CampaignGateStatus =
    | 'ready-for-human-review'
    | 'blocked-base-preflight'
    | 'blocked-adapter-missing'
    | 'blocked-adapter-unsupported'
    | 'blocked-adapter-runtime-check'
    | 'blocked-dataset-integrity';

export interface Cp7CampaignGateRow {
    key: string;
    lottery: string;
    period: PeriodKey;
    engine: string;
    baseStatus: CampaignMatrixRow['status'];
    capabilityStatus: TrainingCapabilityStatus | 'not-found';
    status: Cp7CampaignGateStatus;
    reasons: string[];
    datasetHash?: string;
}

export type Cp7PredictiveProfileStatus =
    | 'ready-for-human-review'
    | 'blocked-profile-not-approved'
    | 'blocked-preregistration-missing'
    | 'blocked-dataset-mismatch'
    | 'blocked-holdout-or-execution-state'
    | 'blocked-profile-integrity';

export interface Cp7PredictiveProfileRow {
    profileId: string;
    lottery: string;
    period: PeriodKey;
    status: Cp7PredictiveProfileStatus;
    reason?: string;
    expectedDatasetFingerprint?: string;
    actualDatasetFingerprint?: string;
}

export interface Cp7PreflightReport {
    schemaVersion: '1.0.0';
    reportType: 'cp7-integrated-preflight';
    generatedAt: string;
    referenceDate: string;
    scope: { campaignCombinations: 144; predictiveProfiles: 18 };
    summary: {
        campaignReadyForHumanReview: number;
        campaignBlocked: number;
        predictiveReadyForHumanReview: number;
        predictiveBlocked: number;
        datasetIntegrityErrors: number;
        missingCapabilityDeclarations: number;
    };
    campaignRows: Cp7CampaignGateRow[];
    predictiveProfileRows: Cp7PredictiveProfileRow[];
    sourceReport: {
        reportType: CampaignMatrixPreflightReport['reportType'];
        requested: number;
        ready: number;
        blocked: number;
    };
    executionStarted: false;
    holdoutOpened: false;
    profilesApproved: false;
    weightsPublished: false;
};

const EXPECTED_CAMPAIGN_KEYS = new Set(
    PILOT_LOTTERIES.flatMap(lottery => PERIOD_KEYS.flatMap(period => PILOT_ENGINES.map(engine => `${lottery}|${period}|${engine}`)))
);
const EXPECTED_PREDICTIVE_KEYS = new Set(
    PILOT_LOTTERIES.flatMap(lottery => PERIOD_KEYS.map(period => `predictive:${lottery}:${period}`))
);
const HASH = /^[a-f0-9]{64}$/;

function validDateOnly(value: unknown): value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T12:00:00.000Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function capabilityKey(engine: string, lottery: string): string {
    return `${engine}|${lottery}`;
}

function checkPredictiveProfile(
    profile: PredictiveTrainingProfile,
    actualDatasetFingerprint: string | undefined
): Cp7PredictiveProfileRow {
    const base = { profileId: profile.profileId, lottery: profile.lottery, period: profile.period };
    try {
        if (profile.status !== 'approved' || !profile.calibrationConfig || !profile.campaignConfig || !profile.approval) {
            return { ...base, status: 'blocked-profile-not-approved', reason: `status=${profile.status}; perfil não aprovado/completo.` };
        }
        if (!profile.preRegistration) {
            return { ...base, status: 'blocked-preregistration-missing', reason: 'Pré-registro congelado ausente.' };
        }
        verifyTrainingProfilePreRegistration(profile.preRegistration);
        if (!actualDatasetFingerprint || !HASH.test(actualDatasetFingerprint) ||
            actualDatasetFingerprint !== profile.preRegistration.datasetFingerprint) {
            return {
                ...base,
                status: 'blocked-dataset-mismatch',
                reason: 'Fingerprint do dataset atual ausente ou diferente do pré-registro congelado.',
                expectedDatasetFingerprint: profile.preRegistration.datasetFingerprint,
                actualDatasetFingerprint
            };
        }
        const governance = profile.preRegistration.dataGovernance;
        if (governance.dataPartition !== 'development-only' || governance.holdoutStatus !== 'not-opened' || governance.executionStatus !== 'not-started') {
            return { ...base, status: 'blocked-holdout-or-execution-state', reason: 'Pré-registro não comprova desenvolvimento-only, holdout não aberto e execução não iniciada.' };
        }
        return {
            ...base,
            status: 'ready-for-human-review',
            expectedDatasetFingerprint: profile.preRegistration.datasetFingerprint,
            actualDatasetFingerprint
        };
    } catch (error) {
        return { ...base, status: 'blocked-profile-integrity', reason: error instanceof Error ? error.message : String(error) };
    }
}

export class TrainingCampaignPreflightGate {
    static avaliar(input: {
        baseReport: CampaignMatrixPreflightReport;
        capabilityMatrix: TrainingCapabilityMatrix;
        predictiveProfileRegistry: TrainingProfileRegistry;
        actualDatasetFingerprints: Readonly<Record<string, string>>;
        generatedAt?: string;
    }): Cp7PreflightReport {
        if (!input || !input.baseReport || !input.capabilityMatrix || !input.predictiveProfileRegistry || !input.actualDatasetFingerprints) {
            throw new Error('[TrainingCampaignPreflightGate] Todos os contratos de entrada são obrigatórios.');
        }
        const report = input.baseReport;
        if (report.executionStarted !== false || report.weightsPublished !== false) {
            throw new Error('[TrainingCampaignPreflightGate] O relatório-base indica execução/publicação; preflight recusado.');
        }
        if (!validDateOnly(report.referenceDate)) {
            throw new Error('[TrainingCampaignPreflightGate] referenceDate inválida ou não canônica.');
        }
        if (!Array.isArray(report.rows) || report.rows.length !== 144 || report.scope.requested !== 144) {
            throw new Error('[TrainingCampaignPreflightGate] A matriz-base deve conter exatamente 144 combinações.');
        }
        const rowByKey = new Map(report.rows.map(row => [row.key, row]));
        if (rowByKey.size !== 144 || [...EXPECTED_CAMPAIGN_KEYS].some(key => !rowByKey.has(key)) ||
            [...rowByKey.keys()].some(key => !EXPECTED_CAMPAIGN_KEYS.has(key))) {
            throw new Error('[TrainingCampaignPreflightGate] A família de campanha está incompleta, duplicada ou fora do escopo piloto.');
        }
        const capabilityByKey = new Map(input.capabilityMatrix.entries.map(entry => [capabilityKey(entry.engine, entry.lottery), entry]));
        if (capabilityByKey.size !== input.capabilityMatrix.entries.length) {
            throw new Error('[TrainingCampaignPreflightGate] Matriz de capacidade contém chaves duplicadas.');
        }
        const datasets = new Map(report.datasets.map(dataset => [`${dataset.lottery}|${dataset.period}`, dataset]));
        const datasetIntegrityErrors = new Set<string>();
        for (const dataset of report.datasets) {
            const key = `${dataset.lottery}|${dataset.period}`;
            const actual = input.actualDatasetFingerprints[key];
            if (!HASH.test(dataset.datasetHash) || !actual || !HASH.test(actual) || actual !== dataset.datasetHash ||
                !Number.isInteger(dataset.selectedDraws) || dataset.selectedDraws < 0 ||
                !Number.isInteger(dataset.sourceDraws) || dataset.sourceDraws < dataset.selectedDraws ||
                (dataset.firstDate !== null && !validDateOnly(dataset.firstDate)) ||
                (dataset.lastDate !== null && !validDateOnly(dataset.lastDate)) ||
                (dataset.firstDate !== null && dataset.lastDate !== null && dataset.firstDate > dataset.lastDate)) {
                datasetIntegrityErrors.add(key);
            }
        }
        for (const [key, actual] of Object.entries(input.actualDatasetFingerprints)) {
            if (!HASH.test(actual)) datasetIntegrityErrors.add(key);
        }

        const campaignRows: Cp7CampaignGateRow[] = report.rows.map(row => {
            const reasons: string[] = [];
            const capability = capabilityByKey.get(capabilityKey(row.engine, row.lottery));
            const datasetKey = `${row.lottery}|${row.period}`;
            const dataset = datasets.get(datasetKey);
            if (row.status !== 'ready') reasons.push(row.reason ?? `Preflight-base: ${row.status}.`);
            if (!capability) reasons.push('Declaração de capacidade do adaptador ausente.');
            else if (capability.status !== 'declared-supported') reasons.push(capability.reason);
            if (!dataset || datasetIntegrityErrors.has(datasetKey)) reasons.push('Dataset ausente ou fingerprint/metadados não conferem com a origem atual.');

            let status: Cp7CampaignGateStatus;
            if (!dataset || datasetIntegrityErrors.has(datasetKey)) status = 'blocked-dataset-integrity';
            else if (!capability) status = 'blocked-adapter-missing';
            else if (capability.status === 'missing-adapter') status = 'blocked-adapter-missing';
            else if (capability.status === 'unsupported-lottery') status = 'blocked-adapter-unsupported';
            else if (capability.status === 'requires-runtime-check') status = 'blocked-adapter-runtime-check';
            else if (row.status !== 'ready') status = 'blocked-base-preflight';
            else status = 'ready-for-human-review';
            return {
                key: row.key, lottery: row.lottery, period: row.period, engine: row.engine,
                baseStatus: row.status, capabilityStatus: capability?.status ?? 'not-found', status,
                reasons, datasetHash: dataset?.datasetHash
            };
        });

        const predictiveProfiles = input.predictiveProfileRegistry.list();
        const profileKeys = new Set(predictiveProfiles.map(profile => profile.profileId));
        if (predictiveProfiles.length !== 18 || profileKeys.size !== 18 ||
            [...EXPECTED_PREDICTIVE_KEYS].some(key => !profileKeys.has(key)) ||
            [...profileKeys].some(key => !EXPECTED_PREDICTIVE_KEYS.has(key))) {
            throw new Error('[TrainingCampaignPreflightGate] Registry preditivo deve conter exatamente os 18 perfis canônicos.');
        }
        const predictiveProfileRows = predictiveProfiles.map(profile => {
            const key = `${profile.lottery}|${profile.period}`;
            return checkPredictiveProfile(profile, input.actualDatasetFingerprints[key]);
        });
        const campaignReady = campaignRows.filter(row => row.status === 'ready-for-human-review').length;
        const predictiveReady = predictiveProfileRows.filter(row => row.status === 'ready-for-human-review').length;
        const missingCapabilityDeclarations = campaignRows.filter(row => row.capabilityStatus === 'not-found').length;
        return {
            schemaVersion: '1.0.0',
            reportType: 'cp7-integrated-preflight',
            generatedAt: input.generatedAt ?? new Date().toISOString(),
            referenceDate: report.referenceDate,
            scope: { campaignCombinations: 144, predictiveProfiles: 18 },
            summary: {
                campaignReadyForHumanReview: campaignReady,
                campaignBlocked: campaignRows.length - campaignReady,
                predictiveReadyForHumanReview: predictiveReady,
                predictiveBlocked: predictiveProfileRows.length - predictiveReady,
                datasetIntegrityErrors: datasetIntegrityErrors.size,
                missingCapabilityDeclarations
            },
            campaignRows,
            predictiveProfileRows,
            sourceReport: { reportType: report.reportType, requested: report.scope.requested, ready: report.summary.ready, blocked: report.summary.blocked },
            executionStarted: false,
            holdoutOpened: false,
            profilesApproved: false,
            weightsPublished: false
        };
    }
}
