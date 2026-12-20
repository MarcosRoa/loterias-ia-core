// ============================================
// CAMINHO: src/ai/strategies/WeightedSelectionStrategy.ts
// DATA: 11/11/2026
// MOTIVO: Selecionar candidatos com pesos proporcionais, sem reposição e com seed reproduzível.
// PACOTE: 018 — SmartRandom e seleção ponderada segura.
// ============================================
// ============================================
// CAMINHO: src/ai/strategies/WeightedSelectionStrategy.ts
// DATA: 11/11/2026
// MOTIVO: Garantir seleção ponderada sem reposição, determinística e sem esgotamento incorreto do pool.
// PACOTE: 018 — SmartRandom e seleção ponderada segura.
// ============================================

import {
    SelectionStrategy,
    WeightedItem,
    SelectionConfig
} from './SelectionStrategy';

/**
 * Seleção ponderada sem reposição.
 *
 * A cada rodada, o total dos pesos restantes é recalculado. Isso equivale
 * à renormalização proporcional, sem mutar os dados originais e sem manter
 * probabilidades obsoletas depois que um candidato é removido.
 */
export class WeightedSelectionStrategy extends SelectionStrategy {
    readonly nome = 'WeightedSelection';

    selecionar(
        items: WeightedItem[],
        quantidade: number,
        config: SelectionConfig
    ): number[] {
        this.validarConfig(config);
        this.validarEntrada(items, quantidade, config);

        const pool = items.map(item => ({
            numero: item.numero,
            peso: item.peso
        }));
        const random = this.criarPRNG(config.seed);
        const selecionados = new Set<number>();

        for (let rodada = 0; rodada < quantidade; rodada++) {
            const pesoTotal = pool.reduce((soma, item) => soma + item.peso, 0);

            if (!Number.isFinite(pesoTotal) || pesoTotal <= 0) {
                throw new Error(
                    `[WeightedSelectionStrategy] Peso positivo insuficiente na rodada ${rodada + 1}. ` +
                    `Selecionados: ${selecionados.size}; solicitados: ${quantidade}.`
                );
            }

            // Um único PRNG é mantido durante toda a seleção.
            const alvo = random() * pesoTotal;
            let acumulado = 0;
            let indiceSelecionado = -1;
            let ultimoPositivo = -1;

            for (let index = 0; index < pool.length; index++) {
                const item = pool[index];
                if (item.peso <= 0) continue;

                ultimoPositivo = index;
                acumulado += item.peso;

                if (alvo < acumulado) {
                    indiceSelecionado = index;
                    break;
                }
            }

            // Proteção contra arredondamento de ponto flutuante.
            if (indiceSelecionado < 0) {
                indiceSelecionado = ultimoPositivo;
            }

            if (indiceSelecionado < 0) {
                throw new Error(
                    '[WeightedSelectionStrategy] Não existe candidato com peso positivo.'
                );
            }

            const [item] = pool.splice(indiceSelecionado, 1);
            selecionados.add(item.numero);
        }

        if (selecionados.size !== quantidade) {
            throw new Error(
                `[WeightedSelectionStrategy] Resultado incompleto: ${selecionados.size}/${quantidade}.`
            );
        }

        return this.paraArrayOrdenado(selecionados);
    }

    private validarEntrada(
        items: WeightedItem[],
        quantidade: number,
        config: SelectionConfig
    ): void {
        if (!Array.isArray(items) || items.length === 0) {
            throw new Error('[WeightedSelectionStrategy] Lista de candidatos vazia ou inválida.');
        }
        if (!Number.isInteger(quantidade) || quantidade <= 0) {
            throw new Error(
                `[WeightedSelectionStrategy] Quantidade inválida: ${quantidade}.`
            );
        }
        if (!this.isApplicable(items, quantidade)) {
            throw new Error(
                `Não é possível selecionar ${quantidade} números de ${items.length} itens`
            );
        }
        if (!Number.isInteger(config.poolSize) || config.poolSize < items.length) {
            throw new Error(
                `[WeightedSelectionStrategy] poolSize inválido: ${config.poolSize}; ` +
                `itens recebidos: ${items.length}.`
            );
        }
        if (!Number.isFinite(config.seed)) {
            throw new Error(
                `[WeightedSelectionStrategy] Seed deve ser um número finito: ${config.seed}.`
            );
        }

        const numeros = new Set<number>();
        let soma = 0;

        for (let index = 0; index < items.length; index++) {
            const item = items[index];
            if (!item || typeof item !== 'object') {
                throw new Error(`[WeightedSelectionStrategy] Item inválido na posição ${index}.`);
            }
            if (!Number.isInteger(item.numero)) {
                throw new Error(
                    `[WeightedSelectionStrategy] Número inválido na posição ${index}: ${item.numero}.`
                );
            }
            if (numeros.has(item.numero)) {
                throw new Error(
                    `[WeightedSelectionStrategy] Número duplicado no pool: ${item.numero}.`
                );
            }
            if (!Number.isFinite(item.peso) || item.peso < 0 || item.peso > 1) {
                throw new Error(
                    `[WeightedSelectionStrategy] Peso inválido para ${item.numero}: ${item.peso}.`
                );
            }

            numeros.add(item.numero);
            soma += item.peso;
        }

        if (!Number.isFinite(soma) || soma <= 0) {
            throw new Error(
                '[WeightedSelectionStrategy] A soma dos pesos deve ser positiva e finita.'
            );
        }

        const candidatosComPeso = items.filter(item => item.peso > 0).length;
        if (candidatosComPeso < quantidade) {
            throw new Error(
                `[WeightedSelectionStrategy] Existem apenas ${candidatosComPeso} candidatos com peso positivo; ` +
                `${quantidade} são necessários.`
            );
        }
    }

    /** Mulberry32: fluxo pseudoaleatório determinístico para uma seed. */
    private criarPRNG(seed: number): () => number {
        let state = Math.trunc(seed) >>> 0;

        return function (): number {
            state = (state + 0x6D2B79F5) >>> 0;
            let z = state;
            z = Math.imul(z ^ (z >>> 15), z | 1);
            z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
            return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
        };
    }
}

export default WeightedSelectionStrategy;
