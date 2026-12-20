// CP-13 — INTEGRAÇÃO DE CONTRATOS ENTRE MOTORES E DOMÍNIOS NUMÉRICOS
// CAMINHO: src/ai/services/ConservativeCalibrationAdapter.ts
// DATA: 18/11/2026
// MOTIVO: Separar validação de histórico e quantidade selecionada, preservando o scorer Conservative.
// RESPONSABILIDADE: Validar tamanho histórico próprio e manter quantidade da aposta na seleção e baseline.
// INTEGRAÇÕES: NumericalLotteryContracts; CandidatePool; ScoreNormalizer; WeightedSelectionStrategy.
// CONTRATOS: Sem quantidade histórica explícita, somente contratos com cardinalidades iguais permanecem compatíveis.
// DEPENDÊNCIAS FUTURAS: Extensão de suporte somente após validação ponta a ponta da modalidade.
// RESTRIÇÕES: A lista supportedLotteries cobre sete modalidades numéricas não posicionais; Dupla Sena, Super Sete e Loteca permanecem bloqueadas.
// ============================================================
// ============================================
// CP-13 — CATÁLOGO EXPLÍCITO DE COBERTURA
// CAMINHO: src/ai/services/ConservativeCalibrationAdapter.ts
// DATA: 18/11/2026
// MOTIVO: Expor a declaração de cobertura já utilizada pelo adaptador como fonte única para a auditoria integral.
// RESPONSABILIDADE: Manter o contrato de loterias suportadas sem ampliar a cobertura.
// INTEGRAÇÕES: ProjectReadinessAudit; TrainingAdapterRegistry.
// CONTRATOS: Exporta a mesma lista consumida por supports() e supportedLotteries.
// DEPENDÊNCIAS FUTURAS: CP-14 poderá consumir a auditoria para filtrar campanhas elegíveis.
// RESTRIÇÕES: Não habilita modalidades, não altera geração, treinamento, pesos, publicação ou runtime.
// ============================================
// ============================================
// CAMINHO: src/ai/services/ConservativeCalibrationAdapter.ts
// DATA: 12/11/2026
// MOTIVO: Implementar calibração OOS própria do Conservative, reproduzindo o scorer de produção.
// PACOTE: 017-I-A
// ============================================
// IMPLEMENTA:
// - Usa exatamente os analisadores FrequencyAnalyzer e DelayAnalyzer do ConservativeEngine.
// - Mantém os pesos 70% frequência / 30% atraso, ou resolve pesos aprovados por período quando a flag de produção está ativa.
// - Avalia por expanding-window, com pesos congelados e histórico atualizado somente após cada alvo.
// - Expõe domínio completo e scorer próprio para o EngineProbabilityCalibrationRunner.
// - Restringe suporte inicial a Mega-Sena, Quina e Lotofácil; não presume compatibilidade com modalidades especiais.
// - Não altera nem registra automaticamente o adaptador no runtime.
// ============================================

import { CsvLoader } from '../../services/CsvLoader';
import { validateNumericalLotteryEngineConfiguration } from './NumericalLotteryContracts';
import { selectBaseEngineNumbers } from './AdaptiveEngineCalibrationSupport';
import { FrequencyAnalyzer } from '../analysis/FrequencyAnalyzer';
import { DelayAnalyzer } from '../analysis/DelayAnalyzer';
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

export interface ConservativeCalibrationWeights {
    frequencia: number;
    atraso: number;
}

export interface ConservativeCalibrationConfig {
    maxNumero: number;
    incluirZero: boolean;
    /** Quantidade de números selecionados no jogo. */
    quantidadeNumeros: number;
    /** Quantidade de números por sorteio histórico; difere para Lotomania e Timemania. */
    quantidadeNumerosSorteadas?: number;
    minTreino?: number;
}

export interface ConservativeCalibrationAdapterOptions {
    getCalibrationConfig(context: TrainingContext): ConservativeCalibrationConfig;
    getCampaignConfig(context: TrainingContext): TrainingCampaignConfig;
    getChanceBaselineConfig?(context: TrainingContext): HypergeometricBaselineConfig;
    weightRegistry?: WeightRegistry | EngineRuntimeWeightResolver;
    /** Seed-base pré-registrada para avaliação reproduzível do seletor de produção. */
    evaluationSeed: number | ((context: TrainingContext) => number);
}

const DEFAULT_WEIGHTS: ConservativeCalibrationWeights = Object.freeze({
    frequencia: 0.70,
    atraso: 0.30
});

export const CONSERVATIVE_SUPPORTED_LOTTERIES = ['megasena', 'quina', 'lotofacil', 'lotomania', 'timemania', 'milionaria', 'diadesorte'] as const;

function asNumberHistory(draws: readonly TrainingDraw[]): number[][] {
    return draws.map(draw => [...draw.numbers]);
}

function validateWeightsShape(value: unknown): asserts value is ConservativeCalibrationWeights {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('[ConservativeCalibrationAdapter] Pesos devem ser um objeto.');
    }
    const weights = value as Record<string, unknown>;
    const keys = Object.keys(weights).sort();
    if (keys.length !== 2 || keys[0] !== 'atraso' || keys[1] !== 'frequencia') {
        throw new Error('[ConservativeCalibrationAdapter] Esquema de pesos incompatível; esperado frequencia e atraso.');
    }
    const frequency = weights.frequencia;
    const delay = weights.atraso;
    if (typeof frequency !== 'number' || !Number.isFinite(frequency) || frequency < 0 || frequency > 1 ||
        typeof delay !== 'number' || !Number.isFinite(delay) || delay < 0 || delay > 1) {
        throw new Error('[ConservativeCalibrationAdapter] Pesos devem ser finitos e estar em [0,1].');
    }
    if (Math.abs(frequency + delay - 1) > 0.001) {
        throw new Error('[ConservativeCalibrationAdapter] Os pesos devem somar 1.');
    }
}

function validateConfig(config: ConservativeCalibrationConfig, context: TrainingContext): void {
    if (!config || !Number.isInteger(config.maxNumero) || config.maxNumero < 1 ||
        typeof config.incluirZero !== 'boolean' ||
        !Number.isInteger(config.quantidadeNumeros) || config.quantidadeNumeros < 1 ||
        config.quantidadeNumeros > config.maxNumero + (config.incluirZero ? 1 : 0)) {
        throw new Error(`[ConservativeCalibrationAdapter] Configuração numérica inválida para ${context.lottery}.`);
    }
    const minTraining = config.minTreino ?? 15;
    if (!Number.isInteger(minTraining) || minTraining < 15) {
        throw new Error('[ConservativeCalibrationAdapter] minTreino deve ser inteiro e no mínimo 15, conforme o ConservativeEngine.');
    }
}

function validateDraw(draw: TrainingDraw, config: ConservativeCalibrationConfig, label: string): void {
    if (!draw || !Array.isArray(draw.numbers) || draw.numbers.length !== (config.quantidadeNumerosSorteadas ?? config.quantidadeNumeros)) {
        throw new Error(`[ConservativeCalibrationAdapter] Quantidade de dezenas inválida em ${label}.`);
    }
    const min = config.incluirZero ? 0 : 1;
    const max = config.maxNumero;
    const unique = new Set(draw.numbers);
    if (unique.size !== draw.numbers.length || draw.numbers.some(number =>
        !Number.isInteger(number) || number < min || number > max
    )) {
        throw new Error(`[ConservativeCalibrationAdapter] Dezenas inválidas ou duplicadas em ${label}.`);
    }
}

/** Reproduz literalmente o cálculo privado calcularScores() do ConservativeEngine. */
function scoreHistory(
    history: readonly TrainingDraw[],
    weights: ConservativeCalibrationWeights,
    context: TrainingContext,
    config: ConservativeCalibrationConfig
): EngineProbabilityScore[] {
    validateWeightsShape(weights);
    validateConfig(config, context);
    if (history.length < (config.minTreino ?? 15)) {
        throw new Error(`[ConservativeCalibrationAdapter] Histórico insuficiente: ${history.length}; mínimo ${config.minTreino ?? 15}.`);
    }
    const numberHistory = asNumberHistory(history);
    const frequency = new FrequencyAnalyzer(numberHistory);
    const delay = new DelayAnalyzer(numberHistory);
    const min = config.incluirZero ? 0 : 1;
    const scores: EngineProbabilityScore[] = [];

    for (let number = min; number <= config.maxNumero; number += 1) {
        const frequencyScore = frequency.getFrequenciaNormalizada(number) / 100;
        const delayScore = delay.getAtrasoNormalizado(number) / 100;
        const rawScore = frequencyScore * weights.frequencia + delayScore * weights.atraso;
        scores.push({
            entityId: String(number),
            score: Math.max(0, Math.min(1, rawScore))
        });
    }
    return scores;
}

export class ConservativeCalibrationAdapter implements NativeTrainingAdapter<ConservativeCalibrationWeights> {
    readonly engine = 'conservative';
    readonly evaluationProtocol = 'expanding-window' as const;
    readonly supportedLotteries = CONSERVATIVE_SUPPORTED_LOTTERIES;
    private readonly weightRegistry: WeightRegistry | EngineRuntimeWeightResolver;

    constructor(private readonly options: ConservativeCalibrationAdapterOptions) {
        if (!options || typeof options.getCalibrationConfig !== 'function' ||
            typeof options.getCampaignConfig !== 'function' ||
            !(typeof options.evaluationSeed === 'function' || (Number.isInteger(options.evaluationSeed) && Number.isFinite(options.evaluationSeed)))) {
            throw new Error('[ConservativeCalibrationAdapter] getCalibrationConfig, getCampaignConfig e evaluationSeed inteiro são obrigatórios.');
        }
        this.weightRegistry = options.weightRegistry ?? new EngineRuntimeWeightResolver();
    }

    private resolveEvaluationSeed(context: TrainingContext): number {
        const seed = typeof this.options.evaluationSeed === 'function' ? this.options.evaluationSeed(context) : this.options.evaluationSeed;
        if (!Number.isInteger(seed) || !Number.isFinite(seed)) throw new Error('[ConservativeCalibrationAdapter] evaluationSeed inválida para o contexto.');
        return seed;
    }

    supports(context: TrainingContext): boolean {
        try {
            const lottery = CsvLoader.normalizeLotteryType(context.lottery);
            if (lottery === 'duplasena') return context.drawNumber === 1 || context.drawNumber === 2;
            return CONSERVATIVE_SUPPORTED_LOTTERIES.includes(lottery as typeof CONSERVATIVE_SUPPORTED_LOTTERIES[number]);
        } catch {
            return false;
        }
    }

    getUnsupportedReason(context: TrainingContext): string {
        let lottery = context?.lottery ?? '(ausente)';
        try { lottery = CsvLoader.normalizeLotteryType(lottery); } catch { /* mantém identificação recebida */ }
        return `[ConservativeCalibrationAdapter] Modalidade "${lottery}" não suportada neste pacote; esta combinação ainda não possui contrato de treinamento validado aqui.`;
    }

    private assertSupported(context: TrainingContext): void {
        if (!this.supports(context)) throw new Error(this.getUnsupportedReason(context));
    }

    private getConfig(context: TrainingContext): ConservativeCalibrationConfig {
        this.assertSupported(context);
        const config = { ...this.options.getCalibrationConfig(context) };
        validateNumericalLotteryEngineConfiguration(context.lottery, config, this.engine);
        validateConfig(config, context);
        return config;
    }

    private resolveWeights(context: TrainingContext): ConservativeCalibrationWeights {
        
        const resolved = this.weightRegistry.resolve(context.lottery, context.period, this.engine);
        const engineWeights = ('engineWeights' in resolved ? resolved.engineWeights : undefined) ?? resolved.weights;
        validateEngineWeights(this.engine, engineWeights, ['frequencia', 'atraso']);
        const weights = {
            frequencia: engineWeights.frequencia,
            atraso: engineWeights.atraso
        };
        validateWeightsShape(weights);
        return weights;
    }

    getBaseline(context: TrainingContext): ConservativeCalibrationWeights {
        this.getConfig(context);
        return this.resolveWeights(context);
    }

    /** Conservative não ajusta pesos a partir da amostra: os parâmetros são fixos/configurados. */
    train(draws: readonly TrainingDraw[], context: TrainingContext): ConservativeCalibrationWeights {
        const config = this.getConfig(context);
        const minimum = config.minTreino ?? 15;
        if (!Array.isArray(draws) || draws.length < minimum) {
            throw new Error(`[ConservativeCalibrationAdapter] Treino insuficiente: ${draws?.length ?? 0}; mínimo ${minimum}.`);
        }
        draws.forEach((draw, index) => validateDraw(draw, config, `training[${index}]`));
        return this.resolveWeights(context);
    }

    evaluate(
        validationDraws: readonly TrainingDraw[],
        weights: ConservativeCalibrationWeights,
        context: TrainingContext,
        trainingDraws: readonly TrainingDraw[] = []
    ): EvaluationResult {
        const config = this.getConfig(context);
        this.validateWeights(weights, context);
        const minimum = config.minTreino ?? 15;
        if (trainingDraws.length < minimum) {
            throw new Error(`[ConservativeCalibrationAdapter] Histórico insuficiente para avaliação: ${trainingDraws.length}; mínimo ${minimum}.`);
        }
        if (!Array.isArray(validationDraws) || validationDraws.length === 0) {
            throw new Error('[ConservativeCalibrationAdapter] Segmento de validação vazio.');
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
            // Reproduz CandidatePool e o complemento de candidatos usado pela BaseEngine.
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

    /** Reproduz BaseEngine.gerarSeeds(1, seedBase) com o mesmo PRNG Mulberry32. */
    private generateProductionSeed(seedBase: number): number {
        let state = seedBase >>> 0;
        state = (state + 0x6D2B79F5) >>> 0;
        let value = state;
        value = Math.imul(value ^ (value >>> 15), value | 1);
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
        const random = ((value ^ (value >>> 14)) >>> 0) / 4294967296;
        return Math.floor(random * 1_000_000);
    }

    validateWeights(weights: ConservativeCalibrationWeights, _context: TrainingContext): void {
        validateWeightsShape(weights);
    }

    getCampaignConfig(context: TrainingContext): TrainingCampaignConfig {
        this.getConfig(context);
        return { ...this.options.getCampaignConfig(context) };
    }

    getChanceBaselineConfig(context: TrainingContext): HypergeometricBaselineConfig {
        this.getConfig(context);
        if (this.options.getChanceBaselineConfig) {
            return { ...this.options.getChanceBaselineConfig(context) };
        }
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
        if (!drawnNumbers) throw new Error(`[ConservativeCalibrationAdapter] Baseline indisponível para ${lottery}.`);
        return {
            populationSize: config.maxNumero + (config.incluirZero ? 1 : 0),
            drawnNumbers,
            selectedNumbers: config.quantidadeNumeros
        };
    }

    getEngineProbabilityCalibrationConfig(
        context: TrainingContext
    ): EngineProbabilityCalibrationAdapterConfig<ConservativeCalibrationWeights> {
        const config = this.getConfig(context);
        return {
            entityIds: Array.from(
                { length: config.maxNumero + (config.incluirZero ? 1 : 0) },
                (_value, index) => String(index + (config.incluirZero ? 0 : 1))
            ),
            dimension: 'main-numbers',
            minTrainingDraws: config.minTreino ?? 15,
            scoreHistory: (history, weights, currentContext) =>
                scoreHistory(history, weights, currentContext, config),
            occurred: (target, entityId) => target.numbers.includes(Number(entityId))
        };
    }
}
