// CP-13 — PLANO DE FECHAMENTO COM CRITÉRIOS OBJETIVOS
// Acrescenta prioridade e critérios de aceite às tarefas do roadmap; não certifica conclusão.

import {
    Cp13RemediationRoadmap,
    Cp13RemediationTask,
    Cp13RemediationPhase
} from './Cp13RemediationRoadmap';
import { Cp13GapCode } from './Cp13ActionableGapAnalysis';

export type Cp13RemediationPriority = 'P0' | 'P1' | 'P2';

export interface Cp13ClosureCriterion {
    id: string;
    description: string;
    evidenceRequired: string;
}

export interface Cp13ClosurePlanItem {
    taskId: string;
    priority: Cp13RemediationPriority;
    phase: Cp13RemediationPhase;
    state: Cp13RemediationTask['state'];
    engine: string | null;
    lottery: string | null;
    period: string | null;
    gapCode: Cp13GapCode;
    title: string;
    dependsOn: string[];
    criteria: Cp13ClosureCriterion[];
    closureRequiresHumanReview: true;
    executionAllowed: false;
}

export interface Cp13RemediationClosurePlan {
    schemaVersion: '1.0.0';
    generatedAt: string;
    policy: {
        readOnly: true;
        sourceRoadmapUnchanged: true;
        completionDeclared: false;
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
        items: number;
        p0: number;
        p1: number;
        p2: number;
        blocked: number;
        humanReviewRequired: number;
        confirmatoryEligibleCombinations: 0;
    };
    items: Cp13ClosurePlanItem[];
}

const CRITERIA: Record<Cp13GapCode, Cp13ClosureCriterion[]> = {
    SPECIALIZED_DIAGNOSTIC_ONLY: [
        { id: 'native-contract', description: 'Contrato nativo preserva a estrutura real da modalidade e suas identidades posicionais.', evidenceRequired: 'Contrato tipado, validações de domínio e testes de casos válidos/inválidos.' },
        { id: 'native-integration', description: 'Adaptador integrado ao fluxo nativo sem achatamento, conversão indevida ou fallback.', evidenceRequired: 'Teste de integração do runner e evidência de registro explícito.' },
        { id: 'independent-evaluation', description: 'Walk-forward independente não apresenta vazamento temporal e compara baseline pré-definido.', evidenceRequired: 'Relatório reproduzível com fingerprints, cortes temporais e métricas por janela.' }
    ],
    RUNTIME_COMPATIBILITY_UNVERIFIED: [
        { id: 'runtime-positive', description: 'Runtime aceita datasets válidos da combinação exata.', evidenceRequired: 'Teste de integração executado no mesmo caminho de runtime usado em produção.' },
        { id: 'runtime-negative', description: 'Runtime rejeita dataset incompatível sem fallback silencioso.', evidenceRequired: 'Testes negativos e logs de erro tipado.' },
        { id: 'contract-fidelity', description: 'A saída preserva domínio, cardinalidade e semântica da modalidade.', evidenceRequired: 'Asserções de contrato para entrada e saída.' }
    ],
    NATIVE_ADAPTER_MISSING: [
        { id: 'adapter-implemented', description: 'Adaptador nativo implementado para o motor e modalidade exatos.', evidenceRequired: 'Código versionado e registro explícito no catálogo nativo.' },
        { id: 'adapter-contract', description: 'Contrato de dados e saída validado.', evidenceRequired: 'Testes unitários e integração positivos/negativos.' },
        { id: 'no-fallback', description: 'Ausência de conversão para outro domínio ou fallback genérico.', evidenceRequired: 'Teste que demonstra falha explícita para domínio não suportado.' }
    ],
    LOTTERY_UNSUPPORTED_BY_ADAPTER: [
        { id: 'support-decision', description: 'Decisão técnica formal define se a modalidade será suportada.', evidenceRequired: 'Registro de decisão com escopo, responsável e justificativa.' },
        { id: 'explicit-support', description: 'Se aprovado, suporte é implementado e declarado explicitamente.', evidenceRequired: 'Adaptador/catalog declaration e testes específicos.' },
        { id: 'domain-isolation', description: 'Não há fallback para modalidade de domínio diferente.', evidenceRequired: 'Teste negativo de incompatibilidade.' }
    ],
    PROFILE_MISSING: [
        { id: 'profile-proposal', description: 'Proposta de perfil corresponde exatamente a motor, modalidade e período.', evidenceRequired: 'Arquivo de perfil versionado com parâmetros e justificativa.' },
        { id: 'profile-validation', description: 'Parâmetros respeitam contratos, suficiência amostral e limites do motor.', evidenceRequired: 'Relatório de validação de esquema e suficiência.' },
        { id: 'human-approval', description: 'Perfil é revisado por pessoa autorizada antes de uso operacional.', evidenceRequired: 'Registro formal de revisão/aprovação; não basta estado draft.' }
    ],
    PROFILE_DRAFT: [
        { id: 'draft-review', description: 'Todos os parâmetros e metadados do perfil draft foram revisados.', evidenceRequired: 'Checklist de revisão assinado e versão imutável do perfil.' },
        { id: 'profile-validation', description: 'Perfil passa validação de esquema, domínio e suficiência amostral.', evidenceRequired: 'Relatório de validação reproduzível.' },
        { id: 'human-approval', description: 'Aprovação humana formal registrada.', evidenceRequired: 'Ledger de autorização com identidade autorizada, data e hash da versão.' }
    ],
    PROFILE_RETIRED: [
        { id: 'retirement-review', description: 'Motivo da aposentadoria e necessidade de substituição foram avaliados.', evidenceRequired: 'Registro de decisão que referencia o perfil retired.' },
        { id: 'replacement-profile', description: 'Se necessário, novo perfil é criado como nova versão, sem reativação automática.', evidenceRequired: 'Novo perfil versionado e validação completa.' },
        { id: 'human-approval', description: 'Novo perfil recebe revisão humana formal.', evidenceRequired: 'Registro formal de aprovação ligado ao hash da versão.' }
    ],
    METHODOLOGY_PENDING: [
        { id: 'decision-record', description: 'Decisão metodológica contém definição operacional, justificativa e escopo.', evidenceRequired: 'Documento de decisão versionado.' },
        { id: 'impact-analysis', description: 'Impacto sobre métricas, baseline, multiplicidade e critérios de promoção foi avaliado.', evidenceRequired: 'Análise de impacto reproduzível e referências aos protocolos afetados.' },
        { id: 'ratification', description: 'Decisão é ratificada por responsável humano autorizado.', evidenceRequired: 'Ledger de ratificação com responsável, data e hash da decisão.' }
    ],
    CONFIRMATORY_VALIDATION_NOT_AUTHORIZED: [
        { id: 'native-capability', description: 'Todas as combinações pretendidas possuem compatibilidade nativa verificada.', evidenceRequired: 'Matriz de capacidade atualizada e testes de runtime aprovados.' },
        { id: 'profiles-approved', description: 'Todos os perfis exatos estão aprovados e versionados.', evidenceRequired: 'Auditoria de perfis e ledger de aprovação.' },
        { id: 'methodology-ratified', description: 'Decisões metodológicas aplicáveis estão ratificadas.', evidenceRequired: 'Ledger metodológico completo.' },
        { id: 'preregistered-protocol', description: 'Protocolo confirmatório, baseline, métricas, multiplicidade e holdout estão pré-registrados antes da abertura.', evidenceRequired: 'Protocolo imutável e autorização humana formal específica.' }
    ]
};

function priority(task: Cp13RemediationTask): Cp13RemediationPriority {
    if (task.phase === 'CAPABILITY') return 'P0';
    if (task.phase === 'PROFILE' || task.phase === 'METHODOLOGY') return 'P1';
    return 'P2';
}

function assertRoadmap(roadmap: Cp13RemediationRoadmap): void {
    if (!roadmap || roadmap.schemaVersion !== '1.0.0' ||
        roadmap.policy?.readOnly !== true ||
        roadmap.policy.sourceAnalysisUnchanged !== true ||
        roadmap.policy.tasksExecuted !== false ||
        roadmap.policy.profilesCreated !== false ||
        roadmap.policy.methodologyRatified !== false ||
        roadmap.policy.holdoutOpened !== false ||
        roadmap.policy.approvalsCreated !== false ||
        roadmap.policy.weightsPublished !== false ||
        roadmap.policy.enginesActivated !== false ||
        roadmap.policy.confirmatoryEligibleCombinations !== 0 ||
        roadmap.summary.confirmatoryEligibleCombinations !== 0 ||
        !Array.isArray(roadmap.tasks)) {
        throw new Error('[Cp13RemediationClosurePlan] Roadmap não preserva os gates somente-leitura.');
    }
}

function compare(a: Cp13ClosurePlanItem, b: Cp13ClosurePlanItem): number {
    const rank: Record<Cp13RemediationPriority, number> = { P0: 0, P1: 1, P2: 2 };
    return rank[a.priority] - rank[b.priority] || a.taskId.localeCompare(b.taskId);
}

/** Deriva critérios objetivos de aceite. Não marca tarefa como concluída nem valida evidências. */
export function buildCp13RemediationClosurePlan(roadmap: Cp13RemediationRoadmap): Cp13RemediationClosurePlan {
    assertRoadmap(roadmap);
    const seen = new Set<string>();
    const items = roadmap.tasks.map(task => {
        if (!task || typeof task.id !== 'string' || !task.id.trim() || seen.has(task.id)) {
            throw new Error('[Cp13RemediationClosurePlan] Tarefa inválida ou ID duplicado.');
        }
        seen.add(task.id);
        const criteria = CRITERIA[task.gapCode];
        if (!criteria) throw new Error(`[Cp13RemediationClosurePlan] Código de lacuna sem critérios: ${task.gapCode}.`);
        if (!Array.isArray(task.dependsOn) || task.dependsOn.some(id => !roadmap.tasks.some(candidate => candidate.id === id))) {
            throw new Error(`[Cp13RemediationClosurePlan] Dependência ausente para ${task.id}.`);
        }
        return {
            taskId: task.id,
            priority: priority(task),
            phase: task.phase,
            state: task.state,
            engine: task.engine,
            lottery: task.lottery,
            period: task.period,
            gapCode: task.gapCode,
            title: task.title,
            dependsOn: [...task.dependsOn],
            criteria: criteria.map(criterion => ({ ...criterion })),
            closureRequiresHumanReview: true as const,
            executionAllowed: false as const
        };
    });
    items.sort(compare);
    const count = (p: Cp13RemediationPriority) => items.filter(item => item.priority === p).length;
    return {
        schemaVersion: '1.0.0',
        generatedAt: roadmap.generatedAt,
        policy: {
            readOnly: true,
            sourceRoadmapUnchanged: true,
            completionDeclared: false,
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
            items: items.length,
            p0: count('P0'),
            p1: count('P1'),
            p2: count('P2'),
            blocked: items.filter(item => item.state === 'blocked-by-prerequisite').length,
            humanReviewRequired: items.filter(item => item.closureRequiresHumanReview).length,
            confirmatoryEligibleCombinations: 0
        },
        items
    };
}
