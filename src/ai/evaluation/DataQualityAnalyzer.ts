// ============================================
// CAMINHO: src/ai/evaluation/DataQualityAnalyzer.ts
// DATA: 11/11/2026
// MOTIVO: Separar qualidade estrutural dos CSVs de qualquer métrica de desempenho preditivo.
// ============================================
// IMPLEMENTA:
// - Quantidade de concursos analisados.
// - Consistência do tamanho dos registros.
// - Proporção de concursos sem números duplicados.
// - Quantidade de valores distintos observados.
// - Contagem de valores fora da faixa informada para a modalidade.
// - Não produz percentual de confiança nem afirma capacidade de previsão.
// ============================================

export interface DataQualityOptions {
    expectedNumbersPerDraw?: number;
    minNumber?: number;
    maxNumber?: number;
    /** Quando repetição é parte válida do resultado (ex.: Loteca e Super Sete). */
    allowDuplicates?: boolean;
}

export interface DataQualityReport {
    totalDraws: number;
    expectedNumbersPerDraw: number | null;
    drawSizeConsistencyRatio: number;
    drawsWithoutDuplicatesRatio: number | null;
    distinctValuesObserved: number;
    outOfRangeValues: number;
}

export class DataQualityAnalyzer {
    analyze(
        draws: number[][],
        options: DataQualityOptions = {},
    ): DataQualityReport {
        if (!Array.isArray(draws) || draws.length === 0) {
            throw new Error('DataQualityAnalyzer: histórico vazio ou inválido.');
        }

        const expectedSize = options.expectedNumbersPerDraw;
        if (expectedSize !== undefined && (!Number.isInteger(expectedSize) || expectedSize <= 0)) {
            throw new Error('DataQualityAnalyzer: expectedNumbersPerDraw deve ser inteiro positivo.');
        }

        const min = options.minNumber ?? 0;
        const max = options.maxNumber;
        if (!Number.isInteger(min) || (max !== undefined && (!Number.isInteger(max) || max < min))) {
            throw new Error('DataQualityAnalyzer: faixa numérica inválida.');
        }

        const distinct = new Set<number>();
        let consistentSize = 0;
        let noDuplicates = 0;
        let outOfRangeValues = 0;

        for (let index = 0; index < draws.length; index++) {
            const draw = draws[index];
            if (!Array.isArray(draw) || draw.length === 0) {
                throw new Error(`DataQualityAnalyzer: concurso ${index + 1} vazio ou inválido.`);
            }

            for (const value of draw) {
                if (!Number.isInteger(value)) {
                    throw new Error(`DataQualityAnalyzer: valor não inteiro no concurso ${index + 1}.`);
                }
                distinct.add(value);
                if (value < min || (max !== undefined && value > max)) {
                    outOfRangeValues++;
                }
            }

            const expectedLength = expectedSize ?? draws[0].length;
            if (draw.length === expectedLength) consistentSize++;
            if (options.allowDuplicates || new Set(draw).size === draw.length) noDuplicates++;
        }

        return {
            totalDraws: draws.length,
            expectedNumbersPerDraw: expectedSize ?? null,
            drawSizeConsistencyRatio: consistentSize / draws.length,
            drawsWithoutDuplicatesRatio: options.allowDuplicates ? null : noDuplicates / draws.length,
            distinctValuesObserved: distinct.size,
            outOfRangeValues,
        };
    }
}
