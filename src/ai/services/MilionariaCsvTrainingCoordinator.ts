/** CP-17H: integra detecção universal de CSV ao treinamento posicional da +Milionária. */
import { CsvLoader } from '../../services/CsvLoader';
import { PeriodContext } from '../../services/PeriodContext';
import { CsvTrainingUpdateDetector, CsvTrainingUpdateDetectorOptions, CsvTrainingUpdateRunResult, CsvTrainingExecutionResult } from './CsvTrainingUpdateDetector';
import { TrainingDatasetLoader, TrainingDatasetFactory } from './TrainingDatasetFactory';
import { fingerprintDataset } from './DatasetFingerprint';
import { MilionariaIndependentTraining, MilionariaTrainingReport } from './MilionariaIndependentTraining';
import { MilionariaCandidateArtifactStore, PersistResult } from './MilionariaCandidateArtifactStore';
import { GLOBAL_WEIGHT_ENGINES } from './GlobalProvisionalWeightCatalog';
import { PERIOD_KEYS } from '../config/periods';

export interface MilionariaCsvTrainingCoordinatorOptions {
  detector?: Pick<CsvTrainingUpdateDetectorOptions, 'csvDirectory'|'stateFilePath'|'now'>;
  loader?: TrainingDatasetLoader;
  referenceDate?: Date;
  execute?: (input:{loader:TrainingDatasetLoader;referenceDate:Date})=>MilionariaTrainingReport;
  persist?: (report:MilionariaTrainingReport, trainedAt:string)=>PersistResult;
  now?:()=>Date;
}
export interface MilionariaCsvTrainingCoordinatorResult extends CsvTrainingUpdateRunResult {
  trainingReport:MilionariaTrainingReport|null;
  persistence:PersistResult|null;
}

function assertCompleteMatrix(report:MilionariaTrainingReport):void {
  const expected=new Set<string>();
  for(const dimension of ['numbers','trevo-1','trevo-2']) for(const engine of GLOBAL_WEIGHT_ENGINES) for(const period of PERIOD_KEYS)
    expected.add(`milionaria|${dimension}|${engine}|${period}`);
  const actual=new Set(report.candidates.map(c=>`milionaria|${c.dimension}|${c.engine}|${c.period}`));
  if(report.lottery!=='milionaria'||report.requested!==162||report.candidates.length!==162||actual.size!==162||[...expected].some(k=>!actual.has(k)))
    throw new Error('[MilionariaCsvTrainingCoordinator] Cobertura incompleta: são obrigatórios 162 contextos exclusivos.');
  if(report.publicationPerformed||report.activationPerformed)
    throw new Error('[MilionariaCsvTrainingCoordinator] Publicação e ativação devem permanecer desabilitadas.');
  for(const c of report.candidates) if(!/^[a-f0-9]{64}$/i.test(c.evidence.datasetHash))
    throw new Error(`[MilionariaCsvTrainingCoordinator] Fingerprint inválido em ${c.campaignId}.`);
}

export class MilionariaCsvTrainingCoordinator {
  private readonly detectorOptions:MilionariaCsvTrainingCoordinatorOptions['detector'];
  private readonly loader:TrainingDatasetLoader;
  private readonly explicitReferenceDate?:Date;
  private readonly execute:NonNullable<MilionariaCsvTrainingCoordinatorOptions['execute']>;
  private readonly persist:NonNullable<MilionariaCsvTrainingCoordinatorOptions['persist']>;
  private readonly now:()=>Date;
  constructor(options:MilionariaCsvTrainingCoordinatorOptions={}) {
    this.loader=options.loader??CsvLoader;
    const complete=this.loader.load('milionaria','all');
    this.explicitReferenceDate=options.referenceDate ? PeriodContext.normalizeReferenceDate(options.referenceDate) : undefined;
    if(!this.explicitReferenceDate) PeriodContext.resolveReferenceDate(complete.datas);
    this.detectorOptions=options.detector;
    this.now=options.now??(()=>new Date());
    this.execute=options.execute??(({loader,referenceDate})=>MilionariaIndependentTraining.executar({loader,referenceDate}));
    this.persist=options.persist??((report,trainedAt)=>new MilionariaCandidateArtifactStore().persist(report,trainedAt));
  }
  async run():Promise<MilionariaCsvTrainingCoordinatorResult> {
    const complete=this.loader.load('milionaria','all');
    const referenceDate=this.explicitReferenceDate??PeriodContext.resolveReferenceDate(complete.datas);
    const detector=new CsvTrainingUpdateDetector({...this.detectorOptions,lotteries:['milionaria'],loader:this.loader,referenceDate,now:this.now});
    let trainingReport:MilionariaTrainingReport|null=null; let persistence:PersistResult|null=null;
    const result=await detector.runIfChanged(({snapshot,changes})=>{
      const change=changes.find(c=>c.lottery==='milionaria');
      if(!change?.requiresTraining) throw new Error('[MilionariaCsvTrainingCoordinator] Treinamento solicitado sem alteração real do histórico.');
      const source=TrainingDatasetFactory.criar('milionaria','all',referenceDate,this.loader);
      const expectedHash=fingerprintDataset({lottery:'milionaria',draws:source.draws});
      const report=this.execute({loader:this.loader,referenceDate});
      assertCompleteMatrix(report);
      if(report.sourceDatasetHash!==expectedHash||report.sourceContestCount!==source.selectedDraws)
        throw new Error('[MilionariaCsvTrainingCoordinator] O treinamento não consumiu exatamente o snapshot normalizado detectado.');
      const snapshotFile=snapshot.files.find(f=>f.lottery==='milionaria');
      if(!snapshotFile||snapshotFile.drawCount!==source.selectedDraws)
        throw new Error('[MilionariaCsvTrainingCoordinator] Snapshot e dataset do treinamento divergentes.');
      trainingReport=report;
      persistence=this.persist(report,this.now().toISOString());
      if(persistence.publicationPerformed||persistence.activationPerformed)
        throw new Error('[MilionariaCsvTrainingCoordinator] Persistência tentou publicar ou ativar pesos.');
      return {runId:persistence.runId,status:'completed',failedJobs:0} satisfies CsvTrainingExecutionResult;
    });
    return {...result,trainingReport,persistence};
  }
}
