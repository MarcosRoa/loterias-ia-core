// ============================================
// CAMINHO: src/ai/services/CandidatePool.ts
// DATA: 11/11/2026
// MOTIVO: Validar o universo de candidatos e garantir seleção Top N determinística.
// PACOTE: 018 — SmartRandom e seleção ponderada segura.
// ============================================
// ============================================
// CAMINHO: src/ai/services/CandidatePool.ts
// DATA CRIAÇÃO: 2026-01-20  
// STATUS: ⏳ PENDENTE APROVAÇÃO
// VERSÃO: 2.0.0 (VERSÃO REVISADA)
// ============================================
// 
// SEÇÃO 1: IMPORTS
// SEÇÃO 2: INTERFACES E TIPOS
// SEÇÃO 3: CONFIGURAÇÃO DE POOL POR LOTERIA
// SEÇÃO 4: CANDIDATE POOL SERVICE
// SEÇÃO 5: EXPORTS
// ============================================

// ============================================
// SEÇÃO 1: IMPORTS
// ============================================

// Nenhum import necessário - trabalha apenas com tipos locais
// Não conhece WeightedItem - responsabilidade do ScoreNormalizer

// ============================================
// SEÇÃO 2: INTERFACES E TIPOS
// ============================================

/**
 * Interface para itens com score (mesmo tipo de entrada e saída)
 */
export interface ScoreItem {
    numero: number;
    score: number;
}

/**
 * Configuração de pool para uma loteria específica
 */
export interface PoolConfig {
    /** Tamanho do pool (Top N) */
    tamanho: number;
    /** Tamanho mínimo do pool (fallback) */
    tamanhoMinimo?: number;
    /** Fator de ajuste dinâmico (opcional) */
    fatorAjuste?: number;
}

/**
 * Resultado da criação do pool
 */
export interface PoolResult {
    /** Pool de candidatos (mesmo tipo de entrada) */
    pool: ScoreItem[];
    /** Tamanho do pool utilizado */
    tamanhoUtilizado: number;
    /** Total de candidatos originais */
    totalCandidatos: number;
}

// ============================================
// SEÇÃO 3: CONFIGURAÇÃO DE POOL POR LOTERIA
// ============================================

/**
 * Configurações de pool por tipo de loteria
 * 
 * Cada loteria tem um tamanho de pool diferente baseado em:
 * - Quantidade de números disponíveis
 * - Quantidade de números por jogo
 * - Complexidade estatística
 * - Comportamento histórico
 */
const POOL_CONFIGS: Record<string, PoolConfig> = {
    // Mega-Sena: 60 números, 6 por jogo
    megasena: {
        tamanho: 20,
        tamanhoMinimo: 15
    },

    // Quina: 80 números, 5 por jogo
    quina: {
        tamanho: 25,
        tamanhoMinimo: 20
    },

    // Lotofácil: 25 números, 15 por jogo
    lotofacil: {
        tamanho: 25,
        tamanhoMinimo: 25
    },

    // Lotomania: 100 números, 50 por aposta, 20 sorteados
    lotomania: {
        tamanho: 70,
        tamanhoMinimo: 50
    },

    // Dupla Sena: 50 números, 6 por jogo
    duplasena: {
        tamanho: 20,
        tamanhoMinimo: 15
    },

    // Timemania: 80 números, 10 por aposta, 7 sorteados + time
    timemania: {
        tamanho: 30,
        tamanhoMinimo: 25
    },

    // +Milionária: 50 números, 6 por jogo + trevos
    milionaria: {
        tamanho: 25,
        tamanhoMinimo: 20
    },

    // Loteca: 14 partidas, 3 resultados cada; diagnóstico posicional dedicado, não usa pool genérico
    loteca: {
        tamanho: 20,
        tamanhoMinimo: 15
    },

    // Dia de Sorte: 31 números, 7 por jogo + mês
    diadesorte: {
        tamanho: 30,
        tamanhoMinimo: 25
    },

    // Super Sete: 7 colunas, 0-9 cada
    supersete: {
        tamanho: 10,
        tamanhoMinimo: 10
    }
};

// ============================================
// SEÇÃO 4: CANDIDATE POOL SERVICE
// ============================================

/**
 * Serviço de criação de pool de candidatos
 * 
 * Responsabilidade ÚNICA:
 * - Receber ScoreItem[] (scores já normalizados pela engine)
 * - Selecionar Top N baseado no score
 * - Retornar ScoreItem[] (mesmo tipo, apenas reduzido)
 * 
 * A classe NÃO conhece:
 * - WeightedItem (responsabilidade do ScoreNormalizer)
 * - Estratégias de seleção
 * - Como os scores foram calculados
 * - Detalhes internos das engines
 * 
 * Fluxo:
 * 1. Recebe ScoreItem[] e tipo da loteria
 * 2. Obtém tamanho do pool para a loteria
 * 3. Ordena por score decrescente
 * 4. Seleciona Top N
 * 5. Retorna ScoreItem[] (mesmo tipo)
 * 
 * @example
 * ```typescript
 * const poolService = new CandidatePool();
 * 
 * // Scores já calculados pela engine
 * const scores: ScoreItem[] = [
 *   { numero: 23, score: 0.95 },
 *   { numero: 45, score: 0.87 },
 *   // ...
 * ];
 * 
 * // Cria pool para Mega-Sena (Top 20)
 * const pool = poolService.criarPool(scores, 'megasena');
 * // Retorna ScoreItem[] com os 20 melhores
 * // Mesmo tipo de entrada, apenas reduzido
 * ```
 */
export class CandidatePool {
    /**
     * Configurações de pool (pode ser sobrescrita)
     */
    private configs: Record<string, PoolConfig>;

    /**
     * Tamanho padrão quando a loteria não está configurada
     */
    private readonly TAMANHO_PADRAO = 30;

    /**
     * Tamanho mínimo absoluto
     */
    private readonly TAMANHO_MINIMO_ABSOLUTO = 10;

    constructor(configs?: Record<string, PoolConfig>) {
        this.configs = configs || POOL_CONFIGS;
    }

    /**
     * Cria o pool de candidatos para uma loteria específica
     * 
     * @param scores - Scores dos números (já calculados pela engine)
     * @param lotteryType - Tipo da loteria
     * @param tamanhoPersonalizado - Tamanho personalizado (opcional)
     * @returns Pool de candidatos (mesmo tipo: ScoreItem[])
     */
    criarPool(
        scores: ScoreItem[],
        lotteryType: string,
        tamanhoPersonalizado?: number
    ): ScoreItem[] {
        // ============================================
        // SEÇÃO: VALIDAÇÕES
        // ============================================
        this.validarScores(scores);

        // ============================================
        // SEÇÃO: DETERMINAR TAMANHO DO POOL
        // ============================================
        const tamanhoPool = this.determinarTamanhoPool(
            lotteryType,
            scores.length,
            tamanhoPersonalizado
        );

        // ============================================
        // SEÇÃO: ORDENAR E SELECIONAR TOP N
        // ============================================
        return this.selecionarTopN(scores, tamanhoPool);
    }

    /**
     * Cria pool com metadados (para debug)
     */
    criarPoolComMetadata(
        scores: ScoreItem[],
        lotteryType: string,
        tamanhoPersonalizado?: number
    ): PoolResult {
        const pool = this.criarPool(scores, lotteryType, tamanhoPersonalizado);
        
        return {
            pool,
            tamanhoUtilizado: pool.length,
            totalCandidatos: scores.length
        };
    }

    /**
     * Determina o tamanho do pool baseado na loteria
     * 
     * @param lotteryType - Tipo da loteria
     * @param totalCandidatos - Total de candidatos disponíveis
     * @param tamanhoPersonalizado - Tamanho personalizado (opcional)
     * @returns Tamanho do pool
     */
    private determinarTamanhoPool(
        lotteryType: string,
        totalCandidatos: number,
        tamanhoPersonalizado?: number
    ): number {
        // Se tamanho personalizado foi fornecido, usa ele
        if (tamanhoPersonalizado !== undefined) {
            if (!Number.isInteger(tamanhoPersonalizado) || tamanhoPersonalizado <= 0) {
                throw new Error(
                    `[CandidatePool] Tamanho personalizado inválido: ${tamanhoPersonalizado}.`
                );
            }
            return Math.min(tamanhoPersonalizado, totalCandidatos);
        }

        // Busca configuração da loteria
        const config = this.configs[lotteryType];
        
        if (!config) {
            return Math.min(this.TAMANHO_PADRAO, totalCandidatos);
        }

        // Valida a configuração antes de utilizá-la.
        if (!Number.isInteger(config.tamanho) || config.tamanho <= 0) {
            throw new Error(
                `[CandidatePool] Tamanho configurado inválido para "${lotteryType}": ${config.tamanho}.`
            );
        }

        const fatorAjuste = config.fatorAjuste ?? 1;
        if (!Number.isFinite(fatorAjuste) || fatorAjuste <= 0) {
            throw new Error(
                `[CandidatePool] Fator de ajuste inválido para "${lotteryType}": ${fatorAjuste}.`
            );
        }

        const tamanhoMinimo = config.tamanhoMinimo ?? this.TAMANHO_MINIMO_ABSOLUTO;
        if (!Number.isInteger(tamanhoMinimo) || tamanhoMinimo <= 0) {
            throw new Error(
                `[CandidatePool] Tamanho mínimo inválido para "${lotteryType}": ${tamanhoMinimo}.`
            );
        }

        let tamanho = Math.round(config.tamanho * fatorAjuste);
        tamanho = Math.max(tamanho, tamanhoMinimo);

        // O pool nunca pode exceder o universo de candidatos disponível.
        return Math.min(tamanho, totalCandidatos);
    }

    /**
     * Seleciona os Top N scores
     * 
     * @param scores - Lista de scores
     * @param quantidade - Quantidade a selecionar
     * @returns Top N scores (mesmo tipo: ScoreItem[])
     */
    private selecionarTopN(scores: ScoreItem[], quantidade: number): ScoreItem[] {
        // Desempate explícito por número para manter o resultado reproduzível.
        const ordenados = [...scores].sort(
            (a, b) => b.score - a.score || a.numero - b.numero
        );

        return ordenados.slice(0, quantidade);
    }

    /** Valida o universo antes de reduzir o conjunto de candidatos. */
    private validarScores(scores: ScoreItem[]): void {
        if (!Array.isArray(scores) || scores.length === 0) {
            throw new Error('[CandidatePool] Lista de scores vazia ou inválida.');
        }

        const numeros = new Set<number>();

        for (let index = 0; index < scores.length; index++) {
            const item = scores[index];
            if (!item || typeof item !== 'object') {
                throw new Error(`[CandidatePool] Candidato inválido na posição ${index}.`);
            }
            if (!Number.isInteger(item.numero)) {
                throw new Error(
                    `[CandidatePool] Número candidato inválido na posição ${index}: ${item.numero}.`
                );
            }
            if (!Number.isFinite(item.score) || item.score < 0) {
                throw new Error(
                    `[CandidatePool] Score inválido para o número ${item.numero}: ${item.score}.`
                );
            }
            if (numeros.has(item.numero)) {
                throw new Error(
                    `[CandidatePool] Número candidato duplicado: ${item.numero}.`
                );
            }
            numeros.add(item.numero);
        }
    }

    /**
     * Atualiza a configuração de uma loteria
     * 
     * @param lotteryType - Tipo da loteria
     * @param config - Nova configuração
     */
    atualizarConfig(lotteryType: string, config: Partial<PoolConfig>): void {
        if (this.configs[lotteryType]) {
            this.configs[lotteryType] = {
                ...this.configs[lotteryType],
                ...config
            };
        } else {
            this.configs[lotteryType] = {
                tamanho: this.TAMANHO_PADRAO,
                tamanhoMinimo: this.TAMANHO_MINIMO_ABSOLUTO,
                ...config
            };
        }
    }

    /**
     * Obtém a configuração atual de uma loteria
     */
    getConfig(lotteryType: string): PoolConfig | undefined {
        return this.configs[lotteryType];
    }

    /**
     * Lista todas as loterias configuradas
     */
    listarLoterias(): string[] {
        return Object.keys(this.configs);
    }

    /**
     * Verifica se uma loteria tem configuração
     */
    hasConfig(lotteryType: string): boolean {
        return !!this.configs[lotteryType];
    }

    /**
     * Obtém o tamanho padrão atual
     */
    getTamanhoPadrao(): number {
        return this.TAMANHO_PADRAO;
    }
}

// ============================================
// SEÇÃO 5: EXPORTS
// ============================================



// Exportação padrão para facilitar importação
export default CandidatePool;
