/** CP31-PROD-02 | Sem encaminhamento mensal no fluxo operacional. */
/** CP30.1.1 | 11/12/2026 | CAMINHO: src/ai/engines/SmartRandomEngine.ts | MOTIVO: Encaminhar o filtro mensal Super Sete ao registro posicional independente em cada motor, sem fallback para pesos canônicos. */
/** CP-29C-C | 11/12/2026
 * CAMINHO: src/ai/engines/SmartRandomEngine.ts
 * MOTIVO: Impedir que a Loteca entre na geração de jogos, preservando seu treinamento diagnóstico especializado.
 * RESPONSABILIDADE: Aplicar o bloqueio compartilhado antes de qualquer seleção, scorer ou fallback.
 */
/**
 * ATUALIZAÇÃO CP14 — 22/11/2026
 * CAMINHO: src/ai/engines/SmartRandomEngine.ts
 * MOTIVO: Integrar geração especializada da Dupla Sena sem achatar os dois sorteios no scorer numérico comum.
 * RESPONSABILIDADE: Encaminhar a modalidade à estratégia específica do motor e preservar os fluxos das demais loterias.
 */
/**
 * ATUALIZAÇÃO CP14 — 19/11/2026
 * MOTIVO: Integrar a geração da Loteca por três colunas estatísticas, preservando a estratégia específica deste motor.
 * RESPONSABILIDADE: Encaminhar Loteca à inteligência posicional 1/X/2 antes dos fluxos numéricos genéricos.
 */
// ============================================
// CAMINHO: src/ai/engines/SmartRandomEngine.ts
// DATA: 11/11/2026
// MOTIVO: Corrigir seleção ponderada sem reposição, diversidade e reprodutibilidade do SmartRandom.
// PACOTE: 018 — SmartRandom e seleção ponderada segura.
// ============================================
// ============================================
// CAMINHO: src/ai/engines/SmartRandomEngine.ts
// DATA: 11/11/2026
// MOTIVO: Remover métricas que não representam desempenho preditivo observado e padronizar a evidência entregue pelo motor.
// ============================================
// IMPLEMENTA:
// - Remove percentuais de confiança não medidos.
// - Declara desempenho preditivo como não avaliado até existir relatório Walk-Forward validado.
// ============================================
// ============================================
// CAMINHO: src/ai/engines/SmartRandomEngine.ts
// VERSÃO: 2.2.0 (INTEGRAÇÃO ADAPTATIVA POSICIONAL)  09/09/2026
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

import {
    EngineLearningBridge,
    SmartRandomLearningContext,
    SuperSeteLearningContext
} from '../services/EngineLearningBridge';

// Limite técnico compartilhado do loop de amostragem. Não é derivado de um
// mínimo/máximo entre perfis C1..C7, pois isso faria uma coluna alterar as demais.
const SUPERSETE_SELECTION_ATTEMPT_LIMIT = 128;

export class SmartRandomEngine extends BaseEngine {
    private smartRandomLearning!: SmartRandomLearningContext;
    private superSeteLearning!: SuperSeteLearningContext;
    private superSeteDiversidadeLimitada = false;

    constructor(
        dados: number[][],
        config: EngineConfig,
        isPro: boolean = false,
        extras?: EngineExtras
    ) {
        super(dados, config, isPro, extras);
    }

    getNome(): string {
        return '🎲 Aleatório Inteligente';
    }

    getDescricao(): string {
        return 'Aleatório com ponderação estatística';
    }

    gerarJogos(
        quantidade: number,
        seed: number,
        params: any = {}
    ): EngineResult {
        this.assertGenerationEnabled();
        const duplaSenaResult = this.gerarJogosDuplaSenaEspecializado(quantidade, seed, 'smartrandom');
        if (duplaSenaResult) return duplaSenaResult;

        if (!this.context) {
            throw new Error(
                '[SmartRandomEngine] StatisticsContext não foi inicializado.'
            );
        }

        if (!Number.isInteger(quantidade) || quantidade <= 0) {
            throw new Error(
                `[SmartRandomEngine] Quantidade inválida: ${quantidade}.`
            );
        }

        if (this.dados.length < 10) {
            throw new Error(
                `[SmartRandomEngine] Dados insuficientes: ${this.dados.length} concursos. Mínimo esperado: 10 concursos.`
            );
        }

        const learningBridge = new EngineLearningBridge();

        // ============================================
        // SUPER SETE — FLUXO POSICIONAL EXCLUSIVO
        // ============================================
        if (
            this.config.isSuperSete ||
            this.config.lotteryType === 'supersete'
        ) {
            this.superSeteDiversidadeLimitada = false;
            this.superSeteLearning =
                learningBridge.prepararSuperSete(
                    this.dados,
                    {
                        loteria: this.config.lotteryType,
                        period: this.config.period,
                        engine: 'smartrandom',
                        maxNumero: this.config.maxNumero,
                        incluirZero: this.config.incluirZero,
                        quantidadeNumeros: 7,
                        minTreino: 300,
                        passo: 1,
                        topPatternsCount:
                            params.topPatternsCount ?? 10,
                        numbersPerPattern:
                            params.numbersPerPattern ?? 5,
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
                        jogosGerados,
                        this.superSeteLearning.engineParametersByPosition.map(profile => profile.maxSelectionAttempts)
                    );

                const jogo = this.criarJogo(
                    numeros,
                    seed + i,
                    [
                        '🎲 Aleatório inteligente adaptativo',
                        '🧠 Aprendizado adaptativo posicional ativo',
                        '📈 Cada coluna analisada separadamente',
                        '📊 7 posições × 10 dígitos'
                    ]
                );

                // Para o Super Sete, numeros representa a ordem
                // posicional e colunas é a representação estrutural.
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
                    `🎲 ${this.dados.length} concursos analisados`,
                    '🧠 Aleatoriedade modulada por aprendizado adaptativo posicional',
                    '📈 Super Sete: 7 posições × 10 dígitos',
                    '🎯 Uma seleção independente por posição',
                    ...(this.superSeteDiversidadeLimitada
                        ? ['⚠️ Diversidade posicional limitada pelos scores positivos disponíveis; foi mantida a opção válida menos semelhante.']
                        : [])
                ]
            };
        }

        // ============================================
        // OUTRAS LOTERIAS — FLUXO PONDERADO COMPARTILHADO ADAPTATIVO
        // ============================================

        this.smartRandomLearning =
            learningBridge.prepararSmartRandom(
                this.dados,
                {
                    loteria: this.config.lotteryType,
                    period: this.config.period,
                    engine: 'smartrandom',
                    maxNumero: this.config.maxNumero,
                    incluirZero: this.config.incluirZero,
                    quantidadeNumeros: this.config.numerosPadrao,
                    minTreino: 300,
                    passo: 1,
                    recentWindow: 20
                }
            );

        const frequency = this.context.frequency;

        if (!frequency) {
            throw new Error(
                '[SmartRandomEngine] FrequencyAnalyzer não foi inicializado.'
            );
        }

        const jogos: JogoGerado[] = [];
        const jogosGerados: number[][] = [];

        for (let i = 0; i < quantidade; i++) {
            const numeros =
                this.gerarNumerosSmartRandom(
                    frequency,
                    seed + i,
                    this.smartRandomLearning,
                    jogosGerados
                );

            const jogo = this.criarJogo(
                numeros,
                seed + i,
                [
                    '🎲 Seleção ponderada sem reposição',
                    '🧠 Frequência e scores adaptativos utilizados',
                    '🔁 Diversidade entre jogos aplicada quando possível'
                ]
            );

            jogos.push(jogo);
            jogosGerados.push([...numeros]);
        }

        return {
            games: jogos,
            confidence: null,
            predictionEvidence: createNotEvaluatedPredictionEvidence(),
            engineName: this.getNome(),
            explanation: [
                'Desempenho preditivo ainda não medido fora da amostra.',
                `🎲 ${this.dados.length} concursos analisados`,
                '🧠 Aleatoriedade modulada por aprendizado adaptativo',
                '📊 Aleatório com viés estatístico'
            ]
        };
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
        jogosGerados: number[][],
        maxSelectionAttemptsByPosition: readonly number[] = Array(7).fill(SUPERSETE_SELECTION_ATTEMPT_LIMIT)
    ): number[] {
        if (!Number.isFinite(seed)) {
            throw new Error(`[SmartRandomEngine] Seed inválida para Super Sete: ${seed}.`);
        }
        if (!Array.isArray(scoresPorPosicao) || scoresPorPosicao.length !== 7) {
            throw new Error(
                `[SmartRandomEngine] Super Sete deve possuir exatamente 7 posições. Recebido: ${scoresPorPosicao?.length}.`
            );
        }
        if (!Array.isArray(maxSelectionAttemptsByPosition) || maxSelectionAttemptsByPosition.length !== 7 ||
            maxSelectionAttemptsByPosition.some(value => !Number.isInteger(value) || value < 1 || value > 5_000)) {
            throw new Error('[SmartRandomEngine] Super Sete exige sete limites posicionais de tentativas válidos.');
        }

        const pesosPorPosicao = scoresPorPosicao.map((scores, posicao) => {
            if (!Array.isArray(scores) || scores.length !== 10) {
                throw new Error(
                    `[SmartRandomEngine] Posição ${posicao + 1} deve possuir exatamente 10 dígitos.`
                );
            }

            const porDigito = new Map<number, number>();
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
                        `[SmartRandomEngine] Score inválido: posição=${posicao + 1}, ` +
                        `número=${item?.numero}, score=${item?.score}.`
                    );
                }
                if (porDigito.has(item.numero)) {
                    throw new Error(
                        `[SmartRandomEngine] Dígito ${item.numero} duplicado na posição ${posicao + 1}.`
                    );
                }
                porDigito.set(item.numero, item.score);
            }

            const pesos = Array.from({ length: 10 }, (_, digito) => ({
                numero: digito,
                peso: porDigito.get(digito) ?? 0
            }));
            const total = pesos.reduce((soma, item) => soma + item.peso, 0);
            if (!Number.isFinite(total) || total <= 0) {
                throw new Error(
                    `[SmartRandomEngine] A posição ${posicao + 1} não possui score positivo válido.`
                );
            }
            return pesos;
        });

        for (let index = 0; index < jogosGerados.length; index++) {
            const anterior = jogosGerados[index];
            if (!Array.isArray(anterior) || anterior.length !== 7 ||
                anterior.some(digito => !Number.isInteger(digito) || digito < 0 || digito > 9)) {
                throw new Error(
                    `[SmartRandomEngine] Jogo anterior ${index + 1} do Super Sete possui estrutura inválida.`
                );
            }
        }

        // Reamostragem limitada: tenta respeitar o limite histórico de até
        // cinco posições iguais. Caso os scores positivos não permitam isso,
        // retorna a alternativa válida com menor sobreposição encontrada.
        // Não há reposição entre colunas: repetir dígitos em colunas distintas
        // é válido e a ordem C1..C7 nunca é alterada.
        const maxAttempts = SUPERSETE_SELECTION_ATTEMPT_LIMIT;
        let melhorJogo: number[] | null = null;
        let menorSobreposicao = Number.POSITIVE_INFINITY;

        for (let tentativa = 0; tentativa < maxAttempts; tentativa++) {
            const numeros = pesosPorPosicao.map((pesos, posicao) => {
                // Cada coluna respeita seu próprio limite. Quando uma posição
                // esgota tentativas, ela congela seu sorteio; as demais continuam
                // reamostrando sem compartilhar mínimo/máximo entre colunas.
                const tentativaPosicional = Math.min(tentativa, maxSelectionAttemptsByPosition[posicao] - 1);
                const randomSeed = seed + tentativaPosicional * 104729 + posicao * 997;
                const rand = this.random.next(randomSeed);
                return this.selecionarDigitoPonderado(pesos, rand, posicao);
            });

            const sobreposicao = this.maximoDePosicoesIguais(
                numeros,
                jogosGerados
            );

            if (sobreposicao < menorSobreposicao) {
                menorSobreposicao = sobreposicao;
                melhorJogo = numeros;
            }

            if (sobreposicao < 6) {
                return numeros;
            }
        }

        if (!melhorJogo) {
            throw new Error(
                '[SmartRandomEngine] Não foi possível formar um jogo válido para o Super Sete.'
            );
        }

        this.superSeteDiversidadeLimitada = true;
        return melhorJogo;
    }

    private selecionarDigitoPonderado(
        pesos: Array<{ numero: number; peso: number }>,
        rand: number,
        posicao: number
    ): number {
        const total = pesos.reduce((soma, item) => soma + item.peso, 0);
        if (!Number.isFinite(total) || total <= 0) {
            throw new Error(
                `[SmartRandomEngine] Soma dos pesos inválida na posição ${posicao + 1}: ${total}.`
            );
        }

        const alvo = rand * total;
        let acumulado = 0;
        let ultimoPositivo: number | null = null;

        for (const item of pesos) {
            if (item.peso <= 0) continue;
            ultimoPositivo = item.numero;
            acumulado += item.peso;
            if (alvo < acumulado) return item.numero;
        }

        // Proteção contra arredondamento de ponto flutuante.
        if (ultimoPositivo !== null) return ultimoPositivo;
        throw new Error(
            `[SmartRandomEngine] Nenhum dígito com peso positivo na posição ${posicao + 1}.`
        );
    }

    private maximoDePosicoesIguais(
        numeros: number[],
        jogosGerados: number[][]
    ): number {
        let maximo = 0;
        for (const anterior of jogosGerados) {
            let iguais = 0;
            for (let posicao = 0; posicao < 7; posicao++) {
                if (numeros[posicao] === anterior[posicao]) iguais++;
            }
            maximo = Math.max(maximo, iguais);
        }
        return maximo;
    }

    // ============================================
    // OUTRAS LOTERIAS — FLUXO ORIGINAL
    // ============================================

    private gerarNumerosSmartRandom(
        frequency: FrequencyAnalyzer,
        seed: number,
        learning: SmartRandomLearningContext,
        jogosGerados: number[][] = []
    ): number[] {
        if (!Number.isFinite(seed)) {
            throw new Error(`[SmartRandomEngine] Seed inválida: ${seed}.`);
        }

        const quantidade = this.config.numerosPadrao;
        const min = this.config.incluirZero ? 0 : 1;
        const max = this.config.maxNumero;
        const totalDisponivel = max - min + 1;

        if (!Number.isInteger(quantidade) || quantidade <= 0) {
            throw new Error(
                `[SmartRandomEngine] Quantidade de números inválida: ${quantidade}.`
            );
        }
        if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
            throw new Error(
                `[SmartRandomEngine] Intervalo numérico inválido: ${min}..${max}.`
            );
        }
        if (totalDisponivel < quantidade) {
            throw new Error(
                `[SmartRandomEngine] Universo insuficiente: ${totalDisponivel} números disponíveis ` +
                `para selecionar ${quantidade}.`
            );
        }
        if (!learning || !Array.isArray(learning.scoresAdaptativos)) {
            throw new Error('[SmartRandomEngine] Scores adaptativos ausentes ou inválidos.');
        }

        const scoresAprendidos = new Map<number, number>();
        for (const item of learning.scoresAdaptativos) {
            if (
                !item ||
                !Number.isInteger(item.numero) ||
                !Number.isFinite(item.score) ||
                item.score < 0
            ) {
                throw new Error(
                    `[SmartRandomEngine] Score adaptativo inválido: número=${item?.numero}, score=${item?.score}.`
                );
            }
            if (scoresAprendidos.has(item.numero)) {
                throw new Error(
                    `[SmartRandomEngine] Score adaptativo duplicado para o número ${item.numero}.`
                );
            }
            scoresAprendidos.set(item.numero, item.score);
        }

        const scores: Array<{ numero: number; score: number }> = [];

        for (let numero = min; numero <= max; numero++) {
            const fatorAdaptativo = scoresAprendidos.get(numero);
            if (fatorAdaptativo === undefined) {
                throw new Error(
                    `[SmartRandomEngine] Score adaptativo ausente para o número ${numero}.`
                );
            }

            const frequencia = frequency.getFrequencia(numero);
            if (!Number.isFinite(frequencia) || frequencia < 0) {
                throw new Error(
                    `[SmartRandomEngine] Frequência inválida para o número ${numero}: ${frequencia}.`
                );
            }

            // A perturbação é reproduzível por número e seed. O score aprendido
            // continua determinando o peso; o ruído apenas preserva a natureza
            // aleatória do motor sem tentar escolher novamente candidatos usados.
            const variacaoDeterministica = this.random.next(seed + numero + 100);
            const peso =
                frequencia * (0.5 + fatorAdaptativo) +
                variacaoDeterministica * 0.5;

            if (!Number.isFinite(peso) || peso < 0) {
                throw new Error(
                    `[SmartRandomEngine] Peso inválido para o número ${numero}: ${peso}.`
                );
            }

            scores.push({ numero, score: peso });
        }

        // Reutiliza o fluxo comum: CandidatePool → ScoreNormalizer →
        // WeightedSelectionStrategy sem reposição → DiversificationService.
        return this.selecionarNumeros(
            scores,
            quantidade,
            seed,
            jogosGerados
        );
    }

}

export default SmartRandomEngine;
