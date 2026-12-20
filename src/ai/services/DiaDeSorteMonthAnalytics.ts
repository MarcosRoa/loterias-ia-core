/** CAMINHO: src/ai/services/DiaDeSorteMonthAnalytics.ts | PACOTE: CP30.3-B-REV1 | FINALIDADE: integração empírica descritiva no fluxo nativo. */
/**
 * CAMINHO: src/ai/services/DiaDeSorteMonthAnalytics.ts
 * DATA: 21/11/2026
 * MOTIVO: Criar inteligência temporal independente para o Mês da Sorte do Dia de Sorte.
 * RESPONSABILIDADE: Tratar o mês como uma coluna categórica própria, com frequência, atraso,
 * janelas, transições, estabilidade e seleção condicionada ao período já filtrado pelo CsvLoader.
 * INTEGRAÇÕES: GameExtras e os nove motores via BaseEngine.adicionarExtras.
 * RESTRIÇÕES: Não recebe nem influencia as sete dezenas; não filtra CSV por conta própria;
 * o histórico deve chegar previamente filtrado para 1y, 3y, 5y, 7y, 9y ou all.
 */

export type DiaDeSortePeriod = '1y' | '3y' | '5y' | '7y' | '9y' | 'all';
import { applyEmpiricalScores } from './EmpiricalReferenceRuntime';

export type DiaDeSorteMonthStrategy =
    | 'conservative' | 'balanced' | 'aggressive' | 'hybrid'
    | 'predictive' | 'probability' | 'smartRandom' | 'specialist' | 'statistical';

export interface DiaDeSorteMonthMetric {
    readonly month: number;
    readonly count: number;
    readonly rate: number;
    readonly delay: number;
    readonly last10: number;
    readonly last20: number;
    readonly last50: number;
    readonly last100: number;
    readonly transitionRate: number;
    readonly stability: number;
    readonly score: number;
}

export interface DiaDeSorteMonthReport {
    readonly period: DiaDeSortePeriod;
    readonly contests: number;
    readonly lastMonth: number;
    readonly months: readonly DiaDeSorteMonthMetric[];
    readonly mostFrequent: readonly DiaDeSorteMonthMetric[];
    readonly leastFrequent: readonly DiaDeSorteMonthMetric[];
    readonly transitionCounts: readonly (readonly number[])[];
    readonly stabilityIndex: number;
}

const PERIODS = new Set<DiaDeSortePeriod>(['1y', '3y', '5y', '7y', '9y', 'all']);
const STRATEGY_WEIGHTS: Record<DiaDeSorteMonthStrategy, { frequency: number; delay: number; recent: number; transition: number; stability: number }> = {
    conservative: { frequency: .42, delay: .08, recent: .12, transition: .13, stability: .25 },
    balanced: { frequency: .25, delay: .12, recent: .22, transition: .21, stability: .20 },
    aggressive: { frequency: .14, delay: .08, recent: .30, transition: .32, stability: .16 },
    hybrid: { frequency: .22, delay: .10, recent: .24, transition: .27, stability: .17 },
    predictive: { frequency: .20, delay: .08, recent: .25, transition: .32, stability: .15 },
    probability: { frequency: .32, delay: .08, recent: .22, transition: .20, stability: .18 },
    smartRandom: { frequency: .18, delay: .12, recent: .20, transition: .22, stability: .28 },
    specialist: { frequency: .30, delay: .10, recent: .22, transition: .23, stability: .15 },
    statistical: { frequency: .38, delay: .12, recent: .18, transition: .17, stability: .15 }
};

function validate(history: readonly number[], period: DiaDeSortePeriod): void {
    if (!PERIODS.has(period)) throw new Error(`[DiaDeSorteMonthAnalytics] Período inválido: ${String(period)}.`);
    if (!Array.isArray(history) || history.length < 2) throw new Error('[DiaDeSorteMonthAnalytics] Histórico deve conter ao menos dois concursos do período selecionado.');
    history.forEach((month, index) => {
        if (!Number.isInteger(month) || month < 1 || month > 12) throw new Error(`[DiaDeSorteMonthAnalytics] Mês inválido no índice ${index}: ${month}.`);
    });
}

function seeded(seed: number): () => number {
    let state = (Math.trunc(seed) >>> 0) || 0x9e3779b9;
    return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 0x100000000; };
}

function rate(values: readonly number[], month: number): number {
    return values.length ? values.filter(value => value === month).length / values.length : 0;
}

export class DiaDeSorteMonthAnalytics {
    static analyze(history: readonly number[], period: DiaDeSortePeriod = 'all'): DiaDeSorteMonthReport {
        validate(history, period);
        const counts = Array.from({ length: 12 }, (_, i) => history.filter(value => value === i + 1).length);
        const lastMonth = history[history.length - 1];
        const transitionCounts = Array.from({ length: 12 }, () => Array(12).fill(0));
        for (let i = 1; i < history.length; i++) transitionCounts[history[i - 1] - 1][history[i] - 1]++;
        const transitionTotal = transitionCounts[lastMonth - 1].reduce((sum, value) => sum + value, 0);
        const half = Math.max(1, Math.floor(history.length / 2));
        const first = history.slice(0, half), second = history.slice(half);
        const metrics = Array.from({ length: 12 }, (_, i) => {
            const month = i + 1;
            let delay = history.length;
            for (let index = history.length - 1; index >= 0; index--) if (history[index] === month) { delay = history.length - 1 - index; break; }
            const recent = (window: number) => history.slice(-Math.min(window, history.length)).filter(value => value === month).length;
            const firstRate = rate(first, month), secondRate = rate(second, month);
            const stability = 1 - Math.min(1, Math.abs(firstRate - secondRate));
            const transitionRate = transitionTotal ? transitionCounts[lastMonth - 1][i] / transitionTotal : 0;
            return {
                month, count: counts[i], rate: counts[i] / history.length, delay,
                last10: recent(10), last20: recent(20), last50: recent(50), last100: recent(100),
                transitionRate, stability, score: 0
            };
        });
        const stabilityIndex = metrics.reduce((sum, item) => sum + item.stability, 0) / 12;
        const byFrequency = [...metrics].sort((a, b) => b.count - a.count || a.month - b.month);
        const least = [...metrics].sort((a, b) => a.count - b.count || a.month - b.month);
        return Object.freeze({ period, contests: history.length, lastMonth, months: Object.freeze(metrics),
            mostFrequent: Object.freeze(byFrequency.slice(0, 5)), leastFrequent: Object.freeze(least.slice(0, 5)),
            transitionCounts: Object.freeze(transitionCounts.map(row => Object.freeze(row))), stabilityIndex });
    }

    static score(history: readonly number[], strategy: DiaDeSorteMonthStrategy = 'balanced', period: DiaDeSortePeriod = 'all', weightOverride?: { frequency: number; delay: number; recent: number; transition: number; stability: number }): number[] {
        const report = this.analyze(history, period);
        const weights = weightOverride ?? STRATEGY_WEIGHTS[strategy];
        const raw = report.months.map(metric => weights.frequency * metric.rate +
            weights.delay * Math.min(1, metric.delay / Math.max(1, report.contests - 1)) +
            weights.recent * (metric.last20 / Math.min(20, report.contests)) +
            weights.transition * metric.transitionRate + weights.stability * metric.stability);
        const adjusted=applyEmpiricalScores('diadesorte','month',raw.map((score,i)=>({value:i+1,score})),strategy==='smartRandom'?'smartrandom':strategy,period).map(item=>item.score);
        const max = Math.max(...adjusted, Number.EPSILON);
        return adjusted.map(value => value / max);
    }

    static generate(history: readonly number[], seed: number, strategy: DiaDeSorteMonthStrategy = 'balanced', period: DiaDeSortePeriod = 'all', weightOverride?: { frequency: number; delay: number; recent: number; transition: number; stability: number }): number {
        if (!Number.isFinite(seed)) throw new Error('[DiaDeSorteMonthAnalytics] Seed inválida.');
        const scores = this.score(history, strategy, period, weightOverride);
        const random = seeded(seed);
        const total = scores.reduce((sum, value) => sum + Math.max(value, 0.000001), 0);
        let threshold = random() * total;
        for (let index = 0; index < scores.length; index++) {
            threshold -= Math.max(scores[index], 0.000001);
            if (threshold <= 0) return index + 1;
        }
        return 12;
    }
}

export function analyzeDiaDeSorteMonth(history: readonly number[], period: DiaDeSortePeriod = 'all'): DiaDeSorteMonthReport {
    return DiaDeSorteMonthAnalytics.analyze(history, period);
}

export function selectDiaDeSorteMonth(history: readonly number[], seed: number, strategy: DiaDeSorteMonthStrategy = 'balanced', period: DiaDeSortePeriod = 'all', weightOverride?: { frequency: number; delay: number; recent: number; transition: number; stability: number }): number {
    return DiaDeSorteMonthAnalytics.generate(history, seed, strategy, period, weightOverride);
}
