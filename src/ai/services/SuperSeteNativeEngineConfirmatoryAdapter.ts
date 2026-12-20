// CP-28-E — Adaptador confirmatório nativo para os oito motores posicionais restantes.
// Reutiliza o contrato CP-19D/CP-21 específico do Super Sete: 12 features por coluna,
// objetivo próprio por motor e parâmetros operacionais preservados. Não publica pesos.
import { createHash } from 'node:crypto';
import type { NativeTrainingAdapter } from './TrainingJobFactory';
import type { TrainingDraw } from './TrainingDatasetFactory';
import type { EvaluationResult, TrainingCampaignConfig, TrainingContext } from './TrainingCampaign';
import type { HypergeometricBaselineConfig } from './HypergeometricBaseline';
import { GLOBAL_WEIGHT_ENGINES, type GlobalWeightEngine } from './GlobalProvisionalWeightCatalog';
import { SuperSetePositionalWeightRegistry } from './SuperSetePositionalWeightRegistry';
import { validateSuperSeteEngineParameters, type SuperSeteEngineParameters } from './SuperSeteEngineParameters';
import {
  SUPERSETE_TRAINING_FACTORS,
  samples,
  optimizeSuperSeteWeights,
  type SuperSeteTrainingDraw
} from './SuperSeteIndependentTraining';
import { extractSuperSeteNextFeatures, scoreSuperSeteFeatureVector } from './SuperSeteFeatureContract';

export interface SuperSeteNativeEngineWeights {
  coefficients: number[];
  engineParameters: SuperSeteEngineParameters;
}

export interface SuperSeteNativeEngineConfirmatoryAdapterOptions {
  getCampaignConfig(context: TrainingContext): TrainingCampaignConfig;
  registry?: Pick<SuperSetePositionalWeightRegistry, 'resolve'>;
}

const CHANCE_BASELINE: HypergeometricBaselineConfig = Object.freeze({
  populationSize: 10,
  drawnNumbers: 1,
  selectedNumbers: 1
});
const METRIC_PROVENANCE = Object.freeze({
  metric: 'mean-hits-per-game' as const,
  unit: 'hits-per-game' as const,
  gamesPerDraw: 1 as const,
  aggregation: 'single-game-per-contest' as const
});
const NATIVE_ENGINES = GLOBAL_WEIGHT_ENGINES.filter(engine => engine !== 'predictive') as Exclude<GlobalWeightEngine, 'predictive'>[];

function columnNumber(context: TrainingContext): number {
  if (context.lottery !== 'supersete' || !/^C[1-7]$/.test(context.column ?? '')) {
    throw new Error(`[CP-28-E] Contexto exige Super Sete e coluna C1..C7: ${context.lottery}|${context.column ?? 'ausente'}.`);
  }
  return Number(context.column!.slice(1));
}

function toRows(draws: readonly TrainingDraw[], label: string, columnIndex: number, minimumRows = 2): SuperSeteTrainingDraw[] {
  if (!Array.isArray(draws) || draws.length < minimumRows) throw new Error(`[CP-28-E] ${label}: quantidade insuficiente de concursos; mínimo ${minimumRows}.`);
  const rows = draws.map((draw, index) => {
    if (!draw || !Array.isArray(draw.numbers) || draw.numbers.length !== 1 ||
        !Number.isInteger(draw.numbers[0]) || draw.numbers[0] < 0 || draw.numbers[0] > 9 ||
        !Number.isSafeInteger(draw.contest) || draw.contest <= 0 ||
        typeof draw.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(draw.date)) {
      throw new Error(`[CP-28-E] ${label}[${index}] inválido; esperado concurso com sete dígitos posicionais e data ISO.`);
    }
    const digits = Array(7).fill(0) as number[];
    digits[columnIndex] = draw.numbers[0];
    return { contest: draw.contest, date: draw.date, digits };
  });
  for (let index = 1; index < rows.length; index += 1) {
    if (rows[index].contest <= rows[index - 1].contest || rows[index].date <= rows[index - 1].date) {
      throw new Error(`[CP-28-E] ${label}: concursos/datas duplicados ou fora de ordem.`);
    }
  }
  return rows;
}

function normalizeCoefficients(values: readonly number[], engine: string): number[] {
  if (values.length !== SUPERSETE_TRAINING_FACTORS.length || values.some(value => !Number.isFinite(value) || value < 0)) {
    throw new Error(`[CP-28-E ${engine}] Esperados ${SUPERSETE_TRAINING_FACTORS.length} coeficientes finitos e não negativos.`);
  }
  const sum = values.reduce((total, value) => total + value, 0);
  if (!Number.isFinite(sum) || sum <= 0) throw new Error(`[CP-28-E ${engine}] Soma dos coeficientes deve ser positiva.`);
  return values.map(value => value / sum);
}

function assertWeights(value: SuperSeteNativeEngineWeights, context: TrainingContext, engine: string): void {
  if (!value || !Array.isArray(value.coefficients)) throw new Error(`[CP-28-E ${engine}] Pesos ausentes para ${context.period}|${context.column}.`);
  normalizeCoefficients(value.coefficients, engine);
  validateSuperSeteEngineParameters(value.engineParameters);
}

/** Um adaptador por motor: a função objetivo é a já definida para aquele motor em CP-19D. */
export class SuperSeteNativeEngineConfirmatoryAdapter implements NativeTrainingAdapter<SuperSeteNativeEngineWeights> {
  readonly evaluationProtocol = 'expanding-window' as const;
  readonly supportedLotteries = ['supersete'] as const;
  private readonly registry: Pick<SuperSetePositionalWeightRegistry, 'resolve'>;
  private readonly baselineSnapshots = new Map<string, SuperSeteNativeEngineWeights>();

  constructor(readonly engine: Exclude<GlobalWeightEngine, 'predictive'>, private readonly options: SuperSeteNativeEngineConfirmatoryAdapterOptions) {
    if (!NATIVE_ENGINES.includes(engine)) throw new Error(`[CP-28-E] Motor nativo não suportado: ${engine}.`);
    if (!options || typeof options.getCampaignConfig !== 'function') throw new Error(`[CP-28-E ${engine}] getCampaignConfig é obrigatório.`);
    this.registry = options.registry ?? new SuperSetePositionalWeightRegistry();
  }

  supports(context: TrainingContext): boolean {
    return context?.lottery === 'supersete' && context.engine === this.engine && /^C[1-7]$/.test(context.column ?? '');
  }

  getUnsupportedReason(context: TrainingContext): string {
    return `[CP-28-E ${this.engine}] Contexto não suportado: ${context?.lottery}|${context?.period}|${context?.engine}|${context?.column ?? 'sem-coluna'}.`;
  }

  private resolve(context: TrainingContext): SuperSeteNativeEngineWeights {
    const column = columnNumber(context);
    const resolved = this.registry.resolve(context.period, this.engine, column);
    const coefficients = normalizeCoefficients(SUPERSETE_TRAINING_FACTORS.map(key => {
      const value = resolved.weights[key];
      if (typeof value !== 'number') throw new Error(`[CP-28-E ${this.engine}] Coeficiente operacional ausente: ${key}.`);
      return value;
    }), this.engine);
    return { coefficients, engineParameters: validateSuperSeteEngineParameters(resolved.engineParameters) };
  }

  private contextKey(context: TrainingContext): string {
    return `supersete|${context.period}|${this.engine}|${context.column}`;
  }

  getBaseline(context: TrainingContext): SuperSeteNativeEngineWeights {
    if (!this.supports(context)) throw new Error(this.getUnsupportedReason(context));
    const baseline = this.resolve(context);
    this.baselineSnapshots.set(this.contextKey(context), { coefficients: [...baseline.coefficients], engineParameters: { ...baseline.engineParameters, analyticsWeights: { ...baseline.engineParameters.analyticsWeights } } });
    return { coefficients: [...baseline.coefficients], engineParameters: { ...baseline.engineParameters, analyticsWeights: { ...baseline.engineParameters.analyticsWeights } } };
  }

  train(draws: readonly TrainingDraw[], context: TrainingContext): SuperSeteNativeEngineWeights {
    if (!this.supports(context)) throw new Error(this.getUnsupportedReason(context));
    const column = columnNumber(context) - 1;
    const rows = toRows(draws, 'train', column);
    const baseline = this.baselineSnapshots.get(this.contextKey(context));
    if (!baseline) throw new Error(`[CP-28-E ${this.engine}] Baseline não foi congelado por getBaseline() antes do treinamento.`);
    const trainingSamples = samples(rows, column, baseline.engineParameters.recentWindow);
    if (trainingSamples.length < 12) throw new Error(`[CP-28-E ${this.engine}] Amostras de treino insuficientes: ${trainingSamples.length}; mínimo 12.`);
    const seed = createHash('sha256').update(`${context.dataset?.datasetHash ?? 'dataset-unbound'}|${context.period}|${this.engine}|C${column + 1}`).digest('hex');
    const coefficients = optimizeSuperSeteWeights(trainingSamples, this.engine, seed, baseline.coefficients, baseline.engineParameters);
    return { coefficients: normalizeCoefficients(coefficients, this.engine), engineParameters: baseline.engineParameters };
  }

  evaluate(
    validationDraws: readonly TrainingDraw[],
    weights: SuperSeteNativeEngineWeights,
    context: TrainingContext,
    trainingDraws: readonly TrainingDraw[] = []
  ): EvaluationResult {
    if (!this.supports(context)) throw new Error(this.getUnsupportedReason(context));
    assertWeights(weights, context, this.engine);
    const column = columnNumber(context) - 1;
    const history = toRows(trainingDraws, 'history', column);
    const validation = toRows(validationDraws, 'validation', column, 1);
    if (history[history.length - 1].contest >= validation[0].contest || history[history.length - 1].date >= validation[0].date) {
      throw new Error(`[CP-28-E ${this.engine}] A validação não sucede cronologicamente ao treino.`);
    }
    const scores: number[] = [];
    const drawEvidence: NonNullable<EvaluationResult['drawEvidence']>[number][] = [];
    for (const target of validation) {
      // Features e ranking usam exclusivamente o histórico observado até o concurso anterior.
      const features = extractSuperSeteNextFeatures(history, column, weights.engineParameters.recentWindow);
      const ranked = scoreSuperSeteFeatureVector(features, weights.coefficients, weights.engineParameters)
        .sort((left, right) => right.score - left.score || left.numero - right.numero);
      if (ranked.length !== 10 || ranked[0].score <= 0) throw new Error(`[CP-28-E ${this.engine}] Scorer não produziu ranking válido de dez dígitos.`);
      const hits = ranked[0].numero === target.digits[column] ? 1 : 0;
      scores.push(hits);
      drawEvidence.push({ contest: target.contest, date: target.date, hits });
      history.push(target);
    }
    return {
      evaluatedDraws: scores.length,
      meanHits: scores.reduce((sum, value) => sum + value, 0) / scores.length,
      scores,
      drawEvidence,
      metricProvenance: { ...METRIC_PROVENANCE }
    };
  }

  validateWeights(weights: SuperSeteNativeEngineWeights, context: TrainingContext): void {
    assertWeights(weights, context, this.engine);
  }

  getCampaignConfig(context: TrainingContext): TrainingCampaignConfig {
    if (!this.supports(context)) throw new Error(this.getUnsupportedReason(context));
    const config = this.options.getCampaignConfig(context);
    if (!config || !Number.isFinite(config.trainingFraction) || !Number.isInteger(config.minValidationDraws) ||
        !Number.isFinite(config.minAbsoluteGain) || !Number.isInteger(config.minimumStabilityDrawsPerWindow ?? 10)) {
      throw new Error(`[CP-28-E ${this.engine}] Perfil confirmatório ausente/inválido para ${context.period}|${context.column}.`);
    }
    return { ...config };
  }

  getChanceBaselineConfig(context: TrainingContext): HypergeometricBaselineConfig {
    if (!this.supports(context)) throw new Error(this.getUnsupportedReason(context));
    return { ...CHANCE_BASELINE };
  }
}

export function createSuperSeteNativeEngineConfirmatoryAdapters(
  options: SuperSeteNativeEngineConfirmatoryAdapterOptions
): Map<string, SuperSeteNativeEngineConfirmatoryAdapter> {
  return new Map(NATIVE_ENGINES.map(engine => [engine, new SuperSeteNativeEngineConfirmatoryAdapter(engine, options)]));
}
