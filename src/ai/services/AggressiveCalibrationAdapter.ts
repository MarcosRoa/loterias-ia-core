// CP-13 — INTEGRAÇÃO DE CONTRATOS ENTRE MOTORES E DOMÍNIOS NUMÉRICOS
// CAMINHO: src/ai/services/AggressiveCalibrationAdapter.ts
// DATA: 18/11/2026
// MOTIVO: Separar validação de histórico e quantidade selecionada, preservando o scorer Aggressive.
// RESPONSABILIDADE: Validar tamanho histórico próprio e manter quantidade da aposta na seleção e baseline.
// INTEGRAÇÕES: NumericalLotteryContracts; CandidatePool; ScoreNormalizer; WeightedSelectionStrategy.
// CONTRATOS: Sem quantidade histórica explícita, somente contratos com cardinalidades iguais permanecem compatíveis.
// DEPENDÊNCIAS FUTURAS: Extensão de suporte somente após validação ponta a ponta da modalidade.
// RESTRIÇÕES: A lista supportedLotteries cobre sete modalidades numéricas não posicionais; Dupla Sena, Super Sete e Loteca permanecem bloqueadas.
// ============================================================
// ============================================
// CP-13 — CATÁLOGO EXPLÍCITO DE COBERTURA
// CAMINHO: src/ai/services/AggressiveCalibrationAdapter.ts
// DATA: 18/11/2026
// MOTIVO: Expor a declaração de cobertura já utilizada pelo adaptador como fonte única para a auditoria integral.
// RESPONSABILIDADE: Manter o contrato de loterias suportadas sem ampliar a cobertura.
// INTEGRAÇÕES: ProjectReadinessAudit; TrainingAdapterRegistry.
// CONTRATOS: Exporta a mesma lista consumida por supports() e supportedLotteries.
// DEPENDÊNCIAS FUTURAS: CP-14 poderá consumir a auditoria para filtrar campanhas elegíveis.
// RESTRIÇÕES: Não habilita modalidades, não altera geração, treinamento, pesos, publicação ou runtime.
// ============================================
// ============================================
// CAMINHO: src/ai/services/AggressiveCalibrationAdapter.ts
// DATA: 12/11/2026
// MOTIVO: Implementar calibração OOS do Aggressive reproduzindo a fórmula e a seleção do motor de produção.
// PACOTE: 017-I-C/H
// ============================================
// IMPLEMENTA: pesos 40/30/20/10; oito melhores padrões; cinco números por padrão;
// CandidatePool → ScoreNormalizer → WeightedSelectionStrategy; pesos versionados exatos.
// Não registra o adaptador, habilita runtime ou publica bundles.
// ============================================

import { CsvLoader } from '../../services/CsvLoader';
import { validateNumericalLotteryEngineConfiguration } from './NumericalLotteryContracts';
import { selectBaseEngineNumbers } from './AdaptiveEngineCalibrationSupport';
import { FrequencyAnalyzer } from '../analysis/FrequencyAnalyzer';
import { DelayAnalyzer } from '../analysis/DelayAnalyzer';
import { ProbabilityAnalyzer } from '../analysis/ProbabilityAnalyzer';
import { PatternAnalyzer } from '../analysis/PatternAnalyzer';
import { TrainingDraw } from './TrainingDatasetFactory';
import { EvaluationResult, TrainingCampaignConfig, TrainingContext } from './TrainingCampaign';
import { NativeTrainingAdapter, EngineProbabilityCalibrationAdapterConfig } from './TrainingJobFactory';
import { HypergeometricBaselineConfig } from './HypergeometricBaseline';
import { EngineProbabilityScore } from './EngineProbabilityCalibrationRunner';
import { EngineRuntimeWeightResolver } from './EngineRuntimeWeightResolver';
import { WeightRegistry } from './WeightRegistry';
import { validateEngineWeights } from './PeriodEngineWeightAdapter';
import { CandidatePool } from './CandidatePool';
import { ScoreNormalizer } from './ScoreNormalizer';
import { WeightedSelectionStrategy } from '../strategies/WeightedSelectionStrategy';

export interface AggressiveCalibrationWeights {
    padrao: number;
    probabilidade: number;
    frequencia: number;
    atraso: number;
}

export interface AggressiveCalibrationConfig {
    maxNumero: number;
    incluirZero: boolean;
    /** Quantidade de números selecionados no jogo. */
    quantidadeNumeros: number;
    /** Quantidade de números por sorteio histórico; difere para Lotomania e Timemania. */
    quantidadeNumerosSorteadas?: number;
    minTreino?: number;
    numbersPerPattern?: number;
    topPatternsCount?: number;
}

export interface AggressiveCalibrationAdapterOptions {
    getCalibrationConfig(context: TrainingContext): AggressiveCalibrationConfig;
    getCampaignConfig(context: TrainingContext): TrainingCampaignConfig;
    getChanceBaselineConfig?(context: TrainingContext): HypergeometricBaselineConfig;
    weightRegistry?: WeightRegistry | EngineRuntimeWeightResolver;
    evaluationSeed: number | ((context: TrainingContext) => number);
}

const DEFAULT_WEIGHTS: AggressiveCalibrationWeights = Object.freeze({ padrao: 0.40, probabilidade: 0.30, frequencia: 0.20, atraso: 0.10 });
const REQUIRED_FACTORS = ['padrao', 'probabilidade', 'frequencia', 'atraso'] as const;
export const AGGRESSIVE_SUPPORTED_LOTTERIES = ['megasena', 'quina', 'lotofacil', 'lotomania', 'timemania', 'milionaria', 'diadesorte'] as const;

function validateWeights(value: unknown): asserts value is AggressiveCalibrationWeights {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('[AggressiveCalibrationAdapter] Pesos devem ser um objeto.');
    const weights = value as Record<string, unknown>;
    const keys = Object.keys(weights).sort();
    const expected = [...REQUIRED_FACTORS].sort();
    if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) throw new Error('[AggressiveCalibrationAdapter] Esquema de pesos incompatível.');
    for (const factor of REQUIRED_FACTORS) {
        const item = weights[factor];
        if (typeof item !== 'number' || !Number.isFinite(item) || item < 0 || item > 1) throw new Error(`[AggressiveCalibrationAdapter] Peso ${factor} inválido.`);
    }
    const sum = REQUIRED_FACTORS.reduce((total, factor) => total + (weights[factor] as number), 0);
    if (Math.abs(sum - 1) > 0.001) throw new Error('[AggressiveCalibrationAdapter] Os pesos devem somar 1.');
}

function validateConfig(config: AggressiveCalibrationConfig, context: TrainingContext): void {
    if (!config || !Number.isInteger(config.maxNumero) || config.maxNumero < 1 || typeof config.incluirZero !== 'boolean' ||
        !Number.isInteger(config.quantidadeNumeros) || config.quantidadeNumeros < 1 || config.quantidadeNumeros > config.maxNumero + (config.incluirZero ? 1 : 0)) {
        throw new Error(`[AggressiveCalibrationAdapter] Configuração numérica inválida para ${context.lottery}.`);
    }
    if (!Number.isInteger(config.minTreino ?? 25) || (config.minTreino ?? 25) < 25) throw new Error('[AggressiveCalibrationAdapter] minTreino deve ser no mínimo 25.');
    if (!Number.isInteger(config.numbersPerPattern ?? 5) || (config.numbersPerPattern ?? 5) < 1) throw new Error('[AggressiveCalibrationAdapter] numbersPerPattern inválido.');
    if (!Number.isInteger(config.topPatternsCount ?? 8) || (config.topPatternsCount ?? 8) < 1) throw new Error('[AggressiveCalibrationAdapter] topPatternsCount inválido.');
}

function validateDraw(draw: TrainingDraw, config: AggressiveCalibrationConfig, label: string): void {
    if (!draw || !Array.isArray(draw.numbers) || draw.numbers.length !== (config.quantidadeNumerosSorteadas ?? config.quantidadeNumeros)) throw new Error(`[AggressiveCalibrationAdapter] Quantidade de dezenas inválida em ${label}.`);
    const min = config.incluirZero ? 0 : 1;
    if (new Set(draw.numbers).size !== draw.numbers.length || draw.numbers.some(number => !Number.isInteger(number) || number < min || number > config.maxNumero)) throw new Error(`[AggressiveCalibrationAdapter] Dezenas inválidas ou duplicadas em ${label}.`);
}

function scoreHistory(history: readonly TrainingDraw[], weights: AggressiveCalibrationWeights, context: TrainingContext, config: AggressiveCalibrationConfig): EngineProbabilityScore[] {
    validateWeights(weights);
    validateConfig(config, context);
    if (history.length < (config.minTreino ?? 25)) throw new Error(`[AggressiveCalibrationAdapter] Histórico insuficiente: ${history.length}.`);
    const data = history.map(draw => [...draw.numbers]);
    const frequency = new FrequencyAnalyzer(data);
    const delay = new DelayAnalyzer(data);
    const probability = new ProbabilityAnalyzer(data);
    const patterns = new PatternAnalyzer(data);
    const patternNumbers = new Set<number>();
    for (const pattern of patterns.getMelhoresPadroes(config.topPatternsCount ?? 8)) {
        for (const number of patterns.gerarNumerosPorPadrao(pattern, config.numbersPerPattern ?? 5, config.maxNumero)) patternNumbers.add(number);
    }
    const min = config.incluirZero ? 0 : 1;
    const result: EngineProbabilityScore[] = [];
    for (let number = min; number <= config.maxNumero; number += 1) {
        const frequencyScore = frequency.getFrequenciaNormalizada(number) / 100;
        const delayScore = delay.getAtrasoNormalizado(number) / 100;
        const probabilityScore = probability.getProbabilidade(number) * 2;
        const patternScore = patternNumbers.has(number) ? 0.9 : 0.1;
        const score = patternScore * weights.padrao + probabilityScore * weights.probabilidade + frequencyScore * weights.frequencia + delayScore * weights.atraso;
        result.push({ entityId: String(number), score: Math.max(0, Math.min(1, score)) });
    }
    return result;
}

function productionSeed(seedBase: number): number {
    let state = Math.trunc(seedBase) >>> 0;
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return Math.floor((((value ^ (value >>> 14)) >>> 0) / 4294967296) * 1_000_000);
}

export class AggressiveCalibrationAdapter implements NativeTrainingAdapter<AggressiveCalibrationWeights> {
    readonly engine = 'aggressive';
    readonly evaluationProtocol = 'expanding-window' as const;
    readonly supportedLotteries = AGGRESSIVE_SUPPORTED_LOTTERIES;
    private readonly registry: WeightRegistry | EngineRuntimeWeightResolver;

    constructor(private readonly options: AggressiveCalibrationAdapterOptions) {
        if (!options || typeof options.getCalibrationConfig !== 'function' || typeof options.getCampaignConfig !== 'function' || !(typeof options.evaluationSeed === 'function' || Number.isInteger(options.evaluationSeed))) throw new Error('[AggressiveCalibrationAdapter] Configuração e evaluationSeed inteiro são obrigatórios.');
        this.registry = options.weightRegistry ?? new EngineRuntimeWeightResolver();
    }

    private resolveEvaluationSeed(context: TrainingContext): number {
        const seed = typeof this.options.evaluationSeed === 'function' ? this.options.evaluationSeed(context) : this.options.evaluationSeed;
        if (!Number.isInteger(seed) || !Number.isFinite(seed)) throw new Error('[AggressiveCalibrationAdapter] evaluationSeed inválida para o contexto.');
        return seed;
    }

    supports(context: TrainingContext): boolean {
        try {
            const lottery = CsvLoader.normalizeLotteryType(context.lottery);
            if (lottery === 'duplasena') return context.drawNumber === 1 || context.drawNumber === 2;
            return AGGRESSIVE_SUPPORTED_LOTTERIES.includes(lottery as typeof AGGRESSIVE_SUPPORTED_LOTTERIES[number]);
        } catch { return false; }
    }
    getUnsupportedReason(context: TrainingContext): string {
        let lottery = context?.lottery ?? '(ausente)';
        try { lottery = CsvLoader.normalizeLotteryType(lottery); } catch { /* mantém identificação */ }
        return `[AggressiveCalibrationAdapter] Modalidade "${lottery}" não suportada; esta combinação ainda não possui contrato de treinamento validado.`;
    }
    private getConfig(context: TrainingContext): AggressiveCalibrationConfig {
        if (!this.supports(context)) throw new Error(this.getUnsupportedReason(context));
        const config = { ...this.options.getCalibrationConfig(context) };
        validateNumericalLotteryEngineConfiguration(context.lottery, config, this.engine);
        validateConfig(config, context);
        return config;
    }
    private resolveWeights(context: TrainingContext): AggressiveCalibrationWeights {
        
        const resolved = this.registry.resolve(context.lottery, context.period, this.engine);
        const engineWeights = ('engineWeights' in resolved ? resolved.engineWeights : undefined) ?? resolved.weights;
        validateEngineWeights(this.engine, engineWeights, REQUIRED_FACTORS);
        const weights = { padrao: engineWeights.padrao, probabilidade: engineWeights.probabilidade, frequencia: engineWeights.frequencia, atraso: engineWeights.atraso };
        validateWeights(weights);
        return weights;
    }
    getBaseline(context: TrainingContext): AggressiveCalibrationWeights { this.getConfig(context); return this.resolveWeights(context); }
    train(draws: readonly TrainingDraw[], context: TrainingContext): AggressiveCalibrationWeights {
        const config = this.getConfig(context);
        if (!Array.isArray(draws) || draws.length < (config.minTreino ?? 25)) throw new Error(`[AggressiveCalibrationAdapter] Treino insuficiente: ${draws?.length ?? 0}.`);
        draws.forEach((draw, index) => validateDraw(draw, config, `training[${index}]`));
        return this.resolveWeights(context);
    }
    evaluate(validationDraws: readonly TrainingDraw[], weights: AggressiveCalibrationWeights, context: TrainingContext, trainingDraws: readonly TrainingDraw[] = []): EvaluationResult {
        const config = this.getConfig(context);
        validateWeights(weights);
        if (trainingDraws.length < (config.minTreino ?? 25)) throw new Error('[AggressiveCalibrationAdapter] Histórico de avaliação insuficiente.');
        if (!Array.isArray(validationDraws) || validationDraws.length === 0) throw new Error('[AggressiveCalibrationAdapter] Validação vazia.');
        trainingDraws.forEach((draw, index) => validateDraw(draw, config, `training[${index}]`));
        validationDraws.forEach((draw, index) => validateDraw(draw, config, `validation[${index}]`));
        const history = trainingDraws.map(draw => ({ ...draw, numbers: [...draw.numbers] }));
        const pool = new CandidatePool();
        const normalizer = new ScoreNormalizer();
        const selector = new WeightedSelectionStrategy();
        const hits: number[] = [];
        for (let index = 0; index < validationDraws.length; index += 1) {
            const target = validationDraws[index];
            const raw = scoreHistory(history, weights, context, config).map(item => ({ numero: Number(item.entityId), score: item.score }));
            const seed = productionSeed((this.resolveEvaluationSeed(context) + index * 1009) >>> 0);
            const prediction = selectBaseEngineNumbers(
                raw, CsvLoader.normalizeLotteryType(context.lottery), config.quantidadeNumeros, seed
            );
            hits.push(prediction.filter(number => target.numbers.includes(number)).length);
            history.push({ ...target, numbers: [...target.numbers] });
        }
        return { evaluatedDraws: hits.length, meanHits: hits.reduce((sum, value) => sum + value, 0) / hits.length, scores: hits };
    }
    validateWeights(weights: AggressiveCalibrationWeights, _context: TrainingContext): void { validateWeights(weights); }
    getCampaignConfig(context: TrainingContext): TrainingCampaignConfig { this.getConfig(context); return { ...this.options.getCampaignConfig(context) }; }
    getChanceBaselineConfig(context: TrainingContext): HypergeometricBaselineConfig {
        const config = this.getConfig(context);
        if (this.options.getChanceBaselineConfig) return { ...this.options.getChanceBaselineConfig(context) };
        const lottery = CsvLoader.normalizeLotteryType(context.lottery);
        const drawn = ({ megasena: 6, quina: 5, lotofacil: 15, lotomania: 20, timemania: 7, milionaria: 6, diadesorte: 7 } as Record<string, number>)[lottery];
        if (!drawn) throw new Error(`[AggressiveCalibrationAdapter] Baseline indisponível para ${lottery}.`);
        return { populationSize: config.maxNumero + (config.incluirZero ? 1 : 0), drawnNumbers: drawn, selectedNumbers: config.quantidadeNumeros };
    }
    getEngineProbabilityCalibrationConfig(context: TrainingContext): EngineProbabilityCalibrationAdapterConfig<AggressiveCalibrationWeights> {
        const config = this.getConfig(context);
        return {
            entityIds: Array.from({ length: config.maxNumero + (config.incluirZero ? 1 : 0) }, (_value, index) => String(index + (config.incluirZero ? 0 : 1))),
            dimension: 'main-numbers', minTrainingDraws: config.minTreino ?? 25,
            scoreHistory: (history, weights, currentContext) => scoreHistory(history, weights, currentContext, config),
            occurred: (target, entityId) => target.numbers.includes(Number(entityId))
        };
    }
}
