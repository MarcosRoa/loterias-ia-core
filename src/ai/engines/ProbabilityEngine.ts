/** CP31-PROD-02 | Sem encaminhamento mensal no fluxo operacional. */
/** CP30.1.1 | 11/12/2026 | CAMINHO: src/ai/engines/ProbabilityEngine.ts | MOTIVO: Encaminhar o filtro mensal Super Sete ao registro posicional independente em cada motor, sem fallback para pesos canônicos. */
/** CP-29C-C | 11/12/2026
 * CAMINHO: src/ai/engines/ProbabilityEngine.ts
 * MOTIVO: Impedir que a Loteca entre na geração de jogos, preservando seu treinamento diagnóstico especializado.
 * RESPONSABILIDADE: Aplicar o bloqueio compartilhado antes de qualquer seleção, scorer ou fallback.
 */
/**
 * ATUALIZAÇÃO CP14 — 22/11/2026
 * CAMINHO: src/ai/engines/ProbabilityEngine.ts
 * MOTIVO: Integrar geração especializada da Dupla Sena sem achatar os dois sorteios no scorer numérico comum.
 * RESPONSABILIDADE: Encaminhar a modalidade à estratégia específica do motor e preservar os fluxos das demais loterias.
 */
/**
 * ATUALIZAÇÃO CP14 — 19/11/2026
 * MOTIVO: Integrar a geração da Loteca por três colunas estatísticas, preservando a estratégia específica deste motor.
 * RESPONSABILIDADE: Encaminhar Loteca à inteligência posicional 1/X/2 antes dos fluxos numéricos genéricos.
 */
// ============================================
// CAMINHO: src/ai/engines/ProbabilityEngine.ts
// DATA: 11/11/2026
// MOTIVO: Remover métricas que não representam desempenho preditivo observado e padronizar a evidência entregue pelo motor.
// ============================================
// IMPLEMENTA:
// - Remove percentuais de confiança não medidos.
// - Declara desempenho preditivo como não avaliado até existir relatório Walk-Forward validado.
// ============================================
// ============================================
// CAMINHO: src/ai/engines/ProbabilityEngine.ts
// DATA DE CRIAÇÃO/ATUALIZAÇÃO: 2026-10-25
// ============================================
// CAMINHO: src/ai/engines/ProbabilityEngine.ts
// DATA CRIAÇÃO: 07/09/2026
// STATUS: ⏳ PENDENTE APROVAÇÃO
// VERSÃO: 2.1.1 (INTEGRAÇÃO COM ENGINE LEARNING BRIDGE)
// ============================================
// 
// SEÇÃO 1: IMPORTS
// SEÇÃO 2: PROBABILITY ENGINE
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

import { ProbabilityAnalyzer } from '../analysis/ProbabilityAnalyzer';
import { ScoreItem } from '../types';
import {
    EngineLearningBridge,
    ProbabilityLearningContext,
    SuperSeteLearningContext
} from '../services/EngineLearningBridge';

// ============================================
// SEÇÃO 2: PROBABILITY ENGINE
// ============================================

/**
 * Motor de IA Probabilística ⭐ PRO
 * 
 * Responsabilidade:
 * - Aplicar distribuição binomial
 * - Calcular entropia e variância
 * - Aplicar distribuição probabilística calibrada pelo cérebro adaptativo
 * 
 * Fluxo:
 * 1. Obtém a distribuição probabilística histórica
 * 2. Recalibra a distribuição com o conhecimento adaptativo
 * 3. Chama selecionarNumeros() da BaseEngine
 * 4. Retorna jogos com explicações
 * 
 * Características:
 * - Exclusivo para assinantes PRO
 * - Requer mínimo de 20 concursos
 * - Base matemática sólida (binomial, entropia, variância)
 * 
 * @throws Error se dados forem insuficientes ou dependências não inicializadas
 * 
 * @example
 * ```typescript
 * const engine = new ProbabilityEngine(dados, config, true, extras);
 * const result = engine.gerarJogos(5, 12345);
 * ```
 */
export class ProbabilityEngine extends BaseEngine {
/**
     * Número mínimo de concursos para operar
     */
    private readonly MIN_DRAWS = 20;

    /**
     * Distribuição probabilística adaptativa fornecida pela ponte central.
     * A antiga combinação fixa 60/40 foi removida.
     */
    private probabilityLearning: ProbabilityLearningContext | null = null;
    private superSeteLearning: SuperSeteLearningContext | null = null;


    constructor(
        dados: number[][],
        config: EngineConfig,
        isPro: boolean = false,
        extras?: EngineExtras
    ) {
        super(dados, config, isPro, extras);
        // Validação inicial
        this.validarDependencias();
        this.validarPro();
    }

    // ============================================
    // SEÇÃO 3: MÉTODO GERAR JOGOS
    // ============================================

    getNome(): string {
        return '📈 IA Probabilística ⭐ PRO';
    }

    getDescricao(): string {
        return 'Distribuição binomial, entropia e variância';
    }

    isDisponivel(): boolean {
        return this.isPro;
    }

    gerarJogos(quantidade: number, seed: number, params: any = {}): EngineResult {
        this.assertGenerationEnabled();
        // ============================================
        // VALIDAÇÕES EXPLÍCITAS - SEM FALLBACK
        // ============================================
        this.validarPro();
        const duplaSenaResult = this.gerarJogosDuplaSenaEspecializado(quantidade, seed, 'probability');
        if (duplaSenaResult) return duplaSenaResult;

        this.validarContexto();
        this.validarQuantidade(quantidade);
        this.validarDadosSuficientes();

        // ============================================
        // OBTÉM ANALISADORES COM VALIDAÇÃO
        // ============================================
        const probability = this.obterProbability();

        // ============================================
        // PREPARA CONHECIMENTO ADAPTATIVO CENTRAL
        // ============================================
        const learningBridge = new EngineLearningBridge();

        const isSuperSete =
            this.config.isSuperSete ||
            this.config.lotteryType === 'supersete';

        // ============================================
        // SUPER SETE — FLUXO POSICIONAL EXCLUSIVO
        // ============================================
        if (isSuperSete) {
            this.superSeteLearning =
                learningBridge.prepararSuperSete(
                    this.dados,
                    {
                        loteria: this.config.lotteryType,
                period: this.config.period,
                engine: 'probability',
                        maxNumero: this.config.maxNumero,
                        incluirZero: this.config.incluirZero,
                        quantidadeNumeros: 7,
                        minTreino: 300,
                        passo: 1,
                        topPatternsCount: 10,
                        numbersPerPattern: 5,
                        recentWindow: 20
                    }
                );
        } else {
            // ============================================
            // DEMAIS LOTERIAS — FLUXO PROBABILÍSTICO ATUAL
            // ============================================
            this.probabilityLearning =
                learningBridge.prepararProbabilistica(
                    this.dados,
                    {
                        loteria: this.config.lotteryType,
                period: this.config.period,
                engine: 'probability',
                        maxNumero: this.config.maxNumero,
                        incluirZero: this.config.incluirZero,
                        quantidadeNumeros: this.config.numerosPadrao,
                        minTreino: 300,
                        passo: 1,
                        recentWindow: 20
                    }
                );
        }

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
            let numeros: number[];

            if (isSuperSete) {
                if (!this.superSeteLearning) {
                    throw new Error(
                        '[ProbabilityEngine] Conhecimento posicional do Super Sete não foi preparado.'
                    );
                }

                numeros = this.selecionarSuperSete(
                    this.superSeteLearning.scoresPorPosicao,
                    seeds[i],
                    jogosGerados
                );
            } else {
                const scores = this.calcularScores();

                numeros = this.selecionarNumeros(
                    scores,
                    this.config.numerosPadrao,
                    seeds[i],
                    jogosGerados
                );
            }

            // Cria o jogo
            const jogo = this.criarJogo(
                numeros,
                seeds[i],
                isSuperSete
                    ? [
                        '🧠 Aprendizado adaptativo posicional',
                        '🎯 Cada coluna analisada separadamente',
                        '📊 7 posições × 10 dígitos'
                    ]
                    : [
                        '📈 Distribuição probabilística adaptativa',
                        '📊 Entropia e variância calculadas'
                    ]
            );

            if (isSuperSete) {
                jogo.colunas =
                    numeros.map(numero => [numero]);
            }

            jogos.push(jogo);
            jogosGerados.push(numeros);
        }

        // ============================================
        // ============================================

        // Aplica boost de confiança para análise probabilística

        return {
            games: jogos,
            confidence: null,
            predictionEvidence: createNotEvaluatedPredictionEvidence(),
            engineName: this.getNome(),
            explanation: [
                'Desempenho preditivo ainda não medido fora da amostra.',
                `📈 ${this.dados.length} concursos analisados`,
                `📊 Entropia: ${probability.getEntropia().toFixed(3)}`,
                `📊 Variância: ${probability.getVariancia().toFixed(3)}`
            ]
        };
    }

    // ============================================
    // SEÇÃO 4: CÁLCULO DE SCORES
    // ============================================

    /**
     * Calcula scores probabilísticos para todos os números
     * 
     * ⚠️ Este método é DETERMINÍSTICO.
     * A mesma entrada produz a mesma saída.
     * A aleatoriedade é introduzida apenas na seleção.
     * 
     * @param probability - Analisador de probabilidade
     * @param frequency - Analisador de frequência
     * @returns Lista de scores
     */
    private calcularScores(): ScoreItem[] {

        if (!this.probabilityLearning) {
            throw new Error(
                '[ProbabilityEngine] Conhecimento probabilístico adaptativo não foi preparado.'
            );
        }

        const probabilidades =
            this.probabilityLearning.probabilidadesAprendidas;

        if (!Array.isArray(probabilidades) || probabilidades.length === 0) {
            throw new Error(
                '[ProbabilityEngine] Distribuição probabilística adaptativa vazia.'
            );
        }

        const scores: ScoreItem[] = [];

        for (const item of probabilidades) {
            if (
                !Number.isInteger(item.numero) ||
                !Number.isFinite(item.probabilidade) ||
                item.probabilidade < 0
            ) {
                throw new Error(
                    `[ProbabilityEngine] Probabilidade adaptativa inválida para o número ${item.numero}.`
                );
            }

            scores.push({
                numero: item.numero,
                score: item.probabilidade
            });
        }

        const soma = scores.reduce(
            (total, item) => total + item.score,
            0
        );

        if (!Number.isFinite(soma) || soma <= 0) {
            throw new Error(
                '[ProbabilityEngine] Soma da distribuição probabilística adaptativa inválida.'
            );
        }

        return scores;
    }

    /**
     * Seleção posicional exclusiva do Super Sete.
     *
     * Cada uma das 7 posições possui sua própria distribuição
     * de scores. A seleção é feita por roleta ponderada sem
     * ordenar os dígitos ao final.
     *
     * Repetições entre posições são permitidas.
     * Jogos idênticos e excessivamente semelhantes são rejeitados.
     */
    private selecionarSuperSete(
        scoresPorPosicao: Array<
            Array<{
                numero: number;
                score: number;
            }>
        >,
        seed: number,
        jogosGerados: number[][]
    ): number[] {

        if (!Array.isArray(scoresPorPosicao)) {
            throw new Error(
                '[ProbabilityEngine] Scores posicionais do Super Sete não foram fornecidos.'
            );
        }

        if (scoresPorPosicao.length !== 7) {
            throw new Error(
                `[ProbabilityEngine] Super Sete deve possuir 7 posições. Recebido: ${scoresPorPosicao.length}.`
            );
        }

        if (!this.superSeteLearning) throw new Error('[ProbabilityEngine] Parâmetros internos do Super Sete não foram resolvidos.');
        const MAX_TENTATIVAS = Math.min(...this.superSeteLearning.engineParametersByPosition.map(profile => profile.maxSelectionAttempts));

        for (let tentativa = 0; tentativa < MAX_TENTATIVAS; tentativa++) {
            const numeros: number[] = [];

            for (let posicao = 0; posicao < 7; posicao++) {
                const scores = scoresPorPosicao[posicao];

                if (!Array.isArray(scores) || scores.length !== 10) {
                    throw new Error(
                        `[ProbabilityEngine] Scores inválidos na posição ${posicao + 1} do Super Sete.`
                    );
                }

                let soma = 0;

                for (const item of scores) {
                    if (
                        !item ||
                        !Number.isInteger(item.numero) ||
                        item.numero < 0 ||
                        item.numero > 9 ||
                        !Number.isFinite(item.score) ||
                        item.score < 0
                    ) {
                        throw new Error(
                            `[ProbabilityEngine] Score inválido na posição ${posicao + 1}: ` +
                            `numero=${item?.numero}, score=${item?.score}.`
                        );
                    }

                    soma += item.score;
                }

                if (!Number.isFinite(soma) || soma <= 0) {
                    throw new Error(
                        `[ProbabilityEngine] Soma dos scores da posição ${posicao + 1} é inválida: ${soma}.`
                    );
                }

                const aleatorio =
                    this.random.next(
                        seed +
                        tentativa * 100 +
                        posicao
                    );

                const alvo = aleatorio * soma;

                let acumulado = 0;
                let selecionado: number | null = null;

                for (const item of scores) {
                    acumulado += item.score;

                    if (alvo < acumulado) {
                        selecionado = item.numero;
                        break;
                    }
                }

                if (selecionado === null) {
                    throw new Error(
                        `[ProbabilityEngine] Não foi possível selecionar o dígito da posição ${posicao + 1}.`
                    );
                }

                numeros.push(selecionado);
            }

            const duplicado =
                jogosGerados.some(jogo =>
                    jogo.length === 7 &&
                    jogo.every(
                        (numero, posicao) =>
                            numero === numeros[posicao]
                    )
                );

            if (duplicado) {
                continue;
            }

            const excessivamenteSemelhante =
                jogosGerados.some(jogo => {
                    if (jogo.length !== 7) {
                        throw new Error(
                            '[ProbabilityEngine] Histórico de jogos do Super Sete contém jogo com estrutura inválida.'
                        );
                    }

                    let iguais = 0;

                    for (let posicao = 0; posicao < 7; posicao++) {
                        if (jogo[posicao] === numeros[posicao]) {
                            iguais++;
                        }
                    }

                    return iguais >= 6;
                });

            if (excessivamenteSemelhante) {
                continue;
            }

            return numeros;
        }

        throw new Error(
            `[ProbabilityEngine] Não foi possível gerar um jogo de Super Sete suficientemente diversificado após ${MAX_TENTATIVAS} tentativas.`
        );
    }

    /**
     * Retorna a distribuição probabilística adaptativa utilizada
     * na última geração.
     */
    getAdaptiveProbabilities(): Array<{ numero: number; probabilidade: number }> {
        if (!this.probabilityLearning) {
            throw new Error(
                '[ProbabilityEngine] Conhecimento probabilístico adaptativo ainda não foi preparado.'
            );
        }

        return this.probabilityLearning.probabilidadesAprendidas.map(
            item => ({ ...item })
        );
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
                '[ProbabilityEngine] Dados históricos não carregados.'
            );
        }
    }

    /**
     * Valida se o usuário tem permissão PRO
     */
    private validarPro(): void {
        if (!this.isPro) {
            throw new Error(
                '[ProbabilityEngine] Motor exclusivo para assinantes PRO.'
            );
        }
    }

    /**
     * Valida contexto antes de gerar jogos
     */
    private validarContexto(): void {
        if (!this.context) {
            throw new Error(
                '[ProbabilityEngine] StatisticsContext não foi inicializado. ' +
                `Dados disponíveis: ${this.dados?.length || 0} concursos.`
            );
        }
    }

    /**
     * Valida quantidade de dados (mínimo 20 concursos)
     */
    private validarDadosSuficientes(): void {
        if (this.dados.length < this.MIN_DRAWS) {
            throw new Error(
                `[ProbabilityEngine] Dados insuficientes: ${this.dados.length} concursos. ` +
                `Mínimo esperado: ${this.MIN_DRAWS} concursos para análise probabilística.`
            );
        }
    }

    /**
     * Valida quantidade de jogos
     */
    private validarQuantidade(quantidade: number): void {
        if (quantidade <= 0) {
            throw new Error(
                `[ProbabilityEngine] Quantidade inválida: ${quantidade}. ` +
                'Deve ser maior que 0.'
            );
        }

        if (quantidade > 100) {
            throw new Error(
                `[ProbabilityEngine] Quantidade excede o limite: ${quantidade}. ` +
                'Máximo permitido: 100 jogos por chamada.'
            );
        }
    }

    // ============================================
    // MÉTODOS DE OBTENÇÃO DE ANALISADORES
    // ============================================

    /**
     * Obtém ProbabilityAnalyzer com validação
     */
    private obterProbability(): ProbabilityAnalyzer {
        if (!this.context) {
            throw new Error(
                '[ProbabilityEngine] StatisticsContext indisponível ao obter ProbabilityAnalyzer.'
            );
        }

        if (!this.context.probability) {
            throw new Error(
                '[ProbabilityEngine] ProbabilityAnalyzer não foi inicializado.'
            );
        }

        return this.context.probability;
    }


    // ============================================
    // MÉTODOS DE CONFIGURAÇÃO
    // ============================================

    /**
     * A ProbabilityEngine não utiliza mais pesos locais 60/40.
     * A distribuição é fornecida pela EngineLearningBridge.
     */
    setWeights(_weights: { probabilidade?: number; frequencia?: number }): void {
        throw new Error(
            '[ProbabilityEngine] Pesos locais 60/40 não são mais suportados. A distribuição probabilística é calibrada pelo cérebro adaptativo.'
        );
    }

    getWeights(): { probabilidade: number; frequencia: number } {
        return { probabilidade: 1, frequencia: 0 };
    }

    getEntropia(): number {
        if (!this.context || !this.context.probability) {
            throw new Error(
                '[ProbabilityEngine] ProbabilityAnalyzer indisponível para obter entropia.'
            );
        }

        return this.context.probability.getEntropia();
    }

    getVariancia(): number {
        if (!this.context || !this.context.probability) {
            throw new Error(
                '[ProbabilityEngine] ProbabilityAnalyzer indisponível para obter variância.'
            );
        }

        return this.context.probability.getVariancia();
    }

    validarPesos(): boolean {
        return true;
    }
}

// ============================================
// SEÇÃO 5: EXPORTS
// ============================================

export default ProbabilityEngine;

