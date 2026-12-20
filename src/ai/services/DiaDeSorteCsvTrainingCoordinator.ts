/**
 * CAMINHO: src/ai/services/DiaDeSorteCsvTrainingCoordinator.ts
 * DATA: 03/12/2026
 * MOTIVO: Ligar atualização do CSV Dia de Sorte ao treinamento independente de 108 contextos.
 * RESPONSABILIDADE: Detectar mudanças normalizadas, treinar main/month, persistir candidatos e confirmar snapshot estável.
 * SEGURANÇA: Nunca publica, promove ou ativa pesos automaticamente.
 */
import path from 'node:path';
import type { TrainingDatasetLoader } from './TrainingDatasetFactory';
import { CsvTrainingUpdateDetector, type CsvTrainingUpdateRunResult } from './CsvTrainingUpdateDetector';
import { DiaDeSorteIndependentTraining, type DiaDeSorteTrainingReport } from './DiaDeSorteIndependentTraining';
import { DiaDeSorteCandidateArtifactStore } from './DiaDeSorteCandidateArtifactStore';

export interface DiaDeSorteCsvTrainingCoordinatorOptions {
  csvDirectory?: string;
  stateFilePath?: string;
  candidateArtifactRoot?: string;
  loader?: TrainingDatasetLoader;
  now?: () => Date;
  train?: (loader?: TrainingDatasetLoader) => DiaDeSorteTrainingReport;
  persist?: (report: DiaDeSorteTrainingReport, trainedAt: string) => { runId:string; persisted:number; skippedUnchanged:boolean; manifestPath:string };
}
export interface DiaDeSorteCsvTrainingCoordinatorResult extends CsvTrainingUpdateRunResult {
  trainingReport: DiaDeSorteTrainingReport | null;
  candidatePersistence: { runId:string; persisted:number; skippedUnchanged:boolean; manifestPath:string } | null;
}

export class DiaDeSorteCsvTrainingCoordinator {
  private readonly detector: CsvTrainingUpdateDetector;
  private readonly loader?: TrainingDatasetLoader;
  private readonly now: () => Date;
  private readonly train: (loader?: TrainingDatasetLoader) => DiaDeSorteTrainingReport;
  private readonly persist: (report: DiaDeSorteTrainingReport, trainedAt: string) => { runId:string; persisted:number; skippedUnchanged:boolean; manifestPath:string };

  constructor(options: DiaDeSorteCsvTrainingCoordinatorOptions = {}) {
    this.loader = options.loader;
    this.now = options.now ?? (() => new Date());
    this.train = options.train ?? (loader => DiaDeSorteIndependentTraining.executar({ loader }));
    const store = new DiaDeSorteCandidateArtifactStore(options.candidateArtifactRoot ?? path.join(process.cwd(),'artifacts','training','diadesorte','candidates'));
    this.persist = options.persist ?? ((report, trainedAt) => store.persist(report, trainedAt));
    this.detector = new CsvTrainingUpdateDetector({
      lotteries:['diadesorte'], csvDirectory:options.csvDirectory,
      stateFilePath:options.stateFilePath, loader:this.loader, now:this.now
    });
  }

  async run(): Promise<DiaDeSorteCsvTrainingCoordinatorResult> {
    let trainingReport: DiaDeSorteTrainingReport | null = null;
    let candidatePersistence: DiaDeSorteCsvTrainingCoordinatorResult['candidatePersistence'] = null;
    const result = await this.detector.runIfChanged(({ snapshot, changes }) => {
      const changed = changes.filter(change => change.requiresTraining);
      if (changed.length !== 1 || changed[0].lottery !== 'diadesorte') {
        throw new Error('[DiaDeSorteCsvTrainingCoordinator] O escopo deve conter somente Dia de Sorte alterado.');
      }
      const report = this.train(this.loader);
      if (report.lottery !== 'diadesorte' || report.requested !== 108 || report.candidates.length !== 108) {
        throw new Error('[DiaDeSorteCsvTrainingCoordinator] Treinamento não cobriu os 108 contextos exigidos.');
      }
      const snapshotFile = snapshot.files.find(file => file.lottery === 'diadesorte');
      if (!snapshotFile || report.sourceDatasetHash !== snapshotFile.datasetHash) {
        throw new Error('[DiaDeSorteCsvTrainingCoordinator] Fingerprint do treinamento diverge do snapshot CSV detectado.');
      }
      const trainedAt = this.now().toISOString();
      const persisted = this.persist(report, trainedAt);
      if (!persisted.manifestPath || !persisted.runId) {
        throw new Error('[DiaDeSorteCsvTrainingCoordinator] Persistência dos candidatos não confirmou manifesto e runId.');
      }
      trainingReport = report;
      candidatePersistence = persisted;
      return { runId:persisted.runId, status:'completed' as const, failedJobs:0 };
    });
    return { ...result, trainingReport, candidatePersistence };
  }
}
