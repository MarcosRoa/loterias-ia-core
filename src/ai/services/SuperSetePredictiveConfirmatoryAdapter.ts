// CP-28-D — Adaptador confirmatório nativo do motor Predictive para uma coluna do Super Sete.
// Os demais motores permanecem ausentes até possuírem implementações próprias; não há clonagem de algoritmo.
import { AdaptiveCalibration } from './AdaptiveCalibration';
import { AdaptiveBrain } from './AdaptiveBrain';
import { PredictiveScoring, PredictiveScoringWeights, validarPredictiveScoringWeights } from './PredictiveScoring';
import type { NativeTrainingAdapter } from './TrainingJobFactory';
import type { TrainingDraw } from './TrainingDatasetFactory';
import type { EvaluationResult, TrainingCampaignConfig, TrainingContext } from './TrainingCampaign';
import type { HypergeometricBaselineConfig } from './HypergeometricBaseline';
import type { AdaptiveLearningConfig } from './AdaptiveLearning';

export interface SuperSetePredictiveCalibrationConfig {
  minTreino: number;
  passo: number;
  adaptiveLearning: AdaptiveLearningConfig;
  topPatternsCount: number;
  numbersPerPattern: number;
  recentWindow: number;
}

export interface SuperSetePredictiveConfirmatoryAdapterOptions {
  /** Perfil explícito por contexto; não há defaults ou fallback de período/coluna. */
  getCalibrationConfig(context: TrainingContext): SuperSetePredictiveCalibrationConfig;
  getCampaignConfig(context: TrainingContext): TrainingCampaignConfig;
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

function columnIndex(context: TrainingContext): number {
  if (context.lottery !== 'supersete' || !/^C[1-7]$/.test(context.column ?? '')) {
    throw new Error('[CP-28-D Predictive] Contexto exige Super Sete e coluna C1..C7.');
  }
  return Number(context.column!.slice(1)) - 1;
}

function assertDigitDraw(draw: TrainingDraw, label: string): void {
  if (!draw || !Array.isArray(draw.numbers) || draw.numbers.length !== 1 ||
      !Number.isInteger(draw.numbers[0]) || draw.numbers[0] < 0 || draw.numbers[0] > 9 ||
      !Number.isSafeInteger(draw.contest) || draw.contest <= 0 ||
      typeof draw.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(draw.date)) {
    throw new Error(`[CP-28-D Predictive] Registro inválido em ${label}; esperado identidade e um dígito de 0 a 9.`);
  }
}

function validateConfig(config: SuperSetePredictiveCalibrationConfig, context: TrainingContext): void {
  if (!config || !Number.isInteger(config.minTreino) || config.minTreino < 4 ||
      !Number.isInteger(config.passo) || config.passo < 1 ||
      !Number.isInteger(config.topPatternsCount) || config.topPatternsCount < 1 ||
      !Number.isInteger(config.numbersPerPattern) || config.numbersPerPattern < 1 ||
      !Number.isInteger(config.recentWindow) || config.recentWindow < 1) {
    throw new Error(`[CP-28-D Predictive] Configuração incompleta/inválida para ${context.period}|${context.column}.`);
  }
  const adaptive = config.adaptiveLearning;
  const required: Array<keyof AdaptiveLearningConfig> = [
    'pesoMinimo', 'pesoMaximo', 'alteracaoMaxima', 'amostrasMinimas',
    'concursosMinimos', 'sensibilidade', 'suavizacao'
  ];
  if (!adaptive || required.some(key => typeof adaptive[key] !== 'number' || !Number.isFinite(adaptive[key]))) {
    throw new Error(`[CP-28-D Predictive] adaptiveLearning deve declarar os sete parâmetros para ${context.period}|${context.column}.`);
  }
}

/**
 * Implementa somente o motor Predictive real, com série univariada e modelo independente
 * por período/coluna. Não representa nem substitui os outros oito motores.
 */
export class SuperSetePredictiveConfirmatoryAdapter implements NativeTrainingAdapter<PredictiveScoringWeights> {
  readonly engine = 'predictive';
  readonly evaluationProtocol = 'expanding-window' as const;
  readonly supportedLotteries = ['supersete'] as const;

  constructor(private readonly options: SuperSetePredictiveConfirmatoryAdapterOptions) {
    if (!options || typeof options.getCalibrationConfig !== 'function' || typeof options.getCampaignConfig !== 'function') {
      throw new Error('[CP-28-D Predictive] getCalibrationConfig e getCampaignConfig são obrigatórios.');
    }
  }

  supports(context: TrainingContext): boolean {
    return context?.lottery === 'supersete' && /^C[1-7]$/.test(context.column ?? '');
  }

  getUnsupportedReason(context: TrainingContext): string {
    return `[CP-28-D Predictive] Contexto não suportado: ${context.lottery}|${context.period}|${context.engine}|${context.column ?? 'sem-coluna'}.`;
  }

  getBaseline(context: TrainingContext): PredictiveScoringWeights {
    columnIndex(context);
    return { ...new PredictiveScoring().getWeights() };
  }

  train(draws: readonly TrainingDraw[], context: TrainingContext): PredictiveScoringWeights {
    columnIndex(context);
    const config = this.options.getCalibrationConfig(context);
    validateConfig(config, context);
    draws.forEach((draw, index) => assertDigitDraw(draw, `train[${index}]`));
    if (draws.length < config.minTreino) throw new Error(`[CP-28-D Predictive] Treino insuficiente: ${draws.length}; mínimo ${config.minTreino}.`);
    const calibration = new AdaptiveCalibration({
      loteria: `supersete-${context.column!.toLowerCase()}`,
      maxNumero: 9,
      incluirZero: true,
      quantidadeNumeros: 1,
      minTreino: config.minTreino,
      passo: config.passo,
      topPatternsCount: config.topPatternsCount,
      numbersPerPattern: config.numbersPerPattern,
      recentWindow: config.recentWindow,
      adaptiveLearning: { ...config.adaptiveLearning }
    });
    const result = calibration.executar(draws.map(draw => [...draw.numbers]));
    validarPredictiveScoringWeights(result.pesosFinais);
    return { ...result.pesosFinais };
  }

  evaluate(
    validationDraws: readonly TrainingDraw[],
    weights: PredictiveScoringWeights,
    context: TrainingContext,
    trainingDraws: readonly TrainingDraw[] = []
  ): EvaluationResult {
    columnIndex(context);
    this.validateWeights(weights, context);
    const config = this.options.getCalibrationConfig(context);
    validateConfig(config, context);
    if (trainingDraws.length < config.minTreino) throw new Error(`[CP-28-D Predictive] Histórico prévio insuficiente: ${trainingDraws.length}.`);
    trainingDraws.forEach((draw, index) => assertDigitDraw(draw, `history[${index}]`));
    validationDraws.forEach((draw, index) => assertDigitDraw(draw, `validation[${index}]`));

    const history: TrainingDraw[] = trainingDraws.map(draw => ({ ...draw, numbers: [...draw.numbers] }));
    const scores: number[] = [];
    const drawEvidence: NonNullable<EvaluationResult['drawEvidence']>[number][] = [];
    for (let index = 0; index < validationDraws.length; index += 1) {
      const target = validationDraws[index];
      // A previsão é calculada antes de inserir o resultado-alvo no histórico.
      const brain = new AdaptiveBrain(history.map(draw => [...draw.numbers]), {
        maxNumero: 9, incluirZero: true,
        topPatternsCount: config.topPatternsCount,
        numbersPerPattern: config.numbersPerPattern,
        recentWindow: config.recentWindow
      }, weights);
      const ranked = brain.calcularScores().sort((a, b) => b.score - a.score || a.numero - b.numero);
      if (ranked.length !== 10 || new Set(ranked.map(item => item.numero)).size !== 10) {
        throw new Error('[CP-28-D Predictive] Scorer não retornou domínio completo de dez dígitos.');
      }
      const hits = ranked[0].numero === target.numbers[0] ? 1 : 0;
      scores.push(hits);
      drawEvidence.push({ contest: target.contest, date: target.date, hits });
      history.push({ ...target, numbers: [...target.numbers] });
    }
    return {
      evaluatedDraws: scores.length,
      meanHits: scores.reduce((sum, value) => sum + value, 0) / scores.length,
      scores,
      drawEvidence,
      metricProvenance: { ...METRIC_PROVENANCE }
    };
  }

  validateWeights(weights: PredictiveScoringWeights, context: TrainingContext): void {
    columnIndex(context);
    validarPredictiveScoringWeights(weights);
  }

  getCampaignConfig(context: TrainingContext): TrainingCampaignConfig {
    columnIndex(context);
    const config = this.options.getCampaignConfig(context);
    if (!config || !Number.isFinite(config.trainingFraction) || !Number.isInteger(config.minValidationDraws) ||
        !Number.isFinite(config.minAbsoluteGain) || !Number.isInteger(config.minimumStabilityDrawsPerWindow ?? 10)) {
      throw new Error(`[CP-28-D Predictive] Configuração de campanha ausente/inválida para ${context.period}|${context.column}.`);
    }
    return { ...config };
  }

  getChanceBaselineConfig(context: TrainingContext): HypergeometricBaselineConfig {
    columnIndex(context);
    return { ...CHANCE_BASELINE };
  }
}

export function createSuperSetePredictiveConfirmatoryAdapter(
  options: SuperSetePredictiveConfirmatoryAdapterOptions
): SuperSetePredictiveConfirmatoryAdapter {
  return new SuperSetePredictiveConfirmatoryAdapter(options);
}
