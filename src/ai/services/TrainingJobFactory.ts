// CP-13 — CONTINUIDADE DA INTEGRAÇÃO DAS DEZ LOTERIAS
// CAMINHO: src/ai/services/TrainingJobFactory.ts
// DATA: 18/11/2026
// MOTIVO: Integrar avaliação compartilhada de extras e diagnóstico de zero acertos ao callback de avaliação de cada job.
// RESPONSABILIDADE: Anexar evidência de dimensões auxiliares usando apenas o histórico anterior e manter a métrica primária inalterada.
// INTEGRAÇÕES: Todos os nove adaptadores declarados; NumericalAuxiliaryDimensionEvaluator; TrainingCampaign.
// CONTRATOS: GameExtras é a fonte compartilhada para Time do Coração, trevos e Mês da Sorte; Lotomania registra zero-hit separadamente.
// DEPENDÊNCIAS FUTURAS: Persistência e consumo dos diagnósticos em relatórios OOS e bundles.
// RESTRIÇÕES: Não executa campanhas por si; não cria score composto, aprovação ou publicação.
// ============================================================
// ============================================
// CAMINHO: src/ai/services/TrainingJobFactory.ts
// DATA: 12/11/2026
// MOTIVO: Acrescentar contrato genérico de calibração OOS por adaptador, preservando o contrato preditivo legado e os adaptadores existentes.
// ============================================
// IMPLEMENTA:
// - Mantém a preparação cronológica dos jobs e os contratos anteriores.
// - Permite que adaptadores declarem a configuração específica para calibração OOS.
// - Não altera a divisão de treino/validação nem executa calibração nesta fábrica.
// ============================================
import { CsvLoader } from '../../services/CsvLoader';
import { normalizePeriod, PERIOD_KEYS, PeriodKey } from '../config/periods';
import { HypergeometricBaselineConfig } from './HypergeometricBaseline';
import { AdaptiveCalibrationConfig } from './AdaptiveCalibration';
import { EngineProbabilityScore } from './EngineProbabilityCalibrationRunner';
import {
    TrainingDatasetFactory,
    TrainingDatasetLoader,
    TrainingDatasetReport,
    TrainingDraw
} from './TrainingDatasetFactory';
import { TrainingJob, TrainingPipeline } from './TrainingPipeline';
import {
    EvaluationResult,
    TrainingCampaignCallbacks,
    TrainingCampaignConfig,
    TrainingContext
} from './TrainingCampaign';
import { evaluateAuxiliaryDimensions } from './NumericalAuxiliaryDimensionEvaluator';

export interface EngineProbabilityCalibrationAdapterConfig<TWeights> {
    /** Domínio completo, estável e não posicional de entidades do motor. */
    entityIds: readonly string[];
    /** Scorer real do motor; recebe apenas histórico anterior ao alvo e pesos congelados. */
    scoreHistory: (
        history: readonly TrainingDraw[],
        weights: TWeights,
        context: TrainingContext
    ) => readonly EngineProbabilityScore[];
    /** Define se a entidade ocorreu no alvo, sem alterar o alvo nem o histórico. */
    occurred: (target: TrainingDraw, entityId: string) => boolean;
    dimension?: string;
    minTrainingDraws?: number;
}

export interface NativeTrainingAdapter<TWeights> {
    /** Identificador que deve coincidir com o motor do registro de pesos. */
    engine: string;
    /** Protocolo temporal obrigatório; cada adapter deve usar janela expanding-window. */
    evaluationProtocol: 'expanding-window';
    /** Lista declarativa opcional; supports() continua sendo a validação efetiva. */
    supportedLotteries?: readonly string[];
    /** Retorna false quando o adaptador não modela corretamente a modalidade/contexto. */
    supports?(context: TrainingContext): boolean;
    /** Explica por que a combinação não é suportada. */
    getUnsupportedReason?(context: TrainingContext): string;
    getBaseline(context: TrainingContext): TWeights;
    train(draws: readonly TrainingDraw[], context: TrainingContext): TWeights;
    /**
     * Deve avaliar cronologicamente: para cada alvo, usa treino + validações anteriores,
     * prevê antes de acessar o alvo e só então pontua. Modalidades com vários resultados
     * por concurso devem agrupá-los em uma unidade posicional antes desta avaliação.
     */
    evaluate(
        draws: readonly TrainingDraw[],
        weights: TWeights,
        context: TrainingContext,
        trainingDraws?: readonly TrainingDraw[]
    ): EvaluationResult;
    validateWeights(weights: TWeights, context: TrainingContext): void;
    getCampaignConfig(context: TrainingContext): TrainingCampaignConfig;
    /** Configuração do acaso por modalidade. Sem esta configuração, o job não pode promover pesos. */
    getChanceBaselineConfig?(context: TrainingContext): HypergeometricBaselineConfig;
    /** Configuração necessária para calibrar probabilidades após o treinamento, em segmentos OOS independentes. */
    getProbabilityCalibrationConfig?(context: TrainingContext): Omit<AdaptiveCalibrationConfig, 'loteria'>;
    /** Contrato genérico OOS para motores com scorer e domínio próprios. */
    getEngineProbabilityCalibrationConfig?(context: TrainingContext): EngineProbabilityCalibrationAdapterConfig<TWeights>;
}

export interface TrainingJobFactoryOptions {
    lotteries: string[];
    periods?: Array<string | number>;
    engines: string[];
    referenceDate: Date;
    /** Data de referência derivada do último concurso de cada CSV; prevalece sobre referenceDate global. */
    referenceDates?: Readonly<Record<string, Date>>;
    loader?: TrainingDatasetLoader;
}

export type TrainingCombinationStatus =
    | 'prepared'
    | 'missing-adapter'
    | 'unsupported-lottery'
    | 'adapter-mismatch'
    | 'dataset-failed'
    | 'adapter-preparation-failed'
    | 'insufficient-history'
    | 'insufficient-data';

export interface TrainingCombinationCoverage {
    lottery: string;
    period: PeriodKey;
    engine: string;
    status: TrainingCombinationStatus;
    reason?: string;
}

export interface TrainingCoverageSummary {
    requested: number;
    prepared: number;
    missingAdapter: number;
    unsupportedLottery: number;
    adapterMismatch: number;
    datasetFailed: number;
    adapterPreparationFailed: number;
    insufficientHistory: number;
    insufficientData: number;
}

export interface PreparedTrainingJobs<TWeights> {
    jobs: TrainingJob<TrainingDraw, TWeights>[];
    /** Mantido para compatibilidade; contém todas as combinações não preparadas. */
    skipped: Array<{ lottery: string; period: string; engine: string; reason: string }>;
    /** Uma entrada para cada combinação solicitada, inclusive as não suportadas. */
    coverage: TrainingCombinationCoverage[];
    coverageSummary: TrainingCoverageSummary;
}

function normalizeEngine(value: string): string {
    if (typeof value !== 'string' || !value.trim()) {
        throw new Error('[TrainingJobFactory] engine é obrigatório.');
    }
    return value.trim().toLowerCase();
}

function toTrainingContextDataset(report: TrainingDatasetReport) {
    return {
        period: report.period,
        referenceDate: report.referenceDate,
        startDate: report.startDate,
        endDate: report.endDate,
        sourceDraws: report.sourceDraws,
        selectedDraws: report.selectedDraws,
        firstDate: report.firstDate,
        lastDate: report.lastDate,
        datasetHash: report.datasetHash
    };
}

function summarizeCoverage(coverage: readonly TrainingCombinationCoverage[]): TrainingCoverageSummary {
    const count = (status: TrainingCombinationStatus) =>
        coverage.filter(item => item.status === status).length;

    return {
        requested: coverage.length,
        prepared: count('prepared'),
        missingAdapter: count('missing-adapter'),
        unsupportedLottery: count('unsupported-lottery'),
        adapterMismatch: count('adapter-mismatch'),
        datasetFailed: count('dataset-failed'),
        adapterPreparationFailed: count('adapter-preparation-failed'),
        insufficientHistory: count('insufficient-history'),
        insufficientData: count('insufficient-data')
    };
}

export class TrainingJobFactory {
    /** Gera jobs somente para combinações com adaptador nativo explicitamente compatível. */
    static preparar<TWeights>(
        options: TrainingJobFactoryOptions,
        adapters: ReadonlyMap<string, NativeTrainingAdapter<TWeights>>
    ): PreparedTrainingJobs<TWeights> {
        if (!options || !Array.isArray(options.lotteries) || options.lotteries.length === 0) {
            throw new Error('[TrainingJobFactory] Informe ao menos uma loteria.');
        }
        if (!Array.isArray(options.engines) || options.engines.length === 0) {
            throw new Error('[TrainingJobFactory] Informe ao menos um motor.');
        }
        if (!(options.referenceDate instanceof Date) || Number.isNaN(options.referenceDate.getTime())) {
            throw new Error('[TrainingJobFactory] referenceDate inválida.');
        }
        if (adapters == null || typeof adapters.get !== 'function') {
            throw new Error('[TrainingJobFactory] adapters deve ser um Map de adaptadores.');
        }

        const periods = (options.periods ?? [...PERIOD_KEYS]).map(period => normalizePeriod(period));
        const uniquePeriods = [...new Set<PeriodKey>(periods)];
        if (uniquePeriods.length === 0) {
            throw new Error('[TrainingJobFactory] Informe ao menos um período.');
        }

        const lotteries = [...new Set(options.lotteries.map(lottery =>
            CsvLoader.normalizeLotteryType(lottery)
        ))];
        const engines = [...new Set(options.engines.map(normalizeEngine))];
        const jobs: TrainingJob<TrainingDraw, TWeights>[] = [];
        const coverage: TrainingCombinationCoverage[] = [];
        const skipped: PreparedTrainingJobs<TWeights>['skipped'] = [];
        const datasetCache = new Map<string, TrainingDatasetReport>();

        for (const lottery of lotteries) {
            for (const period of uniquePeriods) {
                const compatibleAdapters: Array<{
                    engine: string;
                    adapter: NativeTrainingAdapter<TWeights>;
                }> = [];

                // Resolve a cobertura antes de carregar o CSV. Combinações explicitamente
                // não suportadas não disparam leitura ou treinamento acidental.
                for (const engine of engines) {
                    const adapter = adapters.get(engine);
                    if (!adapter) {
                        const reason = `Nenhum adaptador nativo registrado para o motor "${engine}".`;
                        coverage.push({ lottery, period, engine, status: 'missing-adapter', reason });
                        skipped.push({ lottery, period, engine, reason });
                        continue;
                    }
                    if (adapter.evaluationProtocol !== 'expanding-window') {
                        const reason = `O adaptador "${engine}" não declara evaluationProtocol="expanding-window".`;
                        coverage.push({ lottery, period, engine, status: 'adapter-mismatch', reason });
                        skipped.push({ lottery, period, engine, reason });
                        continue;
                    }
                    if (normalizeEngine(adapter.engine) !== engine) {
                        const reason = `Identificador do adaptador "${adapter.engine}" não corresponde ao motor solicitado.`;
                        coverage.push({ lottery, period, engine, status: 'adapter-mismatch', reason });
                        skipped.push({ lottery, period, engine, reason });
                        continue;
                    }

                    const supportContext: TrainingContext = { lottery, period, engine };
                    try {
                        const declaredLotteries = adapter.supportedLotteries?.map(item =>
                            CsvLoader.normalizeLotteryType(item)
                        );
                        const declaredUnsupported = Boolean(
                            declaredLotteries && !declaredLotteries.includes(lottery)
                        );
                        const callbackUnsupported = Boolean(
                            adapter.supports && !adapter.supports(supportContext)
                        );

                        if (declaredUnsupported || callbackUnsupported) {
                            const reason = adapter.getUnsupportedReason?.(supportContext) ??
                                `O adaptador "${engine}" não oferece suporte declarado à loteria "${lottery}".`;
                            coverage.push({ lottery, period, engine, status: 'unsupported-lottery', reason });
                            skipped.push({ lottery, period, engine, reason });
                            continue;
                        }
                    } catch (error) {
                        const reason = error instanceof Error ? error.message : String(error);
                        coverage.push({ lottery, period, engine, status: 'adapter-preparation-failed', reason });
                        skipped.push({ lottery, period, engine, reason });
                        continue;
                    }

                    compatibleAdapters.push({ engine, adapter });
                }

                if (compatibleAdapters.length === 0) continue;

                let report: TrainingDatasetReport;
                const datasetKey = `${lottery}|${period}`;
                try {
                    if (!datasetCache.has(datasetKey)) {
                        const lotteryReferenceDate = options.referenceDates?.[lottery] ?? options.referenceDate;
                        datasetCache.set(
                            datasetKey,
                            TrainingDatasetFactory.criar(
                                lottery,
                                period,
                                lotteryReferenceDate,
                                options.loader
                            )
                        );
                    }
                    report = datasetCache.get(datasetKey)!;
                } catch (error) {
                    const reason = error instanceof Error ? error.message : String(error);
                    for (const { engine } of compatibleAdapters) {
                        coverage.push({ lottery, period, engine, status: 'dataset-failed', reason });
                        skipped.push({ lottery, period, engine, reason });
                    }
                    continue;
                }

                if (report.eligibility && report.eligibility !== 'eligible') {
                    const unavailableStatus: TrainingCombinationStatus = report.eligibility === 'insufficient-history'
                        ? 'insufficient-history'
                        : 'insufficient-data';
                    const reason = report.eligibility === 'insufficient-history'
                        ? `Período ${period} indisponível para ${lottery}: o CSV começa em ${report.historyFirstDate ?? 'data não identificada'} e a janela integral exige início em ${report.startDate ?? 'data não identificada'}. Disponibilidade prevista: ${report.minimumAvailableDate ?? 'a determinar'}. Nenhum treinamento ou candidato foi criado.`
                        : `Período ${period} sem dados suficientes para ${lottery}; nenhum treinamento ou candidato foi criado.`;
                    for (const { engine } of compatibleAdapters) {
                        coverage.push({ lottery, period, engine, status: unavailableStatus, reason });
                        skipped.push({ lottery, period, engine, reason });
                    }
                    continue;
                }

                for (const { engine, adapter } of compatibleAdapters) {
                    const context: TrainingContext = {
                        lottery,
                        period,
                        engine,
                        dataset: toTrainingContextDataset(report)
                    };

                    try {
                        const baselineWeights = adapter.getBaseline(context);
                        const config = adapter.getCampaignConfig(context);
                        const callbacks: TrainingCampaignCallbacks<TrainingDraw, TWeights> = {
                            train: (trainingDraws, ctx) => adapter.train(trainingDraws, ctx),
                            evaluationProtocol: adapter.evaluationProtocol,
                            evaluate: (validationDraws, weights, ctx, trainingDraws) => {
                                const result = adapter.evaluate(validationDraws, weights, ctx, trainingDraws);
                                const auxiliaryDimensionEvidence = evaluateAuxiliaryDimensions(
                                    ctx, trainingDraws ?? [], validationDraws
                                );
                                if (ctx.lottery === 'lotomania') {
                                    const zeroHitDraws = result.scores.filter(score => score === 0).length;
                                    return {
                                        ...result,
                                        zeroHitDraws,
                                        zeroHitRate: result.evaluatedDraws > 0 ? zeroHitDraws / result.evaluatedDraws : 0,
                                        auxiliaryDimensionEvidence
                                    };
                                }
                                return { ...result, auxiliaryDimensionEvidence };
                            },
                            validateWeights: (weights, ctx) => adapter.validateWeights(weights, ctx),
                            chanceBaseline: adapter.getChanceBaselineConfig?.(context)
                        };
                        jobs.push({
                            context,
                            draws: report.draws,
                            baselineWeights,
                            config,
                            callbacks
                        });
                        coverage.push({ lottery, period, engine, status: 'prepared' });
                    } catch (error) {
                        const reason = error instanceof Error ? error.message : String(error);
                        coverage.push({ lottery, period, engine, status: 'adapter-preparation-failed', reason });
                        skipped.push({ lottery, period, engine, reason });
                    }
                }
            }
        }

        return {
            jobs,
            skipped,
            coverage,
            coverageSummary: summarizeCoverage(coverage)
        };
    }

    static executar<TWeights>(
        options: TrainingJobFactoryOptions,
        adapters: ReadonlyMap<string, NativeTrainingAdapter<TWeights>>,
        now?: () => Date
    ) {
        const prepared = TrainingJobFactory.preparar(options, adapters);
        const report = TrainingPipeline.executar(prepared.jobs, now);
        return {
            ...report,
            skipped: prepared.skipped,
            coverage: prepared.coverage,
            coverageSummary: prepared.coverageSummary
        };
    }
}
