// CP-28-F — Campanha confirmatória CP-28-E vinculada ao pré-registro de perfis.
// O runner persiste somente evidência/candidatos; promoção operacional permanece CP-28-A + CP-11.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { TrainingDatasetLoader } from './TrainingDatasetFactory';
import type { SuperSetePredictiveConfirmatoryAdapterOptions } from './SuperSetePredictiveConfirmatoryAdapter';
import { createSuperSetePredictiveConfirmatoryAdapter } from './SuperSetePredictiveConfirmatoryAdapter';
import { createSuperSeteNativeEngineConfirmatoryAdapters } from './SuperSeteNativeEngineConfirmatoryAdapter';
import { prepareSuperSeteConfirmatoryCampaigns } from './SuperSeteConfirmatoryCampaignFactory';
import { TrainingPipeline } from './TrainingPipeline';
import { fingerprintDataset } from './DatasetFingerprint';
import { GLOBAL_WEIGHT_ENGINES } from './GlobalProvisionalWeightCatalog';
import type { SuperSetePositionalWeightRegistry } from './SuperSetePositionalWeightRegistry';
import { SuperSeteConfirmatoryProfileRegistry } from './SuperSeteConfirmatoryProfileRegistry';

export interface SuperSeteAllEngineConfirmatoryCampaignOptions {
  referenceDate: Date;
  profileRegistry: SuperSeteConfirmatoryProfileRegistry;
  loader?: TrainingDatasetLoader;
  now?: () => Date;
  outputRoot?: string;
  registry?: Pick<SuperSetePositionalWeightRegistry, 'resolve'>;
}

export interface SuperSeteAllEngineConfirmatoryCampaignResult {
  runId: string;
  outputPath: string;
  outputSha256: string;
  preparation: ReturnType<typeof prepareSuperSeteConfirmatoryCampaigns<any>>;
  pipeline: ReturnType<typeof TrainingPipeline.executar<any, any>>;
  enginesWithNativeAdapter: string[];
  enginesStillMissing: string[];
  operationalWeightsModified: false;
  profileManifestHash: string;
}

export function runSuperSeteAllEngineConfirmatoryCampaign(
  options: SuperSeteAllEngineConfirmatoryCampaignOptions
): SuperSeteAllEngineConfirmatoryCampaignResult {
  if (!options || !(options.referenceDate instanceof Date) || Number.isNaN(options.referenceDate.getTime())) {
    throw new Error('[CP-28-E] referenceDate válida é obrigatória.');
  }
  const now = options.now ?? (() => new Date());
  if (!(options.profileRegistry instanceof SuperSeteConfirmatoryProfileRegistry) || typeof options.profileRegistry.getCampaignConfig !== 'function' ||
      typeof options.profileRegistry.getCalibrationConfig !== 'function' || !/^[a-f0-9]{64}$/i.test(options.profileRegistry.manifestHash)) {
    throw new Error('[CP-28-F] Campanha real exige registry CP-28-F pré-registrado com hash válido; callbacks avulsos não são aceitos.');
  }
  const getCampaignConfig = (context: import('./TrainingCampaign').TrainingContext) => options.profileRegistry.getCampaignConfig(context);
  const getCalibrationConfig = (context: import('./TrainingCampaign').TrainingContext) => options.profileRegistry.getCalibrationConfig(context);
  const adapters = createSuperSeteNativeEngineConfirmatoryAdapters({
    getCampaignConfig,
    registry: options.registry
  });
  const predictive = createSuperSetePredictiveConfirmatoryAdapter({ getCampaignConfig, getCalibrationConfig });
  adapters.set('predictive', predictive as any);

  if (adapters.size !== GLOBAL_WEIGHT_ENGINES.length || GLOBAL_WEIGHT_ENGINES.some(engine => !adapters.has(engine))) {
    throw new Error('[CP-28-E] Registro nativo incompleto: a campanha exige exatamente os nove motores compartilhados.');
  }

  const preparation = prepareSuperSeteConfirmatoryCampaigns<any>({
    referenceDate: options.referenceDate,
    adapters,
    loader: options.loader,
    now
  });
  if (preparation.prepared === 0) throw new Error('[CP-28-E] Nenhum job elegível; campanha não iniciada.');

  const pipeline = TrainingPipeline.executar(preparation.jobs, now, preparation.family);
  const runId = `cp28e-${now().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}`;
  const outputRoot = path.resolve(options.outputRoot ?? path.join(process.cwd(), 'artifacts', 'training', 'supersete', 'confirmatory-campaigns'));
  fs.mkdirSync(outputRoot, { recursive: true });
  const outputPath = path.join(outputRoot, `${runId}.json`);
  const payload = {
    schemaVersion: '1.0.0',
    runId,
    createdAt: now().toISOString(),
    lottery: 'supersete',
    referenceDate: options.referenceDate.toISOString(),
    engines: [...GLOBAL_WEIGHT_ENGINES],
    frozenFamily: preparation.family,
    coverage: preparation.coverage,
    pipeline,
    operationalWeightsModified: false,
    publicationPerformed: false,
    profileManifestHash: options.profileRegistry.manifestHash
  };
  const bytes = Buffer.from(JSON.stringify(payload, null, 2) + '\n', 'utf8');
  const temporaryPath = `${outputPath}.tmp`;
  fs.writeFileSync(temporaryPath, bytes, { flag: 'wx' });
  fs.renameSync(temporaryPath, outputPath);
  const outputSha256 = createHash('sha256').update(bytes).digest('hex');
  const manifestPath = path.join(outputRoot, `${runId}.manifest.json`);
  const manifest = {
    schemaVersion: '1.0.0', runId, artifact: path.basename(outputPath), sha256: outputSha256,
    familyHash: preparation.family.familyHash,
    datasetFamilyHash: fingerprintDataset(preparation.family.hypotheses.map(item => ({ key: item.key, datasetHash: item.datasetHash }))),
    profileManifestHash: options.profileRegistry.manifestHash
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });

  return {
    runId, outputPath, outputSha256, preparation, pipeline,
    enginesWithNativeAdapter: [...GLOBAL_WEIGHT_ENGINES], enginesStillMissing: [],
    operationalWeightsModified: false,
    profileManifestHash: options.profileRegistry.manifestHash
  };
}
