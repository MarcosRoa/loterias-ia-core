/** CP31-PROD-02 | Sem encaminhamento mensal no fluxo operacional. */
/** CP30.1.1 | 11/12/2026 | CAMINHO: src/ai/engines/HybridEngine.ts | MOTIVO: Encaminhar o filtro mensal Super Sete ao registro posicional independente em cada motor, sem fallback para pesos canônicos. */
/** CP-29C-C | 11/12/2026
 * CAMINHO: src/ai/engines/HybridEngine.ts
 * MOTIVO: Impedir que a Loteca entre na geração de jogos, preservando seu treinamento diagnóstico especializado.
 * RESPONSABILIDADE: Aplicar o bloqueio compartilhado antes de qualquer seleção, scorer ou fallback.
 */
/**
 * ATUALIZAÇÃO CP14 — 22/11/2026
 * CAMINHO: src/ai/engines/HybridEngine.ts
 * MOTIVO: Integrar geração especializada da Dupla Sena sem achatar os dois sorteios no scorer numérico comum.
 * RESPONSABILIDADE: Encaminhar a modalidade à estratégia específica do motor e preservar os fluxos das demais loterias.
 */
/**
 * ATUALIZAÇÃO CP14 — 19/11/2026
 * MOTIVO: Integrar a geração da Loteca por três colunas estatísticas, preservando a estratégia específica deste motor.
 * RESPONSABILIDADE: Encaminhar Loteca à inteligência posicional 1/X/2 antes dos fluxos numéricos genéricos.
 */
// ============================================
// CAMINHO: src/ai/engines/HybridEngine.ts
// DATA: 11/11/2026
// MOTIVO: Remover métricas que não representam desempenho preditivo observado e padronizar a evidência entregue pelo motor.
// ============================================
// IMPLEMENTA:
// - Remove percentuais de confiança não medidos.
// - Declara desempenho preditivo como não avaliado até existir relatório Walk-Forward validado.
// ============================================
// ============================================
// CAMINHO: src/ai/engines/HybridEngine.ts
// DATA DE CRIAÇÃO/ATUALIZAÇÃO: 2026-10-25
// STATUS: INTEGRAÇÃO ADAPTATIVA
// VERSÃO: 1.2.0 (INTEGRAÇÃO ADAPTATIVA)
// ============================================
// 
// SEÇÃO 1: IMPORTS
// SEÇÃO 2: HYBRID ENGINE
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
import { ProbabilityAnalyzer } from '../analysis/ProbabilityAnalyzer';
import { PatternAnalyzer } from '../analysis/PatternAnalyzer';
import { ScoreItem } from '../types';
import {
    EngineLearningBridge,
    HybridLearningContext,
    SuperSeteLearningContext
} from '../services/EngineLearningBridge';
import { validateEngineWeights } from '../services/PeriodEngineWeightAdapter';

// ============================================
// SEÇÃO 2: HYBRID ENGINE
// ============================================

/**
 * Motor de IA Híbrida
 * 
 * Responsabilidade:
 * - Combinar estatística, probabilidade e tendência
 * - Calcular scores combinados com pesos balanceados
 * - Delegar seleção para a nova arquitetura
 * 
 * Fluxo:
 * 1. Obtém dados de múltiplos analisadores
 * 2. Calcula score combinado para cada número
 * 3. Aplica penalidade de dispersão (se configurado)
 * 4. Chama selecionarNumeros() da BaseEngine
 * 5. Retorna jogos com explicações
 * 
 * @throws Error se dados forem insuficientes ou dependências não inicializadas
 * 
 * @example
 * ```typescript
 * const engine = new HybridEngine(dados, config, isPro, extras);
 * const result = engine.gerarJogos(5, 12345, { dispersao: 15 });
 * ```
 */
export class HybridEngine extends BaseEngine {
/**
     * Pesos para o cálculo do score (mutável para permitir ajustes)
     * 
     * Distribuição balanceada entre os fatores principais:
     * - Frequência: 35% (histórico de aparições)
     * - Atraso: 25% (tempo desde última aparição)
     * - Probabilidade: 30% (distribuição binomial)
     * - Padrão: 10% (tendências detectadas)
     * 
     * Nota: A dispersão não faz parte da soma ponderada.
     * Ela é aplicada como uma penalidade posterior ao score,
     * ajustando números que apareceram recentemente.
     */
    private weights = {
        frequencia: 0.35,
        atraso: 0.25,
        probabilidade: 0.30,
        padrao: 0.10
    };

    /**
     * Fator de penalidade da dispersão
     * Quanto maior, mais penaliza números recentes
     */
    private dispersionPenaltyFactor: number = 1.0;
    private hybridLearning!: HybridLearningContext;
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
        return '🧠 IA Híbrida ⭐ RECOMENDADO';
    }

    getDescricao(): string {
        return 'Combina estatística, probabilidade e tendência';
    }

    gerarJogos(quantidade: number, seed: number, params: any = {}): EngineResult {
        this.assertGenerationEnabled();
        // ============================================
        // VALIDAÇÕES EXPLÍCITAS - SEM FALLBACK
        // ============================================
        const duplaSenaResult = this.gerarJogosDuplaSenaEspecializado(quantidade, seed, 'hybrid');
        if (duplaSenaResult) return duplaSenaResult;

        this.validarContexto();
        this.validarQuantidade(quantidade);

        const learningBridge = new EngineLearningBridge();
        if (!(this.config.isSuperSete || this.config.lotteryType === 'supersete')) {
            this.hybridLearning = learningBridge.prepararHibrida(
                this.dados,
                {
                    loteria: this.config.lotteryType,
                    period: this.config.period,
                    engine: 'hybrid',
                    maxNumero: this.config.maxNumero,
                    incluirZero: this.config.incluirZero,
                    quantidadeNumeros: this.config.numerosPadrao,
                    minTreino: 300,
                    passo: 1,
                    recentWindow: 20
                }
            );
        }
        // ========================================================
        // SUPER SETE — FLUXO POSICIONAL EXCLUSIVO
        // ========================================================

        if (
            this.config.isSuperSete ||
            this.config.lotteryType === 'supersete'
        ) {
            this.superSeteLearning =
                learningBridge.prepararSuperSete(
                    this.dados,
                    {
                        loteria: this.config.lotteryType,
                period: this.config.period,
                engine: 'hybrid',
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

            const seedsSuperSete =
                this.gerarSeeds(quantidade, seed);

            const jogosSuperSete: JogoGerado[] = [];
            const jogosGeradosSuperSete: number[][] = [];

            for (let i = 0; i < quantidade; i++) {

                const numeros =
                    this.selecionarSuperSete(
                        this.superSeteLearning.scoresPorPosicao,
                        seedsSuperSete[i],
                        jogosGeradosSuperSete
                    );

                const jogo =
                    this.criarJogo(
                        numeros,
                        seedsSuperSete[i],
                        [
                            '🧠 Aprendizado adaptativo posicional',
                            '🎯 Cada coluna analisada separadamente',
                            '📊 7 posições × 10 dígitos'
                        ]
                    );

                // O GameExtras ainda gera uma coluna aleatória.
                // Aqui substituímos explicitamente pelo resultado
                // aprendido, sem alterar o GameExtras ou BaseEngine.
                jogo.colunas =
                    numeros.map(numero => [numero]);

                jogosSuperSete.push(jogo);
                jogosGeradosSuperSete.push(numeros);
            }

            return {
                games: jogosSuperSete,
                confidence: null,
                predictionEvidence: createNotEvaluatedPredictionEvidence(),
                engineName: this.getNome(),
                explanation: [
                'Desempenho preditivo ainda não medido fora da amostra.',
                    `🧠 ${this.dados.length} concursos analisados`,
                    '🎯 Aprendizado posicional ativo',
                ]
            };
        }

        const dispersao = params.dispersao || 15;
        if (params.dispersionPenaltyFactor !== undefined) {
            this.dispersionPenaltyFactor = params.dispersionPenaltyFactor;
        }

        // ============================================
        // OBTÉM ANALISADORES COM VALIDAÇÃO
        // ============================================
        const frequency = this.obterFrequency();
        const delay = this.obterDelay();
        const dispersion = this.obterDispersion(dispersao);
        const probability = this.obterProbability();
        const patterns = this.obterPatterns();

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
                probability,
                patterns,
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
                '🧠 Combina 4 técnicas diferentes',
                '📊 Estatística + Probabilidade + Tendência'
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
                `🧠 ${this.dados.length} concursos analisados`,
            ]
        };
    }

    // ============================================
    // SEÇÃO 4: CÁLCULO DE SCORES
    // ============================================

    /**
     * Calcula scores combinados para todos os números
     * 
     * @param frequency - Analisador de frequência
     * @param delay - Analisador de atraso
     * @param dispersion - Analisador de dispersão
     * @param probability - Analisador de probabilidade
     * @param patterns - Analisador de padrões
     * @returns Lista de scores
     */
    private calcularScores(
        frequency: FrequencyAnalyzer,
        delay: DelayAnalyzer,
        dispersion: DispersionAnalyzer,
        probability: ProbabilityAnalyzer,
        patterns: PatternAnalyzer,
        pesos: {
            frequencia: number;
            atraso: number;
            probabilidade: number;
            padrao: number;
        }
    ): ScoreItem[] {
        const min = this.config.incluirZero ? 0 : 1;
        const max = this.config.maxNumero;
        const scores: ScoreItem[] = [];

        // ============================================
        // OBTÉM PADRÕES PARA PONTUAÇÃO
        // ============================================
        const melhoresPadroes = patterns.getMelhoresPadroes(5);
        const padroesNumeros = new Set<number>();
        
        for (const padrao of melhoresPadroes) {
            const nums = patterns.gerarNumerosPorPadrao(padrao, 3, max);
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
            const padraoScore = padroesNumeros.has(i) ? 0.8 : 0.2;

            // Aplica pesos (soma = 1)
            let score = (
                freqScore * pesos.frequencia +
                delayScore * pesos.atraso +
                probScore * pesos.probabilidade +
                padraoScore * pesos.padrao
            );

            // ============================================
            // APLICA PENALIDADE DE DISPERSÃO
            // A dispersão NÃO faz parte da soma ponderada.
            // Ela é um modificador que penaliza números que
            // apareceram recentemente.
            // ============================================
            if (this.config.temDispersao) {
                score = dispersion.aplicarPenalidade(
                    i,score);
            }

            scores.push({
                numero: i,
                score: Math.max(0, Math.min(1, score)) // Garante [0, 1]
            });
        }

        return scores;
    }

    // ============================================
    private obterPesosAdaptativos(): {
        frequencia: number;
        atraso: number;
        probabilidade: number;
        padrao: number;
    } {
        if (!this.hybridLearning) {
            throw new Error(
                '[HybridEngine] Conhecimento adaptativo não foi preparado antes do cálculo de scores.'
            );
        }

        const aprendidos =
            this.hybridLearning.conhecimento.pesosAdaptativos;
        const pesosNativos = this.hybridLearning.conhecimento.pesosNativosMotor;
        if (!pesosNativos) throw new Error('[HybridEngine] Pesos nativos ausentes para o contexto resolvido.');
        // Lotomania's existing global catalog stores only its 12-factor adaptive vector for these engines.
        // Keep its established native baseline; Quina uses the explicit 4-factor native schema below.
        const legacyLotomaniaScoringOnly = this.config.lotteryType.trim().toLowerCase() === 'lotomania' &&
            Object.keys(pesosNativos).sort().join('|') === Object.keys(aprendidos).sort().join('|');
        if (!legacyLotomaniaScoringOnly) {
            validateEngineWeights('hybrid', pesosNativos, ['frequencia', 'atraso', 'probabilidade', 'padrao']);
        }
        const pesosBaseMotor = legacyLotomaniaScoringOnly ? this.weights : pesosNativos;
        const fatorAtraso = (
            aprendidos.atraso +
            aprendidos.atrasoRelativo +
            aprendidos.regularidadeAtraso
        ) / 3;

        const fatorProbabilidade = (
            aprendidos.probabilidade +
            aprendidos.taxaRecente +
            aprendidos.intensidadeRecente +
            aprendidos.persistenciaRecente +
            aprendidos.distanciaRecente
        ) / 5;

        const pesosBrutos = {
            frequencia: pesosBaseMotor.frequencia * aprendidos.frequencia,
            atraso: pesosBaseMotor.atraso * fatorAtraso,
            probabilidade: pesosBaseMotor.probabilidade * fatorProbabilidade,
            padrao: pesosBaseMotor.padrao * aprendidos.suportePadrao
        };

        const soma = Object.values(pesosBrutos).reduce(
            (total, valor) => total + valor,
            0
        );

        if (!Number.isFinite(soma) || soma <= 0) {
            throw new Error(
                `[HybridEngine] Não foi possível normalizar os pesos adaptativos. Soma=${soma}.`
            );
        }

        return {
            frequencia: pesosBrutos.frequencia / soma,
            atraso: pesosBrutos.atraso / soma,
            probabilidade: pesosBrutos.probabilidade / soma,
            padrao: pesosBrutos.padrao / soma
        };
    }
    // ========================================================
    // SELEÇÃO POSICIONAL — SUPER SETE
    // ========================================================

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
                '[HybridEngine] Scores posicionais do Super Sete não foram fornecidos.'
            );
        }

        if (scoresPorPosicao.length !== 7) {
            throw new Error(
                `[HybridEngine] Super Sete deve possuir 7 posições. Recebido: ${scoresPorPosicao.length}.`
            );
        }

        const MAX_TENTATIVAS = Math.min(...this.superSeteLearning.engineParametersByPosition.map(profile => profile.maxSelectionAttempts));

        for (let tentativa = 0; tentativa < MAX_TENTATIVAS; tentativa++) {

            const numeros: number[] = [];

            for (let posicao = 0; posicao < 7; posicao++) {

                const scores =
                    scoresPorPosicao[posicao];

                if (!Array.isArray(scores) || scores.length !== 10) {
                    throw new Error(
                        `[HybridEngine] Scores inválidos na posição ${posicao + 1} do Super Sete.`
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
                            `[HybridEngine] Score inválido na posição ${posicao + 1}: ` +
                            `numero=${item?.numero}, score=${item?.score}.`
                        );
                    }

                    soma += item.score;
                }

                if (!Number.isFinite(soma) || soma <= 0) {
                    throw new Error(
                        `[HybridEngine] Soma dos scores da posição ${posicao + 1} é inválida: ${soma}.`
                    );
                }

                const aleatorio =
                    this.random.next(
                        seed +
                        tentativa * 100 +
                        posicao
                    );

                const alvo =
                    aleatorio * soma;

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
                        `[HybridEngine] Não foi possível selecionar o dígito da posição ${posicao + 1}.`
                    );
                }

                numeros.push(selecionado);
            }

            // ----------------------------------------------------
            // Não permitir jogo exatamente igual.
            // ----------------------------------------------------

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

            // ----------------------------------------------------
            // Controle de proximidade.
            //
            // Até 5 posições iguais é permitido.
            // 6 ou 7 posições iguais caracteriza jogo
            // excessivamente semelhante.
            // ----------------------------------------------------

            const excessivamenteSemelhante =
                jogosGerados.some(jogo => {

                    if (jogo.length !== 7) {
                        throw new Error(
                            '[HybridEngine] Histórico de jogos do Super Sete contém jogo com estrutura inválida.'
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
            `[HybridEngine] Não foi possível gerar um jogo de Super Sete suficientemente diversificado após ${MAX_TENTATIVAS} tentativas.`
        );
    }

    // MÉTODOS DE VALIDAÇÃO
    // ============================================

    /**
     * Valida dependências no construtor
     */
    private validarDependencias(): void {
        if (!this.dados) {
            throw new Error(
                '[HybridEngine] Dados históricos não carregados.'
            );
        }
    }

    /**
     * Valida contexto antes de gerar jogos
     */
    private validarContexto(): void {
        if (!this.context) {
            throw new Error(
                '[HybridEngine] StatisticsContext não foi inicializado. ' +
                `Dados disponíveis: ${this.dados?.length || 0} concursos.`
            );
        }

        if (this.dados.length < 10) {
            throw new Error(
                `[HybridEngine] Dados insuficientes: ${this.dados.length} concursos. ` +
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
                `[HybridEngine] Quantidade inválida: ${quantidade}. ` +
                'Deve ser maior que 0.'
            );
        }

        if (quantidade > 100) {
            throw new Error(
                `[HybridEngine] Quantidade excede o limite: ${quantidade}. ` +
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
                '[HybridEngine] StatisticsContext indisponível ao obter FrequencyAnalyzer.'
            );
        }

        if (!this.context.frequency) {
            throw new Error(
                '[HybridEngine] FrequencyAnalyzer não foi inicializado.'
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
                '[HybridEngine] StatisticsContext indisponível ao obter DelayAnalyzer.'
            );
        }

        if (!this.context.delay) {
            throw new Error(
                '[HybridEngine] DelayAnalyzer não foi inicializado.'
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
                '[HybridEngine] StatisticsContext indisponível ao obter DispersionAnalyzer.'
            );
        }

        if (!this.context.dispersion) {
            throw new Error(
                '[HybridEngine] DispersionAnalyzer não foi inicializado.'
            );
        }

        const dispersion = this.context.dispersion;
        dispersion.setWindowSize(dispersao);
        
        return dispersion;
    }

    /**
     * Obtém ProbabilityAnalyzer com validação
     */
    private obterProbability(): ProbabilityAnalyzer {
        if (!this.context) {
            throw new Error(
                '[HybridEngine] StatisticsContext indisponível ao obter ProbabilityAnalyzer.'
            );
        }

        if (!this.context.probability) {
            throw new Error(
                '[HybridEngine] ProbabilityAnalyzer não foi inicializado.'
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
                '[HybridEngine] StatisticsContext indisponível ao obter PatternAnalyzer.'
            );
        }

        if (!this.context.patterns) {
            throw new Error(
                '[HybridEngine] PatternAnalyzer não foi inicializado.'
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
                `[HybridEngine] Soma dos pesos é ${soma.toFixed(3)}, esperado 1.`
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
     * Define o fator de penalidade da dispersão
     */
    setDispersionPenaltyFactor(factor: number): void {
        if (factor < 0) {
            throw new Error(
                `[HybridEngine] Fator de penalidade inválido: ${factor}. Deve ser >= 0.`
            );
        }
        this.dispersionPenaltyFactor = factor;
    }

    /**
     * Obtém o fator de penalidade atual
     */
    getDispersionPenaltyFactor(): number {
        return this.dispersionPenaltyFactor;
    }

    /**
     * Valida se os pesos são válidos
     */
    validarPesos(): boolean {
        const soma = Object.values(this.weights).reduce((acc, val) => acc + val, 0);
        return Math.abs(soma - 1) < 0.001;
    }
}

// ============================================
// SEÇÃO 5: EXPORTS
// ============================================
export default HybridEngine;
