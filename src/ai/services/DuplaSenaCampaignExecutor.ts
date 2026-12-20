// ============================================
// CAMINHO: src/ai/services/DuplaSenaCampaignExecutor.ts
// DATA: 27/11/2026
// MOTIVO: Executar as 108 campanhas Dupla Sena somente após congelar e persistir a família estatística completa.
// RESPONSABILIDADE: Orquestrar HypothesisFamilyStore + TrainingPipeline e persistir relatório íntegro e imutável.
// INTEGRAÇÕES: DuplaSenaCampaignFactory; HypothesisFamilyStore; TrainingPipeline; DatasetFingerprint.
// CONTRATOS: Exige 108 jobs e 108 hipóteses; cada chave contém motor/período/sorteio; falhas permanecem na família Holm.
// RESTRIÇÕES: Não publica pesos, não abre holdout externo, não aprova perfis e não ativa motores.
// ============================================

import fs from 'node:fs';
import path from 'node:path';
import { fingerprintDataset } from './DatasetFingerprint';
import { DuplaSenaCampaignPreparation } from './DuplaSenaCampaignFactory';
import { HypothesisFamilyStore } from './HypothesisFamilyStore';
import { TrainingPipeline, TrainingPipelineReport } from './TrainingPipeline';
import { EnginePeriodCandidateArtifactStore, EnginePeriodCandidatePersistResult } from './EnginePeriodCandidateArtifactStore';
import { persistDuplaSenaCampaignCandidates } from './DuplaSenaCandidatePersistence';

export interface DuplaSenaCampaignExecutionArtifact<TWeights> {
  schemaVersion: '1.0.0';
  artifactType: 'duplasena-confirmatory-campaign-run';
  runId: string;
  generatedAt: string;
  familyFilePath: string;
  familyId: string;
  familyHash: string;
  manifestHash: string;
  requestedJobs: 108;
  executedJobs: number;
  publicationPerformed: false;
  report: TrainingPipelineReport<TWeights>;
  candidatePersistence?: { enabled: true; persistedContexts: number; results: EnginePeriodCandidatePersistResult[] };
  artifactHash: string;
}

export interface DuplaSenaCampaignExecutionResult<TWeights> {
  artifact: DuplaSenaCampaignExecutionArtifact<TWeights>;
  artifactFilePath: string;
}

function writeImmutableArtifact<T>(filePath: string, value: T): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const content = `${JSON.stringify(value, null, 2)}\n`;
  const descriptor = fs.openSync(filePath, 'wx', 0o600);
  try {
    fs.writeFileSync(descriptor, content, 'utf8');
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

/** Congela primeiro; somente depois inicia a execução integral da família. */
export function executeDuplaSenaCampaigns<TWeights>(
  preparation: DuplaSenaCampaignPreparation,
  options: {
    familyStore: HypothesisFamilyStore;
    artifactRoot: string;
    candidatePersistence?: {
      store: EnginePeriodCandidateArtifactStore;
      algorithmFingerprint: string;
      configurationFingerprint: string;
      profileFingerprintByKey: Readonly<Record<string, string>>;
    };
    now?: () => Date;
  }
): DuplaSenaCampaignExecutionResult<TWeights> {
  if (!preparation || !Array.isArray(preparation.jobs) || !Array.isArray(preparation.failures)) {
    throw new Error('[DuplaSenaCampaignExecutor] Preparação inválida.');
  }
  if (preparation.requested !== 108 || preparation.prepared !== 108 ||
      preparation.jobs.length !== 108 || preparation.family.hypotheses.length !== 108 ||
      preparation.failures.length !== 0) {
    throw new Error(`[DuplaSenaCampaignExecutor] Execução bloqueada: exigidos 108/108 jobs e hipóteses sem falhas; preparados=${preparation.jobs.length}, hipóteses=${preparation.family?.hypotheses?.length ?? 0}, falhas=${preparation.failures.length}.`);
  }

  const keys = preparation.jobs.map(job => {
    const context = job.context;
    if (context.lottery !== 'duplasena' || (context.drawNumber !== 1 && context.drawNumber !== 2)) {
      throw new Error('[DuplaSenaCampaignExecutor] Job fora da identidade Dupla Sena/sorteio.');
    }
    return `duplasena|${context.period}|${context.engine}|${context.drawNumber}`;
  });
  if (new Set(keys).size !== 108) {
    throw new Error('[DuplaSenaCampaignExecutor] Chaves de jobs duplicadas; execução abortada.');
  }

  const frozen = options.familyStore.freeze({
    frozenAt: preparation.family.frozenAt,
    referenceDate: preparation.family.referenceDate,
    scope: preparation.family.scope,
    hypotheses: preparation.family.hypotheses
  });
  if (frozen.manifest.familyHash !== preparation.family.familyHash ||
      frozen.manifest.manifestHash !== preparation.family.manifestHash) {
    throw new Error('[DuplaSenaCampaignExecutor] Manifesto persistido diverge da família preparada.');
  }

  const now = options.now ?? (() => new Date());
  const report = TrainingPipeline.executar(
    preparation.jobs,
    now,
    frozen.manifest
  ) as TrainingPipelineReport<TWeights>;
  if (report.totalJobs !== 108 || report.statisticalFamilySize !== 108 ||
      report.hypothesisFamilyId !== frozen.manifest.familyId ||
      report.hypothesisFamilyHash !== frozen.manifest.familyHash ||
      !report.confirmatoryHolmEvidence) {
    throw new Error('[DuplaSenaCampaignExecutor] Relatório não preservou cobertura/família confirmatória completa.');
  }

  const generatedAt = now().toISOString();
  const runId = `${frozen.manifest.familyId}-${generatedAt.replace(/[^0-9TZ]/g, '-')}`;
  const candidatePersistence = options.candidatePersistence
    ? {
        enabled: true as const,
        persistedContexts: 108,
        results: persistDuplaSenaCampaignCandidates(report, {
          store: options.candidatePersistence.store,
          runId,
          referenceDate: frozen.manifest.referenceDate,
          algorithmFingerprint: options.candidatePersistence.algorithmFingerprint,
          configurationFingerprint: options.candidatePersistence.configurationFingerprint,
          profileFingerprintByKey: options.candidatePersistence.profileFingerprintByKey,
          attemptedAt: generatedAt
        })
      }
    : undefined;
  const payload = {
    schemaVersion: '1.0.0' as const,
    artifactType: 'duplasena-confirmatory-campaign-run' as const,
    runId,
    generatedAt,
    familyFilePath: frozen.filePath,
    familyId: frozen.manifest.familyId,
    familyHash: frozen.manifest.familyHash,
    manifestHash: frozen.manifest.manifestHash,
    requestedJobs: 108 as const,
    executedJobs: report.totalJobs,
    publicationPerformed: false as const,
    report,
    ...(candidatePersistence ? { candidatePersistence } : {})
  };
  const artifact: DuplaSenaCampaignExecutionArtifact<TWeights> = {
    ...payload,
    artifactHash: fingerprintDataset(payload)
  };
  const artifactFilePath = path.join(options.artifactRoot, `${runId}.json`);
  writeImmutableArtifact(artifactFilePath, artifact);
  return { artifact, artifactFilePath };
}
