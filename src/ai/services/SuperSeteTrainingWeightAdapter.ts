import type { PredictiveScoringWeights } from './PredictiveScoring';
import { validarPredictiveScoringWeights } from './PredictiveScoring';
import type { SuperSeteTrainingFactor } from './SuperSeteIndependentTraining';
import { SUPERSETE_FEATURE_KEYS } from './SuperSeteFeatureContract';

/** CP-19D: os doze coeficientes são aprendidos individualmente; o adaptador não divide nem inventa coeficientes. */
export function adaptSuperSeteTrainingWeights(
  source: Record<SuperSeteTrainingFactor, number>
): PredictiveScoringWeights {
  const required = [...SUPERSETE_FEATURE_KEYS] as (keyof PredictiveScoringWeights)[];
  const keys = Object.keys(source).sort();
  if (JSON.stringify(keys) !== JSON.stringify([...required].sort())) {
    throw new Error('[SuperSeteWeightAdapter] Contrato de doze coeficientes incompleto ou excedente.');
  }
  for (const [key, value] of Object.entries(source)) {
    if (!Number.isFinite(value) || value < 0) throw new Error(`[SuperSeteWeightAdapter] Coeficiente inválido: ${key}.`);
  }
  const total = Object.values(source).reduce((sum, value) => sum + value, 0);
  if (!Number.isFinite(total) || total <= 0) throw new Error('[SuperSeteWeightAdapter] Soma dos coeficientes deve ser positiva.');
  const normalized = Object.fromEntries(required.map(key => [key, source[key] / total])) as unknown as PredictiveScoringWeights;
  validarPredictiveScoringWeights(normalized);
  return normalized;
}
