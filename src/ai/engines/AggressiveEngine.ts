/** CP31-PROD-02 | Sem encaminhamento mensal no fluxo operacional. */
/** CP30.1.1 | 11/12/2026 | CAMINHO: src/ai/engines/AggressiveEngine.ts | MOTIVO: Encaminhar o filtro mensal Super Sete ao registro posicional independente em cada motor, sem fallback para pesos canônicos. */
/** CP-29C-C | 11/12/2026
 * CAMINHO: src/ai/engines/AggressiveEngine.ts
 * MOTIVO: Impedir que a Loteca entre na geração de jogos, preservando seu treinamento diagnóstico especializado.
 * RESPONSABILIDADE: Aplicar o bloqueio compartilhado antes de qualquer seleção, scorer ou fallback.
 */
/**
 * ATUALIZAÇÃO CP14 — 22/11/2026
 * CAMINHO: src/ai/engines/AggressiveEngine.ts
 * MOTIVO: Integrar geração especializada da Dupla Sena sem achatar os dois sorteios no scorer numérico comum.
 * RESPONSABILIDADE: Encaminhar a modalidade à estratégia específica do motor e preservar os fluxos das demais loterias.
 */
/**
 * ATUALIZAÇÃO CP14 — 19/11/2026
 * MOTIVO: Integrar a geração da Loteca por três colunas estatísticas, preservando a estratégia específica deste motor.
 * RESPONSABILIDADE: Encaminhar Loteca à inteligência posicional 1/X/2 antes dos fluxos numéricos genéricos.
 */
// ============================================
// CAMINHO: src/ai/engines/AggressiveEngine.ts
// DATA: 11/11/2026
// MOTIVO: Conectar fatores do motor agressivo ao registro versionado por loteria e período.
// PACOTE: 017 — Roteamento de conhecimento por período.
// ============================================
// ============================================
// CAMINHO: src/ai/engines/AggressiveEngine.ts
// DATA: 11/11/2026
// MOTIVO: Remover métricas que não representam desempenho preditivo observado e padronizar a evidência entregue pelo motor.
// ============================================
// IMPLEMENTA:
// - Remove percentuais de confiança não medidos.
// - Declara desempenho preditivo como não avaliado até existir relatório Walk-Forward validado.
// ============================================
// ============================================
// CAMINHO: src/ai/engines/AggressiveEngine.ts
// DATA CRIAÇÃO: 2026-01-20
// STATUS: ⏳ PENDENTE APROVAÇÃO
// VERSÃO: 1.0.0 
// ============================================
// 
// SEÇÃO 1: IMPORTS
// SEÇÃO 2: AGGRESSIVE ENGINE
// SEÇÃO 3: MÉTODO GERAR JOGOS
// SEÇÃO 4: CÁLCULO DE SCORES
// SEÇÃO 5: EXPORTS
// ============================================

// ============================================
// SEÇÃO 1: IMPORTS
// ============================================

import { createNotEvaluatedPredictionEvidence } from '../evaluation/PredictionEvidence';
import {
    BaseEngine,
    EngineConfig,
    EngineExtras,
    EngineResult,
    JogoGerado
} from './BaseEngine';

import { FrequencyAnalyzer } from '../analysis/FrequencyAnalyzer';
import { DelayAnalyzer } from '../analysis/DelayAnalyzer';
import { ProbabilityAnalyzer } from '../analysis/ProbabilityAnalyzer';
import { PatternAnalyzer } from '../analysis/PatternAnalyzer';
import { ScoreItem } from '../types';
import { applyPeriodEngineWeights } from '../services/PeriodEngineWeightAdapter';
import { EngineLearningBridge } from '../services/EngineLearningBridge';

// ============================================
// SEÇÃO 2: AGGRESSIVE ENGINE
// ============================================

/**
 * Motor de IA Agressiva
 * 
 * Responsabilidade:
 * - Focar em padrões e probabilidades
 * - Buscar tendências emergentes
 * - Priorizar números com maior potencial preditivo
 * - Abordagem mais arriscada e exploratória
 * 
 * Fluxo:
 * 1. Obtém dados de múltiplos analisadores
 * 2. Calcula score com ênfase em padrões e probabilidades
 * 3. Chama selecionarNumeros() da BaseEngine
 * 4. Retorna jogos com explicações
 * 
 * Características:
 * - Maior peso em padrões (40%)
 * - Maior peso em probabilidade (30%)
 * - Menor peso em frequência e atraso
 * - Abordagem agressiva e exploratória
 * 
 * @throws Error se dados forem insuficientes ou dependências não inicializadas
 * 
 * @example
 * ```typescript
 * const engine = new AggressiveEngine(dados, config, isPro, extras);
 * const result = engine.gerarJogos(5, 12345);
 * ```
 */
export class AggressiveEngine extends BaseEngine {
/**
     * Número mínimo de concursos para operar
     */
    private readonly MIN_DRAWS = 25;

    /**
     * Pesos para o cálculo do score
     * 
     * A Aggressive Engine dá ênfase a padrões e probabilidades:
     * - Padrão: 40% (principal fator)
     * - Probabilidade: 30%
     * - Frequência: 20%
     * - Atraso: 10%
     */
    private weights = {
        padrao: 0.40,
        probabilidade: 0.30,
        frequencia: 0.20,
        atraso: 0.10
    };

    /**
     * Quantos números gerar por padrão
     */
    private numbersPerPattern: number = 5;

    /**
     * Quantos padrões considerar
     */
    private topPatternsCount: number = 8;

    constructor(
        dados: number[][],
        config: EngineConfig,
        isPro: boolean = false,
        extras?: EngineExtras
    ) {
        super(dados, config, isPro, extras);
        // Validação inicial
        this.validarDependencias();
    }

    // ============================================
    // SEÇÃO 3: MÉTODO GERAR JOGOS
    // ============================================

    getNome(): string {
        return '🔥 IA Agressiva';
    }

    getDescricao(): string {
        return 'Foca em padrões e probabilidades, busca tendências emergentes';
    }

    gerarJogos(quantidade: number, seed: number, params: any = {}): EngineResult {
        this.assertGenerationEnabled();
        // ============================================
        // VALIDAÇÕES EXPLÍCITAS - SEM FALLBACK
        // ============================================
        const duplaSenaResult = this.gerarJogosDuplaSenaEspecializado(quantidade, seed, 'aggressive');
        if (duplaSenaResult) return duplaSenaResult;

        if (this.config.isSuperSete || this.config.lotteryType === 'supersete') {
            return this.gerarJogosSuperSetePosicional(quantidade, seed);
        }

        this.validarContexto();
        this.validarQuantidade(quantidade);
        this.validarDadosSuficientes();

        // Pesos versionados por loteria/período/motor; sem fallback entre perfis.
        applyPeriodEngineWeights(
            { lotteryType: this.config.lotteryType, period: this.config.period },
            'aggressive',
            ['padrao', 'probabilidade', 'frequencia', 'atraso'],
            weights => {
                this.weights = {
                    padrao: weights.padrao,
                    probabilidade: weights.probabilidade,
                    frequencia: weights.frequencia,
                    atraso: weights.atraso
                };
            }
        );

        // ============================================
        // PARÂMETROS
        // ============================================
        if (params.numbersPerPattern !== undefined) {
            this.numbersPerPattern = params.numbersPerPattern;
        }
        if (params.topPatternsCount !== undefined) {
            this.topPatternsCount = params.topPatternsCount;
        }

        // ============================================
        // OBTÉM ANALISADORES COM VALIDAÇÃO
        // ============================================
        const frequency = this.obterFrequency();
        const delay = this.obterDelay();
        const probability = this.obterProbability();
        const patterns = this.obterPatterns();

        // ============================================
        // CALCULA SCORES (DETERMINÍSTICO - SEM SEED)
        // ============================================
        const scores = this.calcularScores(
            frequency,
            delay,
            probability,
            patterns
        );

        // ============================================
        // GERA SEEDS DETERMINÍSTICAS
        // ============================================
        const seeds = this.gerarSeeds(quantidade, seed);

        // ============================================
        // GERA JOGOS
        // ============================================
        const jogos: JogoGerado[] = [];
        let jogosGerados: number[][] = [];

        for (let i = 0; i < quantidade; i++) {
            // Seleciona números usando a nova arquitetura
            const numeros = this.selecionarNumeros(
                scores,
                this.config.numerosPadrao,
                seeds[i],
                jogosGerados
            );

            // Cria o jogo
            const jogo = this.criarJogo(numeros, seeds[i], [
                '🔥 Baseado em padrões e probabilidades',
                '📊 Foco em tendências emergentes'
            ]);
            
            jogos.push(jogo);
            jogosGerados.push(numeros);
        }

        // ============================================
        // ============================================

        return {
            games: jogos,
            confidence: null,
            predictionEvidence: createNotEvaluatedPredictionEvidence(),
            engineName: this.getNome(),
            explanation: [
                'Desempenho preditivo ainda não medido fora da amostra.',
                `🔥 ${this.dados.length} concursos analisados`,
                `📊 ${this.topPatternsCount} padrões detectados`
            ]
        };
    }

    // ============================================
    // SEÇÃO 4: CÁLCULO DE SCORES
    // ============================================

    /**
     * Calcula scores agressivos para todos os números
     * 
     * ⚠️ Este método é DETERMINÍSTICO.
     * A mesma entrada produz a mesma saída.
     * A aleatoriedade é introduzida apenas na seleção.
     * 
     * @param frequency - Analisador de frequência
     * @param delay - Analisador de atraso
     * @param probability - Analisador de probabilidade
     * @param patterns - Analisador de padrões
     * @returns Lista de scores
     */
    private calcularScores(
        frequency: FrequencyAnalyzer,
        delay: DelayAnalyzer,
        probability: ProbabilityAnalyzer,
        patterns: PatternAnalyzer
    ): ScoreItem[] {
        const min = this.config.incluirZero ? 0 : 1;
        const max = this.config.maxNumero;
        const scores: ScoreItem[] = [];

        // ============================================
        // OBTÉM NÚMEROS DOS MELHORES PADRÕES
        // ============================================
        const melhoresPadroes = patterns.getMelhoresPadroes(this.topPatternsCount);
        const padroesNumeros = new Set<number>();
        
        for (const padrao of melhoresPadroes) {
            const nums = patterns.gerarNumerosPorPadrao(
                padrao,
                this.numbersPerPattern,
                max
            );
            for (const n of nums) {
                padroesNumeros.add(n);
            }
        }

        // ============================================
        // CALCULA SCORE PARA CADA NÚMERO
        // ============================================
        for (let i = min; i <= max; i++) {
            // Obtém valores normalizados (0-1)
            const freqScore = frequency.getFrequenciaNormalizada(i) / 100;
            const delayScore = delay.getAtrasoNormalizado(i) / 100;
            const probScore = probability.getProbabilidade(i) * 2; // Ajuste para escala 0-1
            const padraoScore = padroesNumeros.has(i) ? 0.9 : 0.1;

            // Aplica pesos (soma = 1)
            const score = (
                padraoScore * this.weights.padrao +
                probScore * this.weights.probabilidade +
                freqScore * this.weights.frequencia +
                delayScore * this.weights.atraso
            );

            scores.push({
                numero: i,
                score: Math.max(0, Math.min(1, score)) // Garante [0, 1]
            });
        }

        return scores;
    }

    // ============================================
    // MÉTODOS DE VALIDAÇÃO
    // ============================================

    /**
     * Valida dependências no construtor
     */
    private validarDependencias(): void {
        if (!this.dados) {
            throw new Error(
                '[AggressiveEngine] Dados históricos não carregados.'
            );
        }
    }

    /**
     * Valida contexto antes de gerar jogos
     */
    private validarContexto(): void {
        if (!this.context) {
            throw new Error(
                '[AggressiveEngine] StatisticsContext não foi inicializado. ' +
                `Dados disponíveis: ${this.dados?.length || 0} concursos.`
            );
        }
    }

    /**
     * Valida quantidade de dados (mínimo 25 concursos)
     */
    private validarDadosSuficientes(): void {
        if (this.dados.length < this.MIN_DRAWS) {
            throw new Error(
                `[AggressiveEngine] Dados insuficientes: ${this.dados.length} concursos. ` +
                `Mínimo esperado: ${this.MIN_DRAWS} concursos para análise agressiva.`
            );
        }
    }

    /**
     * Valida quantidade de jogos
     */
    private validarQuantidade(quantidade: number): void {
        if (quantidade <= 0) {
            throw new Error(
                `[AggressiveEngine] Quantidade inválida: ${quantidade}. ` +
                'Deve ser maior que 0.'
            );
        }

        if (quantidade > 100) {
            throw new Error(
                `[AggressiveEngine] Quantidade excede o limite: ${quantidade}. ` +
                'Máximo permitido: 100 jogos por chamada.'
            );
        }
    }

    // ============================================
    // MÉTODOS DE OBTENÇÃO DE ANALISADORES
    // ============================================

    /**
     * Obtém FrequencyAnalyzer com validação
     */
    private obterFrequency(): FrequencyAnalyzer {
        if (!this.context) {
            throw new Error(
                '[AggressiveEngine] StatisticsContext indisponível ao obter FrequencyAnalyzer.'
            );
        }

        if (!this.context.frequency) {
            throw new Error(
                '[AggressiveEngine] FrequencyAnalyzer não foi inicializado.'
            );
        }

        return this.context.frequency;
    }

    /**
     * Obtém DelayAnalyzer com validação
     */
    private obterDelay(): DelayAnalyzer {
        if (!this.context) {
            throw new Error(
                '[AggressiveEngine] StatisticsContext indisponível ao obter DelayAnalyzer.'
            );
        }

        if (!this.context.delay) {
            throw new Error(
                '[AggressiveEngine] DelayAnalyzer não foi inicializado.'
            );
        }

        return this.context.delay;
    }

    /**
     * Obtém ProbabilityAnalyzer com validação
     */
    private obterProbability(): ProbabilityAnalyzer {
        if (!this.context) {
            throw new Error(
                '[AggressiveEngine] StatisticsContext indisponível ao obter ProbabilityAnalyzer.'
            );
        }

        if (!this.context.probability) {
            throw new Error(
                '[AggressiveEngine] ProbabilityAnalyzer não foi inicializado.'
            );
        }

        return this.context.probability;
    }

    /**
     * Obtém PatternAnalyzer com validação
     */
    private obterPatterns(): PatternAnalyzer {
        if (!this.context) {
            throw new Error(
                '[AggressiveEngine] StatisticsContext indisponível ao obter PatternAnalyzer.'
            );
        }

        if (!this.context.patterns) {
            throw new Error(
                '[AggressiveEngine] PatternAnalyzer não foi inicializado.'
            );
        }

        return this.context.patterns;
    }

    // ============================================
    // MÉTODOS DE CONFIGURAÇÃO
    // ============================================

    /**
     * Atualiza os pesos do score
     * 
     * Nota: A soma dos pesos deve ser 1
     */
    setWeights(weights: Partial<typeof this.weights>): void {
        const novosPesos = {
            ...this.weights,
            ...weights
        };

        // Valida soma dos pesos
        const soma = Object.values(novosPesos).reduce((acc, val) => acc + val, 0);
        if (Math.abs(soma - 1) > 0.001) {
            throw new Error(
                `[AggressiveEngine] Soma dos pesos é ${soma.toFixed(3)}, esperado 1.`
            );
        }

        this.weights = novosPesos;
    }

    /**
     * Obtém os pesos atuais
     */
    getWeights(): typeof this.weights {
        return { ...this.weights };
    }

    /**
     * Define quantos números gerar por padrão
     */
    setNumbersPerPattern(count: number): void {
        if (count < 1) {
            throw new Error(
                `[AggressiveEngine] Números por padrão inválido: ${count}. Deve ser >= 1.`
            );
        }
        this.numbersPerPattern = count;
    }

    /**
     * Define quantos padrões considerar
     */
    setTopPatternsCount(count: number): void {
        if (count < 1) {
            throw new Error(
                `[AggressiveEngine] Número de padrões inválido: ${count}. Deve ser >= 1.`
            );
        }
        this.topPatternsCount = count;
    }

    /**
     * Valida se os pesos são válidos
     */
    validarPesos(): boolean {
        const soma = Object.values(this.weights).reduce((acc, val) => acc + val, 0);
        return Math.abs(soma - 1) < 0.001;
    }

    /**
     * Fluxo próprio de Aggressive para Super Sete.
     * Cada coluna recebe scores calculados com seu arquivo de pesos exclusivo.
     */
    private gerarJogosSuperSetePosicional(quantidade: number, seed: number): EngineResult {
        this.validarQuantidade(quantidade);
        if (!Array.isArray(this.dados) || this.dados.length < 10) {
            throw new Error('[AggressiveEngine] Super Sete exige ao menos 10 concursos históricos válidos.');
        }
        const bridge = new EngineLearningBridge();
        const learning = bridge.prepararSuperSete(this.dados, {
            loteria: 'supersete',
            period: this.config.period,
            engine: 'aggressive',
            maxNumero: 9,
            incluirZero: true,
            quantidadeNumeros: 7,
            minTreino: 10,
            passo: 1,
            recentWindow: 20
        });
        const jogos: JogoGerado[] = [];
        const anteriores: number[][] = [];
        let state = (seed >>> 0) || 1;
        const random = () => { state = (1664525 * state + 1013904223) >>> 0; return state / 0x100000000; };

        for (let gameIndex = 0; gameIndex < quantidade; gameIndex++) {
            const numeros: number[] = [];
            for (let column = 0; column < 7; column++) {
                const scores = learning.scoresPorPosicao[column];
                if (!Array.isArray(scores) || scores.length !== 10) {
                    throw new Error('[AggressiveEngine] Scores inválidos na coluna C' + (column + 1) + '.');
                }
                const adjusted = scores.map(item => ({
                    numero: item.numero,
                    peso: Math.pow(Math.max(item.score, Number.EPSILON), 1.0)
                }));
                // Diversificação do próprio motor: penaliza repetição da mesma combinação posicional.
                for (const previous of anteriores) {
                    if (previous[column] === undefined) continue;
                    const repeated = adjusted.find(item => item.numero === previous[column]);
                    if (repeated) repeated.peso *= 0.92;
                }
                const total = adjusted.reduce((sum, item) => sum + item.peso, 0);
                if (!Number.isFinite(total) || total <= 0) throw new Error('[AggressiveEngine] Soma de pesos inválida na coluna C' + (column + 1) + '.');
                let threshold = random() * total;
                let selected = adjusted[adjusted.length - 1].numero;
                for (const item of adjusted) { threshold -= item.peso; if (threshold <= 0) { selected = item.numero; break; } }
                numeros.push(selected);
            }
            anteriores.push(numeros);
            jogos.push({
                numeros: [...numeros],
                colunas: numeros.map(value => [value]),
                explicacao: [
                    'Agressivo: amplia a participação relativa de scores emergentes.',
                    'Pesos resolvidos individualmente por período, motor e coluna.',
                    'Ordem C1 a C7 preservada; zero e repetição entre colunas permitidos.'
                ]
            });
        }
        return {
            games: jogos,
            confidence: null,
            predictionEvidence: createNotEvaluatedPredictionEvidence(),
            engineName: this.getNome(),
            explanation: [
                'Super Sete executada pelo fluxo posicional específico de Aggressive.',
                `Período selecionado: ${String(this.config.period)}.`,
                'Sete conjuntos de pesos independentes carregados (C1..C7).',
                'Pesos provisionais não equivalem a treinamento ou validação preditiva.'
            ]
        };
    }

}

// ============================================
// SEÇÃO 5: EXPORTS
// ============================================


export default AggressiveEngine;
