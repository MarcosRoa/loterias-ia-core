// CAMINHO: src/ai/services/DuplaSenaAnalytics.ts
// DATA: 21/11/2026
// MOTIVO: Separar a inteligência histórica dos dois sorteios e medir sua relação sem misturar as amostras.
// RESPONSABILIDADE: Calcular frequências, atrasos, janelas, pares e interseções por sorteio e no nível do concurso.
// INTEGRAÇÕES: TrainingDraw; SpecializedLotteryContracts; SpecializedLotteryPredictiveAdapters.
// CONTRATOS: Primeiro e segundo sorteios são séries independentes; métricas conjuntas são descritivas e não inferem causalidade.
// RESTRIÇÕES: Não altera resultados históricos, não presume poder preditivo e não cria métrica de prêmio composta.

import type { TrainingDraw } from './TrainingDatasetFactory';
import { groupDuplaSenaContests } from './SpecializedLotteryContracts';

export interface DuplaSenaSeriesAnalytics {
  contests: number;
  frequencies: Readonly<Record<number, number>>;
  delays: Readonly<Record<number, number>>;
  windows: Readonly<Record<10 | 20 | 50 | 100, Readonly<Record<number, number>>>>;
  pairFrequencies: Readonly<Record<string, number>>;
}

export interface DuplaSenaJointAnalytics {
  contests: number;
  overlapCounts: Readonly<Record<number, number>>;
  meanOverlap: number;
  repeatedNumberFrequencies: Readonly<Record<number, number>>;
}

export interface DuplaSenaAnalyticsReport {
  firstDraw: DuplaSenaSeriesAnalytics;
  secondDraw: DuplaSenaSeriesAnalytics;
  jointDraw: DuplaSenaJointAnalytics;
}

function analyzeSeries(rows: readonly number[][]): DuplaSenaSeriesAnalytics {
  if (rows.length === 0) throw new Error('[DuplaSenaAnalytics] Série histórica vazia.');
  const frequencies: Record<number, number> = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [i + 1, 0]));
  const pairFrequencies: Record<string, number> = {};
  rows.forEach(row => {
    if (row.length !== 6 || row.some(n => !Number.isInteger(n) || n < 1 || n > 50) || new Set(row).size !== 6) {
      throw new Error('[DuplaSenaAnalytics] Cada resultado precisa conter seis dezenas distintas de 1 a 50.');
    }
    const sorted = [...row].sort((a, b) => a - b);
    sorted.forEach(n => { frequencies[n] += 1; });
    for (let i = 0; i < sorted.length; i += 1) {
      for (let j = i + 1; j < sorted.length; j += 1) {
        const key = `${sorted[i]}-${sorted[j]}`;
        pairFrequencies[key] = (pairFrequencies[key] ?? 0) + 1;
      }
    }
  });
  const delays: Record<number, number> = {};
  for (let n = 1; n <= 50; n += 1) {
    const lastIndex = rows.map(row => row.includes(n)).lastIndexOf(true);
    delays[n] = lastIndex < 0 ? rows.length : rows.length - 1 - lastIndex;
  }
  const windows = {} as Record<10 | 20 | 50 | 100, Readonly<Record<number, number>>>;
  for (const size of [10, 20, 50, 100] as const) {
    const counts: Record<number, number> = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [i + 1, 0]));
    rows.slice(-size).forEach(row => row.forEach(n => { counts[n] += 1; }));
    windows[size] = counts;
  }
  return { contests: rows.length, frequencies, delays, windows, pairFrequencies };
}

/** A entrada pode estar em qualquer ordem; a saída é ordenada cronologicamente por concurso. */
export function analyzeDuplaSena(draws: readonly TrainingDraw[]): DuplaSenaAnalyticsReport {
  const contests = groupDuplaSenaContests(draws);
  const firstRows = contests.map(c => c.first.numbers);
  const secondRows = contests.map(c => c.second.numbers);
  const overlapCounts: Record<number, number> = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [i, 0]));
  const repeatedNumberFrequencies: Record<number, number> = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [i + 1, 0]));
  let totalOverlap = 0;
  for (const contest of contests) {
    const first = new Set(contest.first.numbers);
    const repeated = contest.second.numbers.filter(n => first.has(n));
    overlapCounts[repeated.length] += 1;
    totalOverlap += repeated.length;
    repeated.forEach(n => { repeatedNumberFrequencies[n] += 1; });
  }
  return {
    firstDraw: analyzeSeries(firstRows),
    secondDraw: analyzeSeries(secondRows),
    jointDraw: {
      contests: contests.length,
      overlapCounts,
      meanOverlap: totalOverlap / contests.length,
      repeatedNumberFrequencies
    }
  };
}
