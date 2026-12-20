// ============================================
// CAMINHO: src/ai/services/TrainingAdapterRegistry.ts
// DATA: 12/11/2026
// MOTIVO: Encaminhar ao executor o scorer e o domínio genéricos declarados por cada adaptador, sem fallback entre motores.
// ============================================
// IMPLEMENTA:
// - Preserva o registro e a cobertura dos adaptadores nativos.
// - Encaminha o contrato opcional de calibração probabilística.
// - Não fornece configuração para adaptadores que não implementam calibração.
// ============================================
import { EngineFactory } from '../factory/EngineFactory';
import { PredictiveCalibrationAdapter, PredictiveCalibrationAdapterOptions } from './PredictiveCalibrationAdapter';
import { CsvLoader } from '../../services/CsvLoader';
import { PERIOD_KEYS } from '../config/periods';
import {
    NativeTrainingAdapter,
    PreparedTrainingJobs,
    TrainingJobFactory,
    TrainingJobFactoryOptions,
    EngineProbabilityCalibrationAdapterConfig
} from './TrainingJobFactory';
import { TrainingDraw } from './TrainingDatasetFactory';
import { AdaptiveCalibrationConfig } from './AdaptiveCalibration';
import { EvaluationResult, TrainingCampaignConfig, TrainingContext } from './TrainingCampaign';
import { buildTrainingCapabilityMatrix, TrainingCapabilityMatrix } from './TrainingCapabilityMatrix';

/** Catálogo das modalidades reconhecidas pelo CsvLoader. */
export const TRAINING_LOTTERY_IDS = [
    'megasena', 'quina', 'lotofacil', 'lotomania', 'duplasena',
    'timemania', 'milionaria', 'loteca', 'diadesorte', 'supersete'
] as const;

/** IDs derivados do catálogo de produção, evitando uma segunda lista manual de engines. */
export const TRAINING_ENGINE_IDS = EngineFactory.listarEngines(true)
    .map(engine => engine.id)
    .sort();

/** Adaptador com tipo de pesos apagado apenas na fronteira do registro. */
type ErasedTrainingAdapter = NativeTrainingAdapter<unknown>;

function normalizeEngine(value: string): string {
    if (typeof value !== 'string' || !value.trim()) {
        throw new Error('[TrainingAdapterRegistry] engine é obrigatório.');
    }
    return value.trim().toLowerCase();
}

function eraseAdapter<TWeights>(adapter: NativeTrainingAdapter<TWeights>): ErasedTrainingAdapter {
    return {
        engine: adapter.engine,
        evaluationProtocol: adapter.evaluationProtocol,
        supportedLotteries: adapter.supportedLotteries ? [...adapter.supportedLotteries] : undefined,
        supports: adapter.supports ? context => adapter.supports!(context) : undefined,
        getUnsupportedReason: adapter.getUnsupportedReason
            ? context => adapter.getUnsupportedReason!(context)
            : undefined,
        getBaseline: context => adapter.getBaseline(context),
        train: (draws, context) => adapter.train(draws, context),
        evaluate: (draws, weights, context, trainingDraws) =>
            adapter.evaluate(draws, weights as TWeights, context, trainingDraws),
        validateWeights: (weights, context) => adapter.validateWeights(weights as TWeights, context),
        getCampaignConfig: context => adapter.getCampaignConfig(context),
        getChanceBaselineConfig: adapter.getChanceBaselineConfig
            ? context => adapter.getChanceBaselineConfig!(context)
            : undefined,
        getProbabilityCalibrationConfig: adapter.getProbabilityCalibrationConfig
            ? context => adapter.getProbabilityCalibrationConfig!(context)
            : undefined,
        getEngineProbabilityCalibrationConfig: adapter.getEngineProbabilityCalibrationConfig
            ? context => {
                const config = adapter.getEngineProbabilityCalibrationConfig!(context);
                return {
                    ...config,
                    entityIds: [...config.entityIds],
                    scoreHistory: (history, weights, currentContext) =>
                        config.scoreHistory(history, weights as never, currentContext),
                    occurred: (target, entityId) => config.occurred(target, entityId)
                };
            }
            : undefined
    };
}

export class TrainingAdapterRegistry {
    private readonly adapters = new Map<string, ErasedTrainingAdapter>();

    register<TWeights>(adapter: NativeTrainingAdapter<TWeights>): this {
        if (!adapter || typeof adapter !== 'object') {
            throw new Error('[TrainingAdapterRegistry] Adaptador inválido.');
        }

        const engine = normalizeEngine(adapter.engine);
        if (engine !== adapter.engine) {
            throw new Error(`[TrainingAdapterRegistry] O ID do adaptador deve ser canônico: "${engine}".`);
        }
        if (adapter.evaluationProtocol !== 'expanding-window') {
            throw new Error(`[TrainingAdapterRegistry] O adaptador "${engine}" deve declarar evaluationProtocol="expanding-window".`);
        }
        if (this.adapters.has(engine)) {
            throw new Error(`[TrainingAdapterRegistry] Já existe adaptador registrado para "${engine}".`);
        }

        const requiredMethods: Array<keyof NativeTrainingAdapter<TWeights>> = [
            'getBaseline', 'train', 'evaluate', 'validateWeights', 'getCampaignConfig'
        ];
        for (const method of requiredMethods) {
            if (typeof adapter[method] !== 'function') {
                throw new Error(`[TrainingAdapterRegistry] Método obrigatório ausente: ${String(method)}.`);
            }
        }

        if (adapter.supportedLotteries) {
            const canonical = adapter.supportedLotteries.map(lottery =>
                CsvLoader.normalizeLotteryType(lottery)
            );
            if (new Set(canonical).size !== canonical.length) {
                throw new Error(`[TrainingAdapterRegistry] Modalidades duplicadas no adaptador "${engine}".`);
            }
        }

        this.adapters.set(engine, eraseAdapter(adapter));
        return this;
    }

    has(engine: string): boolean {
        return this.adapters.has(normalizeEngine(engine));
    }

    getRegisteredEngines(): string[] {
        return [...this.adapters.keys()].sort();
    }

    /** Retorna configuração somente para adaptadores que implementam calibração probabilística OOS. */
    getProbabilityCalibrationConfig(
        engine: string,
        context: TrainingContext
    ): Omit<AdaptiveCalibrationConfig, 'loteria'> | null {
        const adapter = this.adapters.get(normalizeEngine(engine));
        if (!adapter?.getProbabilityCalibrationConfig) return null;
        if (adapter.supports && !adapter.supports(context)) return null;
        return adapter.getProbabilityCalibrationConfig(context);
    }

    /** Retorna o scorer e o domínio declarados pelo próprio motor, sem fallback para outro engine. */
    getEngineProbabilityCalibrationConfig(
        engine: string,
        context: TrainingContext
    ): EngineProbabilityCalibrationAdapterConfig<unknown> | null {
        const adapter = this.adapters.get(normalizeEngine(engine));
        if (!adapter?.getEngineProbabilityCalibrationConfig) return null;
        if (adapter.supports && !adapter.supports(context)) return null;
        return adapter.getEngineProbabilityCalibrationConfig(context);
    }

    /**
     * Matriz declarativa completa da cobertura registrada. Não carrega CSVs nem prepara/treina jobs.
     * Para adaptadores sem supportedLotteries, o resultado exige verificação dinâmica explícita.
     */
    getCapabilityMatrix(engines: readonly string[] = TRAINING_ENGINE_IDS, lotteries: readonly string[] = TRAINING_LOTTERY_IDS): TrainingCapabilityMatrix {
        return buildTrainingCapabilityMatrix(engines, lotteries, this.getCoverageCatalog());
    }

    getCoverageCatalog(): Array<{ engine: string; supportedLotteries: string[] | null }> {
        return [...this.adapters.entries()].map(([engine, adapter]) => ({
            engine,
            supportedLotteries: adapter.supportedLotteries
                ? adapter.supportedLotteries.map(lottery => CsvLoader.normalizeLotteryType(lottery))
                : null
        }));
    }

    preparar(options: TrainingJobFactoryOptions): PreparedTrainingJobs<unknown> {
        return TrainingJobFactory.preparar(options, this.adapters);
    }

    executar(options: TrainingJobFactoryOptions, now?: () => Date) {
        return TrainingJobFactory.executar(options, this.adapters, now);
    }

    /**
     * Prepara a matriz de 10 modalidades × 6 períodos × todas as engines atuais.
     * Combinações sem adaptador nativo permanecem explicitamente no relatório.
     */
    prepararMatrizCompleta(referenceDate: Date, loader?: TrainingJobFactoryOptions['loader']) {
        return this.preparar({
            lotteries: [...TRAINING_LOTTERY_IDS],
            periods: [...PERIOD_KEYS],
            engines: [...TRAINING_ENGINE_IDS],
            referenceDate,
            loader
        });
    }
}

/**
 * Cria o registro inicial com o único adaptador nativo disponível hoje.
 * Os demais motores permanecem visivelmente sem adaptador até que recebam
 * implementação e avaliação próprias; nenhum peso preditivo é reutilizado neles.
 */
export function createPredictiveTrainingAdapterRegistry(
    options: PredictiveCalibrationAdapterOptions
): TrainingAdapterRegistry {
    return new TrainingAdapterRegistry().register(
        new PredictiveCalibrationAdapter(options)
    );
}
