/** CP31-PROD-02 | Sem encaminhamento mensal no fluxo operacional. */
/** CAMINHO: src/ai/engines/BaseEngine.ts | PACOTE: CP30.3-B-REV1 | FINALIDADE: integração empírica descritiva no fluxo nativo. */
/** CP30.1.1 | 11/12/2026 | CAMINHO: src/ai/engines/BaseEngine.ts | MOTIVO: Propagar o identificador de filtro mensal Super Sete no contrato compartilhado de configuração dos motores. */
/** CP-29C-C | 11/12/2026
 * CAMINHO: src/ai/engines/BaseEngine.ts
 * MOTIVO: Centralizar a política que exclui Loteca da geração sem impedir treinamento e auditoria.
 * RESPONSABILIDADE: Aplicar fail-closed no contrato compartilhado de motores e no construtor de jogos.
 */
/** CP-25 | 2026-12-06 | Usa a seed explícita propagada pelo orquestrador para inicializar o PRNG interno. */
/**
 * ATUALIZAÇÃO CP14 — 22/11/2026
 * CAMINHO: src/ai/engines/BaseEngine.ts
 * MOTIVO: Integrar geração especializada da Dupla Sena sem achatar os dois sorteios no scorer numérico comum.
 * RESPONSABILIDADE: Encaminhar a modalidade à estratégia específica do motor e preservar os fluxos das demais loterias.
 */
/**
 * ATUALIZAÇÃO CP14 — 19/11/2026
 * MOTIVO: Integrar a geração da Loteca por três colunas estatísticas, preservando a estratégia específica deste motor.
 * RESPONSABILIDADE: Encaminhar Loteca à inteligência posicional 1/X/2 antes dos fluxos numéricos genéricos.
 */
// ============================================
// CAMINHO: src/ai/engines/BaseEngine.ts
// DATA: 11/11/2026
// MOTIVO: Remover métricas que não representam desempenho preditivo observado e padronizar a evidência entregue pelo motor.
// ============================================
// IMPLEMENTA:
// - Define o contrato comum dos motores.
// - Expõe confidence como null e predictionEvidence explícita.
// ATUALIZAÇÃO CP14 (19/11/2026): EngineExtras tipado preserva Time do Coração, trevos, mês e agrupamento da Dupla Sena.
// ============================================
// ============================================
// CAMINHO: src/ai/engines/BaseEngine.ts
// DATA DE CRIAÇÃO/ATUALIZAÇÃO: 2026-10-25
// VERSÃO: 2.4.0 — contexto de período para pesos versionados
// ============================================

//
// ALTERAÇÃO DESTA VERSÃO:
// - O CandidatePool passa a participar efetivamente da seleção.
// - A normalização ocorre somente sobre os candidatos do pool.
// - WeightedSelectionStrategy recebe somente o pool normalizado.
// - Removido o uso de maxNumero como poolSize.
// - Assinaturas existentes foram preservadas.
// - DiversificationService permanece no fluxo.
// - Nenhuma alteração foi feita na estrutura de JogoGerado,
//   EngineResult, EngineConfig ou nos métodos existentes.
// - Compatibilidade explícita com as duas formas de item aceitas pelo CandidatePool.
// - SelectionConfig recebe poolSize conforme contrato atual da estratégia.
// - O PRNG interno recebe a seed explícita da geração quando fornecida;
//   a seed de fallback permanece apenas para chamadas legadas diretas.
//
// FLUXO:
//
// Scores da Engine
//       ↓
// CandidatePool
//       ↓
// Pool Top N
//       ↓
// ScoreNormalizer
//       ↓
// WeightedSelectionStrategy
//       ↓
// DiversificationService
//       ↓
// Números finais
//
// ============================================

// ============================================
// SEÇÃO 1: IMPORTS
// ============================================

import { applyEmpiricalNumbers } from '../services/EmpiricalReferenceRuntime';
import { StatisticsContext } from '../services/StatisticsContext';
import { RandomGenerator } from '../services/RandomGenerator';
import { GameExtras } from '../services/GameExtras';
import { ScoreItem, WeightedItem } from '../types';
import { SelectionStrategy } from '../strategies/SelectionStrategy';
import { WeightedSelectionStrategy } from '../strategies/WeightedSelectionStrategy';
import { ScoreNormalizer } from '../services/ScoreNormalizer';
import { CandidatePool } from '../services/CandidatePool';
import { DiversificationService } from '../services/DiversificationService';
import { createNotEvaluatedPredictionEvidence, type PredictionEvidence } from '../evaluation/PredictionEvidence';
import { assertLotteryGenerationEnabled, LotteryGenerationDisabledError } from '../services/LotecaProductionPolicy';
import type { LotecaEngineStrategy } from '../services/LotecaColumnAnalytics';
import { generateDuplaSenaGames, type DuplaSenaEngineStrategy } from '../services/DuplaSenaEngineGeneration';
import { TimemaniaNumberScoringAdapter, type TimemaniaNumberWeightProfile } from '../services/TimemaniaNumberScoringAdapter';

// ============================================
// SEÇÃO 2: INTERFACES E TIPOS
// ============================================

export interface JogoGerado {
    numeros: number[];
    timeCoracao?: string;
    trevos?: number[];
    mesSorte?: number;
    colunas?: number[][];
    lotecaResultados?: string[];
    explicacao?: string[];
    /** Vínculo deste jogo à proveniência da geração que o produziu. */
    generationProvenance?: { generationId: string; gameIndex: number; gameSha256: string };
}

export interface EngineResult {
    games: JogoGerado[];
    /** Campo legado mantido por compatibilidade; nunca contém percentual. */
    confidence: null;
    predictionEvidence: PredictionEvidence;
    engineName: string;
    explanation: string[];
}

export interface EngineConfig {
    nome: string;
    lotteryType: string;
    maxNumero: number;
    numerosPadrao: number;
    incluirZero: boolean;
    temDispersao: boolean;
    temTime?: boolean;
    temTrevos?: boolean;
    temMes?: boolean;
    isSuperSete?: boolean;
    isLoteca?: boolean;
    /** Período selecionado para histórico e pesos; opcional durante migração. */
    period?: string | number;
    /** Filtro mensal adicional da Super Sete; nunca usa pesos canônicos como fallback. */
    monthlyFilter?: '1m' | '3m' | '6m';
    /** Seed reproduzível da geração, propagada pelo orquestrador. */
    seed?: number;
    /** Estratégia canônica definida pela EngineFactory para os elementos auxiliares. */
    engineStrategy?: string;
    /** Perfil numérico exato resolvido pela EngineFactory para Timemania. */
    timemaniaNumberWeights?: TimemaniaNumberWeightProfile;
}

export interface EngineExtras {
    dadosTimes?: string[];
    dadosMeses?: number[];
    dadosTrevos?: { trevos: number[] }[];
    /** Preserva o vínculo concurso/data entre primeiro e segundo sorteios da Dupla Sena. */
    duplaSenaContests?: {
        contest: number;
        date: string;
        first: readonly number[];
        second: readonly number[];
    }[];
}

// ============================================
// SEÇÃO 3: BASE ENGINE (ABSTRACT)
// ============================================

export abstract class BaseEngine {
    protected config: EngineConfig;
    protected dados: number[][];
    protected isPro: boolean = false;
    protected context: StatisticsContext | null = null;
    protected random: RandomGenerator;
    protected extras: GameExtras;
    protected extrasHistoricos: EngineExtras = {};
    protected scoreNormalizer: ScoreNormalizer;
    protected candidatePool: CandidatePool;
    protected selectionStrategy: SelectionStrategy;
    protected diversificationService: DiversificationService;
    private readonly timemaniaNumberScoring = new TimemaniaNumberScoringAdapter();

    constructor(
        dados: number[][],
        config: EngineConfig,
        isPro: boolean = false,
        extras?: EngineExtras
    ) {
        if(config.monthlyFilter!==undefined)throw new Error('[BaseEngine] Filtros mensais foram desativados; use os seis períodos canônicos.');
        this.dados = dados;
        this.config = config;
        this.isPro = isPro;
        this.random = new RandomGenerator(Number.isSafeInteger(config.seed) ? Number(config.seed) : Date.now() + Math.random() * 1000000);
        this.extras = new GameExtras(this.random);
        this.extrasHistoricos = extras || {};

        if (this.config.lotteryType === 'timemania') {
            const profile = this.config.timemaniaNumberWeights;
            if (!profile || profile.lottery !== 'timemania' || profile.dimension !== 'numbers' ||
                profile.engine !== String(this.config.engineStrategy ?? '').toLowerCase() ||
                profile.period !== String(this.config.period ?? '')) {
                throw new Error('[BaseEngine] Timemania exige perfil numérico resolvido para o motor e período exatos; fallback proibido.');
            }
        }

        if (dados.length >= 10) {
            this.context = new StatisticsContext(dados);
        }

        this.scoreNormalizer = new ScoreNormalizer();
        this.candidatePool = new CandidatePool();
        this.selectionStrategy = new WeightedSelectionStrategy();
        this.diversificationService = new DiversificationService();
    }

    // ============================================
    // MÉTODOS ABSTRATOS
    // ============================================

    abstract gerarJogos(quantidade: number, seed: number, params?: any): EngineResult;
    abstract getNome(): string;
    abstract getDescricao(): string;

    // ============================================
    // MÉTODOS PÚBLICOS
    // ============================================

    isDisponivel(): boolean {
        return true;
    }

    isProEngine(): boolean {
        return this.isPro;
    }

    // ============================================
    // SEÇÃO 4: MÉTODOS DE SELEÇÃO
    // ============================================

    /**
     * Seleciona números seguindo o fluxo unificado:
     *
     * 1. Valida os scores recebidos.
     * 2. Cria o pool de candidatos Top N.
     * 3. Converte os scores do pool para ScoreItem[].
     * 4. Normaliza SOMENTE os scores que pertencem ao pool.
     * 5. Executa a seleção ponderada sem reposição.
     * 6. Aplica a diversificação considerando os jogos anteriores.
     *
     * IMPORTANTE:
     * O CandidatePool é a camada responsável por limitar o universo
     * de candidatos. Portanto, a seleção nunca deve receber os scores
     * completos quando o pool reduziu esse universo.
     */
    
    /** Executa a rota especializada da Dupla Sena antes de qualquer scorer numérico achatado. */
    protected gerarJogosDuplaSenaEspecializado(quantidade: number, seed: number, strategy: DuplaSenaEngineStrategy): EngineResult | null {
        if (this.config.lotteryType !== 'duplasena') return null;
        const contests = this.extrasHistoricos.duplaSenaContests;
        if (!Array.isArray(contests) || contests.length === 0) {
            throw new Error(`[${this.constructor.name}] Dupla Sena exige duplaSenaContests com os dois resultados agrupados.`);
        }
        const games = generateDuplaSenaGames(contests, strategy, quantidade, seed, { period: this.config.period, useApprovedIndependentWeights: true }).map(game => ({ numeros: [...game.numeros], explicacao: [...game.explicacao] }));
        return {
            games, confidence: null, predictionEvidence: createNotEvaluatedPredictionEvidence(), engineName: this.getNome(),
            explanation: [
                'Dupla Sena executada pelo contrato especializado de dois sorteios por concurso.',
                `Concursos completos analisados: ${contests.length}.`,
                `Estratégia específica aplicada: ${strategy}.`,
                'Primeiro e segundo sorteios permanecem em séries analíticas separadas.',
                'A mesma aposta de seis dezenas concorre nos dois sorteios.',
                'Geração funcional não equivale a aprovação preditiva ou autorização de produção.'
            ]
        };
    }

    /** Política central: treinamento diagnóstico não implica autorização de geração. */
    protected assertGenerationEnabled(): void {
        assertLotteryGenerationEnabled(this.config.lotteryType);
    }

    /** Executa a rota especializada da Loteca, independente do domínio numérico genérico. */
    protected gerarJogosLotecaEspecializado(
        quantidade: number,
        seed: number,
        strategy: LotecaEngineStrategy
    ): EngineResult | null {
        if (!(this.config.isLoteca || this.config.lotteryType === 'loteca')) return null;
        throw new LotteryGenerationDisabledError();
    }

    /** Aplica o perfil numérico Timemania antes de qualquer caminho de seleção, inclusive rotas especializadas. */
    protected aplicarPesosNumericosTimemania(scores: ScoreItem[]): ScoreItem[] {
        const lottery=this.config.lotteryType;
        let native=scores;
        if(lottery==='timemania'){
            const profile=this.config.timemaniaNumberWeights;
            if(!profile)throw new Error('[BaseEngine] Perfil numérico Timemania ausente; fallback proibido.');
            native=this.timemaniaNumberScoring.apply(scores,this.dados,profile);
        }
        const dimension=['timemania','milionaria','diadesorte'].includes(lottery)?'numbers':'main';
        return applyEmpiricalNumbers(lottery,dimension,native,this.config.engineStrategy,String(this.config.period));
    }

    protected selecionarNumeros(
        scores: ScoreItem[],
        quantidade: number,
        seed: number,
        jogosGerados: number[][] = []
    ): number[] {

        // ============================================
        // PASSO 1: VALIDAR SCORES
        // ============================================

        this.validarScores(scores);

        const effectiveScores = this.aplicarPesosNumericosTimemania(scores);

        if (!Number.isInteger(quantidade) || quantidade <= 0) {
            throw new Error(
                `Quantidade de números inválida: ${quantidade}`
            );
        }

        // ============================================
        // PASSO 2: CANDIDATOS PRIORITÁRIOS
        // ============================================

        const pool = this.candidatePool.criarPool(
            effectiveScores,
            this.config.lotteryType
        );

        if (!pool || pool.length === 0) {
            throw new Error(
                `CandidatePool retornou um pool vazio para a loteria "${this.config.lotteryType}"`
            );
        }

        // ============================================
        // PASSO 3: CONVERTER POOL PARA ScoreItem[]
        // ============================================

        const poolScores: ScoreItem[] = pool.map((item, index) => {

            if (!item || typeof item !== 'object') {
                throw new Error(
                    `Item inválido retornado pelo CandidatePool na posição ${index}`
                );
            }

            const registro =
                item as unknown as Record<string, unknown>;

            const numero = registro.numero;

            if (
                typeof numero !== 'number' ||
                !Number.isFinite(numero)
            ) {
                throw new Error(
                    `Número inválido retornado pelo CandidatePool na posição ${index}`
                );
            }

            const score = registro.score;

            if (
                typeof score !== 'number' ||
                !Number.isFinite(score)
            ) {
                throw new Error(
                    `Score inválido retornado pelo CandidatePool para o número ${numero}`
                );
            }
            
            return {
                numero,
                score
            };
        });

        // ============================================
        // PASSO 4: NORMALIZAR POOL
        // ============================================

        const poolPesos: WeightedItem[] =
            this.scoreNormalizer.normalizar(poolScores);

        if (
            !poolPesos ||
            poolPesos.length !== poolScores.length
        ) {
            throw new Error(
                `ScoreNormalizer retornou ${poolPesos?.length ?? 0} pesos para ${poolScores.length} candidatos`
            );
        }

        // ============================================
        // PASSO 5: SELEÇÃO
        // ============================================

        let selecionados: number[];

        // --------------------------------------------
        // CASO 1:
        // A quantidade cabe dentro do pool.
        // --------------------------------------------

        if (quantidade <= poolPesos.length) {

            selecionados =
                this.selectionStrategy.selecionar(
                    poolPesos,
                    quantidade,
                    {
                        seed,
                        poolSize: poolPesos.length
                    }
                );

        } else {

            // ----------------------------------------
            // CASO 2:
            // A modalidade exige mais números
            // do que o pool prioritário.
            //
            // Exemplo:
            // Lotomania = 50
            // Pool       = 40
            //
            // Os 40 candidatos prioritários continuam
            // sendo selecionados pela IA.
            // Os demais candidatos são selecionados
            // pelos seus scores reais.
            // ----------------------------------------

            const numerosPool = new Set(
                poolPesos.map(item => item.numero)
            );

            const scoresRestantes = effectiveScores.filter(
                item => !numerosPool.has(item.numero)
            );

            const totalDisponivel =
                poolPesos.length +
                scoresRestantes.length;

            if (totalDisponivel < quantidade) {
                throw new Error(
                    `Não há candidatos únicos suficientes para gerar ` +
                    `${quantidade} números na loteria "${this.config.lotteryType}". ` +
                    `Disponíveis: ${totalDisponivel}.`
                );
            }

            // ----------------------------------------
            // Seleciona os candidatos prioritários.
            // ----------------------------------------

            const partePool =
                this.selectionStrategy.selecionar(
                    poolPesos,
                    poolPesos.length,
                    {
                        seed,
                        poolSize: poolPesos.length
                    }
                );

            if (partePool.length !== poolPesos.length) {
                throw new Error(
                    `WeightedSelectionStrategy retornou ` +
                    `${partePool.length} números para um pool de ` +
                    `${poolPesos.length}`
                );
            }

            // ----------------------------------------
            // Quantos números ainda faltam?
            // ----------------------------------------

            const quantidadeRestante =
                quantidade - partePool.length;

            // ----------------------------------------
            // Normaliza os scores REAIS dos candidatos
            // que ficaram fora do pool.
            // ----------------------------------------

            const pesosRestantes =
                this.scoreNormalizer.normalizar(
                    scoresRestantes
                );

            if (
                !pesosRestantes ||
                pesosRestantes.length !==
                    scoresRestantes.length
            ) {
                throw new Error(
                    `ScoreNormalizer retornou quantidade inválida ` +
                    `para os candidatos restantes`
                );
            }

            // ----------------------------------------
            // Seleciona os candidatos restantes usando
            // os scores reais.
            // ----------------------------------------

            const parteRestante =
                this.selectionStrategy.selecionar(
                    pesosRestantes,
                    quantidadeRestante,
                    {
                        seed: this.derivarSeed(seed, 2000),
                        poolSize: pesosRestantes.length
                    }
                );

            if (
                parteRestante.length !==
                quantidadeRestante
            ) {
                throw new Error(
                    `WeightedSelectionStrategy retornou ` +
                    `${parteRestante.length} números, mas eram necessários ` +
                    `${quantidadeRestante}`
                );
            }

            // ----------------------------------------
            // Garantia estrutural: nenhum duplicado.
            // ----------------------------------------

            const unicos = new Set([
                ...partePool,
                ...parteRestante
            ]);

            if (unicos.size !== quantidade) {
                throw new Error(
                    `Seleção produziu ${unicos.size} números únicos, ` +
                    `mas eram esperados ${quantidade}`
                );
            }

            selecionados = [
                ...partePool,
                ...parteRestante
            ];
        }

        // ============================================
        // PASSO 6: DIVERSIFICAÇÃO
        // ============================================

        const diversificados =
            this.diversificationService.diversificar(
                jogosGerados,
                selecionados,
                this.derivarSeed(seed, 1000),
                effectiveScores
            );

        if (diversificados.length !== quantidade) {
            throw new Error(
                `DiversificationService retornou ` +
                `${diversificados.length} números, mas eram esperados ` +
                `${quantidade}`
            );
        }

        return diversificados;
    }

    protected criarScores(scoreMap: Map<number, number>): ScoreItem[] {
        const scores: ScoreItem[] = [];

        for (const [numero, score] of scoreMap) {
            scores.push({ numero, score });
        }

        return scores;
    }

    protected criarScoresFromArrays(
        numeros: number[],
        scores: number[]
    ): ScoreItem[] {
        if (numeros.length !== scores.length) {
            throw new Error(
                'Arrays de números e scores devem ter o mesmo tamanho'
            );
        }

        return numeros.map((numero, index) => ({
            numero,
            score: scores[index]
        }));
    }

    protected validarScores(scores: ScoreItem[]): void {
        if (!scores || scores.length === 0) {
            throw new Error('Lista de scores vazia');
        }

        for (const item of scores) {
            if (!Number.isFinite(item.numero)) {
                throw new Error(
                    `Número inválido nos scores: ${item.numero}`
                );
            }

            if (!Number.isFinite(item.score)) {
                throw new Error(
                    `Score inválido para número ${item.numero}: ${item.score}`
                );
            }

            if (item.score < 0) {
                throw new Error(
                    `Score negativo para número ${item.numero}: ${item.score}`
                );
            }
        }
    }

    protected gerarSeeds(
        quantidade: number,
        seedBase: number
    ): number[] {
        const seeds: number[] = [];
        const random = this.criarPRNG(seedBase);

        for (let i = 0; i < quantidade; i++) {
            seeds.push(
                Math.floor(random() * 1000000) + i * 1000
            );
        }

        return seeds;
    }

    protected derivarSeed(
        seedBase: number,
        offset: number
    ): number {
        const random = this.criarPRNG(seedBase + offset);
        return Math.floor(random() * 1000000);
    }

    private criarPRNG(seed: number): () => number {
        let state = seed >>> 0;

        return function(): number {
            state = (state + 0x6D2B79F5) >>> 0;

            let z = state;

            z = Math.imul(
                z ^ (z >>> 15),
                z | 1
            );

            z ^= z + Math.imul(
                z ^ (z >>> 7),
                z | 61
            );

            return (
                (z ^ (z >>> 14)) >>> 0
            ) / 4294967296;
        };
    }

    // ============================================
    // SEÇÃO 5: MÉTODOS EXISTENTES
    // ============================================

    protected gerarAleatorio(
        quantidade: number,
        seed: number
    ): number[] {
        const min = this.config.incluirZero ? 0 : 1;
        const max = this.config.maxNumero;

        return this.random.nextUniqueSorted(
            quantidade,
            min,
            max,
            seed
        );
    }

    protected adicionarExtras(seed: number): {
        timeCoracao?: string;
        trevos?: number[];
        mesSorte?: number;
        colunas?: number[][];
        lotecaResultados?: string[];
    } {
        const result: any = {};

        if (this.config.temTime) {
            result.timeCoracao =
                this.extras.gerarTime(
                    seed,
                    this.extrasHistoricos.dadosTimes,
                    (this.config.engineStrategy || 'balanced') as any,
                    this.config.period ?? 'all'
                );
        }

        if (this.config.temTrevos) {
            result.trevos =
                this.extras.gerarTrevos(
                    seed,
                    this.extrasHistoricos.dadosTrevos,
                    this.config.engineStrategy,
                    this.config.period
                );
        }

        if (this.config.temMes) {
            result.mesSorte =
                this.extras.gerarMes(
                    seed,
                    this.extrasHistoricos.dadosMeses,
                    (this.config.engineStrategy || 'balanced') as any,
                    this.config.period ?? 'all'
                );
        }

        if (this.config.isLoteca) {
            result.lotecaResultados =
                this.extras.gerarLoteca(seed);
        }

        return result;
    }

    protected criarJogo(
        numeros: number[],
        seed: number,
        explicacao?: string[]
    ): JogoGerado {
        assertLotteryGenerationEnabled(this.config.lotteryType);
        const jogo: JogoGerado = { numeros };

        if (explicacao) {
            jogo.explicacao = explicacao;
        }

        const extras = this.adicionarExtras(seed);
        Object.assign(jogo, extras);

        // No Super Sete, os sete dígitos já foram selecionados por posição
        // pela estratégia do motor. Nunca substituí-los por colunas aleatórias.
        if (this.config.isSuperSete || this.config.lotteryType === 'supersete') {
            if (numeros.length !== 7 || numeros.some(value => !Number.isInteger(value) || value < 0 || value > 9)) {
                throw new Error(`[${this.constructor.name}] Super Sete inválido: esperado sete dígitos posicionais entre 0 e 9.`);
            }
            jogo.colunas = numeros.map(numero => [numero]);
        }

        if (this.config.isLoteca || this.config.lotteryType === 'loteca') {
            if (numeros.length !== 14 || numeros.some(value => !Number.isInteger(value) || value < 0 || value > 2)) {
                throw new Error(`[${this.constructor.name}] Prognóstico Loteca inválido: esperado 14 resultados em {0,1,2}.`);
            }
            jogo.lotecaResultados = numeros.map(value => value === 0 ? 'X' : String(value));
        }

        return jogo;
    }
}

// ============================================
// SEÇÃO 6: EXPORTS
// ============================================

export default BaseEngine;
