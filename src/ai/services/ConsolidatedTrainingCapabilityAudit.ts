// CP-13 — MATRIZ CONSOLIDADA DE CAPACIDADE NATIVA E ESPECIALIZADA
// Somente leitura: não promove diagnóstico especializado a campanha nativa.

import { TrainingAdapterCoverageDeclaration, buildTrainingCapabilityMatrix, TrainingCapabilityStatus } from './TrainingCapabilityMatrix';
import { SpecializedCapabilityAudit, SpecializedCapabilityStatus, buildSpecializedLotteryCapabilityAudit } from './SpecializedLotteryCapabilityAudit';
import { SpecializedLotteryTrainingRegistry } from './SpecializedLotteryTrainingRegistry';

export interface ConsolidatedTrainingCapabilityEntry {
    engine: string;
    lottery: string;
    nativeStatus: TrainingCapabilityStatus;
    specializedStatus: SpecializedCapabilityStatus;
    effectiveStatus: SpecializedCapabilityStatus;
    campaignNativeSupported: boolean;
    diagnosticSpecializedAvailable: boolean;
    reason: string;
}

export interface ConsolidatedTrainingCapabilityAudit {
    entries: ConsolidatedTrainingCapabilityEntry[];
    summary: Record<SpecializedCapabilityStatus, number> & { requested: number; nativeCampaignSupported: number; specializedDiagnosticOnly: number };
    policy: {
        readOnly: true;
        trainingExecuted: false;
        campaignSupportPromoted: false;
        approvalsCreated: false;
        holdoutOpened: false;
        weightsPublished: false;
        enginesActivated: false;
    };
}

/**
 * Consolida as matrizes nativa e especializada, mantendo as duas evidências separadas.
 * O status efetivo segue a auditoria especializada, que preserva a precedência nativa
 * e classifica adaptadores especializados exclusivamente como diagnóstico.
 */
export function buildConsolidatedTrainingCapabilityAudit(
    engines: readonly string[],
    lotteries: readonly string[],
    nativeAdapters: readonly TrainingAdapterCoverageDeclaration[],
    specializedRegistry: SpecializedLotteryTrainingRegistry
): ConsolidatedTrainingCapabilityAudit {
    const native = buildTrainingCapabilityMatrix(engines, lotteries, nativeAdapters);
    const specialized: SpecializedCapabilityAudit = buildSpecializedLotteryCapabilityAudit(
        engines, lotteries, nativeAdapters, specializedRegistry
    );
    if (native.entries.length !== specialized.entries.length) {
        throw new Error('[ConsolidatedCapabilityAudit] Matrizes nativa e especializada divergentes em dimensão.');
    }

    const nativeByKey = new Map(native.entries.map(entry => [`${entry.engine}|${entry.lottery}`, entry]));
    const entries = specialized.entries.map(entry => {
        const nativeEntry = nativeByKey.get(`${entry.engine}|${entry.lottery}`);
        if (!nativeEntry) throw new Error(`[ConsolidatedCapabilityAudit] Evidência nativa ausente para ${entry.engine}|${entry.lottery}.`);
        const campaignNativeSupported = entry.status === 'native-declared-supported';
        const diagnosticSpecializedAvailable = entry.status === 'specialized-diagnostic-only';
        return {
            engine: entry.engine,
            lottery: entry.lottery,
            nativeStatus: nativeEntry.status,
            specializedStatus: entry.status,
            effectiveStatus: entry.status,
            campaignNativeSupported,
            diagnosticSpecializedAvailable,
            reason: entry.reason
        };
    });

    const statuses: SpecializedCapabilityStatus[] = [
        'native-declared-supported', 'specialized-diagnostic-only', 'requires-runtime-check',
        'missing-native-adapter', 'unsupported-lottery'
    ];
    const summary = Object.fromEntries(statuses.map(status => [status, entries.filter(item => item.effectiveStatus === status).length])) as Record<SpecializedCapabilityStatus, number>;
    return {
        entries,
        summary: {
            requested: entries.length,
            ...summary,
            nativeCampaignSupported: entries.filter(item => item.campaignNativeSupported).length,
            specializedDiagnosticOnly: entries.filter(item => item.diagnosticSpecializedAvailable).length
        },
        policy: {
            readOnly: true,
            trainingExecuted: false,
            campaignSupportPromoted: false,
            approvalsCreated: false,
            holdoutOpened: false,
            weightsPublished: false,
            enginesActivated: false
        }
    };
}
