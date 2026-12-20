/**
 * CP-16J — aplicação efetiva dos pesos numéricos independentes da Timemania.
 * Mantém o score nativo de cada motor e o combina com os 12 fatores do perfil
 * loteria|numbers|motor|período antes do CandidatePool e da seleção ponderada.
 * Pesos continuam provisórios até treinamento, avaliação e aprovação.
 */
import type { ScoreItem } from '../types';
import { TIMEMANIA_NUMBER_FACTORS } from './TimemaniaIndependentTraining';

export interface TimemaniaNumberWeightProfile {
  lottery: 'timemania';
  dimension: 'numbers';
  engine: string;
  period: string;
  weights: Record<string, number>;
}

function mean(values: number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}
function std(values: number[]): number {
  const average = mean(values);
  return Math.sqrt(mean(values.map(value => (value - average) ** 2)));
}
function minMax(values: number[]): number[] {
  if (!values.length) return [];
  const min = Math.min(...values), max = Math.max(...values);
  if (max === min) return values.map(() => 1);
  return values.map(value => (value - min) / (max - min));
}

export class TimemaniaNumberScoringAdapter {
  apply(scores: ScoreItem[], history: number[][], profile: TimemaniaNumberWeightProfile): ScoreItem[] {
    if (!Array.isArray(scores) || !scores.length) throw new Error('[TimemaniaNumberScoring] Scores ausentes.');
    if (!Array.isArray(history) || !history.length) throw new Error('[TimemaniaNumberScoring] Histórico numérico ausente.');
    if (profile.lottery !== 'timemania' || profile.dimension !== 'numbers' || !profile.engine || !profile.period) {
      throw new Error('[TimemaniaNumberScoring] Identidade do perfil inválida.');
    }
    const expected = [...TIMEMANIA_NUMBER_FACTORS].sort();
    const actual = Object.keys(profile.weights ?? {}).sort();
    if (expected.length !== actual.length || expected.some((key, index) => key !== actual[index])) {
      throw new Error(`[TimemaniaNumberScoring] Fatores incompatíveis em timemania|numbers|${profile.engine}|${profile.period}.`);
    }
    const values = Object.values(profile.weights);
    if (values.some(value => !Number.isFinite(value) || value < 0 || value > 1) || Math.abs(values.reduce((a, b) => a + b, 0) - 1) > 1e-9) {
      throw new Error(`[TimemaniaNumberScoring] Distribuição inválida em timemania|numbers|${profile.engine}|${profile.period}.`);
    }
    if (history.some(row => !Array.isArray(row) || row.length !== 7 || row.some(n => !Number.isInteger(n) || n < 1 || n > 80))) {
      throw new Error('[TimemaniaNumberScoring] Histórico contém concurso inválido; esperado sete dezenas entre 1 e 80.');
    }

    const featuresByNumber = new Map<number, Record<string, number>>();
    for (let number = 1; number <= 80; number++) {
      const occurred = history.map(row => row.includes(number) ? 1 : 0);
      const length = occurred.length;
      const recent20 = occurred.slice(-20);
      const prior20 = occurred.slice(Math.max(0, length - 40), Math.max(0, length - 20));
      const positions = occurred.map((value, index) => value ? index : -1).filter(index => index >= 0);
      const gaps = positions.slice(1).map((position, index) => position - positions[index]);
      let delay = 0;
      for (let index = length - 1; index >= 0 && !occurred[index]; index--) delay++;
      const recentRate = mean(recent20), priorRate = mean(prior20.length ? prior20 : [0]);
      const sameEnding = history.reduce((sum, row) => sum + row.filter(value => value % 10 === number % 10).length, 0) / (length * 7);
      const features: Record<string, number> = {
        frequencia: occurred.reduce<number>((sum, value) => sum + value, 0) / length,
        tendenciaFrequencia: recentRate - priorRate,
        estabilidadeFrequencia: 1 - Math.min(1, Math.abs(recentRate - priorRate)),
        atraso: Math.min(delay, 50) / 50,
        atrasoRelativo: delay / length,
        regularidadeAtraso: 1 / (1 + std(gaps)),
        taxaRecente: mean(occurred.slice(-10)),
        intensidadeRecente: mean(occurred.slice(-5)),
        persistenciaRecente: recentRate - priorRate,
        distanciaRecente: 1 / (1 + delay),
        probabilidade: (occurred.reduce<number>((sum, value) => sum + value, 0) + 1) / (length + 80),
        suportePadrao: sameEnding
      };
      featuresByNumber.set(number, features);
    }

    const factorScores = scores.map(item => {
      const features = featuresByNumber.get(item.numero);
      if (!features) throw new Error(`[TimemaniaNumberScoring] Número fora do domínio: ${item.numero}.`);
      return [...TIMEMANIA_NUMBER_FACTORS].reduce((sum, factor) => sum + features[factor] * profile.weights[factor], 0);
    });
    const engineScores = minMax(scores.map(item => item.score));
    const normalizedFactors = minMax(factorScores);
    return scores.map((item, index) => ({
      numero: item.numero,
      // Preserva a contribuição nativa do motor e injeta a contribuição
      // ponderada do perfil específico antes da seleção final.
      score: (engineScores[index] * 0.5) + (normalizedFactors[index] * 0.5)
    }));
  }
}
