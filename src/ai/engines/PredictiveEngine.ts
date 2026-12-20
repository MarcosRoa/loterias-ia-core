/** CP31-PROD-02 | Sem encaminhamento mensal no fluxo operacional. */
/** CP30.1.1 | 11/12/2026 | CAMINHO: src/ai/engines/PredictiveEngine.ts | MOTIVO: Encaminhar o filtro mensal Super Sete ao registro posicional independente em cada motor, sem fallback para pesos canônicos. */
/** CP-29C-C | 11/12/2026
 * CAMINHO: src/ai/engines/PredictiveEngine.ts
 * MOTIVO: Impedir que a Loteca entre na geração de jogos, preservando seu treinamento diagnóstico especializado.
 * RESPONSABILIDADE: Aplicar o bloqueio compartilhado antes de qualquer seleção, scorer ou fallback.
 */
/**
 * ATUALIZAÇÃO CP14 — 22/11/2026
 * CAMINHO: src/ai/engines/PredictiveEngine.ts
 * MOTIVO: Integrar geração especializada da Dupla Sena sem achatar os dois sorteios no scorer numérico comum.
 * RESPONSABILIDADE: Encaminhar a modalidade à estratégia específica do motor e preservar os fluxos das demais loterias.
 */
/**
 * ATUALIZAÇÃO CP14 — 19/11/2026
 * MOTIVO: Integrar a geração da Loteca por três colunas estatísticas, preservando a estratégia específica deste motor.
 * RESPONSABILIDADE: Encaminhar Loteca à inteligência posicional 1/X/2 antes dos fluxos numéricos genéricos.
 */
// ============================================
// CAMINHO: src/ai/engines/PredictiveEngine.ts
// DATA: 11/11/2026
// MOTIVO: Integrar carregamento explícito do bundle offline aprovado e aplicar perfil probabilístico OOS ao score do AdaptiveBrain.
// PACOTE: 017-E — runtime de artefatos offline.
// PACOTE: 017 — Roteamento de conhecimento por período.
// ============================================
// ============================================
// CAMINHO: src/ai/engines/PredictiveEngine.ts
// DATA: 11/11/2026
// MOTIVO: Remover métricas que não representam desempenho preditivo observado e padronizar a evidência entregue pelo motor.
// ============================================
// IMPLEMENTA:
// - Remove percentuais de confiança não medidos.
// - Declara desempenho preditivo como não avaliado até existir relatório Walk-Forward validado.
// ============================================
// ============================================
// CAMINHO: src/ai/engines/PredictiveEngine.ts
// DATA DE CRIAÇÃO/ATUALIZAÇÃO: 2026-10-25
// STATUS: ⏳ PENDENTE APROVAÇÃO
// VERSÃO: 2.2.0
// ============================================
// 
// SEÇÃO 1: IMPORTS
// SEÇÃO 2: PREDICTIVE ENGINE
// SEÇÃO 3: MÉTODO GERAR JOGOS
// SEÇÃO 4: CONFIGURAÇÃO DO CÉREBRO
// SEÇÃO 5: MÉTODOS DE VALIDAÇÃO
// SEÇÃO 6: CONFIGURAÇÃO
// SEÇÃO 7: EXPORTS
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

import { ScoreItem } from '../types';
import {
    AdaptiveBrain,
    AdaptiveBrainConfig
} from '../services/AdaptiveBrain';
import { AdaptiveWeights } from '../services/AdaptiveWeights';
import { normalizePeriod } from '../config/periods';
import { ProbabilityCalibrationProfileService } from '../services/ProbabilityCalibrationProfile';
import type { ProbabilityCalibrationProfile } from '../services/ProbabilityCalibrationProfile';
import {
    EngineLearningBridge,
    SuperSeteLearningContext
} from '../services/EngineLearningBridge';

// ============================================
// SEÇÃO 2: PREDICTIVE ENGINE
// ============================================

/**
 * Motor de IA Preditiva ⭐ PRO
 *
 * Responsabilidade:
 * - Detectar evidências estatísticas históricas
 * - Calcular ranking preditivo adaptativo
 * - Utilizar o AdaptiveBrain como camada de inteligência
 * - Delegar a seleção final para o BaseEngine
 *
 * Fluxo:
 *
 * Dados históricos
 *       ↓
 * AdaptiveBrain
 *       ↓
 * FeatureEngineering
 *       ↓
 * PredictiveScoring
 *       ↓
 * Scores
 *       ↓
 * BaseEngine.selecionarNumeros()
 *       ↓
 * CandidatePool
 *       ↓
 * WeightedSelectionStrategy
 *       ↓
 * DiversificationService
 *       ↓
 * Jogos
 *
 * Características:
 * - Exclusivo para assinantes PRO
 * - Requer mínimo de 30 concursos
 * - Score determinístico
 * - Sem aleatoriedade no cálculo dos scores
 * - Aleatoriedade somente na etapa de seleção
 *
 * @throws Error se dados forem insuficientes ou dependências não inicializadas
 */
export class PredictiveEngine extends BaseEngine {
/**
     * Cérebro adaptativo responsável pelo ranking.
     *
     * A geração de jogos continua pertencendo ao Engine/BaseEngine.
     */
    private adaptiveBrain: AdaptiveBrain | null = null;
    private probabilityCalibrationProfile: ProbabilityCalibrationProfile | null = null;
    private superSeteLearning!: SuperSeteLearningContext;

    /**
     * Número mínimo de concursos para operar
     */
    private readonly MIN_DRAWS = 30;

    /**
     * Número de padrões a considerar pelo cérebro
     */
    private topPatternsCount: number = 10;

    /**
     * Quantos números considerar por padrão
     */
    private numbersPerPattern: number = 5;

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
        return '🔮 IA Preditiva ⭐ PRO';
    }

    getDescricao(): string {
        return 'Detecta padrões e calcula ranking preditivo adaptativo';
    }

    isDisponivel(): boolean {
        return this.isPro;
    }

    gerarJogos(
        quantidade: number,
        seed: number,
        params: any = {}
    ): EngineResult {
        this.assertGenerationEnabled();

        // ============================================
        // VALIDAÇÕES EXPLÍCITAS - SEM FALLBACK
        // ============================================

        this.validarPro();
        const duplaSenaResult = this.gerarJogosDuplaSenaEspecializado(quantidade, seed, 'predictive');
        if (duplaSenaResult) return duplaSenaResult;
        this.validarContexto();
        this.validarQuantidade(quantidade);
        this.validarDadosSuficientes();

        // ============================================
        // PARÂMETROS
        // ============================================

        if (params.topPatternsCount !== undefined) {
            this.setTopPatternsCount(params.topPatternsCount);
        }

        if (params.numbersPerPattern !== undefined) {
            this.setNumbersPerPattern(params.numbersPerPattern);
        }

        // ============================================
        // SUPER SETE — FLUXO POSICIONAL EXCLUSIVO
        // ============================================
        if (
            this.config.isSuperSete ||
            this.config.lotteryType === 'supersete'
        ) {
            const learningBridge = new EngineLearningBridge();

            this.superSeteLearning =
                learningBridge.prepararSuperSete(
                    this.dados,
                    {
                        // EngineConfig usa o identificador de runtime "superSete".
                        // O EngineLearningBridge/AdaptiveWeights usa a chave histórica "supersete".
                        // Mantemos o contrato da engine e adaptamos apenas na fronteira da ponte.
                        loteria: 'supersete',
                        period: this.config.period,
                        engine: 'predictive',
                        maxNumero: this.config.maxNumero,
                        incluirZero: this.config.incluirZero,
                        quantidadeNumeros: 7,
                        minTreino: 300,
                        passo: 1,
                        topPatternsCount:
                            params.topPatternsCount ?? this.topPatternsCount,
                        numbersPerPattern:
                            params.numbersPerPattern ?? this.numbersPerPattern,
                        recentWindow:
                            params.recentWindow ?? 20
                    }
                );

            const jogos: JogoGerado[] = [];
            const jogosGerados: number[][] = [];

            for (let i = 0; i < quantidade; i++) {
                const numeros =
                    this.selecionarSuperSete(
                        this.superSeteLearning.scoresPorPosicao,
                        seed + i,
                        jogosGerados
                    );

                const jogo = this.criarJogo(
                    numeros,
                    seed + i,
                    [
                        '🔮 Ranking preditivo adaptativo posicional',
                        '📈 Cada coluna analisada separadamente',
                        '📊 Super Sete: 7 posições × 10 dígitos'
                    ]
                );

                jogo.colunas =
                    numeros.map(numero => [numero]);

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
                    `🔮 ${this.dados.length} concursos analisados`,
                    '🧠 Ranking calculado com aprendizado adaptativo posicional',
                    '📈 Super Sete: 7 posições × 10 dígitos'
                ]
            };
        }

        // ============================================
        // INICIALIZA O ADAPTIVE BRAIN
        // ============================================

        this.inicializarAdaptiveBrain();

        if (!this.adaptiveBrain) {
            throw new Error(
                '[PredictiveEngine] AdaptiveBrain não foi inicializado.'
            );
        }

        // ============================================
        // CALCULA SCORES
        // ============================================

        const scores = this.calcularScores();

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

            // A seleção continua sendo responsabilidade
            // do BaseEngine.
            const numeros = this.selecionarNumeros(
                scores,
                this.config.numerosPadrao,
                seeds[i],
                jogosGerados
            );

            // Cria o jogo mantendo o contrato existente
            const jogo = this.criarJogo(
                numeros,
                seeds[i],
                [
                    '🔮 Ranking preditivo adaptativo',
                    '📊 Análise estatística histórica'
                ]
            );

            jogos.push(jogo);
            jogosGerados.push(numeros);
        }

        // ============================================
        // ============================================

        // ============================================
        // RESULTADO
        // ============================================

        return {
            games: jogos,
            confidence: null,
            predictionEvidence: createNotEvaluatedPredictionEvidence(),
            engineName: this.getNome(),
            explanation: [
                'Desempenho preditivo ainda não medido fora da amostra.',
                `🔮 ${this.dados.length} concursos analisados`,
                `🧠 Ranking calculado pelo AdaptiveBrain`,
                `📊 ${this.topPatternsCount} padrões considerados`
            ]
        };
    }

    // ============================================
    // SEÇÃO 4: CONFIGURAÇÃO DO CÉREBRO
    // ============================================

    /**
     * Inicializa o AdaptiveBrain com os mesmos dados
     * e configurações fundamentais utilizados pelo engine.
     *
     * Importante:
     * - Não gera jogos
     * - Não seleciona números
     * - Não usa seed
     * - Não utiliza aleatoriedade
     * - Não altera banco de dados
     */
    private inicializarAdaptiveBrain(): void {

        const brainConfig: AdaptiveBrainConfig = {
            maxNumero: this.config.maxNumero,
            incluirZero: this.config.incluirZero,
            topPatternsCount: this.topPatternsCount,
            numbersPerPattern: this.numbersPerPattern,
            recentWindow: 20
        };

        const lotteryType = this.config.lotteryType;

        if (!lotteryType || typeof lotteryType !== 'string') {
            throw new Error(
                '[PredictiveEngine] lotteryType não definido na configuração da engine.'
            );
        }

        let pesos;
        this.probabilityCalibrationProfile = null;
        if (process.env.LOTTERY_OFFLINE_BUNDLE_ENABLED === 'true') {
            if (this.config.period === undefined || this.config.period === null || this.config.period === '') {
                throw new Error(
                    '[PredictiveEngine] O período é obrigatório quando o bundle offline está ativo.'
                );
            }
            const period = normalizePeriod(this.config.period);
            const artifact = AdaptiveWeights.getArtefatoOfflinePorContexto(
                lotteryType,
                period,
                'predictive'
            );
            pesos = artifact.model.weights as unknown as import('../services/PredictiveScoring').PredictiveScoringWeights;
            this.probabilityCalibrationProfile = artifact.calibration;
        } else {
            const period = normalizePeriod(this.config.period ?? 'all');
            pesos = AdaptiveWeights.getPesosPorContexto(
                lotteryType,
                period,
                'predictive',
                lotteryType.trim().toLowerCase() === 'milionaria' ? 'numbers' : undefined
            );
        }

        this.adaptiveBrain = new AdaptiveBrain(
            this.dados,
            brainConfig,
            pesos
        );
    }

    /**
     * Calcula os scores utilizando exclusivamente
     * o AdaptiveBrain.
     *
     * O resultado mantém o contrato ScoreItem
     * utilizado pelo BaseEngine.
     */
    private calcularScores(): ScoreItem[] {

        if (!this.adaptiveBrain) {
            throw new Error(
                '[PredictiveEngine] AdaptiveBrain indisponível ao calcular scores.'
            );
        }

        const scores = this.adaptiveBrain.calcularScores();

        if (!Array.isArray(scores) || scores.length === 0) {
            throw new Error(
                '[PredictiveEngine] AdaptiveBrain não retornou scores.'
            );
        }

        return scores.map(item => {
            if (this.probabilityCalibrationProfile &&
                (!Number.isFinite(item.score) || item.score < 0 || item.score > 1)) {
                throw new Error(
                    `[PredictiveEngine] Score bruto fora do domínio [0, 1] para calibração: ${item.score}.`
                );
            }
            const score = this.probabilityCalibrationProfile
                ? ProbabilityCalibrationProfileService.prever(item.score, this.probabilityCalibrationProfile)
                : item.score;
            return { numero: item.numero, score };
        });
    }

    // ============================================
    // SUPER SETE — SELEÇÃO POSICIONAL
    // ============================================

    private selecionarSuperSete(
        scoresPorPosicao: Array<Array<{
            numero: number;
            score: number;
        }>>,
        seed: number,
        jogosGerados: number[][]
    ): number[] {
        if (scoresPorPosicao.length !== 7) {
            throw new Error(
                `[PredictiveEngine] Super Sete deve possuir exatamente 7 posições. Recebido: ${scoresPorPosicao.length}.`
            );
        }

        const numeros: number[] = [];

        for (let posicao = 0; posicao < 7; posicao++) {
            const scores = scoresPorPosicao[posicao];

            if (!Array.isArray(scores) || scores.length !== 10) {
                throw new Error(
                    `[PredictiveEngine] Posição ${posicao + 1} deve possuir exatamente 10 dígitos.`
                );
            }

            const total = scores.reduce((soma, item) => {
                if (
                    !Number.isInteger(item.numero) ||
                    item.numero < 0 ||
                    item.numero > 9 ||
                    !Number.isFinite(item.score) ||
                    item.score < 0
                ) {
                    throw new Error(
                        `[PredictiveEngine] Score inválido: posição=${posicao + 1}, número=${item.numero}, score=${item.score}.`
                    );
                }

                return soma + item.score;
            }, 0);

            if (!Number.isFinite(total) || total <= 0) {
                throw new Error(
                    `[PredictiveEngine] Soma dos scores inválida na posição ${posicao + 1}: ${total}.`
                );
            }

            const rand =
                this.random.next(seed + posicao * 997);

            let acumulado = 0;
            let selecionado: number | null = null;

            for (const item of scores) {
                acumulado += item.score / total;

                if (rand <= acumulado) {
                    selecionado = item.numero;
                    break;
                }
            }

            if (selecionado === null) {
                throw new Error(
                    `[PredictiveEngine] Não foi possível selecionar um dígito na posição ${posicao + 1}.`
                );
            }

            numeros.push(selecionado);
        }

        for (const anterior of jogosGerados) {
            if (anterior.length !== 7) {
                throw new Error(
                    '[PredictiveEngine] Jogo anterior do Super Sete possui estrutura inválida.'
                );
            }

            let iguais = 0;

            for (let posicao = 0; posicao < 7; posicao++) {
                if (numeros[posicao] === anterior[posicao]) {
                    iguais++;
                }
            }

            if (iguais >= 6) {
                throw new Error(
                    '[PredictiveEngine] Não foi possível manter a diversidade posicional do Super Sete.'
                );
            }
        }

        return numeros;
    }

    // ============================================
    // SEÇÃO 5: MÉTODOS DE VALIDAÇÃO
    // ============================================

    /**
     * Valida dependências no construtor
     */
    private validarDependencias(): void {

        if (!this.dados) {
            throw new Error(
                '[PredictiveEngine] Dados históricos não carregados.'
            );
        }
    }

    /**
     * Valida se o usuário tem permissão PRO
     */
    private validarPro(): void {

        if (!this.isPro) {
            throw new Error(
                '[PredictiveEngine] Motor exclusivo para assinantes PRO.'
            );
        }
    }

    /**
     * Valida contexto antes de gerar jogos
     */
    private validarContexto(): void {

        if (!this.context) {
            throw new Error(
                '[PredictiveEngine] StatisticsContext não foi inicializado. ' +
                `Dados disponíveis: ${this.dados?.length || 0} concursos.`
            );
        }
    }

    /**
     * Valida quantidade de dados
     * mínimo 30 concursos
     */
    private validarDadosSuficientes(): void {

        if (this.dados.length < this.MIN_DRAWS) {
            throw new Error(
                `[PredictiveEngine] Dados insuficientes: ${this.dados.length} concursos. ` +
                `Mínimo esperado: ${this.MIN_DRAWS} concursos para predição confiável.`
            );
        }
    }

    /**
     * Valida quantidade de jogos
     */
    private validarQuantidade(quantidade: number): void {

        if (quantidade <= 0) {
            throw new Error(
                `[PredictiveEngine] Quantidade inválida: ${quantidade}. ` +
                'Deve ser maior que 0.'
            );
        }

        if (quantidade > 100) {
            throw new Error(
                `[PredictiveEngine] Quantidade excede o limite: ${quantidade}. ` +
                'Máximo permitido: 100 jogos por chamada.'
            );
        }
    }

    // ============================================
    // SEÇÃO 6: CONFIGURAÇÃO
    // ============================================

    /**
     * Define quantos padrões considerar.
     */
    setTopPatternsCount(count: number): void {

        if (
            !Number.isInteger(count) ||
            count < 1
        ) {
            throw new Error(
                `[PredictiveEngine] Número de padrões inválido: ${count}. ` +
                'Deve ser um inteiro >= 1.'
            );
        }

        this.topPatternsCount = count;
    }

    /**
     * Define quantos números considerar por padrão.
     */
    setNumbersPerPattern(count: number): void {

        if (
            !Number.isInteger(count) ||
            count < 1
        ) {
            throw new Error(
                `[PredictiveEngine] Números por padrão inválido: ${count}. ` +
                'Deve ser um inteiro >= 1.'
            );
        }

        this.numbersPerPattern = count;
    }

    /**
     * Retorna os parâmetros estruturais atuais
     * utilizados pelo PredictiveEngine.
     */
    /**
     * Retorna os parâmetros estruturais atuais
     * utilizados pelo PredictiveEngine.
     */
    getConfig(): {
        topPatternsCount: number;
        numbersPerPattern: number;
    } {
        return {
            topPatternsCount: this.topPatternsCount,
            numbersPerPattern: this.numbersPerPattern
        };
    }

    /**
     * Retorna os pesos atuais do AdaptiveBrain.
     *
     * Os pesos pertencem ao PredictiveScoring
     * dentro do cérebro adaptativo.
     */
    getAdaptiveWeights() {

        if (!this.adaptiveBrain) {
            throw new Error(
                '[PredictiveEngine] AdaptiveBrain ainda não foi inicializado.'
            );
        }

        return this.adaptiveBrain.getWeights();
    }
}

// ============================================
// SEÇÃO 7: EXPORTS
// ============================================

export default PredictiveEngine;
