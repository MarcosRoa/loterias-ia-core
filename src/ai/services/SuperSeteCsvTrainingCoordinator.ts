/** CP-19B — Orquestra CSV -> treino 378 contextos -> persistência -> snapshot estável. */
import path from 'node:path';
import type { TrainingDatasetLoader } from './TrainingDatasetFactory';
import { CsvLoader } from '../../services/CsvLoader';
import { PeriodContext } from '../../services/PeriodContext';
import { CsvTrainingUpdateDetector, type CsvTrainingUpdateDetectorOptions, type CsvTrainingUpdateRunResult } from './CsvTrainingUpdateDetector';
import { TrainingDatasetFactory } from './TrainingDatasetFactory';
import { fingerprintDataset } from './DatasetFingerprint';
import { SuperSeteIndependentTraining, SUPERSETE_TRAINING_RECIPE_VERSION, type SuperSeteTrainingReport } from './SuperSeteIndependentTraining';
import { SuperSeteCandidateArtifactStore } from './SuperSeteCandidateArtifactStore';
import { GLOBAL_WEIGHT_ENGINES } from './GlobalProvisionalWeightCatalog';
import { PERIOD_KEYS } from '../config/periods';
import { SuperSeteSequentialWalkForward, type SuperSeteSequentialReport } from './SuperSeteSequentialWalkForward';
import { SuperSeteLocalWeightPublisher, type PublishSuperSeteWeightsResult } from './SuperSeteLocalWeightPublisher';
import { SuperSeteSequentialCheckpointStore } from './SuperSeteSequentialCheckpointStore';

export interface SuperSeteCsvTrainingCoordinatorOptions {
  detector?: Pick<CsvTrainingUpdateDetectorOptions,'csvDirectory'|'stateFilePath'|'now'>;
  candidateArtifactRoot?: string;
  sequentialCheckpointPath?: string;
  loader?: TrainingDatasetLoader;
  referenceDate?: Date;
  now?: () => Date;
  train?: (input:{loader:TrainingDatasetLoader;referenceDate:Date}) => SuperSeteTrainingReport;
  persist?: (report:SuperSeteTrainingReport,trainedAt:string) => ReturnType<SuperSeteCandidateArtifactStore['persist']>;
  governance?: { enabled?: boolean; miniTrainingPublication?: boolean; publicationAuthorization?: { confirmed: true; confirmationText: 'PUBLICAR-PESOS-SUPERSETE' | 'APLICAR-MINI-TREINO-SUPERSETE' }; reportPath?: string; validate?: (input:{loader:TrainingDatasetLoader;referenceDate:Date}) => SuperSeteSequentialReport; publisher?: Pick<SuperSeteLocalWeightPublisher,'publish'|'rollback'> & Partial<Pick<SuperSeteLocalWeightPublisher,'publishMiniTrainingCandidates'>> };
}
export interface SuperSeteCsvTrainingCoordinatorResult extends CsvTrainingUpdateRunResult {
  trainingReport:SuperSeteTrainingReport|null;
  persistence:ReturnType<SuperSeteCandidateArtifactStore['persist']>|null;
  sequentialReport:SuperSeteSequentialReport|null;
  publication:PublishSuperSeteWeightsResult|null;
}

function assertMatrix(report:SuperSeteTrainingReport):void {
  const expected=new Set<string>();
  for(const period of PERIOD_KEYS) for(const engine of GLOBAL_WEIGHT_ENGINES) for(let column=1;column<=7;column++) expected.add(`supersete|${period}|${engine}|column-${column}`);
  const actual=new Set(report.candidates.map(c=>`supersete|${c.period}|${c.engine}|column-${c.column}`));
  if(report.lottery!=='supersete'||report.requested!==378||report.candidates.length!==378||actual.size!==378||[...expected].some(k=>!actual.has(k))) throw new Error('[SuperSeteCoordinator] Matriz deve conter exatamente 378 contextos únicos.');
  const insufficientHistory=report.candidates.filter(c=>c.status==='insufficient-history').length;
  const eligibleContexts=report.candidates.length-insufficientHistory;
  if(report.insufficientHistory!==insufficientHistory||report.eligibleContexts!==eligibleContexts) throw new Error('[SuperSeteCoordinator] Contadores de elegibilidade divergem da matriz 378.');
  if(report.publicationPerformed||report.activationPerformed) throw new Error('[SuperSeteCoordinator] Publicação/ativação automática proibida.');
  for(const c of report.candidates) if(!/^[a-f0-9]{64}$/i.test(c.evidence.datasetHash)) throw new Error(`[SuperSeteCoordinator] Fingerprint inválido: ${c.campaignId}`);
}
export class SuperSeteCsvTrainingCoordinator {
  private readonly loader:TrainingDatasetLoader;
  private readonly now:()=>Date;
  private readonly detectorOptions:SuperSeteCsvTrainingCoordinatorOptions['detector'];
  private readonly sequentialCheckpointPath?:string;
  private readonly explicitReferenceDate?:Date;
  private readonly train:NonNullable<SuperSeteCsvTrainingCoordinatorOptions['train']>;
  private readonly persist:NonNullable<SuperSeteCsvTrainingCoordinatorOptions['persist']>;
  private readonly candidateStore:SuperSeteCandidateArtifactStore;
  private readonly governance:NonNullable<SuperSeteCsvTrainingCoordinatorOptions['governance']>;
  constructor(options:SuperSeteCsvTrainingCoordinatorOptions={}) {
    this.loader=options.loader??CsvLoader;
    this.now=options.now??(()=>new Date());
    this.explicitReferenceDate=options.referenceDate ? PeriodContext.normalizeReferenceDate(options.referenceDate) : undefined;
    this.detectorOptions=options.detector;
    this.sequentialCheckpointPath=options.sequentialCheckpointPath;
    // Valida o histórico no construtor, mas não congela a referência temporal:
    // cada run() resolve a última data do CSV que estiver efetivamente carregado.
    if(!this.explicitReferenceDate) {
      const complete=this.loader.load('supersete','all');
      PeriodContext.resolveReferenceDate(complete.datas);
    }
    this.train=options.train??(({loader,referenceDate})=>SuperSeteIndependentTraining.executar({loader,referenceDate}));
    this.candidateStore=new SuperSeteCandidateArtifactStore(options.candidateArtifactRoot??path.join(process.cwd(),'artifacts','training','supersete','candidates'));
    this.persist=options.persist??((report,trainedAt)=>this.candidateStore.persist(report,trainedAt));
    this.governance=options.governance??{enabled:false};
  }
  async run():Promise<SuperSeteCsvTrainingCoordinatorResult> {
    const complete=this.loader.load('supersete','all');
    const referenceDate=this.explicitReferenceDate??PeriodContext.resolveReferenceDate(complete.datas);
    const detector=new CsvTrainingUpdateDetector({...this.detectorOptions,lotteries:['supersete'],loader:this.loader,referenceDate,now:this.now,trainingRecipeVersion:SUPERSETE_TRAINING_RECIPE_VERSION});
    let trainingReport:SuperSeteTrainingReport|null=null;
    let persistence:SuperSeteCsvTrainingCoordinatorResult['persistence']=null;
    let sequentialReport:SuperSeteSequentialReport|null=null;
    let publication:PublishSuperSeteWeightsResult|null=null;
    const publisher=this.governance.publisher??new SuperSeteLocalWeightPublisher();
    const hooks=this.governance.enabled?{
      beforeCommit:()=>{
        if(!trainingReport||!persistence)throw new Error('[SuperSeteCoordinator] Governança solicitada sem treinamento/persistência concluídos.');
        if(this.governance.miniTrainingPublication){
          if(this.governance.publicationAuthorization?.confirmed!==true||this.governance.publicationAuthorization.confirmationText!=='APLICAR-MINI-TREINO-SUPERSETE') return;
          if(!publisher.publishMiniTrainingCandidates)throw new Error('[SuperSeteCoordinator] Publicador não oferece o modo de mini-treino solicitado.');
          publication=publisher.publishMiniTrainingCandidates(trainingReport,this.candidateStore,{confirmationText:'APLICAR-MINI-TREINO-SUPERSETE'});
          return;
        }
        sequentialReport=this.governance.validate?this.governance.validate({loader:this.loader,referenceDate}):SuperSeteSequentialWalkForward.executar({loader:this.loader,referenceDate,checkpointStore:new SuperSeteSequentialCheckpointStore(this.sequentialCheckpointPath ?? (this.detectorOptions?.stateFilePath ? path.join(path.dirname(this.detectorOptions.stateFilePath),'supersete-sequential-checkpoints.json') : undefined))});
        const reportPath=this.governance.reportPath??path.join(process.cwd(),'artifacts','analysis','supersete-cp19e-sequential-walk-forward.json');
        SuperSeteSequentialWalkForward.salvar(sequentialReport,reportPath);
        if(sequentialReport.approved>0&&this.governance.publicationAuthorization?.confirmed===true&&this.governance.publicationAuthorization.confirmationText==='PUBLICAR-PESOS-SUPERSETE'){
          publication={published:0,unchanged:378,reportHash:sequentialReport.reportHash,backupDirectory:null,registryPath:'',publishedContexts:[],publicationPerformed:false,activationPerformed:false,blockedReason:'CP-28-A: Walk-forward local não substitui metadados CP-5/CP-6 nem autorização CP-11 individual. Candidatos preservados; projeção posicional exige SuperSetePositionalWeightPublisher.'};
        }
      },
      onCommitAborted:()=>{
        if(publication?.publicationPerformed&&publication.backupDirectory){publisher.rollback(publication.backupDirectory);publication=null;}
      }
    }:{ };
    const result=await detector.runIfChanged(({snapshot,changes})=>{
      const change=changes.find(c=>c.lottery==='supersete');
      if(!change?.requiresTraining) throw new Error('[SuperSeteCoordinator] Treinamento solicitado sem alteração real do histórico.');
      const source=TrainingDatasetFactory.criar('supersete','all',referenceDate,this.loader);
      const report=this.train({loader:this.loader,referenceDate});
      assertMatrix(report);
      const allHashes=new Set(report.candidates.filter(c=>c.period==='all').map(c=>c.evidence.datasetHash));
      const detectorCompatibleHash=fingerprintDataset({lottery:'supersete',draws:source.draws});
      if(allHashes.size!==1||!allHashes.has(detectorCompatibleHash)) throw new Error('[SuperSeteCoordinator] O treinamento não consumiu o mesmo fingerprint normalizado do snapshot.');
      const snapshotFile=snapshot.files.find(f=>f.lottery==='supersete');
      if(!snapshotFile||snapshotFile.datasetHash!==detectorCompatibleHash||snapshotFile.drawCount!==source.selectedDraws) throw new Error(`[SuperSeteCoordinator] Snapshot CSV e dataset de treinamento divergentes: snapshotHash=${snapshotFile?.datasetHash}, sourceHash=${detectorCompatibleHash}, snapshotCount=${snapshotFile?.drawCount}, sourceCount=${source.selectedDraws}.`);
      const trainedAt=this.now().toISOString();
      const saved=this.persist(report,trainedAt);
      if(saved.publicationPerformed||saved.activationPerformed||!saved.runId||!saved.manifestPath) throw new Error('[SuperSeteCoordinator] Persistência inválida ou tentativa de publicação/ativação.');
      trainingReport=report;persistence=saved;
      return {runId:saved.runId,status:'completed' as const,failedJobs:0};
    },hooks);
    return {...result,trainingReport,persistence,sequentialReport,publication};
  }
}
