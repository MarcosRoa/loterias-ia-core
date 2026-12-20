/** CP31-PROD-02 | Sem encaminhamento mensal no fluxo operacional. */
/** CP30.1.1 | 11/12/2026 | CAMINHO: src/ai/engines/StatisticalEngine.ts | MOTIVO: Encaminhar o filtro mensal Super Sete ao registro posicional independente em cada motor, sem fallback para pesos canônicos. */
/** CP-29C-C | 11/12/2026
 * CAMINHO: src/ai/engines/StatisticalEngine.ts
 * MOTIVO: Impedir que a Loteca entre na geração de jogos, preservando seu treinamento diagnóstico especializado.
 * RESPONSABILIDADE: Aplicar o bloqueio compartilhado antes de qualquer seleção, scorer ou fallback.
 */
/**
 * ATUALIZAÇÃO CP14 — 22/11/2026
 * CAMINHO: src/ai/engines/StatisticalEngine.ts
 * MOTIVO: Integrar geração especializada da Dupla Sena sem achatar os dois sorteios no scorer numérico comum.
 * RESPONSABILIDADE: Encaminhar a modalidade à estratégia específica do motor e preservar os fluxos das demais loterias.
 */
/**
 * ATUALIZAÇÃO CP14 — 19/11/2026
 * MOTIVO: Integrar a geração da Loteca por três colunas estatísticas, preservando a estratégia específica deste motor.
 * RESPONSABILIDADE: Encaminhar Loteca à inteligência posicional 1/X/2 antes dos fluxos numéricos genéricos.
 */
// ============================================
// CAMINHO: src/ai/engines/StatisticalEngine.ts
// DATA: 11/11/2026
// MOTIVO: Corrigir o contexto de período e motor no ramo posicional do Super Sete.
// PACOTE: 017 — Roteamento de conhecimento por período.
// ============================================
// ============================================
// CAMINHO: src/ai/engines/StatisticalEngine.ts
// DATA: 11/11/2026
// MOTIVO: Remover métricas que não representam desempenho preditivo observado e padronizar a evidência entregue pelo motor.
// ============================================
// IMPLEMENTA:
// - Remove percentuais de confiança não medidos.
// - Declara desempenho preditivo como não avaliado até existir relatório Walk-Forward validado.
// ============================================
// ============================================
// CAMINHO: src/ai/engines/StatisticalEngine.ts
// DATA DE CRIAÇÃO/ATUALIZAÇÃO: 2026-10-25
// STATUS: INTEGRAÇÃO ADAPTATIVA
// VERSÃO: 3.1.0 (INTEGRAÇÃO ADAPTATIVA)
// ============================================
// 
// SEÇÃO 1: IMPORTS
// SEÇÃO 2: STATISTICAL ENGINE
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
import { DispersionAnalyzer } from '../analysis/DispersionAnalyzer';
import { ScoreItem } from '../types';
import {
    EngineLearningBridge,
    StatisticalLearningContext,
    SuperSeteLearningContext
} from '../services/EngineLearningBridge';

// ============================================
// SEÇÃO 2: STATISTICAL ENGINE
// ============================================

/**
 * Motor de IA Estatística
 * 
 * Responsabilidade:
 * - Analisar frequência, atraso e dispersão
 * - Calcular scores combinados
 * - Delegar seleção para a nova arquitetura
 * 
 * Fluxo:
 * 1. Obtém dados de frequência, atraso e dispersão
 * 2. Calcula score para cada número
 * 3. Chama selecionarNumeros() da BaseEngine
 * 4. Retorna jogos com explicações
 * 
 * @throws Error se dados forem insuficientes ou dependências não inicializadas
 * 
 * @example
 * ```typescript
 * const engine = new StatisticalEngine(dados, config, isPro, extras);
 * const result = engine.gerarJogos(5, 12345, { dispersao: 15 });
 * ```
 */
export class StatisticalEngine extends BaseEngine {
/**
     * Pesos para o cálculo do score (mutável para permitir ajustes)
     */
    private weights = {
        frequencia: 0.6,
        atraso: 0.4
    };

    private statisticalLearning!: StatisticalLearningContext;
    private superSeteLearning!: SuperSeteLearningContext;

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
        return '📊 IA Estatística';
    }

    getDescricao(): string {
        return 'Analisa frequência, atraso e dispersão';
    }

    gerarJogos(quantidade: number, seed: number, params: any = {}): EngineResult {
        this.assertGenerationEnabled();
        // ============================================
        // VALIDAÇÕES EXPLÍCITAS - SEM FALLBACK
        // ============================================
        const duplaSenaResult = this.gerarJogosDuplaSenaEspecializado(quantidade, seed, 'statistical');
        if (duplaSenaResult) return duplaSenaResult;

        this.validarContexto();
        this.validarQuantidade(quantidade);
        const learningBridge = new EngineLearningBridge();

        // ============================================
        // SUPER SETE — FLUXO POSICIONAL EXCLUSIVO
        // ============================================
        // No Super Sete, cada posição é independente e
        // a ordem dos 7 dígitos faz parte do jogo.
        // Portanto, não podemos passar pelo fluxo global
        // selecionarNumeros().
        if (
            this.config.isSuperSete ||
            this.config.lotteryType === 'supersete'
        ) {
            return this.gerarJogosSuperSete(
                quantidade,
                seed,
                learningBridge
            );
        }

        this.statisticalLearning =
            learningBridge.prepararEstatistica(
                this.dados,
                {
                    loteria: this.config.lotteryType,
                period: this.config.period,
                engine: 'statistical',
                    maxNumero: this.config.maxNumero,
                    incluirZero: this.config.incluirZero,
                    quantidadeNumeros: this.config.numerosPadrao,
                    minTreino: 300,
                    passo: 1,
                    recentWindow: 20
                }
            );
        const dispersao = params.dispersao || 15;

        // ============================================
        // OBTÉM ANALISADORES COM VALIDAÇÃO
        // ============================================
        const frequency = this.obterFrequency();
        const delay = this.obterDelay();
        const dispersion = this.obterDispersion(dispersao);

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
            // Calcula scores para esta rodada
            const scores = this.calcularScores(
                frequency,
                delay,
                dispersion,
                this.obterPesosAdaptativos()
            );
            
            // Seleciona números usando a nova arquitetura
            const numeros = this.selecionarNumeros(
                scores,
                this.config.numerosPadrao,
                seeds[i],
                jogosGerados
            );

            // Cria o jogo
            const jogo = this.criarJogo(numeros, seeds[i], [
                '📊 Baseado em frequência e atraso',
                '🎯 Prioriza números mais prováveis'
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
                `📊 ${this.dados.length} concursos analisados`,
                `🧠 Pesos adaptativos: ${this.obterResumoPesosAdaptativos()}`,
                `📈 Dispersão: ${dispersao} concursos`
            ]
        };
    }

    // ============================================
    // SUPER SETE — GERAÇÃO POSICIONAL
    // ============================================

    private gerarJogosSuperSete(
        quantidade: number,
        seed: number,
        learningBridge: EngineLearningBridge
    ): EngineResult {
        this.superSeteLearning =
            learningBridge.prepararSuperSete(
                this.dados,
                {
                    loteria: this.config.lotteryType,
                    period: this.config.period,
                    engine: 'statistical',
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

        const seeds = this.gerarSeeds(quantidade, seed);
        const jogos: JogoGerado[] = [];
        const jogosGerados: number[][] = [];

        for (let i = 0; i < quantidade; i++) {
            const numeros = this.selecionarSuperSete(
                this.superSeteLearning.scoresPorPosicao,
                seeds[i],
                jogosGerados
            );

            const jogo = this.criarJogo(
                numeros,
                seeds[i],
                [
                    '🧠 Aprendizado adaptativo posicional',
                    '🎯 Cada coluna analisada separadamente',
                    '📊 7 posições × 10 dígitos'
                ]
            );

            // A representação posicional é a fonte de verdade.
            // Não ordenar: C1..C7 é parte da estrutura do Super Sete.
            jogo.colunas = numeros.map(numero => [numero]);

            jogos.push(jogo);
            jogosGerados.push(numeros);
        }

        return {
            games: jogos,
            confidence: null,
            predictionEvidence: createNotEvaluatedPredictionEvidence(),
            engineName: this.getNome(),
            explanation: [
                'Desempenho preditivo ainda não medido fora da amostra.',
                `📊 ${this.dados.length} concursos analisados`,
                '🧠 Aprendizado adaptativo posicional ativo',
                '🎯 Cada coluna analisada separadamente',
                '📈 Super Sete: 7 posições × 10 dígitos',
            ]
        };
    }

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
                '[StatisticalEngine] Scores posicionais do Super Sete não foram fornecidos.'
            );
        }

        if (scoresPorPosicao.length !== 7) {
            throw new Error(
                `[StatisticalEngine] Super Sete deve possuir 7 posições. Recebido: ${scoresPorPosicao.length}.`
            );
        }

        const MAX_TENTATIVAS = Math.min(...this.superSeteLearning.engineParametersByPosition.map(profile => profile.maxSelectionAttempts));

        for (let tentativa = 0; tentativa < MAX_TENTATIVAS; tentativa++) {
            const numeros: number[] = [];

            for (let posicao = 0; posicao < 7; posicao++) {
                const scores = scoresPorPosicao[posicao];

                if (!Array.isArray(scores) || scores.length !== 10) {
                    throw new Error(
                        `[StatisticalEngine] Scores inválidos na posição ${posicao + 1} do Super Sete.`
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
                            `[StatisticalEngine] Score inválido na posição ${posicao + 1}: ` +
                            `numero=${item?.numero}, score=${item?.score}.`
                        );
                    }

                    soma += item.score;
                }

                if (!Number.isFinite(soma) || soma <= 0) {
                    throw new Error(
                        `[StatisticalEngine] Soma dos scores da posição ${posicao + 1} é inválida: ${soma}.`
                    );
                }

                const aleatorio =
                    this.random.next(seed + tentativa * 100 + posicao);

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
                        `[StatisticalEngine] Não foi possível selecionar o dígito da posição ${posicao + 1}.`
                    );
                }

                numeros.push(selecionado);
            }

            const duplicado =
                jogosGerados.some(jogo =>
                    jogo.length === 7 &&
                    jogo.every(
                        (numero, posicao) => numero === numeros[posicao]
                    )
                );

            if (duplicado) {
                continue;
            }

            const excessivamenteSemelhante =
                jogosGerados.some(jogo => {
                    if (jogo.length !== 7) {
                        throw new Error(
                            '[StatisticalEngine] Histórico de jogos do Super Sete contém jogo com estrutura inválida.'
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
            `[StatisticalEngine] Não foi possível gerar um jogo de Super Sete suficientemente diversificado após ${MAX_TENTATIVAS} tentativas.`
        );
    }

    // ============================================
    // SEÇÃO 4: CÁLCULO DE SCORES
    // ============================================

    /**
     * Calcula scores para todos os números
     * 
     * @param frequency - Analisador de frequência
     * @param delay - Analisador de atraso
     * @param dispersion - Analisador de dispersão
     * @returns Lista de scores
     */
    private calcularScores(
        frequency: FrequencyAnalyzer,
        delay: DelayAnalyzer,
        dispersion: DispersionAnalyzer,
        pesos: {
            frequencia: number;
            atraso: number;
        }
    ): ScoreItem[] {
        const min = this.config.incluirZero ? 0 : 1;
        const max = this.config.maxNumero;
        const scores: ScoreItem[] = [];

        // ============================================
        // CALCULA SCORE PARA CADA NÚMERO
        // ============================================
        for (let i = min; i <= max; i++) {
            // Obtém valores normalizados (0-1)
            const freqScore = frequency.getFrequenciaNormalizada(i) / 100;
            const delayScore = delay.getAtrasoNormalizado(i) / 100;
            
            // Aplica pesos
            let score = (
                freqScore * pesos.frequencia +
                delayScore * pesos.atraso
            );

            // Aplica penalidade de dispersão (se disponível)
            if (this.config.temDispersao) {
                score = dispersion.aplicarPenalidade(i, score);
            }

            scores.push({
                numero: i,
                score: Math.max(0, Math.min(1, score)) // Garante [0, 1]
            });
        }

        return scores;
    }

    private obterPesosAdaptativos(): {
        frequencia: number;
        atraso: number;
    } {
        if (!this.statisticalLearning) {
            throw new Error(
                '[StatisticalEngine] Conhecimento adaptativo não foi preparado antes do cálculo de scores.'
            );
        }

        const aprendidos =
            this.statisticalLearning.conhecimento.pesosAdaptativos;

        const fatorAtraso = (
            aprendidos.atraso +
            aprendidos.atrasoRelativo +
            aprendidos.regularidadeAtraso
        ) / 3;

        const pesoFrequencia =
            this.weights.frequencia * aprendidos.frequencia;

        const pesoAtraso =
            this.weights.atraso * fatorAtraso;

        const soma = pesoFrequencia + pesoAtraso;

        if (!Number.isFinite(soma) || soma <= 0) {
            throw new Error(
                `[StatisticalEngine] Não foi possível normalizar os pesos adaptativos. Soma=${soma}.`
            );
        }

        return {
            frequencia: pesoFrequencia / soma,
            atraso: pesoAtraso / soma
        };
    }

    private obterResumoPesosAdaptativos(): string {
        const pesos = this.obterPesosAdaptativos();

        return (
            `F ${(pesos.frequencia * 100).toFixed(1)}% | ` +
            `A ${(pesos.atraso * 100).toFixed(1)}%`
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
                '[StatisticalEngine] Dados históricos não carregados.'
            );
        }
    }

    /**
     * Valida contexto antes de gerar jogos
     */
    private validarContexto(): void {
        if (!this.context) {
            throw new Error(
                '[StatisticalEngine] StatisticsContext não foi inicializado. ' +
                `Dados disponíveis: ${this.dados?.length || 0} concursos.`
            );
        }

        if (this.dados.length < 10) {
            throw new Error(
                `[StatisticalEngine] Dados insuficientes: ${this.dados.length} concursos. ` +
                'Mínimo esperado: 10 concursos.'
            );
        }
    }

    /**
     * Valida quantidade de jogos
     */
    private validarQuantidade(quantidade: number): void {
        if (quantidade <= 0) {
            throw new Error(
                `[StatisticalEngine] Quantidade inválida: ${quantidade}. ` +
                'Deve ser maior que 0.'
            );
        }

        if (quantidade > 100) {
            throw new Error(
                `[StatisticalEngine] Quantidade excede o limite: ${quantidade}. ` +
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
                '[StatisticalEngine] StatisticsContext indisponível ao obter FrequencyAnalyzer.'
            );
        }

        if (!this.context.frequency) {
            throw new Error(
                '[StatisticalEngine] FrequencyAnalyzer não foi inicializado.'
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
                '[StatisticalEngine] StatisticsContext indisponível ao obter DelayAnalyzer.'
            );
        }

        if (!this.context.delay) {
            throw new Error(
                '[StatisticalEngine] DelayAnalyzer não foi inicializado.'
            );
        }

        return this.context.delay;
    }

    /**
     * Obtém DispersionAnalyzer com validação
     */
    private obterDispersion(dispersao: number): DispersionAnalyzer {
        if (!this.context) {
            throw new Error(
                '[StatisticalEngine] StatisticsContext indisponível ao obter DispersionAnalyzer.'
            );
        }

        if (!this.context.dispersion) {
            throw new Error(
                '[StatisticalEngine] DispersionAnalyzer não foi inicializado.'
            );
        }

        const dispersion = this.context.dispersion;
        dispersion.setWindowSize(dispersao);
        
        return dispersion;
    }

    // ============================================
    // MÉTODOS DE CONFIGURAÇÃO
    // ============================================

    /**
     * Atualiza os pesos do score
     */
    setWeights(frequencia: number, atraso: number): void {
        const soma = frequencia + atraso;
        if (soma === 0) {
            throw new Error(
                '[StatisticalEngine] Soma dos pesos não pode ser zero.'
            );
        }
        
        this.weights.frequencia = frequencia / soma;
        this.weights.atraso = atraso / soma;
    }

    /**
     * Obtém os pesos atuais
     */
    getWeights(): { frequencia: number; atraso: number } {
        return { ...this.weights };
    }

    /**
     * Valida se os pesos são válidos
     */
    validarPesos(): boolean {
        const soma = this.weights.frequencia + this.weights.atraso;
        return Math.abs(soma - 1) < 0.001;
    }
}

// ============================================
// SEÇÃO 5: EXPORTS
// ============================================


export default StatisticalEngine;

