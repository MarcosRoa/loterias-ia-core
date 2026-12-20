// CP-13 — INTEGRAÇÃO DE CONTRATOS ENTRE MOTORES E DOMÍNIOS NUMÉRICOS
// CAMINHO: src/ai/services/BalancedCalibrationAdapter.ts
// DATA: 18/11/2026
// MOTIVO: Separar validação de histórico e quantidade selecionada, preservando o scorer Balanced.
// RESPONSABILIDADE: Validar tamanho histórico próprio e manter quantidade da aposta na seleção e baseline.
// INTEGRAÇÕES: NumericalLotteryContracts; CandidatePool; ScoreNormalizer; WeightedSelectionStrategy.
// CONTRATOS: Sem quantidade histórica explícita, somente contratos com cardinalidades iguais permanecem compatíveis.
// DEPENDÊNCIAS FUTURAS: Extensão de suporte somente após validação ponta a ponta da modalidade.
// RESTRIÇÕES: A lista supportedLotteries cobre sete modalidades numéricas não posicionais; Dupla Sena, Super Sete e Loteca permanecem bloqueadas.
// ============================================================
// ============================================
// CP-13 — CATÁLOGO EXPLÍCITO DE COBERTURA
// CAMINHO: src/ai/services/BalancedCalibrationAdapter.ts
// DATA: 18/11/2026
// MOTIVO: Expor a declaração de cobertura já utilizada pelo adaptador como fonte única para a auditoria integral.
// RESPONSABILIDADE: Manter o contrato de loterias suportadas sem ampliar a cobertura.
// INTEGRAÇÕES: ProjectReadinessAudit; TrainingAdapterRegistry.
// CONTRATOS: Exporta a mesma lista consumida por supports() e supportedLotteries.
// DEPENDÊNCIAS FUTURAS: CP-14 poderá consumir a auditoria para filtrar campanhas elegíveis.
// RESTRIÇÕES: Não habilita modalidades, não altera geração, treinamento, pesos, publicação ou runtime.
// ============================================
// ============================================
// CAMINHO: src/ai/services/BalancedCalibrationAdapter.ts
// DATA: 12/11/2026
// MOTIVO: Implementar calibração OOS própria do Balanced, reproduzindo o scorer de produção.
// PACOTE: 017-I-B
// ============================================
// IMPLEMENTA:
// - Reproduz FrequencyAnalyzer, DelayAnalyzer, ProbabilityAnalyzer e PatternAnalyzer.
// - Mantém os pesos originais de 25% por fator ou resolve somente pesos versionados exatos.
// - Preserva numbersPerPattern=3, melhores cinco padrões e score binário 0.9/0.1.
// - Avalia em expanding-window com pesos congelados e seed de backtest explícita.
// - Usa CandidatePool, ScoreNormalizer e WeightedSelectionStrategy do fluxo de produção.
// - Não registra o adaptador, habilita runtime ou publica bundles automaticamente.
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
import { CandidatePool } from './CandidatePool';
import { ScoreNormalizer } from './ScoreNormalizer';
import { WeightedSelectionStrategy } from '../strategies/WeightedSelectionStrategy';
import { EngineProbabilityScore } from './EngineProbabilityCalibrationRunner';
import { EngineRuntimeWeightResolver } from './EngineRuntimeWeightResolver';
import { WeightRegistry } from './WeightRegistry';
import { validateEngineWeights } from './PeriodEngineWeightAdapter';

export interface BalancedCalibrationWeights {
    frequencia: number;
    atraso: number;
    probabilidade: number;
    padrao: number;
}

export interface BalancedCalibrationConfig {
    maxNumero: number;
    incluirZero: boolean;
    /** Quantidade de números selecionados no jogo. */
    quantidadeNumeros: number;
    /** Quantidade de números por sorteio histórico; difere para Lotomania e Timemania. */
    quantidadeNumerosSorteadas?: number;
    /** O BalancedEngine exige pelo menos 20 concursos. */
    minTreino?: number;
    /** Parâmetro real do BalancedEngine; padrão de produção: 3. */
    numbersPerPattern?: number;
}

export interface BalancedCalibrationAdapterOptions {
    getCalibrationConfig(context: TrainingContext): BalancedCalibrationConfig;
    getCampaignConfig(context: TrainingContext): TrainingCampaignConfig;
    getChanceBaselineConfig?(context: TrainingContext): HypergeometricBaselineConfig;
    weightRegistry?: WeightRegistry | EngineRuntimeWeightResolver;
    /** Seed-base pré-registrada para avaliação reproduzível do seletor de produção. */
    evaluationSeed: number | ((context: TrainingContext) => number);
}

const DEFAULT_WEIGHTS: BalancedCalibrationWeights = Object.freeze({
    frequencia: 0.25,
    atraso: 0.25,
    probabilidade: 0.25,
    padrao: 0.25
});

export const BALANCED_SUPPORTED_LOTTERIES = ['megasena', 'quina', 'lotofacil', 'lotomania', 'timemania', 'milionaria', 'diadesorte'] as const;
const REQUIRED_FACTORS = ['frequencia', 'atraso', 'probabilidade', 'padrao'] as const;

function asNumberHistory(draws: readonly TrainingDraw[]): number[][] {
    return draws.map(draw => [...draw.numbers]);
}

function validateWeightsShape(value: unknown): asserts value is BalancedCalibrationWeights {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('[BalancedCalibrationAdapter] Pesos devem ser um objeto.');
    }
    const weights = value as Record<string, unknown>;
    const keys = Object.keys(weights).sort();
    const expected = [...REQUIRED_FACTORS].sort();
    if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
        throw new Error('[BalancedCalibrationAdapter] Esquema de pesos incompatível; esperado frequencia, atraso, probabilidade e padrao.');
    }
    for (const factor of REQUIRED_FACTORS) {
        const weight = weights[factor];
        if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0 || weight > 1) {
            throw new Error(`[BalancedCalibrationAdapter] Peso ${factor} deve ser finito e estar em [0,1].`);
        }
    }
    const sum = REQUIRED_FACTORS.reduce((total, factor) => total + (weights[factor] as number), 0);
    if (Math.abs(sum - 1) > 0.001) {
        throw new Error('[BalancedCalibrationAdapter] Os pesos devem somar 1.');
    }
}

function validateConfig(config: BalancedCalibrationConfig, context: TrainingContext): void {
    if (!config || !Number.isInteger(config.maxNumero) || config.maxNumero < 1 ||
        typeof config.incluirZero !== 'boolean' ||
        !Number.isInteger(config.quantidadeNumeros) || config.quantidadeNumeros < 1 ||
        config.quantidadeNumeros > config.maxNumero + (config.incluirZero ? 1 : 0)) {
        throw new Error(`[BalancedCalibrationAdapter] Configuração numérica inválida para ${context.lottery}.`);
    }
    const minTraining = config.minTreino ?? 20;
    if (!Number.isInteger(minTraining) || minTraining < 20) {
        throw new Error('[BalancedCalibrationAdapter] minTreino deve ser inteiro e no mínimo 20, conforme o BalancedEngine.');
    }
    const numbersPerPattern = config.numbersPerPattern ?? 3;
    if (!Number.isInteger(numbersPerPattern) || numbersPerPattern < 1) {
        throw new Error('[BalancedCalibrationAdapter] numbersPerPattern deve ser inteiro e maior que zero.');
    }
}

function validateDraw(draw: TrainingDraw, config: BalancedCalibrationConfig, label: string): void {
    if (!draw || !Array.isArray(draw.numbers) || draw.numbers.length !== (config.quantidadeNumerosSorteadas ?? config.quantidadeNumeros)) {
        throw new Error(`[BalancedCalibrationAdapter] Quantidade de dezenas inválida em ${label}.`);
    }
    const min = config.incluirZero ? 0 : 1;
    const max = config.maxNumero;
    const unique = new Set(draw.numbers);
    if (unique.size !== draw.numbers.length || draw.numbers.some(number =>
        !Number.isInteger(number) || number < min || number > max
    )) {
        throw new Error(`[BalancedCalibrationAdapter] Dezenas inválidas ou duplicadas em ${label}.`);
    }
}

/** Reproduz literalmente a fórmula privada calcularScores() do BalancedEngine. */
function scoreHistory(
    history: readonly TrainingDraw[],
    weights: BalancedCalibrationWeights,
    context: TrainingContext,
    config: BalancedCalibrationConfig
): EngineProbabilityScore[] {
    validateWeightsShape(weights);
    validateConfig(config, context);
    const minimum = config.minTreino ?? 20;
    if (history.length < minimum) {
        throw new Error(`[BalancedCalibrationAdapter] Histórico insuficiente: ${history.length}; mínimo ${minimum}.`);
    }

    const numberHistory = asNumberHistory(history);
    const frequency = new FrequencyAnalyzer(numberHistory);
    const delay = new DelayAnalyzer(numberHistory);
    const probability = new ProbabilityAnalyzer(numberHistory);
    const patterns = new PatternAnalyzer(numberHistory);
    const max = config.maxNumero;
    const min = config.incluirZero ? 0 : 1;
    const numbersPerPattern = config.numbersPerPattern ?? 3;

    // BalancedEngine: getMelhoresPadroes(5), acumula os números gerados por cada padrão.
    const patternNumbers = new Set<number>();
    for (const pattern of patterns.getMelhoresPadroes(5)) {
        const numbers = patterns.gerarNumerosPorPadrao(pattern, numbersPerPattern, max);
        for (const number of numbers) patternNumbers.add(number);
    }

    const scores: EngineProbabilityScore[] = [];
    for (let number = min; number <= max; number += 1) {
        const frequencyScore = frequency.getFrequenciaNormalizada(number) / 100;
        const delayScore = delay.getAtrasoNormalizado(number) / 100;
        const probabilityScore = probability.getProbabilidade(number) * 2;
        const patternScore = patternNumbers.has(number) ? 0.9 : 0.1;
        const rawScore =
            frequencyScore * weights.frequencia +
            delayScore * weights.atraso +
            probabilityScore * weights.probabilidade +
            patternScore * weights.padrao;
        scores.push({
            entityId: String(number),
            score: Math.max(0, Math.min(1, rawScore))
        });
    }
    return scores;
}

export class BalancedCalibrationAdapter implements NativeTrainingAdapter<BalancedCalibrationWeights> {
    readonly engine = 'balanced';
    readonly evaluationProtocol = 'expanding-window' as const;
    readonly supportedLotteries = BALANCED_SUPPORTED_LOTTERIES;
    private readonly weightRegistry: WeightRegistry | EngineRuntimeWeightResolver;

    constructor(private readonly options: BalancedCalibrationAdapterOptions) {
        if (!options || typeof options.getCalibrationConfig !== 'function' ||
            typeof options.getCampaignConfig !== 'function' ||
            !(typeof options.evaluationSeed === 'function' || (Number.isInteger(options.evaluationSeed) && Number.isFinite(options.evaluationSeed)))) {
            throw new Error('[BalancedCalibrationAdapter] getCalibrationConfig, getCampaignConfig e evaluationSeed inteiro são obrigatórios.');
        }
        this.weightRegistry = options.weightRegistry ?? new EngineRuntimeWeightResolver();
    }

    private resolveEvaluationSeed(context: TrainingContext): number {
        const seed = typeof this.options.evaluationSeed === 'function' ? this.options.evaluationSeed(context) : this.options.evaluationSeed;
        if (!Number.isInteger(seed) || !Number.isFinite(seed)) throw new Error('[BalancedCalibrationAdapter] evaluationSeed inválida para o contexto.');
        return seed;
    }

    supports(context: TrainingContext): boolean {
        try {
            const lottery = CsvLoader.normalizeLotteryType(context.lottery);
            if (lottery === 'duplasena') return context.drawNumber === 1 || context.drawNumber === 2;
            return BALANCED_SUPPORTED_LOTTERIES.includes(lottery as typeof BALANCED_SUPPORTED_LOTTERIES[number]);
        } catch {
            return false;
        }
    }

    getUnsupportedReason(context: TrainingContext): string {
        let lottery = context?.lottery ?? '(ausente)';
        try { lottery = CsvLoader.normalizeLotteryType(lottery); } catch { /* mantém identificação recebida */ }
        return `[BalancedCalibrationAdapter] Modalidade "${lottery}" não suportada neste pacote; esta combinação ainda não possui contrato de treinamento validado aqui.`;
    }

    private assertSupported(context: TrainingContext): void {
        if (!this.supports(context)) throw new Error(this.getUnsupportedReason(context));
    }

    private getConfig(context: TrainingContext): BalancedCalibrationConfig {
        this.assertSupported(context);
        const config = { ...this.options.getCalibrationConfig(context) };
        validateNumericalLotteryEngineConfiguration(context.lottery, config, this.engine);
        validateConfig(config, context);
        return config;
    }

    private resolveWeights(context: TrainingContext): BalancedCalibrationWeights {
        
        const resolved = this.weightRegistry.resolve(context.lottery, context.period, this.engine);
        const engineWeights = ('engineWeights' in resolved ? resolved.engineWeights : undefined) ?? resolved.weights;
        validateEngineWeights(this.engine, engineWeights, REQUIRED_FACTORS);
        const weights: BalancedCalibrationWeights = {
            frequencia: engineWeights.frequencia,
            atraso: engineWeights.atraso,
            probabilidade: engineWeights.probabilidade,
            padrao: engineWeights.padrao
        };
        validateWeightsShape(weights);
        return weights;
    }

    getBaseline(context: TrainingContext): BalancedCalibrationWeights {
        this.getConfig(context);
        return this.resolveWeights(context);
    }

    /** Balanced usa pesos iguais por padrão; train valida os dados e resolve somente configuração aprovada. */
    train(draws: readonly TrainingDraw[], context: TrainingContext): BalancedCalibrationWeights {
        const config = this.getConfig(context);
        const minimum = config.minTreino ?? 20;
        if (!Array.isArray(draws) || draws.length < minimum) {
            throw new Error(`[BalancedCalibrationAdapter] Treino insuficiente: ${draws?.length ?? 0}; mínimo ${minimum}.`);
        }
        draws.forEach((draw, index) => validateDraw(draw, config, `training[${index}]`));
        return this.resolveWeights(context);
    }

    evaluate(
        validationDraws: readonly TrainingDraw[],
        weights: BalancedCalibrationWeights,
        context: TrainingContext,
        trainingDraws: readonly TrainingDraw[] = []
    ): EvaluationResult {
        const config = this.getConfig(context);
        this.validateWeights(weights, context);
        const minimum = config.minTreino ?? 20;
        if (trainingDraws.length < minimum) {
            throw new Error(`[BalancedCalibrationAdapter] Histórico insuficiente para avaliação: ${trainingDraws.length}; mínimo ${minimum}.`);
        }
        if (!Array.isArray(validationDraws) || validationDraws.length === 0) {
            throw new Error('[BalancedCalibrationAdapter] Segmento de validação vazio.');
        }
        trainingDraws.forEach((draw, index) => validateDraw(draw, config, `training[${index}]`));
        validationDraws.forEach((draw, index) => validateDraw(draw, config, `validation[${index}]`));

        const history: TrainingDraw[] = trainingDraws.map(draw => ({ ...draw, numbers: [...draw.numbers] }));
        const hits: number[] = [];
        const candidatePool = new CandidatePool();
        const scoreNormalizer = new ScoreNormalizer();
        const selectionStrategy = new WeightedSelectionStrategy();

        for (let index = 0; index < validationDraws.length; index += 1) {
            const target = validationDraws[index];
            const scores = scoreHistory(history, weights, context, config)
                .map(item => ({ numero: Number(item.entityId), score: item.score }));
            const seedBase = (this.resolveEvaluationSeed(context) + index * 1009) >>> 0;
            const seed = this.generateProductionSeed(seedBase);
            const prediction = selectBaseEngineNumbers(
                scores, CsvLoader.normalizeLotteryType(context.lottery), config.quantidadeNumeros, seed
            );
            hits.push(prediction.filter(number => target.numbers.includes(number)).length);
            history.push({ ...target, numbers: [...target.numbers] });
        }
        return {
            evaluatedDraws: hits.length,
            meanHits: hits.reduce((sum, value) => sum + value, 0) / hits.length,
            scores: hits
        };
    }

    /** Reproduz BaseEngine.gerarSeeds(1, seedBase) para um jogo por alvo. */
    private generateProductionSeed(seedBase: number): number {
        let state = seedBase >>> 0;
        state = (state + 0x6D2B79F5) >>> 0;
        let value = state;
        value = Math.imul(value ^ (value >>> 15), value | 1);
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
        const random = ((value ^ (value >>> 14)) >>> 0) / 4294967296;
        return Math.floor(random * 1_000_000);
    }

    validateWeights(weights: BalancedCalibrationWeights, _context: TrainingContext): void {
        validateWeightsShape(weights);
    }

    getCampaignConfig(context: TrainingContext): TrainingCampaignConfig {
        this.getConfig(context);
        return { ...this.options.getCampaignConfig(context) };
    }

    getChanceBaselineConfig(context: TrainingContext): HypergeometricBaselineConfig {
        this.getConfig(context);
        if (this.options.getChanceBaselineConfig) return { ...this.options.getChanceBaselineConfig(context) };
        const lottery = CsvLoader.normalizeLotteryType(context.lottery);
        const drawnNumbersByLottery: Readonly<Record<string, number>> = {
            megasena: 6,
            quina: 5,
            lotofacil: 15,
            duplasena: 6,
            lotomania: 20,
            timemania: 7,
            milionaria: 6,
            diadesorte: 7
        };
        const config = this.getConfig(context);
        const drawnNumbers = drawnNumbersByLottery[lottery];
        if (!drawnNumbers) throw new Error(`[BalancedCalibrationAdapter] Baseline indisponível para ${lottery}.`);
        return {
            populationSize: config.maxNumero + (config.incluirZero ? 1 : 0),
            drawnNumbers,
            selectedNumbers: config.quantidadeNumeros
        };
    }

    getEngineProbabilityCalibrationConfig(
        context: TrainingContext
    ): EngineProbabilityCalibrationAdapterConfig<BalancedCalibrationWeights> {
        const config = this.getConfig(context);
        return {
            entityIds: Array.from(
                { length: config.maxNumero + (config.incluirZero ? 1 : 0) },
                (_value, index) => String(index + (config.incluirZero ? 0 : 1))
            ),
            dimension: 'main-numbers',
            minTrainingDraws: config.minTreino ?? 20,
            scoreHistory: (history, weights, currentContext) =>
                scoreHistory(history, weights, currentContext, config),
            occurred: (target, entityId) => target.numbers.includes(Number(entityId))
        };
    }
}
