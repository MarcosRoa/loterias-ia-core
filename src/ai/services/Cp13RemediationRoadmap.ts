// CP-13 — ROADMAP DE EXECUÇÃO DAS LACUNAS
// Converte lacunas auditadas em tarefas rastreáveis e ordenadas; não executa tarefas.

import {
    Cp13ActionableGapAnalysis,
    Cp13GapCode,
    Cp13CoverageGapRow,
    Cp13PeriodGapRow
} from './Cp13ActionableGapAnalysis';

export type Cp13RemediationPhase =
    | 'CAPABILITY'
    | 'PROFILE'
    | 'METHODOLOGY'
    | 'CONFIRMATORY_GATE';

export type Cp13RemediationState =
    | 'not-started'
    | 'blocked-by-prerequisite'
    | 'review-required';

export interface Cp13RemediationTask {
    id: string;
    phase: Cp13RemediationPhase;
    state: Cp13RemediationState;
    engine: string | null;
    lottery: string | null;
    period: string | null;
    gapCode: Cp13GapCode;
    title: string;
    requiredEvidence: string[];
    dependsOn: string[];
    executionAllowed: false;
}

export interface Cp13RemediationRoadmap {
    schemaVersion: '1.0.0';
    generatedAt: string;
    policy: {
        readOnly: true;
        sourceAnalysisUnchanged: true;
        tasksExecuted: false;
        profilesCreated: false;
        methodologyRatified: false;
        holdoutOpened: false;
        approvalsCreated: false;
        weightsPublished: false;
        enginesActivated: false;
        confirmatoryEligibleCombinations: 0;
    };
    summary: {
        tasks: number;
        capabilityTasks: number;
        profileTasks: number;
        methodologyTasks: number;
        confirmatoryGateTasks: number;
        blockedTasks: number;
        reviewRequiredTasks: number;
        confirmatoryEligibleCombinations: 0;
    };
    tasks: Cp13RemediationTask[];
}

const CAPABILITY_CODES: Cp13GapCode[] = [
    'SPECIALIZED_DIAGNOSTIC_ONLY',
    'RUNTIME_COMPATIBILITY_UNVERIFIED',
    'NATIVE_ADAPTER_MISSING',
    'LOTTERY_UNSUPPORTED_BY_ADAPTER'
];

const PROFILE_CODES: Cp13GapCode[] = ['PROFILE_MISSING', 'PROFILE_DRAFT', 'PROFILE_RETIRED'];

const PHASE_ORDER: Record<Cp13RemediationPhase, number> = {
    CAPABILITY: 1,
    PROFILE: 2,
    METHODOLOGY: 3,
    CONFIRMATORY_GATE: 4
};

function taskId(code: Cp13GapCode, engine: string | null, lottery: string | null, period: string | null, suffix = ''): string {
    return [code, engine ?? 'GLOBAL', lottery ?? 'GLOBAL', period ?? 'GLOBAL', suffix].filter(Boolean).join('|');
}

function capabilityEvidence(row: Cp13CoverageGapRow): string[] {
    switch (row.capabilityStatus) {
        case 'specialized-diagnostic-only':
            return [
                'Contrato nativo específico para a modalidade.',
                'Testes de integração do adaptador sem conversão de domínio ou fallback.',
                'Walk-forward independente e evidência fora da amostra antes de qualquer proposta de campanha.'
            ];
        case 'requires-runtime-check':
            return [
                'Evidência de compatibilidade do adaptador no contexto real de runtime.',
                'Testes positivos e negativos para o dataset e a modalidade.'
            ];
        case 'missing-native-adapter':
            return [
                'Adaptador nativo implementado e registrado explicitamente.',
                'Contrato de entrada/saída e testes específicos da modalidade.'
            ];
        case 'unsupported-lottery':
            return [
                'Decisão técnica documentada sobre suporte à modalidade.',
                'Se aprovado para implementação, adaptador e testes próprios; sem fallback para outro domínio.'
            ];
        case 'native-declared-supported':
            return [
                'Verificação dinâmica de compatibilidade e testes do contrato no runtime.'
            ];
    }
}

function titleFor(code: Cp13GapCode): string {
    const titles: Record<Cp13GapCode, string> = {
        SPECIALIZED_DIAGNOSTIC_ONLY: 'Evoluir protocolo diagnóstico para integração nativa específica',
        RUNTIME_COMPATIBILITY_UNVERIFIED: 'Comprovar compatibilidade no runtime',
        NATIVE_ADAPTER_MISSING: 'Implementar adaptador nativo',
        LOTTERY_UNSUPPORTED_BY_ADAPTER: 'Avaliar e implementar suporte explícito da modalidade',
        PROFILE_MISSING: 'Preparar proposta de perfil',
        PROFILE_DRAFT: 'Concluir revisão do perfil draft',
        PROFILE_RETIRED: 'Reavaliar necessidade de novo perfil',
        METHODOLOGY_PENDING: 'Resolver decisão metodológica pendente',
        CONFIRMATORY_VALIDATION_NOT_AUTHORIZED: 'Revisar gates antes de qualquer validação confirmatória'
    };
    return titles[code];
}

function assertAnalysis(analysis: Cp13ActionableGapAnalysis): void {
    if (!analysis || analysis.schemaVersion !== '1.0.0' ||
        analysis.policy?.readOnly !== true ||
        analysis.policy.sourceReportUnchanged !== true ||
        analysis.policy.trainingExecuted !== false ||
        analysis.policy.holdoutOpened !== false ||
        analysis.policy.approvalsCreated !== false ||
        analysis.policy.weightsPublished !== false ||
        analysis.policy.enginesActivated !== false ||
        analysis.policy.campaignSupportPromoted !== false ||
        analysis.policy.confirmatoryEligibleCombinations !== 0 ||
        analysis.summary.confirmatoryEligibleCombinations !== 0) {
        throw new Error('[Cp13RemediationRoadmap] Análise de lacunas não preserva os gates somente-leitura.');
    }
    if (!Array.isArray(analysis.coverageGaps) || !Array.isArray(analysis.periodGaps) ||
        !Array.isArray(analysis.pendingMethodologyDecisions)) {
        throw new Error('[Cp13RemediationRoadmap] Estrutura da análise incompleta.');
    }
}

function compareTasks(a: Cp13RemediationTask, b: Cp13RemediationTask): number {
    return PHASE_ORDER[a.phase] - PHASE_ORDER[b.phase] || a.id.localeCompare(b.id);
}

/**
 * Gera um roteiro de trabalho por lacuna. Todas as tarefas ficam não executadas.
 * O estado blocked-by-prerequisite impede que perfis avancem antes da capacidade nativa.
 */
export function buildCp13RemediationRoadmap(analysis: Cp13ActionableGapAnalysis): Cp13RemediationRoadmap {
    assertAnalysis(analysis);

    const tasks: Cp13RemediationTask[] = [];
    const ids = new Set<string>();
    const add = (task: Cp13RemediationTask) => {
        if (ids.has(task.id)) throw new Error(`[Cp13RemediationRoadmap] Tarefa duplicada: ${task.id}.`);
        ids.add(task.id);
        tasks.push(task);
    };

    const capabilityTaskByPair = new Map<string, string>();
    for (const row of analysis.coverageGaps) {
        const pair = `${row.engine}|${row.lottery}`;
        const code = row.gapCodes.find(item => CAPABILITY_CODES.includes(item));
        if (!code) continue;
        const id = taskId(code, row.engine, row.lottery, null);
        capabilityTaskByPair.set(pair, id);
        add({
            id, phase: 'CAPABILITY', state: 'not-started',
            engine: row.engine, lottery: row.lottery, period: null,
            gapCode: code, title: titleFor(code),
            requiredEvidence: capabilityEvidence(row),
            dependsOn: [], executionAllowed: false
        });
    }

    for (const row of analysis.periodGaps) {
        const code = row.gapCodes.find(item => PROFILE_CODES.includes(item));
        if (!code) continue;
        const capabilityDependency = capabilityTaskByPair.get(`${row.engine}|${row.lottery}`);
        const dependencies = capabilityDependency ? [capabilityDependency] : [];
        add({
            id: taskId(code, row.engine, row.lottery, row.period),
            phase: 'PROFILE',
            state: dependencies.length ? 'blocked-by-prerequisite' : 'review-required',
            engine: row.engine, lottery: row.lottery, period: row.period,
            gapCode: code, title: titleFor(code),
            requiredEvidence: [
                'Contrato nativo compatível e verificado para a combinação exata.',
                'Perfil versionado com parâmetros, justificativa e revisão humana documentada.'
            ],
            dependsOn: dependencies,
            executionAllowed: false
        });
    }

    for (const decision of analysis.pendingMethodologyDecisions) {
        const id = taskId('METHODOLOGY_PENDING', null, null, null, decision.key);
        add({
            id, phase: 'METHODOLOGY', state: 'review-required',
            engine: null, lottery: null, period: null,
            gapCode: 'METHODOLOGY_PENDING',
            title: `${titleFor('METHODOLOGY_PENDING')}: ${decision.key}`,
            requiredEvidence: [
                `Decisão documentada para "${decision.key}" com status ratified ou approved.`,
                'Justificativa, responsável humano, data e versão da decisão.'
            ],
            dependsOn: [], executionAllowed: false
        });
    }

    // Sempre presente: a análise não pode autorizar execução confirmatória.
    add({
        id: taskId('CONFIRMATORY_VALIDATION_NOT_AUTHORIZED', null, null, null),
        phase: 'CONFIRMATORY_GATE', state: 'blocked-by-prerequisite',
        engine: null, lottery: null, period: null,
        gapCode: 'CONFIRMATORY_VALIDATION_NOT_AUTHORIZED',
        title: titleFor('CONFIRMATORY_VALIDATION_NOT_AUTHORIZED'),
        requiredEvidence: [
            'Capacidade nativa comprovada no runtime para cada combinação pretendida.',
            'Perfis aprovados e metodologia ratificada.',
            'Protocolo confirmatório pré-registrado, controle de multiplicidade e autorização humana formal.'
        ],
        dependsOn: tasks.filter(task => task.phase !== 'CONFIRMATORY_GATE').map(task => task.id),
        executionAllowed: false
    });

    tasks.sort(compareTasks);
    const count = (phase: Cp13RemediationPhase) => tasks.filter(task => task.phase === phase).length;
    return {
        schemaVersion: '1.0.0',
        generatedAt: analysis.generatedAt,
        policy: {
            readOnly: true,
            sourceAnalysisUnchanged: true,
            tasksExecuted: false,
            profilesCreated: false,
            methodologyRatified: false,
            holdoutOpened: false,
            approvalsCreated: false,
            weightsPublished: false,
            enginesActivated: false,
            confirmatoryEligibleCombinations: 0
        },
        summary: {
            tasks: tasks.length,
            capabilityTasks: count('CAPABILITY'),
            profileTasks: count('PROFILE'),
            methodologyTasks: count('METHODOLOGY'),
            confirmatoryGateTasks: count('CONFIRMATORY_GATE'),
            blockedTasks: tasks.filter(task => task.state === 'blocked-by-prerequisite').length,
            reviewRequiredTasks: tasks.filter(task => task.state === 'review-required').length,
            confirmatoryEligibleCombinations: 0
        },
        tasks
    };
}
