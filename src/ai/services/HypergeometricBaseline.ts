// ============================================
// CAMINHO: src/ai/services/HypergeometricBaseline.ts
// DATA: 08/11/2026
// MOTIVO: Comparar previsões de seleção de dezenas com a distribuição matemática do acaso.
// ============================================
// IMPLEMENTA:
// - Esperança e variância hipergeométricas por concurso.
// - Teste unilateral de superioridade usando os acertos observados.
// - Cauda exata por convolução para amostras menores.
// - Aproximação normal com correção de continuidade para amostras maiores.
// - Validação do domínio e da quantidade de acertos.
// ============================================

export interface HypergeometricBaselineConfig {
    /** Total de resultados possíveis na modalidade. */
    populationSize: number;
    /** Quantidade de resultados sorteados em cada concurso. */
    drawnNumbers: number;
    /** Quantidade de resultados selecionados pela aposta avaliada. */
    selectedNumbers: number;
    /** Limite de observações para cálculo exato da cauda. */
    exactCalculationMaxDraws?: number;
}

export interface HypergeometricBaselineResult {
    method: 'hypergeometric-exact' | 'hypergeometric-normal-approximation';
    tail: 'greater';
    evaluatedDraws: number;
    observedTotalHits: number;
    observedMeanHits: number;
    expectedMeanHits: number;
    variancePerDraw: number;
    standardErrorOfMean: number;
    liftPerDraw: number;
    liftPercent: number;
    zScore: number;
    pValue: number;
    /** Contagem de acertos por concurso; permite auditar e recalcular o p-value depois. */
    scoreHistogram: Record<string, number>;
    config: HypergeometricBaselineConfig;
}

function combination(n: number, k: number): number {
    if (k < 0 || k > n) return 0;
    const chosen = Math.min(k, n - k);
    let value = 1;
    for (let index = 1; index <= chosen; index += 1) {
        value = value * (n - chosen + index) / index;
    }
    return value;
}

function validateConfig(config: HypergeometricBaselineConfig): void {
    if (!config || typeof config !== 'object') {
        throw new Error('[HypergeometricBaseline] Configuração ausente.');
    }
    const { populationSize, drawnNumbers, selectedNumbers } = config;
    if (!Number.isInteger(populationSize) || populationSize < 2) {
        throw new Error('[HypergeometricBaseline] populationSize deve ser inteiro >= 2.');
    }
    if (!Number.isInteger(drawnNumbers) || drawnNumbers < 1 || drawnNumbers > populationSize) {
        throw new Error('[HypergeometricBaseline] drawnNumbers fora do domínio da modalidade.');
    }
    if (!Number.isInteger(selectedNumbers) || selectedNumbers < 1 || selectedNumbers > populationSize) {
        throw new Error('[HypergeometricBaseline] selectedNumbers fora do domínio da aposta.');
    }
    if (config.exactCalculationMaxDraws !== undefined &&
        (!Number.isInteger(config.exactCalculationMaxDraws) || config.exactCalculationMaxDraws < 1)) {
        throw new Error('[HypergeometricBaseline] exactCalculationMaxDraws deve ser inteiro positivo.');
    }
}

function singleDrawDistribution(config: HypergeometricBaselineConfig): number[] {
    const { populationSize: population, drawnNumbers: successes, selectedNumbers: sample } = config;
    const minimum = Math.max(0, sample - (population - successes));
    const maximum = Math.min(sample, successes);
    const denominator = combination(population, sample);
    const distribution = new Array<number>(maximum + 1).fill(0);

    for (let hits = minimum; hits <= maximum; hits += 1) {
        distribution[hits] =
            combination(successes, hits) *
            combination(population - successes, sample - hits) /
            denominator;
    }

    const total = distribution.reduce((sum, probability) => sum + probability, 0);
    if (!Number.isFinite(total) || total <= 0) {
        throw new Error('[HypergeometricBaseline] Não foi possível construir a distribuição nula.');
    }
    return distribution.map(probability => probability / total);
}

function exactUpperTail(
    distribution: readonly number[],
    repetitions: number,
    observedTotal: number
): number {
    let accumulated = [1];
    for (let repetition = 0; repetition < repetitions; repetition += 1) {
        const next = new Array<number>(accumulated.length + distribution.length - 1).fill(0);
        for (let left = 0; left < accumulated.length; left += 1) {
            if (accumulated[left] === 0) continue;
            for (let right = 0; right < distribution.length; right += 1) {
                if (distribution[right] === 0) continue;
                next[left + right] += accumulated[left] * distribution[right];
            }
        }
        accumulated = next;
    }

    let tail = 0;
    for (let hits = Math.max(0, observedTotal); hits < accumulated.length; hits += 1) {
        tail += accumulated[hits];
    }
    return Math.min(1, Math.max(0, tail));
}

/** Aproximação de erfc suficientemente precisa para avaliação unilateral no gate. */
function complementaryErrorFunction(value: number): number {
    const z = Math.abs(value);
    const t = 1 / (1 + 0.5 * z);
    const answer = t * Math.exp(
        -z * z - 1.26551223 + t * (
            1.00002368 + t * (
                0.37409196 + t * (
                    0.09678418 + t * (
                        -0.18628806 + t * (
                            0.27886807 + t * (
                                -1.13520398 + t * (
                                    1.48851587 + t * (
                                        -0.82215223 + t * 0.17087277
                                    )
                                )
                            )
                        )
                    )
                )
            )
        )
    );
    return value >= 0 ? answer : 2 - answer;
}

function normalUpperTail(zScore: number): number {
    return Math.min(1, Math.max(0, 0.5 * complementaryErrorFunction(zScore / Math.SQRT2)));
}

export class HypergeometricBaseline {
    static avaliar(
        scores: readonly number[],
        config: HypergeometricBaselineConfig
    ): HypergeometricBaselineResult {
        validateConfig(config);
        if (!Array.isArray(scores) || scores.length === 0) {
            throw new Error('[HypergeometricBaseline] scores deve conter ao menos um concurso.');
        }

        const minHits = Math.max(0, config.selectedNumbers - (config.populationSize - config.drawnNumbers));
        const maxHits = Math.min(config.drawnNumbers, config.selectedNumbers);
        const histogram: Record<string, number> = Object.fromEntries(
            Array.from({ length: maxHits + 1 }, (_, index) => [String(index), 0])
        );
        for (const score of scores) {
            if (!Number.isInteger(score) || score < minHits || score > maxHits) {
                throw new Error(
                    `[HypergeometricBaseline] Acerto inválido: ${String(score)}; esperado inteiro entre ${minHits} e ${maxHits}.`
                );
            }
            histogram[String(score)] += 1;
        }
        return this.avaliarHistograma(histogram, config);
    }

    /** Recalcula toda a estatística a partir do histograma persistido nos metadados. */
    static avaliarHistograma(
        histogram: Readonly<Record<string, number>>,
        config: HypergeometricBaselineConfig
    ): HypergeometricBaselineResult {
        validateConfig(config);
        if (!histogram || typeof histogram !== 'object' || Array.isArray(histogram)) {
            throw new Error('[HypergeometricBaseline] scoreHistogram deve ser um objeto.');
        }

        const minHits = Math.max(0, config.selectedNumbers - (config.populationSize - config.drawnNumbers));
        const maxHits = Math.min(config.drawnNumbers, config.selectedNumbers);
        const canonicalHistogram: Record<string, number> = {};
        let evaluatedDraws = 0;
        let observedTotalHits = 0;
        for (let score = 0; score <= maxHits; score += 1) {
            const count = histogram[String(score)] ?? 0;
            if (!Number.isInteger(count) || count < 0) {
                throw new Error(`[HypergeometricBaseline] Contagem inválida no histograma para ${score}.`);
            }
            if (score < minHits && count > 0) {
                throw new Error(`[HypergeometricBaseline] O histograma contém um resultado impossível: ${score}; mínimo ${minHits}.`);
            }
            canonicalHistogram[String(score)] = count;
            evaluatedDraws += count;
            observedTotalHits += score * count;
        }
        const unexpectedKeys = Object.keys(histogram).filter(key =>
            !/^(0|[1-9]\d*)$/.test(key) || Number(key) > maxHits
        );
        if (unexpectedKeys.length > 0) {
            throw new Error(`[HypergeometricBaseline] Chaves fora do domínio no histograma: ${unexpectedKeys.join(', ')}.`);
        }
        if (evaluatedDraws < 1) {
            throw new Error('[HypergeometricBaseline] O histograma deve representar ao menos um concurso.');
        }

        const population = config.populationSize;
        const selected = config.selectedNumbers;
        const drawn = config.drawnNumbers;
        const expectedMeanHits = selected * drawn / population;
        const variancePerDraw = selected * (drawn / population) *
            (1 - drawn / population) * ((population - selected) / (population - 1));
        const observedMeanHits = observedTotalHits / evaluatedDraws;
        const liftPerDraw = observedMeanHits - expectedMeanHits;
        const standardErrorOfMean = Math.sqrt(variancePerDraw / evaluatedDraws);
        const zScore = standardErrorOfMean > 0
            ? liftPerDraw / standardErrorOfMean
            : (liftPerDraw > 0 ? Number.POSITIVE_INFINITY : 0);

        const exactLimit = config.exactCalculationMaxDraws ?? 300;
        let pValue: number;
        let method: HypergeometricBaselineResult['method'];
        if (variancePerDraw === 0) {
            // Distribuição degenerada: o total é determinístico, logo P(X >= observado)
            // é 1 quando observado coincide com a esperança e 0 se excede o impossível.
            pValue = observedTotalHits <= expectedMeanHits * evaluatedDraws ? 1 : 0;
            method = 'hypergeometric-exact';
        } else if (evaluatedDraws <= exactLimit) {
            pValue = exactUpperTail(
                singleDrawDistribution(config),
                evaluatedDraws,
                observedTotalHits
            );
            method = 'hypergeometric-exact';
        } else {
            // Correção de continuidade: P(X >= observado) ~ P(N >= observado - 0,5).
            const totalStandardDeviation = Math.sqrt(variancePerDraw * evaluatedDraws);
            const adjustedZ = totalStandardDeviation > 0
                ? (observedTotalHits - 0.5 - expectedMeanHits * evaluatedDraws) / totalStandardDeviation
                : zScore;
            pValue = normalUpperTail(adjustedZ);
            method = 'hypergeometric-normal-approximation';
        }

        return {
            method,
            tail: 'greater',
            evaluatedDraws,
            observedTotalHits,
            observedMeanHits,
            expectedMeanHits,
            variancePerDraw,
            standardErrorOfMean,
            liftPerDraw,
            liftPercent: expectedMeanHits > 0 ? (liftPerDraw / expectedMeanHits) * 100 : 0,
            zScore,
            pValue,
            scoreHistogram: canonicalHistogram,
            config: {
                populationSize: population,
                drawnNumbers: drawn,
                selectedNumbers: selected,
                exactCalculationMaxDraws: exactLimit
            }
        };
    }
}

export default HypergeometricBaseline;
