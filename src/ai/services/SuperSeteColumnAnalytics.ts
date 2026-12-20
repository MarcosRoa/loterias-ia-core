/**
 * CAMINHO: src/ai/services/SuperSeteColumnAnalytics.ts
 * DATA: 19/11/2026
 * MOTIVO: Implementar inteligência histórica completa e independente para as sete colunas do Super Sete.
 * RESPONSABILIDADE: Medir frequência, atraso, janelas, transições, estabilidade e relações posicionais; gerar candidatos por estratégia de motor.
 * INTEGRAÇÕES: SuperSeteLearning; ConservativeEngine; BalancedEngine; AggressiveEngine; demais motores posicionais.
 * RESTRIÇÕES: Não mistura colunas, não descarta zeros, não declara vantagem preditiva e não utiliza dados futuros.
 */

export type SuperSeteEngineStrategy =
    | 'conservative' | 'balanced' | 'aggressive' | 'hybrid'
    | 'predictive' | 'probability' | 'smartrandom' | 'specialist' | 'statistical';

export interface SuperSeteDigitMetric {
    digit: number;
    count: number;
    rate: number;
    delay: number;
    recentRate: number;
    transitionRate: number;
    stability: number;
    score: number;
}

export interface SuperSeteColumnMetric {
    column: number;
    observations: number;
    lastDigit: number;
    digits: SuperSeteDigitMetric[];
    windows: Record<string, Array<{ digit: number; count: number; rate: number }>>;
    transitionCounts: number[][];
    stabilityIndex: number;
}

export interface SuperSetePairMetric {
    leftColumn: number;
    rightColumn: number;
    pairs: Array<{ leftDigit: number; rightDigit: number; count: number; rate: number }>;
}

import { baselineSuperSeteEngineParameters, validateSuperSeteEngineParameters, type SuperSeteEngineParameters } from './SuperSeteEngineParameters';

export interface SuperSeteAnalyticsReport {
    contests: number;
    columns: SuperSeteColumnMetric[];
    adjacentColumnRelations: SuperSetePairMetric[];
}

function validateHistory(history: readonly (readonly number[])[]): void {
    if (!Array.isArray(history) || history.length < 2) {
        throw new Error('[SuperSeteColumnAnalytics] Histórico precisa conter ao menos dois concursos.');
    }
    history.forEach((row, index) => {
        if (!Array.isArray(row) || row.length !== 7 || row.some(value => !Number.isInteger(value) || value < 0 || value > 9)) {
            throw new Error(`[SuperSeteColumnAnalytics] Concurso ${index + 1} deve conter exatamente sete dígitos entre 0 e 9.`);
        }
    });
}

function rateCounts(values: readonly number[]): Array<{ digit: number; count: number; rate: number }> {
    const counts = Array.from({ length: 10 }, (_, digit) => values.filter(value => value === digit).length);
    return counts.map((count, digit) => ({ digit, count, rate: values.length ? count / values.length : 0 }));
}

function normalizedDelay(delay: number, historyLength: number): number {
    return historyLength <= 1 ? 0 : Math.min(1, delay / (historyLength - 1));
}

function makeSeededRandom(seed: number): () => number {
    let state = (Math.trunc(seed) >>> 0) || 0x9e3779b9;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 0x100000000;
    };
}

export class SuperSeteColumnAnalytics {
    static analyze(history: readonly (readonly number[])[], windows: readonly number[] = [10, 20, 50, 100], recentWindow = 20): SuperSeteAnalyticsReport {
        validateHistory(history);
        const columns: SuperSeteColumnMetric[] = [];
        for (let column = 0; column < 7; column += 1) {
            const values = history.map(row => row[column]);
            const fullCounts = rateCounts(values);
            const lastDigit = values[values.length - 1];
            const delayByDigit = Array.from({ length: 10 }, (_, digit) => {
                let delay = values.length;
                for (let i = values.length - 1; i >= 0; i -= 1) {
                    if (values[i] === digit) { delay = values.length - 1 - i; break; }
                }
                return delay;
            });
            const half = Math.max(1, Math.floor(values.length / 2));
            const firstRates = rateCounts(values.slice(0, half));
            const secondRates = rateCounts(values.slice(half));
            const stabilityByDigit = firstRates.map((item, digit) => 1 - Math.min(1, Math.abs(item.rate - secondRates[digit].rate)));
            const stabilityIndex = stabilityByDigit.reduce((sum, value) => sum + value, 0) / 10;
            const transitionCounts = Array.from({ length: 10 }, () => Array(10).fill(0));
            for (let i = 1; i < values.length; i += 1) transitionCounts[values[i - 1]][values[i]] += 1;
            const rowTotal = transitionCounts[lastDigit].reduce((sum, value) => sum + value, 0);
            const transitionRates = transitionCounts[lastDigit].map(count => rowTotal ? count / rowTotal : 0);
            const windowMap: Record<string, Array<{ digit: number; count: number; rate: number }>> = {};
            for (const requested of windows) {
                if (!Number.isInteger(requested) || requested < 1) throw new Error(`[SuperSeteColumnAnalytics] Janela inválida: ${requested}.`);
                windowMap[String(requested)] = rateCounts(values.slice(-Math.min(requested, values.length)));
            }
            const recent = rateCounts(values.slice(-Math.min(recentWindow, values.length)));
            const digits = fullCounts.map(item => ({
                digit: item.digit,
                count: item.count,
                rate: item.rate,
                delay: delayByDigit[item.digit],
                recentRate: recent[item.digit].rate,
                transitionRate: transitionRates[item.digit],
                stability: stabilityByDigit[item.digit],
                score: 0
            }));
            columns.push({ column: column + 1, observations: values.length, lastDigit, digits, windows: windowMap, transitionCounts, stabilityIndex });
        }

        const adjacentColumnRelations: SuperSetePairMetric[] = [];
        for (let column = 0; column < 6; column += 1) {
            const counts = new Map<string, number>();
            for (const row of history) {
                const key = `${row[column]}:${row[column + 1]}`;
                counts.set(key, (counts.get(key) ?? 0) + 1);
            }
            const pairs = [...counts.entries()].map(([key, count]) => {
                const [leftDigit, rightDigit] = key.split(':').map(Number);
                return { leftDigit, rightDigit, count, rate: count / history.length };
            }).sort((a, b) => b.count - a.count || a.leftDigit - b.leftDigit || a.rightDigit - b.rightDigit);
            adjacentColumnRelations.push({ leftColumn: column + 1, rightColumn: column + 2, pairs });
        }
        return { contests: history.length, columns, adjacentColumnRelations };
    }

    static scoreByPosition(
        history: readonly (readonly number[])[],
        strategy: SuperSeteEngineStrategy = 'balanced',
        parametersByColumn?: readonly SuperSeteEngineParameters[]
    ): number[][] {
        const profiles = parametersByColumn
            ? parametersByColumn.map(validateSuperSeteEngineParameters)
            : Array.from({ length: 7 }, () => baselineSuperSeteEngineParameters(strategy));
        if (profiles.length !== 7) throw new Error('[SuperSeteColumnAnalytics] Exige exatamente sete perfis de parâmetros.');
        const report = this.analyze(history, [10, 20, 50, 100], Math.max(...profiles.map(p => p.recentWindow)));
        return report.columns.map((column, columnIndex) => {
            const weights = profiles[columnIndex].analyticsWeights;
            const windowRates = rateCounts(history.slice(-Math.min(profiles[columnIndex].recentWindow, history.length)).map(row => row[columnIndex]));
            const raw = column.digits.map(metric => {
                const frequency = metric.rate;
                const delay = normalizedDelay(metric.delay, column.observations);
                const transition = metric.transitionRate;
                return weights.frequency * frequency +
                    weights.delay * delay +
                    weights.recent * windowRates[metric.digit].rate +
                    weights.transition * transition +
                    weights.stability * metric.stability;
            });
            const max = Math.max(...raw, Number.EPSILON);
            return raw.map(value => value / max);
        });
    }

    static generateMany(history: readonly (readonly number[])[], strategy: SuperSeteEngineStrategy, quantity: number, seed: number): number[][] {
        validateHistory(history);
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) throw new Error('[SuperSeteColumnAnalytics] Quantidade de jogos deve estar entre 1 e 100.');
        if (!Number.isFinite(seed)) throw new Error('[SuperSeteColumnAnalytics] Seed inválida.');
        const scores = this.scoreByPosition(history, strategy);
        const random = makeSeededRandom(seed);
        const generated: number[][] = [];
        for (let gameIndex = 0; gameIndex < quantity; gameIndex += 1) {
            const game: number[] = [];
            for (let column = 0; column < 7; column += 1) {
                const weights = scores[column].map((score, digit) => {
                    const reuse = generated.filter(previous => previous[column] === digit).length;
                    return Math.max(0.000001, score) * Math.pow(0.62, reuse);
                });
                const total = weights.reduce((sum, value) => sum + value, 0);
                let threshold = random() * total;
                let selected = 9;
                for (let digit = 0; digit < 10; digit += 1) {
                    threshold -= weights[digit];
                    if (threshold <= 0) { selected = digit; break; }
                }
                game.push(selected);
            }
            if (game.length !== 7 || game.some(value => !Number.isInteger(value) || value < 0 || value > 9)) {
                throw new Error('[SuperSeteColumnAnalytics] A estratégia produziu jogo posicional inválido.');
            }
            generated.push(game);
        }
        return generated;
    }
}
