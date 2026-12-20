// CP-13 — AUDITORIA INTEGRADA DE PRONTIDÃO E CAPACIDADE
// Une prontidão de perfis/metodologia à capacidade nativa/diagnóstica sem alterar gates.

import { ProjectReadinessAuditReport, ProjectReadinessPeriodRow } from './ProjectReadinessAudit';
import { ConsolidatedTrainingCapabilityAudit } from './ConsolidatedTrainingCapabilityAudit';
import { SpecializedCapabilityStatus } from './SpecializedLotteryCapabilityAudit';

export interface Cp13IntegratedCoverageRow {
    engine: string;
    lottery: string;
    capabilityStatus: SpecializedCapabilityStatus;
    nativeCampaignSupported: boolean;
    diagnosticSpecializedAvailable: boolean;
    reason: string;
}

export interface Cp13IntegratedPeriodRow extends ProjectReadinessPeriodRow {
    capabilityStatus: SpecializedCapabilityStatus;
    nativeCampaignSupported: boolean;
    diagnosticSpecializedAvailable: boolean;
    campaignExecutionEligible: false;
}

export interface Cp13IntegratedReadinessReport {
    schemaVersion: '1.0.0';
    generatedAt: string;
    policy: {
        readOnly: true;
        sourceReadinessUnchanged: true;
        sourceCapabilityUnchanged: true;
        trainingExecuted: false;
        confirmatoryCampaignExecuted: false;
        holdoutOpened: false;
        approvalsCreated: false;
        weightsPublished: false;
        enginesActivated: false;
    };
    scope: ProjectReadinessAuditReport['scope'];
    summary: {
        lotteryEngineCombinations: number;
        lotteryEnginePeriodCombinations: number;
        nativeCampaignSupported: number;
        specializedDiagnosticOnly: number;
        requiresRuntimeCheck: number;
        missingNativeAdapter: number;
        unsupportedLottery: number;
        diagnosticOnlyPeriodCombinations: number;
        confirmatoryEligibleCombinations: 0;
    };
    readiness: ProjectReadinessAuditReport;
    capability: ConsolidatedTrainingCapabilityAudit;
    coverage: Cp13IntegratedCoverageRow[];
    periodMatrix: Cp13IntegratedPeriodRow[];
}

function key(engine: string, lottery: string): string {
    return `${engine}|${lottery}`;
}

/**
 * Combina duas auditorias somente-leitura. Exige correspondência 1:1 das dimensões
 * motor × modalidade e motor × modalidade × período; não recalcula nem promove status.
 */
export function buildCp13IntegratedReadinessAudit(
    readiness: ProjectReadinessAuditReport,
    capability: ConsolidatedTrainingCapabilityAudit
): Cp13IntegratedReadinessReport {
    if (!readiness || !capability) throw new Error('[Cp13IntegratedReadinessAudit] As duas auditorias são obrigatórias.');
    if (readiness.policy.readOnly !== true || readiness.policy.trainingExecuted !== false ||
        readiness.policy.confirmatoryCampaignExecuted !== false || readiness.policy.holdoutOpened !== false ||
        readiness.policy.approvalsCreated !== false || readiness.policy.weightsPublished !== false ||
        readiness.policy.enginesActivated !== false) {
        throw new Error('[Cp13IntegratedReadinessAudit] Auditoria de prontidão não preserva a política somente-leitura.');
    }
    if (capability.policy.readOnly !== true || capability.policy.trainingExecuted !== false ||
        capability.policy.holdoutOpened !== false || capability.policy.approvalsCreated !== false ||
        capability.policy.weightsPublished !== false || capability.policy.enginesActivated !== false ||
        capability.policy.campaignSupportPromoted !== false) {
        throw new Error('[Cp13IntegratedReadinessAudit] Auditoria de capacidade não preserva a política somente-leitura.');
    }

    const expectedPairs = readiness.scope.runtimeEngines.flatMap(engine =>
        readiness.scope.lotteries.map(lottery => key(engine, lottery))
    ).sort();
    const actualPairs = capability.entries.map(entry => key(entry.engine, entry.lottery)).sort();
    if (expectedPairs.length !== actualPairs.length || expectedPairs.some((pair, index) => pair !== actualPairs[index])) {
        throw new Error('[Cp13IntegratedReadinessAudit] Dimensões motor × modalidade não correspondem exatamente.');
    }
    if (new Set(actualPairs).size !== actualPairs.length) {
        throw new Error('[Cp13IntegratedReadinessAudit] Matriz de capacidade contém pares duplicados.');
    }

    const capabilityByPair = new Map(capability.entries.map(entry => [key(entry.engine, entry.lottery), entry]));
    const coverage = readiness.coverage.map(row => {
        const item = capabilityByPair.get(key(row.engine, row.lottery));
        if (!item) throw new Error(`[Cp13IntegratedReadinessAudit] Capacidade ausente para ${row.engine}|${row.lottery}.`);
        return {
            engine: row.engine,
            lottery: row.lottery,
            capabilityStatus: item.effectiveStatus,
            nativeCampaignSupported: item.campaignNativeSupported,
            diagnosticSpecializedAvailable: item.diagnosticSpecializedAvailable,
            reason: item.reason
        };
    });

    const periodMatrix = readiness.periodMatrix.map(row => {
        const item = capabilityByPair.get(key(row.engine, row.lottery));
        if (!item) throw new Error(`[Cp13IntegratedReadinessAudit] Capacidade ausente para período ${row.engine}|${row.lottery}|${row.period}.`);
        const blockers = [...row.blockers];
        if (item.effectiveStatus === 'specialized-diagnostic-only') {
            blockers.push('Existe protocolo especializado diagnóstico, mas ele não habilita campanha nativa nem execução confirmatória.');
        }
        return {
            ...row,
            blockers,
            capabilityStatus: item.effectiveStatus,
            nativeCampaignSupported: item.campaignNativeSupported,
            diagnosticSpecializedAvailable: item.diagnosticSpecializedAvailable,
            campaignExecutionEligible: false as const
        };
    });

    const count = (status: SpecializedCapabilityStatus) => coverage.filter(row => row.capabilityStatus === status).length;
    return {
        schemaVersion: '1.0.0',
        generatedAt: readiness.generatedAt,
        policy: {
            readOnly: true,
            sourceReadinessUnchanged: true,
            sourceCapabilityUnchanged: true,
            trainingExecuted: false,
            confirmatoryCampaignExecuted: false,
            holdoutOpened: false,
            approvalsCreated: false,
            weightsPublished: false,
            enginesActivated: false
        },
        scope: readiness.scope,
        summary: {
            lotteryEngineCombinations: coverage.length,
            lotteryEnginePeriodCombinations: periodMatrix.length,
            nativeCampaignSupported: count('native-declared-supported'),
            specializedDiagnosticOnly: count('specialized-diagnostic-only'),
            requiresRuntimeCheck: count('requires-runtime-check'),
            missingNativeAdapter: count('missing-native-adapter'),
            unsupportedLottery: count('unsupported-lottery'),
            diagnosticOnlyPeriodCombinations: periodMatrix.filter(row => row.diagnosticSpecializedAvailable).length,
            confirmatoryEligibleCombinations: 0
        },
        readiness,
        capability,
        coverage,
        periodMatrix
    };
}
