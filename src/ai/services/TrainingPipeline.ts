// ============================================
// CAMINHO: src/ai/services/TrainingPipeline.ts
// DATA: 10/11/2026
// MOTIVO: Orquestrar campanhas, validar a família de hipóteses congelada e preservar evidências de treinamento e estabilidade.
// ============================================
// IMPLEMENTA:
// - Execução isolada de jobs por loteria × período × motor.
// - Normalização de identificadores antes da execução.
// - Validação exata dos jobs elegíveis contra o manifesto pré-registrado.
// - Inclusão conservadora de jobs falhos como p-value = 1 na família congelada.
// - Propagação verificável da família congelada até a avaliação de promoção.
// - Continuidade do pipeline quando um job individual falha.
// - Nenhuma publicação automática de pesos.
// ============================================

import { CsvLoader } from '../../services/CsvLoader';
import { normalizePeriod } from '../config/periods';
import {
    FrozenHypothesisFamilyManifest,
    verifyFrozenHypothesisFamily
} from './HypothesisFamilyStore';
import { StatisticalApprovalGate, PromotionAssessment, PValueHypothesis } from './StatisticalApprovalGate';
import { ConfirmatoryHolmEvidence, createConfirmatoryHolmEvidence, DEFAULT_FAMILY_ALPHA } from './ConfirmatoryHolmEvidence';
import {
    TrainingCampaign,
    TrainingCampaignConfig,
    TrainingCampaignCallbacks,
    TrainingContext,
    TrainingCampaignReport
} from './TrainingCampaign';

export interface TrainingJob<TDraw, TWeights> {
    context: TrainingContext;
    draws: readonly TDraw[];
    baselineWeights: TWeights;
    config: TrainingCampaignConfig;
    callbacks: TrainingCampaignCallbacks<TDraw, TWeights>;
}

export interface TrainingJobResult<TWeights> {
    key: string;
    context: TrainingContext;
    status: 'completed' | 'failed';
    report?: TrainingCampaignReport<TWeights>;
    /** Avaliação exploratória BY; não substitui a evidência confirmatória Holm. */
    promotionAssessment?: PromotionAssessment;
    error?: string;
}

export interface TrainingPipelineReport<TWeights> {
    startedAt: string;
    completedAt: string;
    totalJobs: number;
    completedJobs: number;
    failedJobs: number;
    candidatesPassed: number;
    candidatesRejected: number;
    /** Quantidade de hipóteses registradas antes do treino, inclusive jobs que falharam. */
    statisticalFamilySize: number;
    /** Identidade do manifesto pré-registrado usado para corrigir a família. */
    hypothesisFamilyId: string | null;
    hypothesisFamilyHash: string | null;
    /** Hipóteses sem evidência OOS utilizável; permanecem na família como p=1. */
    unavailableHypotheses: number;
    /** Único envelope Holm da família, com evidência OOS de cada hipótese concluída. */
    confirmatoryHolmEvidence: ConfirmatoryHolmEvidence | null;
    results: TrainingJobResult<TWeights>[];
}

function normalizeEngine(value: string): string {
    if (typeof value !== 'string' || !value.trim()) {
        throw new Error('[TrainingPipeline] engine é obrigatório.');
    }
    return value.trim().toLowerCase();
}

function normalizeJobIdentity(job: TrainingJob<unknown, unknown>): {
    key: string;
    lottery: string;
    period: string;
    engine: string;
    drawNumber?: 1 | 2;
    column?: 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6' | 'C7';
} {
    const lottery = CsvLoader.normalizeLotteryType(job?.context?.lottery);
    const period = normalizePeriod(job?.context?.period);
    const engine = normalizeEngine(job?.context?.engine);
    const drawNumber = job?.context?.drawNumber;
    const column = job?.context?.column;
    const monthlyFilter = job?.context?.monthlyFilter;
    if (lottery === 'duplasena' && drawNumber !== 1 && drawNumber !== 2) {
        throw new Error('[TrainingPipeline] Jobs Dupla Sena exigem drawNumber 1 ou 2.');
    }
    if (lottery !== 'duplasena' && drawNumber !== undefined) {
        throw new Error('[TrainingPipeline] drawNumber só é permitido para Dupla Sena.');
    }
    if (lottery === 'supersete' && !/^C[1-7]$/.test(column ?? '')) throw new Error('[TrainingPipeline] Jobs Super Sete exigem column C1..C7.');
    if (lottery !== 'supersete' && column !== undefined) throw new Error('[TrainingPipeline] column só é permitido para Super Sete.');
    if (monthlyFilter !== undefined) throw new Error('[TrainingPipeline] Filtros mensais foram desativados. Jobs aceitam somente 1y, 3y, 5y, 7y, 9y ou all.');
    const key = lottery === 'duplasena'
        ? `${lottery}|${period}|${engine}|${drawNumber}`
        : lottery === 'supersete'
            ? `${lottery}|${period}|${engine}|${column}`
            : `${lottery}|${period}|${engine}`;
    return { key, lottery, period, engine, ...(drawNumber === undefined ? {} : { drawNumber }), ...(column === undefined ? {} : { column }) };
}

function canonicalBaseline(value: Record<string, unknown>): string {
    // HypergeometricBaseline usa 300 como limite exato padrão quando o campo é omitido.
    const normalized = {
        populationSize: value.populationSize,
        drawnNumbers: value.drawnNumbers,
        selectedNumbers: value.selectedNumbers,
        exactCalculationMaxDraws: value.exactCalculationMaxDraws ?? 300
    };
    return JSON.stringify(normalized);
}

function validateJobsAgainstFrozenFamily(
    jobs: readonly TrainingJob<unknown, unknown>[],
    family: FrozenHypothesisFamilyManifest
): void {
    verifyFrozenHypothesisFamily(family);

    const frozenByKey = new Map(family.hypotheses.map(item => [item.key, item]));
    const eligibleByKey = new Map<string, TrainingJob<unknown, unknown>>();

    for (const job of jobs) {
        // Jobs sem baseline podem ser executados apenas em diagnóstico e não entram na família de promoção.
        if (!job?.callbacks?.chanceBaseline) continue;
        const identity = normalizeJobIdentity(job);
        if (eligibleByKey.has(identity.key)) {
            throw new Error(`[TrainingPipeline] Job elegível duplicado na família congelada: ${identity.key}.`);
        }
        const frozen = frozenByKey.get(identity.key);
        if (!frozen) {
            throw new Error(`[TrainingPipeline] Job elegível ${identity.key} não pertence à família congelada.`);
        }

        const datasetHash = job.context.dataset?.datasetHash?.toLowerCase();
        if (!datasetHash || datasetHash !== frozen.datasetHash.toLowerCase()) {
            throw new Error(`[TrainingPipeline] Hash do dataset diverge da família congelada para ${identity.key}.`);
        }
        if (job.context.dataset?.referenceDate && job.context.dataset.referenceDate !== family.referenceDate) {
            throw new Error(`[TrainingPipeline] Data de referência diverge da família congelada para ${identity.key}.`);
        }
        if (canonicalBaseline(job.callbacks.chanceBaseline as unknown as Record<string, unknown>) !==
            canonicalBaseline(frozen.chanceBaseline as unknown as Record<string, unknown>)) {
            throw new Error(`[TrainingPipeline] Baseline diverge da família congelada para ${identity.key}.`);
        }
        eligibleByKey.set(identity.key, job);
    }

    const eligibleKeys = [...eligibleByKey.keys()].sort();
    const frozenKeys = [...frozenByKey.keys()].sort();
    const unexpected = eligibleKeys.filter(key => !frozenByKey.has(key));
    if (unexpected.length > 0) {
        throw new Error(
            `[TrainingPipeline] Jobs elegíveis fora da família congelada: ${unexpected.join(', ')}.`
        );
    }
    // A família pode conter hipóteses sem job executável. Elas permanecem congeladas
    // e serão registradas como skipped/p=1, sem reduzir o denominador de Holm.
}

export class TrainingPipeline {
    /** Executa jobs explícitos, sem publicar pesos e sem interromper os demais em caso de falha. */
    static executar<TDraw, TWeights>(
        jobs: readonly TrainingJob<TDraw, TWeights>[],
        now: () => Date = () => new Date(),
        hypothesisFamily?: FrozenHypothesisFamilyManifest
    ): TrainingPipelineReport<TWeights> {
        if (!Array.isArray(jobs)) {
            throw new Error('[TrainingPipeline] jobs deve ser uma lista.');
        }
        if (hypothesisFamily) {
            validateJobsAgainstFrozenFamily(
                jobs as readonly TrainingJob<unknown, unknown>[],
                hypothesisFamily
            );
        }

        const startedAt = now().toISOString();
        const seen = new Set<string>();
        const results: TrainingJobResult<TWeights>[] = [];

        for (const job of jobs) {
            let key = 'unknown|unknown|unknown';
            try {
                const identity = normalizeJobIdentity(job as TrainingJob<unknown, unknown>);
                const { lottery, period, engine } = identity;
                const context: TrainingContext = {
                    ...job.context,
                    lottery,
                    period,
                    engine,
                    dataset: job.context.dataset ? { ...job.context.dataset } : undefined
                };
                key = identity.key;

                if (seen.has(key)) {
                    throw new Error(`[TrainingPipeline] Job duplicado: ${key}.`);
                }
                seen.add(key);

                if (!Array.isArray(job.draws)) {
                    throw new Error('[TrainingPipeline] draws deve ser uma lista.');
                }
                if (context.dataset && context.dataset.period !== period) {
                    throw new Error('[TrainingPipeline] Período do dataset diverge do período do job.');
                }

                const report = TrainingCampaign.executar(
                    job.draws,
                    context,
                    job.baselineWeights,
                    job.config,
                    job.callbacks
                );

                results.push({ key, context, status: 'completed', report });
            } catch (error) {
                results.push({
                    key,
                    context: job?.context ?? { lottery: 'unknown', period: 'unknown', engine: 'unknown' },
                    status: 'failed',
                    error: error instanceof Error ? error.message : String(error)
                });
            }
        }

        const completedAt = now().toISOString();
        const completed = results.filter(result => result.status === 'completed');
        const reports = completed.map(result => result.report!);
        const resultsByKey = new Map(results.map(result => [result.key, result]));

        // Quando existe manifesto congelado, toda hipótese registrada permanece na correção.
        // Jobs que falharam recebem p=1; o universo não encolhe depois de vistos os resultados.
        const hypotheses: PValueHypothesis[] = hypothesisFamily
            ? hypothesisFamily.hypotheses.map(definition => {
                const result = resultsByKey.get(definition.key);
                const chance = result?.status === 'completed' ? result.report?.chanceBaseline : undefined;
                return { key: definition.key, pValue: chance?.pValue ?? 1 };
            })
            : completed.flatMap(result => {
                const chance = result.report?.chanceBaseline;
                return chance ? [{ key: result.key, pValue: chance.pValue }] : [];
            });

        const adjusted = StatisticalApprovalGate.ajustarBenjaminiYekutieli(hypotheses);
        const adjustedByKey = new Map(adjusted.map(item => [item.key, item]));
        for (const result of completed) {
            const report = result.report!;
            const chance = report.chanceBaseline;
            const adjustedValue = adjustedByKey.get(result.key);
            const windows = report.stabilityWindows;
            result.promotionAssessment = StatisticalApprovalGate.assess({
                hypothesisKey: result.key,
                hypotheses,
                pValueRaw: chance?.pValue ?? null,
                pValueAdjusted: adjustedValue?.adjustedPValue ?? null,
                alpha: 0.05,
                correctionFamilySize: hypotheses.length,
                liftPerDraw: chance?.liftPerDraw ?? null,
                windows,
                minimumStabilityWindows: 3,
                minimumStabilityDrawsPerWindow: report.minimumStabilityDrawsPerWindow,
                hypothesisFamily
            });
            if (report.stabilityReasons.length > 0) {
                result.promotionAssessment.reasons.push(...report.stabilityReasons);
                result.promotionAssessment.eligible = false;
            }
        }

        const confirmatoryInputs = hypothesisFamily
            ? hypothesisFamily.hypotheses.map(definition => {
                const result = resultsByKey.get(definition.key);
                const oosEvidence = result?.status === 'completed'
                    ? result.report?.confirmatoryOosEvidence ?? null
                    : null;
                if (oosEvidence) {
                    return { key: definition.key, status: 'completed' as const, oosEvidence };
                }
                return {
                    key: definition.key,
                    status: result?.status === 'failed' ? 'failed' as const : 'skipped' as const,
                    oosEvidence: null
                };
            })
            : null;
        const confirmatoryHolmEvidence = hypothesisFamily && confirmatoryInputs
            ? createConfirmatoryHolmEvidence({
                preRegisteredFamily: hypothesisFamily,
                alpha: DEFAULT_FAMILY_ALPHA,
                hypotheses: confirmatoryInputs
            })
            : null;
        const unavailableHypotheses = hypothesisFamily
            ? confirmatoryInputs!.filter(item => item.status !== 'completed').length
            : 0;

        return {
            startedAt,
            completedAt,
            totalJobs: jobs.length,
            completedJobs: completed.length,
            failedJobs: results.length - completed.length,
            candidatesPassed: reports.filter(report => report.passed).length,
            candidatesRejected: reports.filter(report => !report.passed).length,
            statisticalFamilySize: hypotheses.length,
            hypothesisFamilyId: hypothesisFamily?.familyId ?? null,
            hypothesisFamilyHash: hypothesisFamily?.familyHash ?? null,
            unavailableHypotheses,
            confirmatoryHolmEvidence,
            results
        };
    }
}
