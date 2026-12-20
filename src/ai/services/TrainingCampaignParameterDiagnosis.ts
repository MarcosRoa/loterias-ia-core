// ============================================
// CAMINHO: src/ai/services/TrainingCampaignParameterDiagnosis.ts
// DATA: 13/11/2026
// MOTIVO: Consolidar pendências individuais dos perfis da campanha-piloto a partir das auditorias 020-B e 020-C2.
// PACOTE: 020-C3 — Matriz de pendências e diagnóstico dos parâmetros.
// ============================================
// IMPLEMENTA:
// - Cruza as 144 linhas da auditoria de perfis com as 144 linhas de suficiência de segmentos.
// - Classifica lacunas de configuração, baseline matemático, amostra total e treino diagnóstico.
// - Distingue requisitos técnicos catalogados de decisões metodológicas ainda não definidas.
// - Não altera manifestos, não preenche/aprova perfis, não treina e não publica pesos.
// ============================================
import { CAMPAIGN_PILOT_ENGINES, CAMPAIGN_PILOT_LOTTERIES, EngineCampaignParameterCatalog } from './EngineCampaignParameterCatalog';
import { PERIOD_KEYS } from '../config/periods';

type Dict = Record<string, any>;
export interface CampaignParameterDiagnosisRow {
    key: string; lottery: string; period: string; engine: string; profileId: string | null; profileStatus: string;
    datasetDraws: number | null; defaultMinTrainingDraws: number; configuredMinTrainingDraws: number | null;
    totalDatasetMeetsTrainingFloor: boolean | null; diagnosticTrainingDraws: number | null; diagnosticTrainingMeetsFloor: boolean | null;
    missingOrInvalidFields: string[]; technicalRequirements: string[]; methodologicalDecisions: string[];
    baseline: { status: 'compatible' | 'missing-or-incompatible'; expected: Dict; observed: Dict | null };
    segmentAssessability: 'not-assessable' | 'partially-assessable' | 'assessable'; segmentChecksNotAssessable: string[];
    profileDisposition: 'draft-incomplete' | 'draft-complete' | 'approved-needs-review' | 'missing' | 'retired';
    blockers: string[];
}
export interface CampaignParameterDiagnosisReport {
    schemaVersion: '1.0.0'; reportType: 'engine-campaign-parameter-diagnosis'; referenceDate: string; generatedAt: string;
    scope: { requested: number; lotteries: readonly string[]; engines: readonly string[]; periods: readonly string[] };
    summary: { total: number; draftIncomplete: number; draftComplete: number; approvedNeedsReview: number; missingProfiles: number; retiredProfiles: number;
        baselineMissingOrIncompatible: number; belowTotalDatasetFloor: number; belowDiagnosticTrainingFloor: number; segmentNotAssessable: number };
    rows: CampaignParameterDiagnosisRow[]; executionStarted: false; weightsPublished: false; profilesMutated: false;
}
const key = (l: string, p: string, e: string) => `${l}|${p}|${e}`;
const obj = (v: unknown): Dict | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Dict : null;
const intOrNull = (v: unknown): number | null => Number.isInteger(v) && Number(v) > 0 ? Number(v) : null;

export class TrainingCampaignParameterDiagnosis {
    static avaliar(audit: Dict, sufficiency: Dict, generatedAt = new Date().toISOString()): CampaignParameterDiagnosisReport {
        if (audit?.reportType !== 'engine-campaign-profile-audit' || !Array.isArray(audit.rows) || audit.rows.length !== 144) throw new Error('[020-C3] Relatório 020-B inválido: esperado 144 linhas.');
        if (sufficiency?.reportType !== 'engine-campaign-segment-sufficiency' || !Array.isArray(sufficiency.rows) || sufficiency.rows.length !== 144) throw new Error('[020-C3] Relatório 020-C2 inválido: esperado 144 linhas.');
        const auditMap = new Map<string, Dict>();
        for (const r of audit.rows) { if (!r || typeof r.key !== 'string' || auditMap.has(r.key)) throw new Error('[020-C3] Chave ausente ou duplicada no 020-B.'); auditMap.set(r.key, r); }
        const suffMap = new Map<string, Dict>();
        for (const r of sufficiency.rows) { if (!r || typeof r.key !== 'string' || suffMap.has(r.key)) throw new Error('[020-C3] Chave ausente ou duplicada no 020-C2.'); suffMap.set(r.key, r); }
        const rows: CampaignParameterDiagnosisRow[] = [];
        for (const lottery of CAMPAIGN_PILOT_LOTTERIES) for (const period of PERIOD_KEYS) for (const engine of CAMPAIGN_PILOT_ENGINES) {
            const k = key(lottery, period, engine); const a = auditMap.get(k); const s = suffMap.get(k);
            if (!a || !s) throw new Error(`[020-C3] Combinação ausente nos relatórios: ${k}.`);
            const contract = EngineCampaignParameterCatalog.getEngineContract(engine);
            const rules = EngineCampaignParameterCatalog.getLotteryRules(lottery);
            const expected = { populationSize: rules.populationSize, drawnNumbers: rules.drawnNumbers, selectedNumbers: rules.selectedNumbers };
            const missing = Array.isArray(a.missingOrInvalidFields) ? [...a.missingOrInvalidFields] : ['lista de campos ausente no 020-B'];
            const observedBaseline = obj(s.baseline) ?? obj(a.chanceBaseline);
            const baselineOk = Boolean(observedBaseline && observedBaseline.populationSize === expected.populationSize && observedBaseline.drawnNumbers === expected.drawnNumbers && observedBaseline.selectedNumbers === expected.selectedNumbers);
            const defaultMin = contract.adapterDefaultMinTrainingDraws;
            const draws = intOrNull(a.datasetDraws); const configuredMin = intOrNull(a.configuredMinTrainingDraws);
            const training = intOrNull(a.estimatedTrainingDraws);
            const checks = obj(s.checks) ?? {};
            const notAssessable = Object.entries(checks).filter(([, v]) => obj(v)?.status === 'not-assessable').map(([name]) => name);
            const assessability = notAssessable.length === 8 ? 'not-assessable' : notAssessable.length ? 'partially-assessable' : 'assessable';
            const status = String(a.profileStatus ?? 'missing');
            const disposition: CampaignParameterDiagnosisRow['profileDisposition'] = status === 'missing' ? 'missing' : status === 'retired' ? 'retired' : status === 'approved' ? 'approved-needs-review' : missing.length ? 'draft-incomplete' : 'draft-complete';
            const blockers: string[] = [];
            if (missing.length) blockers.push('Perfil contém campos ausentes ou inválidos reportados pelo 020-B.');
            if (!baselineOk) blockers.push('Baseline não está demonstrado como compatível com as regras matemáticas da modalidade.');
            if (draws !== null && draws < Math.max(defaultMin, configuredMin ?? 0)) blockers.push('Histórico total abaixo do piso auditado de treino.');
            if (training !== null && training < Math.max(defaultMin, configuredMin ?? 0)) blockers.push('Treino do cenário diagnóstico abaixo do piso auditado; cenário não é política aprovada.');
            if (assessability !== 'assessable') blockers.push('Suficiência dos segmentos não avaliável integralmente com a configuração atual.');
            if (status !== 'approved') blockers.push('Perfil não aprovado.');
            rows.push({ key: k, lottery, period, engine, profileId: a.profileId ?? null, profileStatus: status, datasetDraws: draws,
                defaultMinTrainingDraws: defaultMin, configuredMinTrainingDraws: configuredMin,
                totalDatasetMeetsTrainingFloor: draws === null ? null : draws >= Math.max(defaultMin, configuredMin ?? 0),
                diagnosticTrainingDraws: training, diagnosticTrainingMeetsFloor: training === null ? null : training >= Math.max(defaultMin, configuredMin ?? 0),
                missingOrInvalidFields: missing,
                technicalRequirements: [...contract.requiredCalibrationFields, ...EngineCampaignParameterCatalog.getSharedContract().approval],
                methodologicalDecisions: ['trainingFraction e protocolo de divisão temporal', 'mínimos de validação e cobertura efetiva das janelas walk-forward', 'mínimos de calibração e holdout', 'mínimos de observações e eventos positivos/negativos', 'critérios de estabilidade, ganho mínimo e aprovação prospectiva'],
                baseline: { status: baselineOk ? 'compatible' : 'missing-or-incompatible', expected, observed: observedBaseline },
                segmentAssessability: assessability, segmentChecksNotAssessable: notAssessable, profileDisposition: disposition, blockers });
        }
        const count = (p: (r: CampaignParameterDiagnosisRow) => boolean) => rows.filter(p).length;
        return { schemaVersion: '1.0.0', reportType: 'engine-campaign-parameter-diagnosis', referenceDate: audit.referenceDate,
            generatedAt, scope: { requested: 144, lotteries: CAMPAIGN_PILOT_LOTTERIES, engines: CAMPAIGN_PILOT_ENGINES, periods: PERIOD_KEYS },
            summary: { total: 144, draftIncomplete: count(r => r.profileDisposition === 'draft-incomplete'), draftComplete: count(r => r.profileDisposition === 'draft-complete'),
                approvedNeedsReview: count(r => r.profileDisposition === 'approved-needs-review'), missingProfiles: count(r => r.profileDisposition === 'missing'),
                retiredProfiles: count(r => r.profileDisposition === 'retired'), baselineMissingOrIncompatible: count(r => r.baseline.status !== 'compatible'),
                belowTotalDatasetFloor: count(r => r.totalDatasetMeetsTrainingFloor === false), belowDiagnosticTrainingFloor: count(r => r.diagnosticTrainingMeetsFloor === false),
                segmentNotAssessable: count(r => r.segmentAssessability === 'not-assessable') }, rows, executionStarted: false, weightsPublished: false, profilesMutated: false };
    }
}
