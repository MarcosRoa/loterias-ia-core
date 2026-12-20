// ============================================
// CAMINHO: src/ai/services/DuplaSenaIndependentEngineTraining.ts
// DATA: 27/11/2026
// MOTIVO: Executar treinamento e avaliação independentes por motor, período e sorteio na Dupla Sena.
// RESPONSABILIDADE: Orquestrar adaptadores nativos já registrados sem substituir seus algoritmos ou criar um sistema paralelo de pesos.
// INTEGRAÇÕES: TrainingDatasetFactory; DuplaSenaIndependentDataset; TrainingJobFactory; TrainingCampaign.
// CONTRATOS: Cada chamada train/evaluate recebe somente um sorteio; identidade inclui drawNumber; ausência de adaptador ou histórico suficiente é falha explícita.
// RESTRIÇÕES: Não publica pesos, não cria autorização, não ativa motores e não presume vantagem preditiva.
// ============================================

import { PERIOD_KEYS, PeriodKey, normalizePeriod } from '../config/periods';
import { NativeTrainingAdapter } from './TrainingJobFactory';
import { TrainingDatasetFactory, TrainingDatasetLoader, TrainingDraw, TrainingDatasetReport } from './TrainingDatasetFactory';
import { TrainingContext, EvaluationResult } from './TrainingCampaign';
import { splitDuplaSenaDrawDatasets } from './DuplaSenaIndependentDataset';
import { DUPLA_SENA_ENGINE_IDS, DuplaSenaEngineId } from './DuplaSenaIndependentTrainingPlan';

export interface DuplaSenaEngineTrainingResult {
  key: string;
  engine: DuplaSenaEngineId;
  period: PeriodKey;
  drawNumber: 1 | 2;
  datasetHash: string;
  trainingDraws: number;
  validationDraws: number;
  weights: unknown;
  evaluation: EvaluationResult;
}

export interface DuplaSenaEngineTrainingReport {
  requested: 108;
  completed: number;
  failed: number;
  results: DuplaSenaEngineTrainingResult[];
  failures: Array<{ key: string; reason: string }>;
}

function splitChronologically(draws: readonly TrainingDraw[]): { training: TrainingDraw[]; validation: TrainingDraw[] } {
  if (draws.length < 10) throw new Error(`[DuplaSenaIndependentEngineTraining] Histórico insuficiente: ${draws.length}; mínimo 10.`);
  const validationCount = Math.max(2, Math.floor(draws.length * 0.2));
  const training = draws.slice(0, draws.length - validationCount);
  const validation = draws.slice(training.length);
  if (training.length < 8 || validation.length < 2) throw new Error('[DuplaSenaIndependentEngineTraining] Partição temporal insuficiente.');
  if (training[training.length - 1].date >= validation[0].date) throw new Error('[DuplaSenaIndependentEngineTraining] Treino e validação não estão temporalmente separados.');
  return { training: [...training], validation: [...validation] };
}

function assertDrawIsolation(draws: readonly TrainingDraw[], drawNumber: 1 | 2): void {
  if (draws.some(draw => draw.drawNumber !== drawNumber)) {
    throw new Error(`[DuplaSenaIndependentEngineTraining] Dataset contaminado: esperado somente sorteio ${drawNumber}.`);
  }
}

/** Executa os nove adaptadores fornecidos, em seis períodos e nos dois sorteios. */
export function executeDuplaSenaIndependentEngineTraining(options: {
  referenceDate: Date;
  adapters: ReadonlyMap<string, NativeTrainingAdapter<unknown>>;
  loader?: TrainingDatasetLoader;
  periods?: readonly (string | number)[];
}): DuplaSenaEngineTrainingReport {
  if (!(options?.referenceDate instanceof Date) || Number.isNaN(options.referenceDate.getTime())) throw new Error('[DuplaSenaIndependentEngineTraining] referenceDate inválida.');
  if (!(options.adapters instanceof Map)) throw new Error('[DuplaSenaIndependentEngineTraining] adapters deve ser um Map de adaptadores reais.');
  const periods = (options.periods ?? [...PERIOD_KEYS]).map(normalizePeriod);
  if (periods.length !== 6 || new Set(periods).size !== 6 || PERIOD_KEYS.some(period => !periods.includes(period))) throw new Error('[DuplaSenaIndependentEngineTraining] A execução completa exige os seis períodos oficiais.');

  const report: DuplaSenaEngineTrainingReport = { requested: 108, completed: 0, failed: 0, results: [], failures: [] };
  for (const period of PERIOD_KEYS) {
    let dataset: TrainingDatasetReport;
    try { dataset = TrainingDatasetFactory.criar('duplasena', period, options.referenceDate, options.loader); }
    catch (error) {
      for (const engine of DUPLA_SENA_ENGINE_IDS) for (const drawNumber of [1, 2] as const) {
        const key = `duplasena|${period}|${engine}|${drawNumber}`;
        report.failures.push({ key, reason: error instanceof Error ? error.message : String(error) });
      }
      continue;
    }
    const separated = splitDuplaSenaDrawDatasets(dataset.draws);
    for (const engine of DUPLA_SENA_ENGINE_IDS) {
      const adapter = options.adapters.get(engine);
      for (const drawNumber of [1, 2] as const) {
        const key = `duplasena|${period}|${engine}|${drawNumber}`;
        try {
          if (!adapter) throw new Error(`Adaptador especializado ausente para ${engine}.`);
          if (adapter.engine !== engine) throw new Error(`Identidade do adaptador divergente: ${adapter.engine}.`);
          const draws = drawNumber === 1 ? separated.first : separated.second;
          assertDrawIsolation(draws, drawNumber);
          const partition = splitChronologically(draws);
          const context: TrainingContext = {
            lottery: 'duplasena', period, engine, drawNumber,
            dataset: {
              period, referenceDate: dataset.referenceDate, startDate: dataset.startDate,
              endDate: dataset.endDate, sourceDraws: dataset.sourceDraws,
              selectedDraws: draws.length, firstDate: draws[0].date,
              lastDate: draws[draws.length - 1].date,
              datasetHash: drawNumber === 1 ? separated.firstDatasetHash : separated.secondDatasetHash
            }
          };
          if (adapter.supports && !adapter.supports(context)) throw new Error(adapter.getUnsupportedReason?.(context) ?? `Adaptador ${engine} não suporta contexto Dupla Sena/sorteio ${drawNumber}.`);
          const weights = adapter.train(partition.training, context);
          adapter.validateWeights(weights, context);
          const evaluation = adapter.evaluate(partition.validation, weights, context, partition.training);
          if (evaluation.evaluatedDraws !== partition.validation.length) throw new Error('Quantidade avaliada diverge da janela de validação.');
          report.results.push({ key, engine, period, drawNumber, datasetHash: context.dataset!.datasetHash!, trainingDraws: partition.training.length, validationDraws: partition.validation.length, weights, evaluation });
          report.completed += 1;
        } catch (error) {
          report.failures.push({ key, reason: error instanceof Error ? error.message : String(error) });
        }
      }
    }
  }
  report.failed = report.failures.length;
  if (report.completed + report.failed !== report.requested) throw new Error('[DuplaSenaIndependentEngineTraining] A contabilidade da matriz 108 está inconsistente.');
  return report;
}
