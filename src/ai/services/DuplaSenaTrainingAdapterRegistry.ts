// ============================================
// CAMINHO: src/ai/services/DuplaSenaTrainingAdapterRegistry.ts
// DATA: 27/11/2026
// MOTIVO: Registrar os nove adaptadores nativos como contratos especializados da Dupla Sena, preservando os scorers originais.
// RESPONSABILIDADE: Validar identidade do sorteio e isolamento dos dados antes de delegar treino, avaliação e validação ao motor original.
// INTEGRAÇÕES: Predictive; Conservative; Balanced; Aggressive; Statistical; Specialist; Hybrid; Probability; SmartRandom.
// CONTRATOS: Exige drawNumber 1 ou 2; cada chamada recebe apenas linhas do sorteio correspondente; nenhum adaptador é substituído por outro.
// RESTRIÇÕES: Não altera EngineFactory/runtime; não publica nem ativa pesos; configs devem ser fornecidas explicitamente pelo chamador.
// ============================================

import { PredictiveCalibrationAdapter, PredictiveCalibrationAdapterOptions } from './PredictiveCalibrationAdapter';
import { ConservativeCalibrationAdapter, ConservativeCalibrationAdapterOptions } from './ConservativeCalibrationAdapter';
import { BalancedCalibrationAdapter, BalancedCalibrationAdapterOptions } from './BalancedCalibrationAdapter';
import { AggressiveCalibrationAdapter, AggressiveCalibrationAdapterOptions } from './AggressiveCalibrationAdapter';
import { StatisticalCalibrationAdapter } from './StatisticalCalibrationAdapter';
import { SpecialistCalibrationAdapter } from './SpecialistCalibrationAdapter';
import { HybridCalibrationAdapter } from './HybridCalibrationAdapter';
import { ProbabilityCalibrationAdapter } from './ProbabilityCalibrationAdapter';
import { SmartRandomCalibrationAdapter } from './SmartRandomCalibrationAdapter';
import { AdaptiveEngineCalibrationOptions } from './AdaptiveEngineCalibrationSupport';
import { NativeTrainingAdapter } from './TrainingJobFactory';
import { TrainingContext, EvaluationResult } from './TrainingCampaign';
import { TrainingDraw } from './TrainingDatasetFactory';
import { DUPLA_SENA_ENGINE_IDS } from './DuplaSenaIndependentTrainingPlan';

export interface DuplaSenaTrainingAdapterOptions {
    predictive: PredictiveCalibrationAdapterOptions;
    conservative: ConservativeCalibrationAdapterOptions;
    balanced: BalancedCalibrationAdapterOptions;
    aggressive: AggressiveCalibrationAdapterOptions;
    statistical: AdaptiveEngineCalibrationOptions;
    specialist: AdaptiveEngineCalibrationOptions;
    hybrid: AdaptiveEngineCalibrationOptions;
    probability: AdaptiveEngineCalibrationOptions;
    smartrandom: AdaptiveEngineCalibrationOptions;
}

const OPTIMIZED_WEIGHT_KEYS: Readonly<Record<string, readonly string[]>> = {
    conservative: ['frequencia', 'atraso'],
    balanced: ['frequencia', 'atraso', 'probabilidade', 'padrao'],
    aggressive: ['padrao', 'probabilidade', 'frequencia', 'atraso']
};

function assertDrawIsolation(draws: readonly TrainingDraw[], context: TrainingContext): void {
    if (context.lottery !== 'duplasena' || (context.drawNumber !== 1 && context.drawNumber !== 2)) {
        throw new Error('[DuplaSenaTrainingAdapterRegistry] Contexto exige lottery=duplasena e drawNumber 1 ou 2.');
    }
    if (!Array.isArray(draws) || draws.length === 0 || draws.some(draw => draw.drawNumber !== context.drawNumber)) {
        throw new Error(`[DuplaSenaTrainingAdapterRegistry] Histórico contaminado ou vazio para o sorteio ${context.drawNumber}.`);
    }
}

function simplexCandidates(keys: readonly string[]): Array<Record<string, number>> {
    const candidates: Array<Record<string, number>> = [];
    const step = 0.25;
    const units = Math.round(1 / step);
    const values = new Array<number>(keys.length).fill(0);
    const build = (index: number, remaining: number): void => {
        if (index === keys.length - 1) {
            values[index] = remaining;
            const candidate: Record<string, number> = {};
            keys.forEach((key, position) => { candidate[key] = Number((values[position] * step).toFixed(8)); });
            candidates.push(candidate);
            return;
        }
        for (let value = 0; value <= remaining; value += 1) {
            values[index] = value;
            build(index + 1, remaining - value);
        }
    };
    build(0, units);
    return candidates;
}

function trainEngineNativeWeights<TWeights>(
    adapter: NativeTrainingAdapter<TWeights>,
    draws: readonly TrainingDraw[],
    context: TrainingContext
): TWeights {
    const keys = OPTIMIZED_WEIGHT_KEYS[adapter.engine];
    if (!keys) return adapter.train(draws, context);

    // Conservative/Balanced/Aggressive possuem scorers nativos, mas seus train() originais
    // apenas validam a amostra e devolvem pesos fixos. Aqui a busca simplex é feita somente
    // dentro do segmento de treino, usando o evaluate() do próprio motor.
    const validationCount = Math.max(3, Math.floor(draws.length * 0.2));
    const split = draws.length - validationCount;
    const minimumTraining = Math.max(15, Math.floor(draws.length * 0.5));
    if (split < minimumTraining || validationCount < 3) {
        throw new Error(`[${adapter.engine}] Histórico insuficiente para ajuste interno dos pesos: ${draws.length}.`);
    }
    const innerTraining = draws.slice(0, split);
    const innerValidation = draws.slice(split);
    let best: Record<string, number> | null = null;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const candidate of simplexCandidates(keys)) {
        const evaluation = adapter.evaluate(innerValidation, candidate as TWeights, context, innerTraining);
        if (!Number.isFinite(evaluation.meanHits) || evaluation.evaluatedDraws !== innerValidation.length) {
            throw new Error(`[${adapter.engine}] Avaliação interna inválida durante ajuste de pesos.`);
        }
        if (evaluation.meanHits > bestScore + 1e-12) {
            bestScore = evaluation.meanHits;
            best = candidate;
        }
    }
    if (!best) throw new Error(`[${adapter.engine}] Nenhuma configuração de pesos foi avaliada.`);
    const fitted = best as TWeights;
    adapter.validateWeights(fitted, context);
    return fitted;
}

class DrawScopedAdapter<TWeights> implements NativeTrainingAdapter<TWeights> {
    readonly evaluationProtocol = 'expanding-window' as const;
    readonly supportedLotteries = ['duplasena'] as const;
    readonly getChanceBaselineConfig?: NonNullable<NativeTrainingAdapter<TWeights>['getChanceBaselineConfig']>;
    readonly getProbabilityCalibrationConfig?: NonNullable<NativeTrainingAdapter<TWeights>['getProbabilityCalibrationConfig']>;
    readonly getEngineProbabilityCalibrationConfig?: NonNullable<NativeTrainingAdapter<TWeights>['getEngineProbabilityCalibrationConfig']>;
    constructor(private readonly delegate: NativeTrainingAdapter<TWeights>) {
        if (delegate.getChanceBaselineConfig) this.getChanceBaselineConfig = context => { this.assertContext(context); return delegate.getChanceBaselineConfig!(context); };
        if (delegate.getProbabilityCalibrationConfig) this.getProbabilityCalibrationConfig = context => { this.assertContext(context); return delegate.getProbabilityCalibrationConfig!(context); };
        if (delegate.getEngineProbabilityCalibrationConfig) this.getEngineProbabilityCalibrationConfig = context => { this.assertContext(context); return delegate.getEngineProbabilityCalibrationConfig!(context); };
    }
    get engine(): string { return this.delegate.engine; }
    supports(context: TrainingContext): boolean {
        return context?.lottery === 'duplasena' && (context.drawNumber === 1 || context.drawNumber === 2) &&
            (!this.delegate.supports || this.delegate.supports(context));
    }
    getUnsupportedReason(context: TrainingContext): string {
        return this.delegate.getUnsupportedReason?.(context) ?? `[${this.engine}] Contexto Dupla Sena/sorteio não suportado.`;
    }
    getBaseline(context: TrainingContext): TWeights {
        this.assertContext(context); return this.delegate.getBaseline(context);
    }
    train(draws: readonly TrainingDraw[], context: TrainingContext): TWeights {
        this.assertDraws(draws, context); return trainEngineNativeWeights(this.delegate, draws, context);
    }
    evaluate(draws: readonly TrainingDraw[], weights: TWeights, context: TrainingContext, trainingDraws: readonly TrainingDraw[] = []): EvaluationResult {
        this.assertDraws(draws, context); this.assertDraws(trainingDraws, context); return this.delegate.evaluate(draws, weights, context, trainingDraws);
    }
    validateWeights(weights: TWeights, context: TrainingContext): void {
        this.assertContext(context); this.delegate.validateWeights(weights, context);
    }
    getCampaignConfig(context: TrainingContext) { this.assertContext(context); return this.delegate.getCampaignConfig(context); }
    private assertContext(context: TrainingContext): void {
        if (!this.supports(context)) throw new Error(this.getUnsupportedReason(context));
    }
    private assertDraws(draws: readonly TrainingDraw[], context: TrainingContext): void {
        this.assertContext(context); assertDrawIsolation(draws, context);
    }
}

/** Cria nove adaptadores reais, com contratos Dupla Sena isolados e sem ativar runtime. */
export function createDuplaSenaTrainingAdapterRegistry(options: DuplaSenaTrainingAdapterOptions): Map<string, NativeTrainingAdapter<unknown>> {
    if (!options) throw new Error('[DuplaSenaTrainingAdapterRegistry] Configuração completa dos nove motores é obrigatória.');
    const delegates: NativeTrainingAdapter<unknown>[] = [
        new PredictiveCalibrationAdapter(options.predictive),
        new ConservativeCalibrationAdapter(options.conservative),
        new BalancedCalibrationAdapter(options.balanced),
        new AggressiveCalibrationAdapter(options.aggressive),
        new StatisticalCalibrationAdapter(options.statistical),
        new SpecialistCalibrationAdapter(options.specialist),
        new HybridCalibrationAdapter(options.hybrid),
        new ProbabilityCalibrationAdapter(options.probability),
        new SmartRandomCalibrationAdapter(options.smartrandom)
    ] as NativeTrainingAdapter<unknown>[];
    const registry = new Map<string, NativeTrainingAdapter<unknown>>();
    for (const delegate of delegates) {
        if (registry.has(delegate.engine)) throw new Error(`[DuplaSenaTrainingAdapterRegistry] Motor duplicado: ${delegate.engine}.`);
        registry.set(delegate.engine, new DrawScopedAdapter(delegate));
    }
    const actual = [...registry.keys()].sort();
    const expected = [...DUPLA_SENA_ENGINE_IDS].sort();
    if (actual.length !== expected.length || actual.some((engine, index) => engine !== expected[index])) {
        throw new Error('[DuplaSenaTrainingAdapterRegistry] A cobertura deve conter exatamente os nove motores oficiais.');
    }
    return registry;
}
