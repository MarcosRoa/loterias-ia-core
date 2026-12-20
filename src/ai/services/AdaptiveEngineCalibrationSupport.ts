// CP-13 — INTEGRAÇÃO DE CONTRATOS ENTRE MOTORES E DOMÍNIOS NUMÉRICOS
// CAMINHO: src/ai/services/AdaptiveEngineCalibrationSupport.ts
// DATA: 18/11/2026
// MOTIVO: Separar quantidade de dezenas sorteadas da quantidade selecionada no jogo para os adaptadores adaptativos.
// RESPONSABILIDADE: Validar configuração e histórico sem confundir tamanho do jogo com tamanho do sorteio.
// INTEGRAÇÕES: Statistical; Specialist; Hybrid; Probability; SmartRandom; AdaptiveEngineFoldWeightTrainer.
// CONTRATOS: quantidadeNumeros representa a aposta; quantidadeNumerosSorteadas representa cada resultado histórico; ausência mantém compatibilidade somente quando são iguais.
// DEPENDÊNCIAS FUTURAS: Dupla Sena agrupada e Super Sete posicional ainda exigem caminhos dedicados.
// RESTRIÇÕES: Declara somente as sete modalidades numéricas não posicionais integradas; Dupla Sena, Super Sete e Loteca permanecem bloqueadas.
// ============================================================
// ============================================
// CP-13 — CATÁLOGO EXPLÍCITO DE COBERTURA
// CAMINHO: src/ai/services/AdaptiveEngineCalibrationSupport.ts
// DATA: 18/11/2026
// MOTIVO: Tornar a declaração compartilhada dos cinco adaptadores adaptativos auditável sem duplicar a lista.
// RESPONSABILIDADE: Expor a mesma constante usada pelo contrato supports().
// INTEGRAÇÕES: ProjectReadinessAudit; Statistical/Specialist/Hybrid/Probability/SmartRandom adapters.
// CONTRATOS: A lista cobre sete modalidades numéricas não posicionais; Dupla Sena e Super Sete usam contratos especializados.
// DEPENDÊNCIAS FUTURAS: CP-14 poderá usar o catálogo para pré-seleção de campanhas.
// RESTRIÇÕES: Não amplia suporte, não muda algoritmos nem ativa motores.
// ============================================
// ============================================
// CAMINHO: src/ai/services/AdaptiveEngineCalibrationSupport.ts
// DATA: 12/11/2026
// MOTIVO: Compartilhar validação e execução OOS dos motores adaptativos sem carregar pesos globais potencialmente contaminados por dados futuros.
// PACOTE: 017-I-D
// ============================================
// IMPLEMENTA:
// - Treina pesos com AdaptiveCalibration real, isolado por fold e sem pesos globais.
// - Exige parâmetros explícitos do AdaptiveLearning e valida domínio/cronologia.
// - Reproduz a seleção BaseEngine para modalidades numéricas não posicionais declaradas.
// - Expõe configuração de calibração OOS com scorer específico de cada motor.
// - Não registra adaptadores, habilita runtime ou publica artefatos.
// ============================================

import { CsvLoader } from '../../services/CsvLoader';
import { AdaptiveBrain } from './AdaptiveBrain';
import { AdaptiveLearning, AdaptiveLearningConfig } from './AdaptiveLearning';
import { AdaptiveEngineFoldWeightTrainer } from './AdaptiveEngineFoldWeightTrainer';
import { PredictiveScoringWeights, validarPredictiveScoringWeights } from './PredictiveScoring';
import { TrainingDraw } from './TrainingDatasetFactory';
import { EvaluationResult, TrainingCampaignConfig, TrainingContext } from './TrainingCampaign';
import { NativeTrainingAdapter, EngineProbabilityCalibrationAdapterConfig } from './TrainingJobFactory';
import { HypergeometricBaselineConfig } from './HypergeometricBaseline';
import { EngineProbabilityScore } from './EngineProbabilityCalibrationRunner';
import { CandidatePool } from './CandidatePool';
import { ScoreNormalizer } from './ScoreNormalizer';
import { WeightedSelectionStrategy } from '../strategies/WeightedSelectionStrategy';
import { validateNumericalLotteryEngineConfiguration } from './NumericalLotteryContracts';

export interface AdaptiveEngineCalibrationWeights {
    adaptiveWeights: PredictiveScoringWeights;
}

export interface AdaptiveEngineCalibrationConfig {
    maxNumero: number;
    incluirZero: boolean;
    /** Quantidade de números do jogo gerado pelo motor. */
    quantidadeNumeros: number;
    /** Quantidade de números em cada resultado histórico; difere do jogo na Lotomania e Timemania. */
    quantidadeNumerosSorteadas?: number;
    minTreino: number;
    /** Passo explícito do treinamento walk-forward adaptativo. */
    passo: number;
    /** Parâmetros aprovados do AdaptiveLearning; defaults implícitos não são aceitos. */
    adaptiveLearning: AdaptiveLearningConfig;
    recentWindow?: number;
    topPatternsCount?: number;
    numbersPerPattern?: number;
    dispersao?: number;
    temDispersao?: boolean;
    multiplicadorCandidatos?: number;
}

export interface AdaptiveEngineCalibrationOptions {
    getCalibrationConfig(context: TrainingContext): AdaptiveEngineCalibrationConfig;
    getCampaignConfig(context: TrainingContext): TrainingCampaignConfig;
    evaluationSeed: number | ((context: TrainingContext) => number);
    getChanceBaselineConfig?(context: TrainingContext): HypergeometricBaselineConfig;
}

export const ADAPTIVE_ENGINE_SUPPORTED_LOTTERIES = ['megasena', 'quina', 'lotofacil', 'lotomania', 'timemania', 'milionaria', 'diadesorte'] as const;

export function clonePredictiveWeights(weights: PredictiveScoringWeights): PredictiveScoringWeights {
    return { ...weights };
}

export function validateAdaptiveConfig(config: AdaptiveEngineCalibrationConfig, context: TrainingContext): void {
    if (!config || !Number.isInteger(config.maxNumero) || config.maxNumero < 1 ||
        typeof config.incluirZero !== 'boolean' ||
        !Number.isInteger(config.quantidadeNumeros) || config.quantidadeNumeros < 1 ||
        config.quantidadeNumeros > config.maxNumero + (config.incluirZero ? 1 : 0) ||
        (config.quantidadeNumerosSorteadas !== undefined &&
            (!Number.isInteger(config.quantidadeNumerosSorteadas) || config.quantidadeNumerosSorteadas < 1 ||
             config.quantidadeNumerosSorteadas > config.maxNumero + (config.incluirZero ? 1 : 0)))) {
        throw new Error(`[AdaptiveEngineCalibrationSupport] Configuração numérica inválida para ${context.lottery}.`);
    }
    const minimum = config.minTreino;
    if (!Number.isInteger(minimum) || minimum < 10) {
        throw new Error('[AdaptiveEngineCalibrationSupport] minTreino deve ser explícito, inteiro e no mínimo 10.');
    }
    if (!Number.isInteger(config.passo) || config.passo < 1) {
        throw new Error('[AdaptiveEngineCalibrationSupport] passo adaptativo deve ser explícito e inteiro positivo.');
    }
    const adaptive = config.adaptiveLearning;
    const requiredAdaptiveKeys: Array<keyof AdaptiveLearningConfig> = [
        'pesoMinimo', 'pesoMaximo', 'alteracaoMaxima', 'amostrasMinimas',
        'concursosMinimos', 'sensibilidade', 'suavizacao'
    ];
    if (!adaptive || requiredAdaptiveKeys.some(key =>
        typeof adaptive[key] !== 'number' || !Number.isFinite(adaptive[key])
    )) {
        throw new Error('[AdaptiveEngineCalibrationSupport] adaptiveLearning deve informar explicitamente os sete parâmetros.');
    }
    // Reutiliza a validação oficial do serviço, sem manter uma segunda regra de limites.
    new AdaptiveLearning(adaptive);
    for (const [key, value, minimumValue] of [
        ['recentWindow', config.recentWindow ?? 20, 1],
        ['topPatternsCount', config.topPatternsCount ?? 10, 1],
        ['numbersPerPattern', config.numbersPerPattern ?? 5, 1],
        ['dispersao', config.dispersao ?? 15, 1],
        ['multiplicadorCandidatos', config.multiplicadorCandidatos ?? 5, 1]
    ] as Array<[string, number, number]>) {
        if (!Number.isInteger(value) || value < minimumValue) {
            throw new Error(`[AdaptiveEngineCalibrationSupport] ${key} inválido: ${value}.`);
        }
    }
}

export function validateAdaptiveDraw(draw: TrainingDraw, config: AdaptiveEngineCalibrationConfig, label: string): void {
    if (!draw || !Array.isArray(draw.numbers) || draw.numbers.length !== (config.quantidadeNumerosSorteadas ?? config.quantidadeNumeros)) {
        throw new Error(`[AdaptiveEngineCalibrationSupport] Quantidade de dezenas inválida em ${label}; esperado ${config.quantidadeNumerosSorteadas ?? config.quantidadeNumeros}.`);
    }
    const min = config.incluirZero ? 0 : 1;
    const unique = new Set(draw.numbers);
    if (unique.size !== draw.numbers.length || draw.numbers.some(number =>
        !Number.isInteger(number) || number < min || number > config.maxNumero
    )) {
        throw new Error(`[AdaptiveEngineCalibrationSupport] Dezenas inválidas ou duplicadas em ${label}.`);
    }
}

export function toNumberHistory(draws: readonly TrainingDraw[]): number[][] {
    return draws.map(draw => [...draw.numbers]);
}

export function calculateAdaptiveBrainScores(
    history: readonly TrainingDraw[],
    adaptiveWeights: PredictiveScoringWeights,
    config: AdaptiveEngineCalibrationConfig
): Array<{ numero: number; score: number }> {
    validarPredictiveScoringWeights(adaptiveWeights);
    const brain = new AdaptiveBrain(toNumberHistory(history), {
        maxNumero: config.maxNumero,
        incluirZero: config.incluirZero,
        topPatternsCount: config.topPatternsCount ?? 10,
        numbersPerPattern: config.numbersPerPattern ?? 5,
        recentWindow: config.recentWindow ?? 20
    }, adaptiveWeights);
    const scores = brain.calcularScores();
    if (!Array.isArray(scores) || scores.length === 0) {
        throw new Error('[AdaptiveEngineCalibrationSupport] AdaptiveBrain não retornou scores.');
    }
    return scores;
}

export function validateAdaptiveScoreDomain(
    scores: readonly { numero: number; score: number }[],
    config: AdaptiveEngineCalibrationConfig,
    engine: string
): void {
    const min = config.incluirZero ? 0 : 1;
    const expected = config.maxNumero - min + 1;
    if (!Array.isArray(scores) || scores.length !== expected) {
        throw new Error(`[${engine}] Domínio incompleto: esperado ${expected}, recebido ${scores?.length ?? 0}.`);
    }
    const seen = new Set<number>();
    for (const item of scores) {
        if (!item || !Number.isInteger(item.numero) || item.numero < min || item.numero > config.maxNumero ||
            seen.has(item.numero) || !Number.isFinite(item.score) || item.score < 0 || item.score > 1) {
            throw new Error(`[${engine}] Score inválido, duplicado ou fora do domínio para ${item?.numero}.`);
        }
        seen.add(item.numero);
    }
    if (seen.size !== expected) throw new Error(`[${engine}] Existem entidades ausentes no domínio.`);
}

/** Reproduz BaseEngine.gerarSeeds(1, seedBase), usado pelos motores que chamam selecionarNumeros(). */
export function generateBaseEngineSeed(seedBase: number): number {
    let state = Math.trunc(seedBase) >>> 0;
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    const random = ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    return Math.floor(random * 1_000_000);
}

/** CandidatePool → ScoreNormalizer → WeightedSelectionStrategy, incluindo o complemento de candidatos quando a aposta excede o pool prioritário. */
export function selectBaseEngineNumbers(
    scores: readonly { numero: number; score: number }[],
    lottery: string,
    quantity: number,
    seed: number
): number[] {
    const allScores = scores.map(item => ({ ...item }));
    const pool = new CandidatePool().criarPool(allScores, lottery);
    if (!Array.isArray(pool) || pool.length === 0 || allScores.length < quantity) {
        throw new Error(`[AdaptiveEngineCalibrationSupport] Candidatos insuficientes para ${lottery}: pool=${pool?.length ?? 0}, domínio=${allScores.length}, solicitado=${quantity}.`);
    }
    const normalizer = new ScoreNormalizer();
    const selector = new WeightedSelectionStrategy();
    const normalizedPool = normalizer.normalizar(pool.map(item => ({ numero: item.numero, score: item.score })));
    if (quantity <= normalizedPool.length) {
        return selector.selecionar(normalizedPool, quantity, { seed, poolSize: normalizedPool.length });
    }

    // Reproduz o ramo de BaseEngine para Lotomania: seleciona todo o pool prioritário
    // e completa a aposta com scores reais dos candidatos restantes.
    const poolNumbers = new Set(pool.map(item => item.numero));
    const remainingScores = allScores.filter(item => !poolNumbers.has(item.numero));
    const remainingQuantity = quantity - normalizedPool.length;
    if (remainingScores.length < remainingQuantity) {
        throw new Error(`[AdaptiveEngineCalibrationSupport] Candidatos restantes insuficientes para ${lottery}.`);
    }
    const prioritized = selector.selecionar(normalizedPool, normalizedPool.length, { seed, poolSize: normalizedPool.length });
    const normalizedRemaining = normalizer.normalizar(remainingScores);
    const remainingSeed = generateBaseEngineSeed((seed + 2000) >>> 0);
    const remainder = selector.selecionar(normalizedRemaining, remainingQuantity, { seed: remainingSeed, poolSize: normalizedRemaining.length });
    const result = [...prioritized, ...remainder];
    if (result.length !== quantity || new Set(result).size !== quantity) {
        throw new Error(`[AdaptiveEngineCalibrationSupport] Seleção final inválida para ${lottery}.`);
    }
    return result;
}

export abstract class BaseAdaptiveEngineCalibrationAdapter implements NativeTrainingAdapter<AdaptiveEngineCalibrationWeights> {
    abstract readonly engine: string;
    readonly evaluationProtocol = 'expanding-window' as const;
    readonly supportedLotteries = ADAPTIVE_ENGINE_SUPPORTED_LOTTERIES;

    protected constructor(protected readonly options: AdaptiveEngineCalibrationOptions) {
        if (!options || typeof options.getCalibrationConfig !== 'function' ||
            typeof options.getCampaignConfig !== 'function' ||
            !(typeof options.evaluationSeed === 'function' || (Number.isInteger(options.evaluationSeed) && Number.isFinite(options.evaluationSeed)))) {
            throw new Error(`[BaseAdaptiveEngineCalibrationAdapter] getCalibrationConfig, getCampaignConfig e evaluationSeed são obrigatórios.`);
        }
    }

    protected resolveEvaluationSeed(context: TrainingContext): number {
        const seed = typeof this.options.evaluationSeed === 'function' ? this.options.evaluationSeed(context) : this.options.evaluationSeed;
        if (!Number.isInteger(seed) || !Number.isFinite(seed)) throw new Error(`[${this.engine}] evaluationSeed inválida para o contexto.`);
        return seed;
    }

    supports(context: TrainingContext): boolean {
        try {
            const lottery = CsvLoader.normalizeLotteryType(context.lottery);
            if (lottery === 'duplasena') return context.drawNumber === 1 || context.drawNumber === 2;
            return ADAPTIVE_ENGINE_SUPPORTED_LOTTERIES.includes(
                lottery as typeof ADAPTIVE_ENGINE_SUPPORTED_LOTTERIES[number]
            );
        } catch { return false; }
    }

    getUnsupportedReason(context: TrainingContext): string {
        let lottery = context?.lottery ?? '(ausente)';
        try { lottery = CsvLoader.normalizeLotteryType(lottery); } catch { /* mantém valor recebido */ }
        return `[${this.engine}] Modalidade "${lottery}" não suportada neste pacote; esta combinação ainda não possui contrato de treinamento validado.`;
    }

    protected assertSupported(context: TrainingContext): void {
        if (!this.supports(context)) throw new Error(this.getUnsupportedReason(context));
    }

    protected getConfig(context: TrainingContext): AdaptiveEngineCalibrationConfig {
        this.assertSupported(context);
        const config = { ...this.options.getCalibrationConfig(context) };
        validateNumericalLotteryEngineConfiguration(context.lottery, config, this.engine);
        validateAdaptiveConfig(config, context);
        return config;
    }

    getBaseline(context: TrainingContext): AdaptiveEngineCalibrationWeights {
        this.getConfig(context);
        // Baseline canônico do próprio AdaptiveCalibration; não consulta pesos globais.
        const adaptiveWeights = AdaptiveEngineFoldWeightTrainer.baseline();
        return { adaptiveWeights };
    }

    train(draws: readonly TrainingDraw[], context: TrainingContext): AdaptiveEngineCalibrationWeights {
        const config = this.getConfig(context);
        draws.forEach((draw, index) => validateAdaptiveDraw(draw, config, `training[${index}]`));
        // A cada job/fold é criada uma instância nova do AdaptiveCalibration.
        // Nenhum peso global, arquivo de runtime ou resultado posterior é consultado.
        const adaptiveWeights = AdaptiveEngineFoldWeightTrainer.train(draws, context, {
            ...config,
            quantidadeNumerosSorteadas: config.quantidadeNumerosSorteadas ?? config.quantidadeNumeros
        });
        validarPredictiveScoringWeights(adaptiveWeights);
        return { adaptiveWeights };
    }

    evaluate(
        validationDraws: readonly TrainingDraw[],
        weights: AdaptiveEngineCalibrationWeights,
        context: TrainingContext,
        trainingDraws: readonly TrainingDraw[] = []
    ): EvaluationResult {
        const config = this.getConfig(context);
        this.validateWeights(weights, context);
        const minimum = config.minTreino;
        if (trainingDraws.length < minimum) throw new Error(`[${this.engine}] Histórico insuficiente: ${trainingDraws.length}; mínimo ${minimum}.`);
        if (!Array.isArray(validationDraws) || validationDraws.length === 0) throw new Error(`[${this.engine}] Validação vazia.`);
        trainingDraws.forEach((draw, index) => validateAdaptiveDraw(draw, config, `training[${index}]`));
        validationDraws.forEach((draw, index) => validateAdaptiveDraw(draw, config, `validation[${index}]`));
        const history = trainingDraws.map(draw => ({ ...draw, numbers: [...draw.numbers] }));
        const hits: number[] = [];
        for (let index = 0; index < validationDraws.length; index += 1) {
            const target = validationDraws[index];
            const seedBase = (this.resolveEvaluationSeed(context) + index * 1009) >>> 0;
            const scores = this.scoreHistory(history, weights, context, config, seedBase);
            const numericScores = scores.map(item => ({ numero: Number(item.entityId), score: item.score }));
            validateAdaptiveScoreDomain(numericScores, config, this.engine);
            const prediction = this.selectPrediction(numericScores, context, config, seedBase);
            hits.push(prediction.filter(number => target.numbers.includes(number)).length);
            history.push({ ...target, numbers: [...target.numbers] });
        }
        return { evaluatedDraws: hits.length, meanHits: hits.reduce((sum, value) => sum + value, 0) / hits.length, scores: hits };
    }

    validateWeights(weights: AdaptiveEngineCalibrationWeights, _context: TrainingContext): void {
        if (!weights || typeof weights !== 'object' || !weights.adaptiveWeights) throw new Error(`[${this.engine}] adaptiveWeights ausentes.`);
        validarPredictiveScoringWeights(weights.adaptiveWeights);
    }

    getCampaignConfig(context: TrainingContext): TrainingCampaignConfig {
        this.getConfig(context);
        return { ...this.options.getCampaignConfig(context) };
    }

    getChanceBaselineConfig(context: TrainingContext): HypergeometricBaselineConfig {
        const config = this.getConfig(context);
        if (this.options.getChanceBaselineConfig) return { ...this.options.getChanceBaselineConfig(context) };
        const lottery = CsvLoader.normalizeLotteryType(context.lottery);
        const drawnNumbersByLottery: Readonly<Record<string, number>> = {
            megasena: 6, quina: 5, lotofacil: 15, duplasena: 6,
            lotomania: 20, timemania: 7, milionaria: 6, diadesorte: 7
        };
        const drawnNumbers = drawnNumbersByLottery[lottery];
        if (!drawnNumbers) throw new Error(`[${this.engine}] Baseline indisponível para ${lottery}.`);
        return { populationSize: config.maxNumero + (config.incluirZero ? 1 : 0), drawnNumbers, selectedNumbers: config.quantidadeNumeros };
    }

    getEngineProbabilityCalibrationConfig(context: TrainingContext): EngineProbabilityCalibrationAdapterConfig<AdaptiveEngineCalibrationWeights> {
        const config = this.getConfig(context);
        return {
            entityIds: Array.from({ length: config.maxNumero + (config.incluirZero ? 1 : 0) }, (_value, index) => String(index + (config.incluirZero ? 0 : 1))),
            dimension: 'main-numbers',
            minTrainingDraws: config.minTreino,
            scoreHistory: (history, weights, currentContext) => this.scoreHistory(history, weights, currentContext, config, this.calibrationSeed(history, context)),
            occurred: (target, entityId) => target.numbers.includes(Number(entityId))
        };
    }

    /** A seed por tamanho do histórico torna o scorer reproduzível e evita aleatoriedade implícita. */
    protected calibrationSeed(history: readonly TrainingDraw[], context: TrainingContext): number {
        return (this.resolveEvaluationSeed(context) + history.length * 1009) >>> 0;
    }

    protected abstract scoreHistory(
        history: readonly TrainingDraw[],
        weights: AdaptiveEngineCalibrationWeights,
        context: TrainingContext,
        config: AdaptiveEngineCalibrationConfig,
        seed: number
    ): EngineProbabilityScore[];

    protected selectPrediction(
        scores: readonly { numero: number; score: number }[],
        context: TrainingContext,
        config: AdaptiveEngineCalibrationConfig,
        seedBase: number
    ): number[] {
        return selectBaseEngineNumbers(scores, CsvLoader.normalizeLotteryType(context.lottery), config.quantidadeNumeros, generateBaseEngineSeed(seedBase));
    }
}
