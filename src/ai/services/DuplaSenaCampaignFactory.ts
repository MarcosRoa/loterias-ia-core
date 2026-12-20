// ============================================
// CAMINHO: src/ai/services/DuplaSenaCampaignFactory.ts
// DATA: 27/11/2026
// MOTIVO: Preparar as 108 campanhas oficiais da Dupla Sena com identidade de sorteio e família Holm congelada antes da execução.
// RESPONSABILIDADE: Construir jobs compatíveis com TrainingPipeline a partir dos nove adaptadores nativos e dos datasets separados.
// INTEGRAÇÕES: TrainingJobFactory contracts; TrainingPipeline; TrainingCampaign; HypothesisFamilyStore; DuplaSenaIndependentDataset.
// CONTRATOS: Uma hipótese por motor/período/sorteio; baseline e hash próprios; nenhum job mistura os sorteios.
// RESTRIÇÕES: Não executa treino, não publica pesos, não cria autorização humana e não ativa motores.
// ============================================

import { PERIOD_KEYS, normalizePeriod } from '../config/periods';
import { NativeTrainingAdapter } from './TrainingJobFactory';
import { TrainingJob } from './TrainingPipeline';
import { TrainingContext } from './TrainingCampaign';
import { TrainingDatasetFactory, TrainingDatasetLoader, TrainingDraw } from './TrainingDatasetFactory';
import { splitDuplaSenaDrawDatasets } from './DuplaSenaIndependentDataset';
import { DUPLA_SENA_ENGINE_IDS } from './DuplaSenaIndependentTrainingPlan';
import { buildFrozenHypothesisFamily, FrozenHypothesisFamilyManifest } from './HypothesisFamilyStore';

export interface DuplaSenaCampaignPreparation {
  jobs: TrainingJob<TrainingDraw, unknown>[];
  family: FrozenHypothesisFamilyManifest;
  requested: 108;
  prepared: number;
  failures: Array<{ key: string; reason: string }>;
}

export function prepareDuplaSenaCampaigns(options: {
  referenceDate: Date;
  adapters: ReadonlyMap<string, NativeTrainingAdapter<unknown>>;
  loader?: TrainingDatasetLoader;
  now?: () => Date;
}): DuplaSenaCampaignPreparation {
  if (!(options.referenceDate instanceof Date) || Number.isNaN(options.referenceDate.getTime())) throw new Error('[DuplaSenaCampaignFactory] referenceDate inválida.');
  if (!(options.adapters instanceof Map)) throw new Error('[DuplaSenaCampaignFactory] adapters deve ser Map.');
  const engines = [...DUPLA_SENA_ENGINE_IDS].sort();
  const periods = [...PERIOD_KEYS];
  const jobs: TrainingJob<TrainingDraw, unknown>[] = [];
  const hypotheses: Array<{ key: string; lottery: string; period: string; engine: string; drawNumber: 1 | 2; datasetHash: string; chanceBaseline: NonNullable<ReturnType<NonNullable<NativeTrainingAdapter<unknown>['getChanceBaselineConfig']>>> }> = [];
  const failures: Array<{ key: string; reason: string }> = [];

  for (const periodValue of periods) {
    const period = normalizePeriod(periodValue);
    let dataset;
    try { dataset = TrainingDatasetFactory.criar('duplasena', period, options.referenceDate, options.loader); }
    catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      for (const engine of engines) for (const drawNumber of [1, 2] as const) failures.push({ key: `duplasena|${period}|${engine}|${drawNumber}`, reason });
      continue;
    }
    const separated = splitDuplaSenaDrawDatasets(dataset.draws);
    for (const engine of engines) {
      const adapter = options.adapters.get(engine);
      for (const drawNumber of [1, 2] as const) {
        const key = `duplasena|${period}|${engine}|${drawNumber}`;
        try {
          if (!adapter) throw new Error(`Adaptador ausente: ${engine}.`);
          if (adapter.engine !== engine || adapter.evaluationProtocol !== 'expanding-window') throw new Error(`Contrato de adaptador inválido para ${engine}.`);
          const draws = drawNumber === 1 ? separated.first : separated.second;
          if (!draws.length || draws.some(draw => draw.drawNumber !== drawNumber)) throw new Error(`Dataset vazio/contaminado para sorteio ${drawNumber}.`);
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
          if (adapter.supports && !adapter.supports(context)) throw new Error(adapter.getUnsupportedReason?.(context) ?? `Motor ${engine} não suporta sorteio ${drawNumber}.`);
          const baselineWeights = adapter.getBaseline(context);
          const config = adapter.getCampaignConfig(context);
          const chanceBaseline = adapter.getChanceBaselineConfig?.(context);
          if (!chanceBaseline) throw new Error(`Baseline hipergeométrico ausente para ${key}.`);
          const callbacks = {
            evaluationProtocol: adapter.evaluationProtocol,
            train: (trainingDraws: readonly TrainingDraw[], ctx: TrainingContext) => adapter.train(trainingDraws, ctx),
            evaluate: (validationDraws: readonly TrainingDraw[], weights: unknown, ctx: TrainingContext, trainingDraws?: readonly TrainingDraw[]) => adapter.evaluate(validationDraws, weights, ctx, trainingDraws),
            validateWeights: (weights: unknown, ctx: TrainingContext) => adapter.validateWeights(weights, ctx),
            chanceBaseline
          };
          jobs.push({ context, draws, baselineWeights, config, callbacks });
          hypotheses.push({ key, lottery: 'duplasena', period, engine, drawNumber, datasetHash: context.dataset!.datasetHash!, chanceBaseline });
        } catch (error) {
          failures.push({ key, reason: error instanceof Error ? error.message : String(error) });
        }
      }
    }
  }

  if (hypotheses.length === 0) throw new Error('[DuplaSenaCampaignFactory] Nenhuma hipótese pôde ser congelada; campanha abortada.');
  const now = (options.now ?? (() => new Date()))();
  const family = buildFrozenHypothesisFamily({
    frozenAt: now.toISOString(),
    referenceDate: options.referenceDate.toISOString().slice(0, 10),
    scope: { lotteries: ['duplasena'], periods, engines },
    hypotheses
  });
  return { jobs, family, requested: 108, prepared: jobs.length, failures };
}
