// ============================================
// CAMINHO: src/ai/services/TrainingCampaignProfileAudit.ts
// DATA: 12/11/2026
// MOTIVO: Expor lacunas de configuração e suficiência mínima das 144 combinações mesmo quando os perfis ainda estão em draft.
// PACOTE: 020-B — Auditoria de perfis da campanha.
// ============================================
// IMPLEMENTA: auditoria independente do status de aprovação; mínimos conhecidos dos adaptadores; cálculo de treino somente com fração explícita; nenhuma alteração, aprovação, execução ou publicação.
// ============================================
import { CampaignDatasetSnapshot, EngineCampaignProfile, PILOT_ENGINES, PILOT_LOTTERIES, CampaignMatrixPreflightReport } from './TrainingCampaignMatrixPreflight';
import { PERIOD_KEYS, PeriodKey } from '../config/periods';

const ADAPTIVE = new Set(['statistical', 'specialist', 'hybrid', 'probability', 'smartrandom']);
const ADAPTIVE_KEYS = ['pesoMinimo', 'pesoMaximo', 'alteracaoMaxima', 'amostrasMinimas', 'concursosMinimos', 'sensibilidade', 'suavizacao'];
export const ENGINE_DEFAULT_MIN_TRAINING_DRAWS: Readonly<Record<string, number>> = {
    conservative: 15, balanced: 20, aggressive: 25,
    statistical: 300, specialist: 300, hybrid: 300, probability: 300, smartrandom: 300
};

export interface CampaignProfileAuditRow {
    key: string; lottery: string; period: PeriodKey; engine: string;
    datasetDraws: number | null; datasetHash: string | null;
    profileId: string | null; profileStatus: 'missing' | 'draft' | 'approved' | 'retired';
    engineDefaultMinTrainingDraws: number; configuredMinTrainingDraws: number | null;
    trainingFractionUsed: number | null; trainingFractionSource: 'profile' | 'explicit-scenario' | 'not-provided';
    estimatedTrainingDraws: number | null; totalDatasetBelowMinimum: boolean | null; estimatedTrainingBelowMinimum: boolean | null;
    missingOrInvalidFields: string[]; approvalRequired: boolean;
    status: 'dataset-missing' | 'profile-missing' | 'draft-incomplete' | 'draft-complete' | 'approved-incomplete' | 'approved-insufficient-data' | 'review-ready' | 'retired';
    notes: string[];
}
export interface CampaignProfileAuditReport {
    schemaVersion: '1.0.0'; reportType: 'engine-campaign-profile-audit'; referenceDate: string; generatedAt: string;
    trainingFractionScenario: number | null;
    scope: { requested: number; lotteries: readonly string[]; engines: readonly string[]; periods: readonly PeriodKey[] };
    summary: { total: number; missingDataset: number; missingProfiles: number; draftProfiles: number; retiredProfiles: number;
        incompleteProfiles: number; completeDraftProfiles: number; reviewReady: number;
        belowDefaultMinimumByTotalDataset: number; belowMinimumInTrainingSplit: number; trainingSplitNotAssessable: number };
    rows: CampaignProfileAuditRow[]; executionStarted: false; weightsPublished: false;
}
const record = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const positiveInt = (v: unknown): boolean => Number.isInteger(v) && Number(v) > 0;
const keyOf = (l: string, p: string, e: string) => `${l}|${p}|${e}`;

function fieldIssues(p: EngineCampaignProfile, lottery: string, period: PeriodKey, engine: string): string[] {
    const out: string[] = [];
    if (p.profileId !== `${engine}:${lottery}:${period}`) out.push('profileId ausente ou divergente');
    if (p.lottery !== lottery || p.period !== period || p.engine !== engine) out.push('identidade lottery/period/engine divergente');
    if (!Number.isInteger(p.evaluationSeed)) out.push('evaluationSeed ausente ou inválida');
    const c = p.calibrationConfig;
    if (!record(c)) out.push('calibrationConfig ausente');
    else {
        for (const f of ['maxNumero', 'quantidadeNumeros', 'minTreino', 'passo']) if (!positiveInt(c[f])) out.push(`calibrationConfig.${f} ausente ou inválido`);
        if (typeof c.incluirZero !== 'boolean') out.push('calibrationConfig.incluirZero ausente ou inválido');
        if (ADAPTIVE.has(engine)) {
            if (!record(c.adaptiveLearning)) out.push('calibrationConfig.adaptiveLearning ausente');
            else for (const f of ADAPTIVE_KEYS) if (!finite(c.adaptiveLearning[f])) out.push(`adaptiveLearning.${f} ausente ou inválido`);
        }
    }
    const campaign = p.campaignConfig;
    if (!record(campaign)) out.push('campaignConfig ausente');
    else {
        if (!finite(campaign.trainingFraction) || Number(campaign.trainingFraction) <= 0 || Number(campaign.trainingFraction) >= 1) out.push('campaignConfig.trainingFraction ausente ou inválida');
        if (!positiveInt(campaign.minValidationDraws) || Number(campaign.minValidationDraws) < 3) out.push('campaignConfig.minValidationDraws ausente ou inválido');
        if (!positiveInt(campaign.campaignEvaluationDraws) || Number(campaign.campaignEvaluationDraws) < Number(campaign.minValidationDraws)) out.push('campaignConfig.campaignEvaluationDraws ausente ou abaixo do mínimo de avaliação');
        if (!finite(campaign.minAbsoluteGain) || Number(campaign.minAbsoluteGain) < 0) out.push('campaignConfig.minAbsoluteGain ausente ou inválido');
        if (!positiveInt(campaign.minimumStabilityDrawsPerWindow)) out.push('campaignConfig.minimumStabilityDrawsPerWindow ausente ou inválido');
        if (positiveInt(campaign.minValidationDraws) && positiveInt(campaign.minimumStabilityDrawsPerWindow) && Number(campaign.minValidationDraws) < Number(campaign.minimumStabilityDrawsPerWindow) * 3) out.push('campaignConfig não cobre três janelas de estabilidade');
    }
    const b = p.chanceBaseline;
    if (!record(b) || !positiveInt(b.populationSize) || !positiveInt(b.drawnNumbers) || !positiveInt(b.selectedNumbers) || Number(b.drawnNumbers) > Number(b.populationSize) || Number(b.selectedNumbers) > Number(b.populationSize)) out.push('chanceBaseline ausente ou incompatível');
    const pc = p.probabilityCalibrationConfig;
    if (!record(pc)) out.push('probabilityCalibrationConfig ausente');
    else {
        if (!finite(pc.calibrationFraction) || Number(pc.calibrationFraction) < 0.1 || Number(pc.calibrationFraction) > 0.9) out.push('probabilityCalibrationConfig.calibrationFraction ausente ou inválida');
        for (const f of ['minObservations', 'minPositiveEvents', 'minNegativeEvents', 'reliabilityBinCount', 'minCalibrationDraws', 'minHoldoutDraws']) if (!positiveInt(pc[f])) out.push(`probabilityCalibrationConfig.${f} ausente ou inválido`);
    }
    const a = p.approval;
    const required = ['reviewedBy', 'reviewedAt', 'rationale', 'calibrationMethodVersion', 'campaignMethodVersion'];
    if (!record(a) || required.some(f => typeof a[f] !== 'string' || !String(a[f]).trim()) || !Array.isArray(a.evidenceReferences) || a.evidenceReferences.length === 0) out.push('aprovação documentada e referências de evidência ausentes');
    return out;
}

export class TrainingCampaignProfileAudit {
    static avaliar(input: { preflight: CampaignMatrixPreflightReport; profiles: readonly EngineCampaignProfile[]; generatedAt?: string; trainingFractionScenario?: number }): CampaignProfileAuditReport {
        if (!input?.preflight || input.preflight.reportType !== 'engine-campaign-matrix-preflight') throw new Error('[TrainingCampaignProfileAudit] Relatório 020-A inválido.');
        if (!Array.isArray(input.profiles)) throw new Error('[TrainingCampaignProfileAudit] profiles deve ser uma lista.');
        const scenario = input.trainingFractionScenario;
        if (scenario !== undefined && (!finite(scenario) || scenario <= 0 || scenario >= 1)) throw new Error('[TrainingCampaignProfileAudit] trainingFractionScenario deve estar entre 0 e 1.');
        const datasets = new Map<string, CampaignDatasetSnapshot>();
        for (const d of input.preflight.datasets) { const k = `${d.lottery}|${d.period}`; if (datasets.has(k)) throw new Error(`[TrainingCampaignProfileAudit] Dataset duplicado: ${k}.`); datasets.set(k, d); }
        const profiles = new Map<string, EngineCampaignProfile>();
        for (const p of input.profiles) {
            if (!p || typeof p.lottery !== 'string' || typeof p.period !== 'string' || typeof p.engine !== 'string' ||
                !['draft', 'approved', 'retired'].includes(p.status)) {
                throw new Error('[TrainingCampaignProfileAudit] Perfil com identidade ou status inválido.');
            }
            const k = keyOf(p.lottery.trim().toLowerCase(), p.period, p.engine.trim().toLowerCase());
            if (profiles.has(k)) throw new Error(`[TrainingCampaignProfileAudit] Perfil duplicado: ${k}.`);
            profiles.set(k, p);
        }
        const rows: CampaignProfileAuditRow[] = [];
        for (const lottery of PILOT_LOTTERIES) for (const period of PERIOD_KEYS) for (const engine of PILOT_ENGINES) {
            const key = keyOf(lottery, period, engine); const dataset = datasets.get(`${lottery}|${period}`) ?? null; const profile = profiles.get(key) ?? null;
            const defaultMin = ENGINE_DEFAULT_MIN_TRAINING_DRAWS[engine];
            const c = profile && record(profile.calibrationConfig) ? profile.calibrationConfig : null;
            const configuredMin = c && positiveInt(c.minTreino) ? Number(c.minTreino) : null;
            const minimum = configuredMin ?? defaultMin;
            const campaign = profile && record(profile.campaignConfig) ? profile.campaignConfig : null;
            const profileFraction = campaign && finite(campaign.trainingFraction) && campaign.trainingFraction > 0 && campaign.trainingFraction < 1 ? campaign.trainingFraction : null;
            const fraction = profileFraction ?? scenario ?? null;
            const fractionSource: CampaignProfileAuditRow['trainingFractionSource'] = profileFraction !== null ? 'profile' : scenario !== undefined ? 'explicit-scenario' : 'not-provided';
            const estimated = dataset && fraction !== null ? Math.floor(dataset.selectedDraws * fraction) : null;
            const issues = profile ? fieldIssues(profile, lottery, period, engine) : ['perfil ausente'];
            const totalBelow = dataset ? dataset.selectedDraws < minimum : null;
            const splitBelow = estimated !== null ? estimated < minimum : null;
            let status: CampaignProfileAuditRow['status'];
            if (!dataset) status = 'dataset-missing';
            else if (!profile) status = 'profile-missing';
            else if (profile.status === 'retired') status = 'retired';
            else if (profile.status === 'approved' && splitBelow === true) status = 'approved-insufficient-data';
            else if (profile.status === 'approved' && issues.length === 0 && estimated !== null) status = 'review-ready';
            else if (profile.status === 'approved') status = 'approved-incomplete';
            else status = issues.length === 0 ? 'draft-complete' : 'draft-incomplete';
            const notes: string[] = [];
            if (totalBelow) notes.push(`Dataset inteiro (${dataset!.selectedDraws}) menor que o mínimo do adaptador (${minimum}).`);
            if (splitBelow) notes.push(`Cenário de treino (${estimated}) abaixo do mínimo (${minimum}); fração ${fraction} (${fractionSource}).`);
            if (estimated === null && dataset && !totalBelow) notes.push('Segmento de treino não calculável sem fração explícita no perfil ou cenário.');
            if (profile && profile.status !== 'approved') notes.push(`Perfil em status ${profile.status}; auditoria não aprova perfis.`);
            if (issues.length) notes.push('Campos ausentes/inválidos listados independentemente do status.');
            rows.push({ key, lottery, period, engine, datasetDraws: dataset?.selectedDraws ?? null, datasetHash: dataset?.datasetHash ?? null,
                profileId: profile?.profileId ?? null, profileStatus: profile?.status ?? 'missing', engineDefaultMinTrainingDraws: defaultMin,
                configuredMinTrainingDraws: configuredMin, trainingFractionUsed: fraction, trainingFractionSource: fractionSource,
                estimatedTrainingDraws: estimated, totalDatasetBelowMinimum: totalBelow, estimatedTrainingBelowMinimum: splitBelow,
                missingOrInvalidFields: issues, approvalRequired: !profile || profile.status !== 'approved' || issues.some(v => v.includes('aprovação')),
                status, notes });
        }
        const count = (fn: (r: CampaignProfileAuditRow) => boolean) => rows.filter(fn).length;
        return { schemaVersion: '1.0.0', reportType: 'engine-campaign-profile-audit', referenceDate: input.preflight.referenceDate,
            generatedAt: input.generatedAt ?? new Date().toISOString(), trainingFractionScenario: scenario ?? null,
            scope: { requested: rows.length, lotteries: PILOT_LOTTERIES, engines: PILOT_ENGINES, periods: PERIOD_KEYS },
            summary: { total: rows.length, missingDataset: count(r => r.status === 'dataset-missing'), missingProfiles: count(r => r.status === 'profile-missing'),
                draftProfiles: count(r => r.profileStatus === 'draft'), retiredProfiles: count(r => r.profileStatus === 'retired'),
                incompleteProfiles: count(r => r.missingOrInvalidFields.length > 0), completeDraftProfiles: count(r => r.status === 'draft-complete'),
                reviewReady: count(r => r.status === 'review-ready'), belowDefaultMinimumByTotalDataset: count(r => r.totalDatasetBelowMinimum === true),
                belowMinimumInTrainingSplit: count(r => r.estimatedTrainingBelowMinimum === true),
                trainingSplitNotAssessable: count(r => r.datasetDraws !== null && r.estimatedTrainingDraws === null && r.totalDatasetBelowMinimum !== true) },
            rows, executionStarted: false, weightsPublished: false };
    }
}
