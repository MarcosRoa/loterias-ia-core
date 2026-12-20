// CP-13 — REGISTRO E EXECUÇÃO DE TREINAMENTO ESPECIALIZADO
// Dupla Sena e Super Sete entram em um fluxo próprio, sem coerção para TrainingCampaign numérica.
// Este registro executa walk-forward diagnóstico; não equivale a campanha confirmatória ou autorização de produção.

import { createHash } from 'node:crypto';
import { CsvLoader } from '../../services/CsvLoader';
import { PERIOD_KEYS } from '../config/periods';
import { TrainingDatasetFactory, TrainingDatasetLoader, TrainingDraw } from './TrainingDatasetFactory';
import {
    SpecializedAdaptiveConfig,
    createDuplaSenaPredictiveWalkForwardOptions,
    createSuperSetePredictiveWalkForwardOptions
} from './SpecializedLotteryPredictiveAdapters';
import {
    SpecializedWalkForwardSummary,
    runDuplaSenaWalkForward,
    runSuperSeteWalkForward
} from './SpecializedLotteryWalkForward';
import {
    LotecaContextWalkForwardSummary,
    LotecaRoundMetadata,
    buildLotecaHistoricalRounds,
    runLotecaContextWalkForward
} from './LotecaContextualAnalytics';
import {
    LotecaContextualPredictiveConfig,
    LotecaContextualPredictiveModel,
    createLotecaContextualPredictiveOptions
} from './LotecaContextualPredictiveAdapter';
import { LotecaColumnAnalytics, LotecaEngineStrategy } from './LotecaColumnAnalytics';
import { runLotecaWalkForward } from './SpecializedLotteryWalkForward';

export type SpecializedLotteryId = 'duplasena' | 'supersete' | 'loteca';
export type SpecializedEngineId = 'predictive' | 'probability' | 'statistical' | 'hybrid' | 'specialist' | 'smartrandom' | 'conservative' | 'balanced' | 'aggressive';
export type SpecializedRunResult = SpecializedWalkForwardSummary<unknown> | LotecaContextWalkForwardSummary<unknown>;

export interface SpecializedTrainingAdapter {
    readonly lottery: SpecializedLotteryId;
    readonly engine: SpecializedEngineId;
    execute(draws: readonly TrainingDraw[], lotecaMetadata?: readonly LotecaRoundMetadata[]): SpecializedRunResult;
}

function canonicalLottery(value: string): string {
    return CsvLoader.normalizeLotteryType(value);
}

function canonicalEngine(value: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new Error('[SpecializedTrainingRegistry] Engine obrigatório.');
    return value.trim().toLowerCase();
}

export class SpecializedLotteryTrainingRegistry {
    private readonly adapters = new Map<string, SpecializedTrainingAdapter>();

    register(adapter: SpecializedTrainingAdapter): this {
        const supportedEngine = adapter?.lottery === 'loteca'
            ? ['predictive', 'probability', 'statistical', 'hybrid', 'specialist', 'smartrandom', 'conservative', 'balanced', 'aggressive'].includes(adapter.engine)
            : adapter?.engine === 'predictive';
        if (!adapter || !['duplasena', 'supersete', 'loteca'].includes(adapter.lottery) || !supportedEngine || typeof adapter.execute !== 'function') {
            throw new Error('[SpecializedTrainingRegistry] Adaptador especializado inválido.');
        }
        const key = `${adapter.lottery}|${adapter.engine}`;
        if (this.adapters.has(key)) throw new Error(`[SpecializedTrainingRegistry] Adaptador duplicado: ${key}.`);
        this.adapters.set(key, adapter);
        return this;
    }

    has(lottery: string, engine: string): boolean {
        return this.adapters.has(`${canonicalLottery(lottery)}|${canonicalEngine(engine)}`);
    }

    getRegisteredAdapters(): Array<{ lottery: SpecializedLotteryId; engine: SpecializedEngineId }> {
        return [...this.adapters.values()].map(({ lottery, engine }) => ({ lottery, engine }))
            .sort((a, b) => a.lottery.localeCompare(b.lottery) || a.engine.localeCompare(b.engine));
    }

    execute(lottery: string, engine: string, draws: readonly TrainingDraw[], lotecaMetadata?: readonly LotecaRoundMetadata[]): SpecializedRunResult {
        const key = `${canonicalLottery(lottery)}|${canonicalEngine(engine)}`;
        const adapter = this.adapters.get(key);
        if (!adapter) throw new Error(`[SpecializedTrainingRegistry] Sem adaptador registrado para ${key}.`);
        return adapter.execute(draws, lotecaMetadata);
    }
}

export function createSpecializedLotteryTrainingRegistry(config: {
    duplasena?: SpecializedAdaptiveConfig;
    supersete?: SpecializedAdaptiveConfig;
    loteca?: LotecaContextualPredictiveConfig;
    /** Estratégias posicionais Loteca; cada uma ajusta seu próprio modelo com o histórico selecionado. */
    lotecaColumnStrategies?: readonly LotecaEngineStrategy[];
    lotecaMinTrainingRounds?: number;
    lotecaSeed?: number;
}): SpecializedLotteryTrainingRegistry {
    const registry = new SpecializedLotteryTrainingRegistry();
    if (config.duplasena) {
        const options = createDuplaSenaPredictiveWalkForwardOptions(config.duplasena);
        registry.register({
            lottery: 'duplasena', engine: 'predictive',
            execute: draws => runDuplaSenaWalkForward(draws, options) as SpecializedRunResult
        });
    }
    if (config.supersete) {
        const options = createSuperSetePredictiveWalkForwardOptions(config.supersete);
        registry.register({
            lottery: 'supersete', engine: 'predictive',
            execute: draws => runSuperSeteWalkForward(draws, options) as SpecializedRunResult
        });
    }
    if (config.loteca) {
        const options = createLotecaContextualPredictiveOptions(config.loteca);
        registry.register({
            lottery: 'loteca', engine: 'predictive',
            execute: (draws, metadata) => {
                if (!metadata) throw new Error('[SpecializedTrainingRegistry] Loteca exige sidecar contextual explícito por concurso.');
                const rounds = buildLotecaHistoricalRounds(draws, metadata);
                return runLotecaContextWalkForward(rounds, options) as LotecaContextWalkForwardSummary<unknown>;
            }
        });
    }
    const strategies = config.lotecaColumnStrategies ?? [];
    if (strategies.length > 0) {
        const minTrainingRounds = config.lotecaMinTrainingRounds ?? 10;
        const seedBase = config.lotecaSeed ?? 290011;
        if (!Number.isInteger(minTrainingRounds) || minTrainingRounds < 10) {
            throw new Error('[SpecializedTrainingRegistry] lotecaMinTrainingRounds deve ser inteiro >= 10 para ajuste posicional.');
        }
        if (!Number.isInteger(seedBase)) throw new Error('[SpecializedTrainingRegistry] lotecaSeed deve ser inteiro.');
        const allowed: readonly LotecaEngineStrategy[] = ['aggressive', 'balanced', 'conservative', 'hybrid', 'predictive', 'probability', 'smartRandom', 'specialist', 'statistical'];
        const seen = new Set<string>();
        for (const strategy of strategies) {
            if (!allowed.includes(strategy) || seen.has(strategy)) throw new Error(`[SpecializedTrainingRegistry] Estratégia Loteca inválida ou duplicada: ${strategy}.`);
            seen.add(strategy);
            const engine = strategy === 'smartRandom' ? 'smartrandom' : strategy;
            if (engine === 'predictive' && config.loteca) {
                throw new Error('[SpecializedTrainingRegistry] Não combine predictive contextual e positional no mesmo registry.');
            }
            registry.register({
                lottery: 'loteca', engine: engine as SpecializedEngineId,
                execute: draws => runLotecaWalkForward(draws, {
                    minTrainingRounds,
                    fit: history => LotecaColumnAnalytics.fit(history, strategy),
                    predict: (_history, model, _target, context) => LotecaColumnAnalytics.predict(model, seedBase + context.index),
                    fingerprintModel: model => createHash('sha256').update(JSON.stringify(model)).digest('hex')
                })
            });
        }
    }
    return registry;
}

export interface SpecializedTrainingRequest {
    lotteries: string[];
    periods?: Array<string | number>;
    engines: string[];
    referenceDate: Date;
    loader?: TrainingDatasetLoader;
    /** Sidecar contextual completo da Loteca; deve cobrir exatamente os concursos selecionados. */
    lotecaMetadata?: readonly LotecaRoundMetadata[];
}

export interface SpecializedTrainingCombination {
    lottery: string;
    period: string;
    engine: string;
    status: 'executed' | 'unsupported' | 'dataset-failed' | 'execution-failed' | 'insufficient-history' | 'insufficient-data';
    reason?: string;
    result?: SpecializedRunResult;
    datasetHash?: string;
    selectedDraws?: number;
    minimumAvailableDate?: string | null;
}

/** Carrega os dados oficiais pelo mesmo construtor de datasets e executa apenas pares registrados. */
export class SpecializedLotteryTrainingRunner {
    constructor(private readonly registry: SpecializedLotteryTrainingRegistry) {
        if (!registry) throw new Error('[SpecializedTrainingRunner] Registry obrigatório.');
    }

    run(request: SpecializedTrainingRequest): SpecializedTrainingCombination[] {
        if (!request || !Array.isArray(request.lotteries) || !request.lotteries.length ||
            !Array.isArray(request.engines) || !request.engines.length ||
            !(request.referenceDate instanceof Date) || Number.isNaN(request.referenceDate.getTime())) {
            throw new Error('[SpecializedTrainingRunner] Informe loterias, engines e referenceDate válida.');
        }
        const periods = request.periods ?? [...PERIOD_KEYS];
        if (!Array.isArray(periods) || !periods.length) throw new Error('[SpecializedTrainingRunner] Períodos obrigatórios.');
        const results: SpecializedTrainingCombination[] = [];
        for (const rawLottery of request.lotteries) {
            const lottery = canonicalLottery(rawLottery);
            for (const rawPeriod of periods) {
                for (const rawEngine of request.engines) {
                    const engine = canonicalEngine(rawEngine);
                    const base = { lottery, period: String(rawPeriod), engine };
                    if (!this.registry.has(lottery, engine)) {
                        results.push({ ...base, status: 'unsupported', reason: 'Não há adaptador especializado registrado para esta combinação.' });
                        continue;
                    }
                    let report;
                    try {
                        report = TrainingDatasetFactory.criar(lottery, rawPeriod, request.referenceDate, request.loader);
                    } catch (error) {
                        results.push({ ...base, status: 'dataset-failed', reason: error instanceof Error ? error.message : String(error) });
                        continue;
                    }
                    if (report.eligibility && report.eligibility !== 'eligible') {
                        results.push({
                            ...base,
                            status: report.eligibility,
                            reason: report.eligibility === 'insufficient-history'
                                ? `Período indisponível: histórico inicia em ${report.historyFirstDate ?? 'data desconhecida'}; janela integral disponível a partir de ${report.minimumAvailableDate ?? 'data a determinar'}. Nenhum treinamento executado.`
                                : 'Período sem dados suficientes; nenhum treinamento executado.',
                            datasetHash: report.datasetHash,
                            selectedDraws: 0,
                            minimumAvailableDate: report.minimumAvailableDate ?? null
                        });
                        continue;
                    }
                    try {
                        const selectedKeys = new Set(report.draws.map(draw => `${draw.contest}|${draw.date}`));
                        const selectedLotecaMetadata = lottery === 'loteca' && request.lotecaMetadata
                            ? request.lotecaMetadata.filter(item => selectedKeys.has(`${item.contest}|${item.date}`))
                            : undefined;
                        const result = this.registry.execute(lottery, engine, report.draws, selectedLotecaMetadata);
                        results.push({ ...base, status: 'executed', result, datasetHash: report.datasetHash, selectedDraws: report.selectedDraws });
                    } catch (error) {
                        results.push({ ...base, status: 'execution-failed', reason: error instanceof Error ? error.message : String(error), datasetHash: report.datasetHash, selectedDraws: report.selectedDraws });
                    }
                }
            }
        }
        return results;
    }
}
