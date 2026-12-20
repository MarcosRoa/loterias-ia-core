// ============================================
// CAMINHO: src/ai/services/ProjectReadinessAudit.ts
// DATA: 19/11/2026
// MOTIVO: Corrigir a semântica das contagens de registro de motores e distinguir registros reais de pares auditados.
// RESPONSABILIDADE: Produzir matrizes auditáveis de motor × loteria e motor × loteria × período, sem executar treinamento.
// INTEGRAÇÕES: EngineFactory; TrainingAdapterRegistry; adaptadores de calibração; registros de perfis; registro metodológico 020-D.
// CONTRATOS: Registro na factory não prova compatibilidade com modalidade; suporte de treinamento exige declaração explícita; perfil ausente/draft nunca é elegível.
// DEPENDÊNCIAS FUTURAS: CP-14 consumirá as linhas prontas após ratificação metodológica e validação dos contratos específicos.
// RESTRIÇÕES: Somente leitura; não carrega CSV; não executa campanhas; não abre holdout; não aprova perfis; não publica pesos; não ativa motores.
// ============================================

import { normalizePeriod, PeriodKey } from '../config/periods';
import { CsvLoader } from '../../services/CsvLoader';

export type ReadinessProfileStatus = 'draft' | 'approved' | 'retired';
export type ReadinessTrainingStatus = 'declared-supported' | 'unsupported-lottery' | 'missing-adapter';
export type ReadinessProfileSource = 'campaign' | 'predictive' | 'missing';

export interface ReadinessCoverageDeclaration {
    engine: string;
    supportedLotteries: readonly string[];
}

export interface ReadinessProfile {
    engine: string;
    lottery: string;
    period: string;
    status: ReadinessProfileStatus;
}

export interface ReadinessMethodologyDecision {
    key: string;
    status: string;
    value: unknown;
}

export interface ProjectReadinessAuditInput {
    generatedAt: string;
    runtimeEngineIds: readonly string[];
    trainingEngineIds: readonly string[];
    lotteryIds: readonly string[];
    periodIds: readonly string[];
    coverage: readonly ReadinessCoverageDeclaration[];
    profiles: readonly ReadinessProfile[];
    methodologyDecisions: readonly ReadinessMethodologyDecision[];
}

export interface ProjectReadinessCoverageRow {
    engine: string;
    lottery: string;
    runtimeFactoryRegistered: boolean;
    runtimeLotteryCompatibility: 'not-proven-by-factory-catalog';
    trainingStatus: ReadinessTrainingStatus;
    trainingReason: string;
    specializedContract: string | null;
    campaignExecutionEligible: false;
}

export interface ProjectReadinessPeriodRow {
    engine: string;
    lottery: string;
    period: PeriodKey;
    profileSource: ReadinessProfileSource;
    profileStatus: ReadinessProfileStatus | 'missing';
    campaignExecutionEligible: false;
    blockers: string[];
}

export interface ProjectReadinessAuditReport {
    schemaVersion: '1.0.0';
    generatedAt: string;
    policy: {
        readOnly: true;
        trainingExecuted: false;
        confirmatoryCampaignExecuted: false;
        holdoutOpened: false;
        approvalsCreated: false;
        weightsPublished: false;
        enginesActivated: false;
    };
    scope: {
        lotteries: string[];
        runtimeEngines: string[];
        trainingEngines: string[];
        periods: PeriodKey[];
        lotteryEngineCombinations: number;
        lotteryEnginePeriodCombinations: number;
    };
    summary: {
        /** Quantidade real de engines distintas registradas na factory. */
        runtimeFactoryRegistrations: number;
        /** Quantidade de pares engine × loteria inspecionados na matriz. */
        runtimeEngineLotteryPairsAudited: number;
        declaredTrainingSupported: number;
        unsupportedTrainingCombinations: number;
        missingTrainingAdapters: number;
        campaignProfilesDraft: number;
        campaignProfilesApproved: number;
        campaignProfilesRetired: number;
        campaignProfilesMissing: number;
        methodologyDecisionsPending: number;
        methodologyDecisionsRatified: number;
        confirmatoryEligibleCombinations: 0;
    };
    methodology: {
        decisions: ReadinessMethodologyDecision[];
        status: 'pending-human-ratification' | 'ratified';
    };
    coverage: ProjectReadinessCoverageRow[];
    periodMatrix: ProjectReadinessPeriodRow[];
    explicitSpecializedContracts: Record<string, string>;
    conclusions: string[];
}

const SPECIALIZED_CONTRACTS: Readonly<Record<string, string>> = {
    duplasena: 'Agrupamento e avaliação separados do primeiro e segundo sorteios do mesmo concurso.',
    lotomania: 'Validação de aposta de 50 números e avaliação correta de premiação por zero acertos.',
    timemania: 'Modelagem e avaliação do Time do Coração, além das dezenas.',
    milionaria: 'Modelagem e avaliação dos dois trevos, além das dezenas.',
    loteca: 'Prognóstico esportivo por partida e posições de resultado; não usar adaptador numérico genérico.',
    diadesorte: 'Modelagem e avaliação do Mês da Sorte, além das dezenas.',
    supersete: 'Treinamento, geração e avaliação posicionais independentes por coluna.'
};

function canonicalId(value: string, label: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`[ProjectReadinessAudit] ${label} vazio ou inválido.`);
    return value.trim().toLowerCase();
}

function uniqueCanonical(values: readonly string[], label: string): string[] {
    if (!Array.isArray(values) || values.length === 0) throw new Error(`[ProjectReadinessAudit] ${label} deve conter ao menos um item.`);
    const normalized = values.map(value => canonicalId(value, label));
    if (new Set(normalized).size !== normalized.length) throw new Error(`[ProjectReadinessAudit] ${label} contém duplicidade após normalização.`);
    return normalized;
}

function validateTimestamp(value: string): void {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(Date.parse(value))) {
        throw new Error('[ProjectReadinessAudit] generatedAt deve ser timestamp ISO válido.');
    }
}

function profileKey(engine: string, lottery: string, period: string): string {
    return `${engine}|${lottery}|${period}`;
}

/** Gera auditoria determinística a partir de catálogos e perfis já existentes. */
export function buildProjectReadinessAudit(input: ProjectReadinessAuditInput): ProjectReadinessAuditReport {
    if (!input || typeof input !== 'object') throw new Error('[ProjectReadinessAudit] Entrada obrigatória.');
    validateTimestamp(input.generatedAt);
    const runtimeEngines = uniqueCanonical(input.runtimeEngineIds, 'runtimeEngineIds').sort();
    const trainingEngines = uniqueCanonical(input.trainingEngineIds, 'trainingEngineIds').sort();
    const lotteries = uniqueCanonical(input.lotteryIds, 'lotteryIds').map(value => CsvLoader.normalizeLotteryType(value)).sort();
    const periods = uniqueCanonical(input.periodIds, 'periodIds').map(value => normalizePeriod(value)).sort((a, b) => a.localeCompare(b));
    if (new Set(lotteries).size !== lotteries.length) throw new Error('[ProjectReadinessAudit] lotteryIds duplicadas após normalização.');
    if (new Set(periods).size !== periods.length) throw new Error('[ProjectReadinessAudit] periodIds duplicados após normalização.');

    const coverageByEngine = new Map<string, Set<string>>();
    for (const declaration of input.coverage) {
        const engine = canonicalId(declaration.engine, 'coverage.engine');
        if (coverageByEngine.has(engine)) throw new Error(`[ProjectReadinessAudit] Declaração de cobertura duplicada: ${engine}.`);
        const supported = uniqueCanonical(declaration.supportedLotteries, `coverage.${engine}.supportedLotteries`)
            .map(value => CsvLoader.normalizeLotteryType(value));
        if (new Set(supported).size !== supported.length) throw new Error(`[ProjectReadinessAudit] Modalidades duplicadas em ${engine}.`);
        coverageByEngine.set(engine, new Set(supported));
    }

    const profilesByKey = new Map<string, ReadinessProfile>();
    for (const profile of input.profiles) {
        const engine = canonicalId(profile.engine, 'profile.engine');
        const lottery = CsvLoader.normalizeLotteryType(profile.lottery);
        const period = normalizePeriod(profile.period);
        if (!['draft', 'approved', 'retired'].includes(profile.status)) throw new Error(`[ProjectReadinessAudit] Status de perfil inválido: ${String(profile.status)}.`);
        const key = profileKey(engine, lottery, period);
        if (profilesByKey.has(key)) throw new Error(`[ProjectReadinessAudit] Perfil duplicado: ${key}.`);
        profilesByKey.set(key, { engine, lottery, period, status: profile.status });
    }

    const decisionKeys = new Set<string>();
    const decisions = input.methodologyDecisions.map(decision => {
        const key = canonicalId(decision.key, 'methodologyDecision.key');
        if (decisionKeys.has(key)) throw new Error(`[ProjectReadinessAudit] Decisão metodológica duplicada: ${key}.`);
        decisionKeys.add(key);
        if (typeof decision.status !== 'string' || !decision.status.trim()) throw new Error(`[ProjectReadinessAudit] Status metodológico ausente: ${key}.`);
        return { key, status: decision.status.trim().toLowerCase(), value: decision.value ?? null };
    });

    const coverage: ProjectReadinessCoverageRow[] = [];
    for (const engine of runtimeEngines) {
        const declared = coverageByEngine.get(engine);
        for (const lottery of lotteries) {
            const hasTrainingAdapter = trainingEngines.includes(engine) && declared !== undefined;
            const supported = hasTrainingAdapter && declared!.has(lottery);
            const trainingStatus: ReadinessTrainingStatus = !hasTrainingAdapter
                ? 'missing-adapter'
                : supported ? 'declared-supported' : 'unsupported-lottery';
            const reason = trainingStatus === 'declared-supported'
                ? 'O contrato do adaptador declara suporte; isso não equivale a validação confirmatória ou compatibilidade de runtime.'
                : trainingStatus === 'missing-adapter'
                    ? 'Não há adaptador de treinamento registrado e declarado para este motor.'
                    : `O adaptador não declara suporte a ${lottery}; não presumir compatibilidade.`;
            coverage.push({
                engine,
                lottery,
                runtimeFactoryRegistered: true,
                runtimeLotteryCompatibility: 'not-proven-by-factory-catalog',
                trainingStatus,
                trainingReason: reason,
                specializedContract: SPECIALIZED_CONTRACTS[lottery] ?? null,
                campaignExecutionEligible: false
            });
        }
    }

    const periodMatrix: ProjectReadinessPeriodRow[] = [];
    for (const engine of runtimeEngines) {
        for (const lottery of lotteries) {
            for (const period of periods) {
                const profile = profilesByKey.get(profileKey(engine, lottery, period));
                const source: ReadinessProfileSource = !profile ? 'missing' : engine === 'predictive' ? 'predictive' : 'campaign';
                const blockers = ['CP-13 é auditoria de prontidão; campanhas confirmatórias não são executadas neste checkpoint.'];
                if (!profile) blockers.push('Perfil pré-registrado ausente para a combinação exata.');
                else if (profile.status !== 'approved') blockers.push(`Perfil está em status ${profile.status}; aprovação explícita ausente.`);
                const coverageRow = coverage.find(row => row.engine === engine && row.lottery === lottery);
                if (!coverageRow || coverageRow.trainingStatus !== 'declared-supported') blockers.push('Suporte de treinamento não está declarado para a combinação.');
                if (SPECIALIZED_CONTRACTS[lottery]) blockers.push('Contrato específico da modalidade precisa de implementação e validação próprias.');
                periodMatrix.push({
                    engine, lottery, period,
                    profileSource: source,
                    profileStatus: profile?.status ?? 'missing',
                    campaignExecutionEligible: false,
                    blockers
                });
            }
        }
    }

    const countCoverage = (status: ReadinessTrainingStatus) => coverage.filter(row => row.trainingStatus === status).length;
    const profileCounts = {
        draft: periodMatrix.filter(row => row.profileStatus === 'draft').length,
        approved: periodMatrix.filter(row => row.profileStatus === 'approved').length,
        retired: periodMatrix.filter(row => row.profileStatus === 'retired').length,
        missing: periodMatrix.filter(row => row.profileStatus === 'missing').length
    };
    const pending = decisions.filter(decision => decision.status !== 'ratified' && decision.status !== 'approved').length;
    const ratified = decisions.length - pending;

    return {
        schemaVersion: '1.0.0',
        generatedAt: input.generatedAt,
        policy: {
            readOnly: true,
            trainingExecuted: false,
            confirmatoryCampaignExecuted: false,
            holdoutOpened: false,
            approvalsCreated: false,
            weightsPublished: false,
            enginesActivated: false
        },
        scope: {
            lotteries,
            runtimeEngines,
            trainingEngines,
            periods,
            lotteryEngineCombinations: coverage.length,
            lotteryEnginePeriodCombinations: periodMatrix.length
        },
        summary: {
            runtimeFactoryRegistrations: runtimeEngines.length,
            runtimeEngineLotteryPairsAudited: coverage.length,
            declaredTrainingSupported: countCoverage('declared-supported'),
            unsupportedTrainingCombinations: countCoverage('unsupported-lottery'),
            missingTrainingAdapters: countCoverage('missing-adapter'),
            campaignProfilesDraft: profileCounts.draft,
            campaignProfilesApproved: profileCounts.approved,
            campaignProfilesRetired: profileCounts.retired,
            campaignProfilesMissing: profileCounts.missing,
            methodologyDecisionsPending: pending,
            methodologyDecisionsRatified: ratified,
            confirmatoryEligibleCombinations: 0
        },
        methodology: {
            decisions,
            status: pending === 0 && decisions.length > 0 ? 'ratified' : 'pending-human-ratification'
        },
        coverage,
        periodMatrix,
        explicitSpecializedContracts: { ...SPECIALIZED_CONTRACTS },
        conclusions: [
            `A EngineFactory registra ${runtimeEngines.length} motores distintos; ${coverage.length} pares motor × loteria são auditados separadamente.`,
            'Registro na EngineFactory comprova existência do motor, não compatibilidade com cada modalidade.',
            'Somente a lista supportedLotteries do adaptador comprova suporte declarado de treinamento; não comprova eficácia nem prontidão confirmatória.',
            'A matriz de campanha de 144 perfis cobre apenas 3 loterias × 8 motores × 6 períodos; os 18 perfis predictive cobrem 3 loterias × 6 períodos.',
            'A cobertura integral de referência é 10 loterias × 9 motores × 6 períodos = 540 combinações; perfis ausentes permanecem ausentes e não são sintetizados.',
            'Nenhuma combinação é elegível para campanha confirmatória até ratificação metodológica, perfil individual completo, contrato de modalidade e gates anteriores.'
        ]
    };
}
