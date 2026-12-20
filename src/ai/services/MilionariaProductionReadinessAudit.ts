import { EngineRuntimeWeightResolver } from './EngineRuntimeWeightResolver';
import { TrainingDatasetFactory } from './TrainingDatasetFactory';
import { CsvLoader } from '../../services/CsvLoader';
import { fingerprintDataset } from './DatasetFingerprint';
import { GLOBAL_WEIGHT_ENGINES } from './GlobalProvisionalWeightCatalog';
import { PERIOD_KEYS } from '../config/periods';

export interface MilionariaRuntimeContextAudit {
  dimension: 'numbers' | 'trevo-1' | 'trevo-2'; engine: string; period: string;
  status: 'approved' | 'provisional' | 'insufficient-history' | 'insufficient-data'; source: string;
  datasetHash: string; weightDatasetHash: string | null;
  compatibility: 'compatible' | 'stale' | 'unbound-provisional' | 'not-applicable';
}
export interface MilionariaProductionReadinessReport {
  schemaVersion: '1.0.0'; lottery: 'milionaria'; generatedAt: string;
  currentDatasetHash: string; contests: number; contextsRequested: 162; contextsAudited: number;
  approved: number; provisional: number; stale: number; unboundProvisional: number; insufficientHistory: number; insufficientData: number;
  candidateArtifactsEligibleForRuntime: false;
  publicationPerformed: false; activationPerformed: false;
  productionReady: boolean; blockers: string[]; contexts: MilionariaRuntimeContextAudit[];
}

/** Auditoria somente leitura: candidatos CP-17D/17I não participam da resolução de runtime. */
export class MilionariaProductionReadinessAudit {
  static executar(): MilionariaProductionReadinessReport {
    const source = TrainingDatasetFactory.criar('milionaria', 'all', undefined, CsvLoader);
    const currentDatasetHash = fingerprintDataset({ lottery: 'milionaria', draws: source.draws });
    const resolver = new EngineRuntimeWeightResolver();
    const contexts: MilionariaRuntimeContextAudit[] = [];
    const blockers: string[] = [];
    const periodHashes = new Map<string, string>();
    const periodAvailability = new Map<string, 'eligible' | 'insufficient-history' | 'insufficient-data'>();
    for (const period of PERIOD_KEYS) {
      const dataset = period === 'all' ? source : TrainingDatasetFactory.criar('milionaria', period, undefined, CsvLoader);
      periodHashes.set(period, period === 'all' ? currentDatasetHash : dataset.datasetHash);
      periodAvailability.set(period, dataset.eligibility ?? 'eligible');
    }
    for (const dimension of ['numbers', 'trevo-1', 'trevo-2'] as const) {
      for (const engine of GLOBAL_WEIGHT_ENGINES) for (const period of PERIOD_KEYS) {
        const periodHash = periodHashes.get(period)!;
        const availability = periodAvailability.get(period) ?? 'eligible';
        if (availability !== 'eligible') {
          contexts.push({ dimension, engine, period, status: availability, source: 'period-unavailable',
            datasetHash: periodHash, weightDatasetHash: null, compatibility: 'not-applicable' });
          continue;
        }
        const resolved = resolver.resolve('milionaria', period, engine, undefined, dimension);
        const weightDatasetHash = resolved.metadata?.sourceDatasetHash ?? null;
        let compatibility: MilionariaRuntimeContextAudit['compatibility'];
        if (resolved.status === 'provisional') compatibility = 'unbound-provisional';
        else compatibility = weightDatasetHash === periodHash ? 'compatible' : 'stale';
        contexts.push({ dimension, engine, period, status: resolved.status, source: resolved.source,
          datasetHash: periodHash, weightDatasetHash, compatibility });
      }
    }
    const approved = contexts.filter(x => x.status === 'approved').length;
    const provisional = contexts.filter(x => x.status === 'provisional').length;
    const stale = contexts.filter(x => x.compatibility === 'stale').length;
    const unboundProvisional = contexts.filter(x => x.compatibility === 'unbound-provisional').length;
    const insufficientHistory = contexts.filter(x => x.status === 'insufficient-history').length;
    const insufficientData = contexts.filter(x => x.status === 'insufficient-data').length;
    if (contexts.length !== 162) blockers.push(`Matriz incompleta: ${contexts.length}/162 contextos.`);
    if (stale) blockers.push(`${stale} pesos aprovados possuem fingerprint divergente do CSV do período.`);
    if (unboundProvisional) blockers.push(`${unboundProvisional} pesos provisionais não possuem vínculo verificável com fingerprint do dataset.`);
    if (provisional) blockers.push(`${provisional} contextos ainda usam pesos provisionais, não pesos aprendidos e aprovados.`);
    return { schemaVersion: '1.0.0', lottery: 'milionaria', generatedAt: new Date().toISOString(),
      currentDatasetHash, contests: source.selectedDraws, contextsRequested: 162, contextsAudited: contexts.length,
      approved, provisional, stale, unboundProvisional, insufficientHistory, insufficientData, candidateArtifactsEligibleForRuntime: false,
      publicationPerformed: false, activationPerformed: false,
      productionReady: contexts.length === 162 && stale === 0 && provisional === 0 && unboundProvisional === 0,
      blockers, contexts };
  }
}
