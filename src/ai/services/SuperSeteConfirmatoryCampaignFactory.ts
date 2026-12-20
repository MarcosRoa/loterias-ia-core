// CP-28-C — Prepara campanhas confirmatórias CP-5/CP-6 para cada contexto posicional do Super Sete.
// Não treina, não aprova, não publica e não altera pesos operacionais.
import { PERIOD_KEYS, normalizePeriod } from '../config/periods';
import { fingerprintDataset } from './DatasetFingerprint';
import { buildFrozenHypothesisFamily, FrozenHypothesisFamilyManifest } from './HypothesisFamilyStore';
import { HypergeometricBaselineConfig } from './HypergeometricBaseline';
import { NativeTrainingAdapter } from './TrainingJobFactory';
import { TrainingContext } from './TrainingCampaign';
import { TrainingJob } from './TrainingPipeline';
import { TrainingDatasetFactory, TrainingDatasetLoader, TrainingDraw } from './TrainingDatasetFactory';
import { PeriodContext } from '../../services/PeriodContext';
import { GLOBAL_WEIGHT_ENGINES } from './GlobalProvisionalWeightCatalog';

export type SuperSeteColumn = 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6' | 'C7';
const COLUMNS: readonly SuperSeteColumn[] = ['C1','C2','C3','C4','C5','C6','C7'];
const SUPERSETE_CHANCE_BASELINE: HypergeometricBaselineConfig = Object.freeze({ populationSize: 10, drawnNumbers: 1, selectedNumbers: 1 });

export interface SuperSeteConfirmatoryCoverageEntry {
  key: string;
  status: 'prepared' | 'insufficient-history' | 'missing-adapter' | 'unsupported-adapter' | 'preparation-failed';
  reason?: string;
}
export interface SuperSeteConfirmatoryCampaignPreparation<TWeights = unknown> {
  jobs: TrainingJob<TrainingDraw, TWeights>[];
  family: FrozenHypothesisFamilyManifest;
  requested: 378;
  prepared: number;
  insufficientHistory: number;
  failures: SuperSeteConfirmatoryCoverageEntry[];
  coverage: SuperSeteConfirmatoryCoverageEntry[];
}

function asColumnDraws(draws: readonly TrainingDraw[], columnIndex: number): TrainingDraw[] {
  return draws.map((draw) => {
    if (!Array.isArray(draw.numbers) || draw.numbers.length !== 7 || draw.numbers.some(n => !Number.isInteger(n) || n < 0 || n > 9)) {
      throw new Error(`[CP-28-C] Concurso ${draw.contest} não contém exatamente sete dígitos válidos de 0 a 9.`);
    }
    return { ...draw, numbers: [draw.numbers[columnIndex]], extras: { source: 'supersete-positional', column: COLUMNS[columnIndex], digit: draw.numbers[columnIndex] } };
  });
}

function assertChanceBaseline(config: HypergeometricBaselineConfig | undefined, key: string): HypergeometricBaselineConfig {
  if (!config || config.populationSize !== 10 || config.drawnNumbers !== 1 || config.selectedNumbers !== 1) {
    throw new Error(`[CP-28-C] ${key}: baseline matemático deve representar 1 dígito escolhido entre 10 possibilidades.`);
  }
  return { ...config };
}

/**
 * Recebe os nove adaptadores nativos compartilhados. Cada adaptador precisa declarar
 * supports(context) para Super Sete e operar sobre TrainingDraws de um único dígito.
 * A coluna faz parte da identidade, do contexto e do fingerprint do dataset.
 */
export function prepareSuperSeteConfirmatoryCampaigns<TWeights = unknown>(options: {
  referenceDate: Date;
  adapters: ReadonlyMap<string, NativeTrainingAdapter<any>>;
  loader?: TrainingDatasetLoader;
  now?: () => Date;
}): SuperSeteConfirmatoryCampaignPreparation<TWeights> {
  if (!(options.referenceDate instanceof Date) || Number.isNaN(options.referenceDate.getTime())) throw new Error('[CP-28-C] referenceDate inválida.');
  if (!options.adapters || typeof options.adapters.get !== 'function') throw new Error('[CP-28-C] adapters deve implementar Map-like get().');

  const jobs: TrainingJob<TrainingDraw, TWeights>[] = [];
  const coverage: SuperSeteConfirmatoryCoverageEntry[] = [];
  const hypotheses: Array<{ key: string; lottery: string; period: string; engine: string; column: SuperSeteColumn; datasetHash: string; chanceBaseline: HypergeometricBaselineConfig }> = [];
  const eligiblePeriods: string[] = [];
  const engines = [...GLOBAL_WEIGHT_ENGINES].sort();
  const periods = [...PERIOD_KEYS].map(normalizePeriod);

  for (const period of periods) {
    let dataset;
    try {
      dataset = TrainingDatasetFactory.criar('supersete', period, options.referenceDate, options.loader);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      for (const engine of engines) for (const column of COLUMNS) coverage.push({ key: `supersete|${period}|${engine}|${column}`, status: 'preparation-failed', reason });
      continue;
    }
    if (dataset.eligibility === 'insufficient-history' || dataset.eligibility === 'insufficient-data') {
      for (const engine of engines) for (const column of COLUMNS) coverage.push({ key: `supersete|${period}|${engine}|${column}`, status: 'insufficient-history', reason: `Período ${period} indisponível para o histórico carregado.` });
      continue;
    }
    eligiblePeriods.push(period);

    for (const engine of engines) {
      const adapter = options.adapters.get(engine);
      for (let columnIndex = 0; columnIndex < COLUMNS.length; columnIndex++) {
        const column = COLUMNS[columnIndex];
        const key = `supersete|${period}|${engine}|${column}`;
        try {
          const columnDraws = asColumnDraws(dataset.draws, columnIndex);
          if (columnDraws.length < 16) throw new Error(`Amostra insuficiente para campanha confirmatória: ${columnDraws.length} concursos.`);
          const datasetHash = fingerprintDataset({ lottery: 'supersete', period, column, draws: columnDraws.map(draw => ({ contest: draw.contest, date: draw.date, numbers: draw.numbers })) });
          const chanceBaseline = assertChanceBaseline(adapter?.getChanceBaselineConfig?.({ lottery: 'supersete', period, engine, column }) ?? SUPERSETE_CHANCE_BASELINE, key);
          // Toda hipótese elegível é congelada antes dos resultados, inclusive motores sem adaptador.
          // Ausência de job permanece como p=1 no denominador confirmatório; não reduz a família após observar resultados.
          hypotheses.push({ key, lottery: 'supersete', period, engine, column, datasetHash, chanceBaseline });
          const context: TrainingContext = { lottery: 'supersete', period, engine, column, dataset: {
            period, referenceDate: dataset.referenceDate, startDate: dataset.startDate, endDate: dataset.endDate,
            sourceDraws: dataset.sourceDraws, selectedDraws: columnDraws.length,
            firstDate: columnDraws[0]?.date ?? null, lastDate: columnDraws[columnDraws.length - 1]?.date ?? null,
            datasetHash
          } };
          if (!adapter) throw Object.assign(new Error(`Adaptador compartilhado ausente: ${engine}.`), { code: 'missing-adapter' });
          if (adapter.engine.trim().toLowerCase() !== engine || adapter.evaluationProtocol !== 'expanding-window') throw new Error(`Contrato/identidade do adaptador inválido: ${engine}.`);
          if (!adapter.supports || !adapter.supports(context)) throw Object.assign(new Error(adapter.getUnsupportedReason?.(context) ?? `Adaptador ${engine} não declara suporte posicional ao Super Sete ${column}.`), { code: 'unsupported-adapter' });
          const baselineWeights = adapter.getBaseline(context);
          const config = adapter.getCampaignConfig(context);
          const adapterBaseline = assertChanceBaseline(adapter.getChanceBaselineConfig?.(context), key);
          if (JSON.stringify(adapterBaseline) !== JSON.stringify(chanceBaseline)) throw new Error(`Baseline do adaptador diverge do baseline congelado: ${key}.`);
          const callbacks = {
            evaluationProtocol: adapter.evaluationProtocol,
            train: (trainingDraws: readonly TrainingDraw[], ctx: TrainingContext) => adapter.train(trainingDraws, ctx),
            evaluate: (validationDraws: readonly TrainingDraw[], weights: TWeights, ctx: TrainingContext, trainingDraws?: readonly TrainingDraw[]) => adapter.evaluate(validationDraws, weights, ctx, trainingDraws),
            validateWeights: (weights: TWeights, ctx: TrainingContext) => adapter.validateWeights(weights, ctx),
            chanceBaseline
          };
          jobs.push({ context, draws: columnDraws, baselineWeights, config, callbacks });
          coverage.push({ key, status: 'prepared' });
        } catch (error) {
          const code = (error as { code?: string })?.code;
          coverage.push({ key, status: code === 'missing-adapter' ? 'missing-adapter' : code === 'unsupported-adapter' ? 'unsupported-adapter' : 'preparation-failed', reason: error instanceof Error ? error.message : String(error) });
        }
      }
    }
  }

  if (!hypotheses.length) throw new Error('[CP-28-C] Nenhuma hipótese elegível pôde ser congelada; nenhum treinamento deve ser iniciado.');
  const frozenAt = (options.now ?? (() => new Date()))().toISOString();
  const family = buildFrozenHypothesisFamily({ frozenAt, referenceDate: PeriodContext.formatDate(PeriodContext.normalizeReferenceDate(options.referenceDate)), scope: { lotteries: ['supersete'], periods: [...new Set(eligiblePeriods)].sort(), engines }, hypotheses });
  const keys = new Set(jobs.map(job => `${job.context.lottery}|${job.context.period}|${job.context.engine}|${job.context.column}`));
  if (keys.size !== jobs.length || jobs.some(job => !hypotheses.some(item => item.key === `${job.context.lottery}|${job.context.period}|${job.context.engine}|${job.context.column}`))) throw new Error('[CP-28-C] Duplicidade ou job fora da família congelada.');
  return { jobs, family, requested: 378, prepared: jobs.length, insufficientHistory: coverage.filter(item => item.status === 'insufficient-history').length, failures: coverage.filter(item => item.status !== 'prepared'), coverage };
}
