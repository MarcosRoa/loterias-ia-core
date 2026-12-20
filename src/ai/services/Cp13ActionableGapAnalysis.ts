// CP-13 — ANÁLISE ACIONÁVEL DE LACUNAS
// Deriva pendências rastreáveis da auditoria integrada; não executa ações operacionais.

import { Cp13IntegratedReadinessReport, Cp13IntegratedPeriodRow, Cp13IntegratedCoverageRow } from './Cp13IntegratedReadinessAudit';
import { SpecializedCapabilityStatus } from './SpecializedLotteryCapabilityAudit';

export type Cp13GapCode =
    | 'SPECIALIZED_DIAGNOSTIC_ONLY'
    | 'RUNTIME_COMPATIBILITY_UNVERIFIED'
    | 'NATIVE_ADAPTER_MISSING'
    | 'LOTTERY_UNSUPPORTED_BY_ADAPTER'
    | 'PROFILE_MISSING'
    | 'PROFILE_DRAFT'
    | 'PROFILE_RETIRED'
    | 'METHODOLOGY_PENDING'
    | 'CONFIRMATORY_VALIDATION_NOT_AUTHORIZED';

export interface Cp13CoverageGapRow {
    engine: string;
    lottery: string;
    capabilityStatus: SpecializedCapabilityStatus;
    nativeCampaignSupported: boolean;
    diagnosticSpecializedAvailable: boolean;
    gapCodes: Cp13GapCode[];
    sourceReason: string;
}

export interface Cp13PeriodGapRow {
    engine: string;
    lottery: string;
    period: string;
    profileStatus: Cp13IntegratedPeriodRow['profileStatus'];
    capabilityStatus: SpecializedCapabilityStatus;
    gapCodes: Cp13GapCode[];
    sourceBlockers: string[];
}

export interface Cp13GapWorkstream {
    code: Cp13GapCode;
    affectedCoverageRows: number;
    affectedPeriodRows: number;
    requiredAction: string;
}

export interface Cp13ActionableGapAnalysis {
    schemaVersion: '1.0.0';
    generatedAt: string;
    policy: {
        readOnly: true;
        sourceReportUnchanged: true;
        trainingExecuted: false;
        holdoutOpened: false;
        approvalsCreated: false;
        weightsPublished: false;
        enginesActivated: false;
        campaignSupportPromoted: false;
        confirmatoryEligibleCombinations: 0;
    };
    summary: {
        coverageRows: number;
        periodRows: number;
        coverageRowsWithGaps: number;
        periodRowsWithGaps: number;
        profileMissing: number;
        profileDraft: number;
        profileRetired: number;
        methodologyDecisionsPending: number;
        specializedDiagnosticCoverageRows: number;
        confirmatoryEligibleCombinations: 0;
    };
    pendingMethodologyDecisions: Array<{ key: string; status: string }>;
    coverageGaps: Cp13CoverageGapRow[];
    periodGaps: Cp13PeriodGapRow[];
    workstreams: Cp13GapWorkstream[];
}

const ACTIONS: Record<Cp13GapCode, string> = {
    SPECIALIZED_DIAGNOSTIC_ONLY: 'Implementar e avaliar integração nativa específica antes de qualquer campanha; manter o protocolo atual apenas diagnóstico.',
    RUNTIME_COMPATIBILITY_UNVERIFIED: 'Executar verificação explícita de compatibilidade do motor com a modalidade, sem inferir suporte pelo registro na factory.',
    NATIVE_ADAPTER_MISSING: 'Implementar e registrar adaptador nativo compatível, com contratos e testes próprios.',
    LOTTERY_UNSUPPORTED_BY_ADAPTER: 'Avaliar e implementar suporte explícito da modalidade no adaptador; não reutilizar outro domínio por fallback.',
    PROFILE_MISSING: 'Criar proposta de perfil para a combinação exata e submetê-la ao fluxo formal de revisão.',
    PROFILE_DRAFT: 'Concluir revisão do perfil draft; não tratá-lo como aprovado.',
    PROFILE_RETIRED: 'Reavaliar a necessidade de um novo perfil; não reativar automaticamente o perfil retired.',
    METHODOLOGY_PENDING: 'Obter decisão humana documentada e ratificação metodológica antes de qualquer avaliação confirmatória.',
    CONFIRMATORY_VALIDATION_NOT_AUTHORIZED: 'Manter execução confirmatória bloqueada até que metodologia, perfil, contratos e autorização formal estejam comprovados.'
};

function assertReadOnly(report: Cp13IntegratedReadinessReport): void {
    if (!report || report.schemaVersion !== '1.0.0' || report.policy?.readOnly !== true ||
        report.policy.trainingExecuted !== false || report.policy.confirmatoryCampaignExecuted !== false ||
        report.policy.holdoutOpened !== false || report.policy.approvalsCreated !== false ||
        report.policy.weightsPublished !== false || report.policy.enginesActivated !== false ||
        report.summary.confirmatoryEligibleCombinations !== 0 ||
        report.periodMatrix.some(row => row.campaignExecutionEligible !== false)) {
        throw new Error('[Cp13ActionableGapAnalysis] Relatório integrado não preserva os gates somente-leitura.');
    }
}

function capabilityCodes(row: Cp13IntegratedCoverageRow): Cp13GapCode[] {
    switch (row.capabilityStatus) {
        case 'native-declared-supported':
            return row.nativeCampaignSupported ? [] : ['RUNTIME_COMPATIBILITY_UNVERIFIED'];
        case 'specialized-diagnostic-only':
            return ['SPECIALIZED_DIAGNOSTIC_ONLY'];
        case 'requires-runtime-check':
            return ['RUNTIME_COMPATIBILITY_UNVERIFIED'];
        case 'missing-native-adapter':
            return ['NATIVE_ADAPTER_MISSING'];
        case 'unsupported-lottery':
            return ['LOTTERY_UNSUPPORTED_BY_ADAPTER'];
    }
}

/** Converte o relatório integrado em lacunas explícitas, mantendo evidências-fonte intactas. */
export function buildCp13ActionableGapAnalysis(report: Cp13IntegratedReadinessReport): Cp13ActionableGapAnalysis {
    assertReadOnly(report);
    const coverageKeys = new Set<string>();
    const coverageByPair = new Map<string, Cp13IntegratedCoverageRow>();
    const coverageGaps = report.coverage.map(row => {
        const key = `${row.engine}|${row.lottery}`;
        if (coverageKeys.has(key)) throw new Error(`[Cp13ActionableGapAnalysis] Cobertura duplicada: ${key}.`);
        coverageKeys.add(key);
        coverageByPair.set(key, row);
        const codes = capabilityCodes(row);
        return {
            engine: row.engine,
            lottery: row.lottery,
            capabilityStatus: row.capabilityStatus,
            nativeCampaignSupported: row.nativeCampaignSupported,
            diagnosticSpecializedAvailable: row.diagnosticSpecializedAvailable,
            gapCodes: codes,
            sourceReason: row.reason
        };
    });

    const periodKeys = new Set<string>();
    const pendingMethodologyDecisions = report.readiness.methodology.decisions
        .filter(decision => !['ratified', 'approved'].includes(decision.status.toLowerCase()))
        .map(decision => ({ key: decision.key, status: decision.status }));
    const periodGaps = report.periodMatrix.map(row => {
        const key = `${row.engine}|${row.lottery}`;
        const periodKey = `${key}|${row.period}`;
        if (periodKeys.has(periodKey)) throw new Error(`[Cp13ActionableGapAnalysis] Período duplicado: ${periodKey}.`);
        periodKeys.add(periodKey);
        const capability = coverageByPair.get(key);
        if (!capability) throw new Error(`[Cp13ActionableGapAnalysis] Cobertura ausente para ${key}.`);
        const codes = capabilityCodes(capability);
        if (row.profileStatus === 'missing') codes.push('PROFILE_MISSING');
        else if (row.profileStatus === 'draft') codes.push('PROFILE_DRAFT');
        else if (row.profileStatus === 'retired') codes.push('PROFILE_RETIRED');
        if (pendingMethodologyDecisions.length) codes.push('METHODOLOGY_PENDING');
        // Mesmo uma declaração nativa e um perfil aprovado não constituem autorização confirmatória.
        codes.push('CONFIRMATORY_VALIDATION_NOT_AUTHORIZED');
        return {
            engine: row.engine,
            lottery: row.lottery,
            period: row.period,
            profileStatus: row.profileStatus,
            capabilityStatus: row.capabilityStatus,
            gapCodes: [...new Set(codes)],
            sourceBlockers: [...row.blockers]
        };
    });

    const allCodes: Cp13GapCode[] = [
        'SPECIALIZED_DIAGNOSTIC_ONLY', 'RUNTIME_COMPATIBILITY_UNVERIFIED', 'NATIVE_ADAPTER_MISSING',
        'LOTTERY_UNSUPPORTED_BY_ADAPTER', 'PROFILE_MISSING', 'PROFILE_DRAFT', 'PROFILE_RETIRED',
        'METHODOLOGY_PENDING', 'CONFIRMATORY_VALIDATION_NOT_AUTHORIZED'
    ];
    const workstreams = allCodes.map(code => ({
        code,
        affectedCoverageRows: coverageGaps.filter(row => row.gapCodes.includes(code)).length,
        affectedPeriodRows: periodGaps.filter(row => row.gapCodes.includes(code)).length,
        requiredAction: ACTIONS[code]
    })).filter(row => row.affectedCoverageRows > 0 || row.affectedPeriodRows > 0);

    return {
        schemaVersion: '1.0.0',
        generatedAt: report.generatedAt,
        policy: {
            readOnly: true,
            sourceReportUnchanged: true,
            trainingExecuted: false,
            holdoutOpened: false,
            approvalsCreated: false,
            weightsPublished: false,
            enginesActivated: false,
            campaignSupportPromoted: false,
            confirmatoryEligibleCombinations: 0
        },
        summary: {
            coverageRows: coverageGaps.length,
            periodRows: periodGaps.length,
            coverageRowsWithGaps: coverageGaps.filter(row => row.gapCodes.length > 0).length,
            periodRowsWithGaps: periodGaps.filter(row => row.gapCodes.length > 0).length,
            profileMissing: periodGaps.filter(row => row.profileStatus === 'missing').length,
            profileDraft: periodGaps.filter(row => row.profileStatus === 'draft').length,
            profileRetired: periodGaps.filter(row => row.profileStatus === 'retired').length,
            methodologyDecisionsPending: pendingMethodologyDecisions.length,
            specializedDiagnosticCoverageRows: coverageGaps.filter(row => row.capabilityStatus === 'specialized-diagnostic-only').length,
            confirmatoryEligibleCombinations: 0
        },
        pendingMethodologyDecisions,
        coverageGaps,
        periodGaps,
        workstreams
    };
}
