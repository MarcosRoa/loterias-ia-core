// CP-28-D — Execução e persistência da campanha confirmatória do Super Sete.
// Persiste candidatos/evidências em artifacts; nunca grava diretamente nos pesos operacionais.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { TrainingDatasetLoader } from './TrainingDatasetFactory';
import type { SuperSetePredictiveConfirmatoryAdapterOptions } from './SuperSetePredictiveConfirmatoryAdapter';
import { createSuperSetePredictiveConfirmatoryAdapter } from './SuperSetePredictiveConfirmatoryAdapter';
import { prepareSuperSeteConfirmatoryCampaigns } from './SuperSeteConfirmatoryCampaignFactory';
import { TrainingPipeline } from './TrainingPipeline';
import { fingerprintDataset } from './DatasetFingerprint';
import { GLOBAL_WEIGHT_ENGINES } from './GlobalProvisionalWeightCatalog';

export interface SuperSeteConfirmatoryCampaignRunOptions extends SuperSetePredictiveConfirmatoryAdapterOptions {
  referenceDate: Date;
  loader?: TrainingDatasetLoader;
  now?: () => Date;
  outputRoot?: string;
}

export interface SuperSeteConfirmatoryCampaignRunResult {
  runId: string;
  outputPath: string;
  outputSha256: string;
  preparation: ReturnType<typeof prepareSuperSeteConfirmatoryCampaigns>;
  pipeline: ReturnType<typeof TrainingPipeline.executar>;
  operationalWeightsModified: false;
  enginesWithNativeAdapter: string[];
  enginesStillMissing: string[];
}

export function runSuperSetePredictiveConfirmatoryCampaign(
  options: SuperSeteConfirmatoryCampaignRunOptions
): SuperSeteConfirmatoryCampaignRunResult {
  if (!options || !(options.referenceDate instanceof Date) || Number.isNaN(options.referenceDate.getTime())) {
    throw new Error('[CP-28-D] referenceDate válida é obrigatória.');
  }
  const now = options.now ?? (() => new Date());
  const adapter = createSuperSetePredictiveConfirmatoryAdapter(options);
  const adapters = new Map([[adapter.engine, adapter]]);
  const preparation = prepareSuperSeteConfirmatoryCampaigns({
    referenceDate: options.referenceDate,
    adapters,
    loader: options.loader,
    now
  });
  if (preparation.prepared === 0) throw new Error('[CP-28-D] Nenhum job Predictive elegível; execução confirmatória não iniciada.');

  const pipeline = TrainingPipeline.executar(preparation.jobs, now, preparation.family);
  const runId = `cp28d-${now().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}`;
  const outputRoot = path.resolve(options.outputRoot ?? path.join(process.cwd(), 'artifacts', 'training', 'supersete', 'confirmatory-campaigns'));
  fs.mkdirSync(outputRoot, { recursive: true });
  const outputPath = path.join(outputRoot, `${runId}.json`);
  const payload = {
    schemaVersion: '1.0.0',
    runId,
    createdAt: now().toISOString(),
    lottery: 'supersete',
    referenceDate: options.referenceDate.toISOString(),
    frozenFamily: preparation.family,
    coverage: preparation.coverage,
    pipeline,
    operationalWeightsModified: false
  };
  const bytes = Buffer.from(JSON.stringify(payload, null, 2) + '\n', 'utf8');
  const temporaryPath = `${outputPath}.tmp`;
  fs.writeFileSync(temporaryPath, bytes, { flag: 'wx' });
  fs.renameSync(temporaryPath, outputPath);
  const outputSha256 = createHash('sha256').update(bytes).digest('hex');
  const manifestPath = path.join(outputRoot, `${runId}.manifest.json`);
  fs.writeFileSync(manifestPath, JSON.stringify({ schemaVersion: '1.0.0', runId, artifact: path.basename(outputPath), sha256: outputSha256, familyHash: preparation.family.familyHash, datasetFamilyHash: fingerprintDataset(preparation.family.hypotheses.map(item => ({ key: item.key, datasetHash: item.datasetHash }))) }, null, 2) + '\n', { flag: 'wx' });

  return {
    runId,
    outputPath,
    outputSha256,
    preparation,
    pipeline,
    operationalWeightsModified: false,
    enginesWithNativeAdapter: ['predictive'],
    enginesStillMissing: GLOBAL_WEIGHT_ENGINES.filter(engine => engine !== 'predictive')
  };
}
