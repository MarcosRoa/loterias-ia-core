// Arquivo: src/ai/services/Cp13FinalClosureEvidenceAudit.ts
// Data: 18/11/2026
// Motivo: fechar a trilha de auditoria das lacunas do CP-13 com procedência explícita.
// Descrição: consolida evidências declaradas por critério, dependências e revisão humana; não executa tarefas nem abre gates operacionais.
import { Cp13RemediationClosurePlan, Cp13ClosurePlanItem } from './Cp13RemediationClosurePlan';

export type Cp13EvidenceStatus = 'submitted' | 'verified' | 'rejected';
export interface Cp13EvidenceRecord {
    taskId: string;
    criterionId: string;
    status: Cp13EvidenceStatus;
    artifactRef?: string;
    artifactSha256?: string;
    reviewer?: string;
    reviewedAt?: string;
    rationale?: string;
}
export interface Cp13EvidenceCriterionResult {
    taskId: string;
    criterionId: string;
    status: 'missing' | Cp13EvidenceStatus;
    evidenceRequired: string;
    artifactRef: string | null;
    artifactSha256: string | null;
    reviewer: string | null;
    reviewedAt: string | null;
    rationale: string | null;
}
export interface Cp13FinalClosureEvidenceAudit {
    schemaVersion: '1.0.0';
    generatedAt: string;
    policy: {
        readOnly: true;
        planUnchanged: true;
        evidenceAutoApproved: false;
        tasksExecuted: false;
        tasksMarkedComplete: false;
        holdoutOpened: false;
        weightsPublished: false;
        enginesActivated: false;
        confirmatoryEligibleCombinations: 0;
    };
    summary: {
        tasks: number;
        criteria: number;
        missing: number;
        submitted: number;
        verified: number;
        rejected: number;
        tasksReadyForHumanClosureReview: number;
        tasksWithRejectedOrMissingEvidence: number;
        allEvidenceVerified: boolean;
        closureDeclared: false;
        confirmatoryEligibleCombinations: 0;
    };
    criteria: Cp13EvidenceCriterionResult[];
    tasks: Array<{ taskId: string; evidenceComplete: boolean; dependenciesEvidenceComplete: boolean; status: 'evidence-pending' | 'ready-for-human-closure-review'; humanReviewRequired: true; executionAllowed: false }>;
    blockers: string[];
}

function validatePlan(plan: Cp13RemediationClosurePlan): void {
    if (!plan || plan.schemaVersion !== '1.0.0' || plan.policy?.readOnly !== true ||
        plan.policy.completionDeclared !== false || plan.policy.tasksExecuted !== false ||
        plan.policy.holdoutOpened !== false || plan.policy.confirmatoryEligibleCombinations !== 0 ||
        !Array.isArray(plan.items)) throw new Error('[Cp13FinalClosureEvidenceAudit] Plano inválido ou com gate operacional aberto.');
    const ids = new Set<string>();
    for (const item of plan.items) {
        if (!item || !item.taskId || ids.has(item.taskId)) throw new Error('[Cp13FinalClosureEvidenceAudit] Tarefa inválida ou duplicada.');
        ids.add(item.taskId);
        if (!Array.isArray(item.criteria) || !item.criteria.length) throw new Error(`[Cp13FinalClosureEvidenceAudit] Critérios ausentes: ${item.taskId}.`);
        for (const dependency of item.dependsOn) if (!plan.items.some(candidate => candidate.taskId === dependency)) throw new Error(`[Cp13FinalClosureEvidenceAudit] Dependência inexistente: ${dependency}.`);
    }
}
function validateEvidence(record: Cp13EvidenceRecord, item: Cp13ClosurePlanItem): void {
    if (!['submitted', 'verified', 'rejected'].includes(record.status)) throw new Error('[Cp13FinalClosureEvidenceAudit] Status de evidência inválido.');
    if (!record.artifactRef?.trim() || !/^[a-f0-9]{64}$/i.test(record.artifactSha256 ?? '')) throw new Error(`[Cp13FinalClosureEvidenceAudit] Evidência exige referência e SHA-256: ${record.taskId}/${record.criterionId}.`);
    if (record.status === 'verified' && (!record.reviewer?.trim() || !record.reviewedAt || !record.rationale?.trim())) throw new Error(`[Cp13FinalClosureEvidenceAudit] Verificação exige revisor, data e justificativa: ${record.taskId}/${record.criterionId}.`);
    if (record.status === 'rejected' && !record.rationale?.trim()) throw new Error(`[Cp13FinalClosureEvidenceAudit] Rejeição exige justificativa: ${record.taskId}/${record.criterionId}.`);
    if (!item.criteria.some(c => c.id === record.criterionId)) throw new Error(`[Cp13FinalClosureEvidenceAudit] Critério desconhecido: ${record.taskId}/${record.criterionId}.`);
    if (record.reviewedAt && Number.isNaN(Date.parse(record.reviewedAt))) throw new Error('[Cp13FinalClosureEvidenceAudit] Data de revisão inválida.');
}

/** Sem registros explícitos, todos os critérios permanecem missing. */
export function buildCp13FinalClosureEvidenceAudit(plan: Cp13RemediationClosurePlan, evidence: Cp13EvidenceRecord[] = [], generatedAt = new Date().toISOString()): Cp13FinalClosureEvidenceAudit {
    validatePlan(plan);
    if (!Array.isArray(evidence)) throw new Error('[Cp13FinalClosureEvidenceAudit] Lista de evidências inválida.');
    const itemById = new Map(plan.items.map(item => [item.taskId, item]));
    const seen = new Set<string>();
    for (const record of evidence) {
        const item = itemById.get(record.taskId);
        if (!item) throw new Error(`[Cp13FinalClosureEvidenceAudit] Tarefa de evidência desconhecida: ${record.taskId}.`);
        const key = `${record.taskId}::${record.criterionId}`;
        if (seen.has(key)) throw new Error(`[Cp13FinalClosureEvidenceAudit] Evidência duplicada: ${key}.`);
        seen.add(key);
        validateEvidence(record, item);
    }
    const evidenceByKey = new Map(evidence.map(record => [`${record.taskId}::${record.criterionId}`, record]));
    const criteria: Cp13EvidenceCriterionResult[] = plan.items.flatMap(item => item.criteria.map(criterion => {
        const record = evidenceByKey.get(`${item.taskId}::${criterion.id}`);
        return { taskId: item.taskId, criterionId: criterion.id, status: record?.status ?? 'missing', evidenceRequired: criterion.evidenceRequired,
            artifactRef: record?.artifactRef ?? null, artifactSha256: record?.artifactSha256 ?? null,
            reviewer: record?.reviewer ?? null, reviewedAt: record?.reviewedAt ?? null, rationale: record?.rationale ?? null };
    }));
    const ownComplete = new Map<string, boolean>();
    for (const item of plan.items) ownComplete.set(item.taskId, item.criteria.every(c => evidenceByKey.get(`${item.taskId}::${c.id}`)?.status === 'verified'));
    const tasks = plan.items.map(item => {
        const evidenceComplete = ownComplete.get(item.taskId) === true;
        const dependenciesEvidenceComplete = item.dependsOn.every(id => ownComplete.get(id) === true);
        const ready = evidenceComplete && dependenciesEvidenceComplete;
        return { taskId: item.taskId, evidenceComplete, dependenciesEvidenceComplete, status: ready ? 'ready-for-human-closure-review' as const : 'evidence-pending' as const, humanReviewRequired: true as const, executionAllowed: false as const };
    });
    const count = (status: Cp13EvidenceCriterionResult['status']) => criteria.filter(c => c.status === status).length;
    const readyCount = tasks.filter(t => t.status === 'ready-for-human-closure-review').length;
    const blockers = criteria.filter(c => c.status !== 'verified').map(c => `${c.taskId}::${c.criterionId}=${c.status}`);
    for (const task of tasks.filter(t => t.evidenceComplete && !t.dependenciesEvidenceComplete)) blockers.push(`${task.taskId}=dependency-evidence-pending`);
    return {
        schemaVersion: '1.0.0', generatedAt,
        policy: { readOnly: true, planUnchanged: true, evidenceAutoApproved: false, tasksExecuted: false, tasksMarkedComplete: false, holdoutOpened: false, weightsPublished: false, enginesActivated: false, confirmatoryEligibleCombinations: 0 },
        summary: { tasks: tasks.length, criteria: criteria.length, missing: count('missing'), submitted: count('submitted'), verified: count('verified'), rejected: count('rejected'), tasksReadyForHumanClosureReview: readyCount, tasksWithRejectedOrMissingEvidence: tasks.filter(t => !t.evidenceComplete).length, allEvidenceVerified: criteria.length > 0 && count('verified') === criteria.length, closureDeclared: false, confirmatoryEligibleCombinations: 0 },
        criteria, tasks, blockers
    };
}
