import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { PERIOD_KEYS } from '../config/periods';
import { GLOBAL_WEIGHT_ENGINES } from './GlobalProvisionalWeightCatalog';
import { SuperSetePositionalWeightRegistry } from './SuperSetePositionalWeightRegistry';
import { CsvLoader } from '../../services/CsvLoader';
import { TrainingDatasetFactory, type TrainingDatasetLoader } from './TrainingDatasetFactory';
import { fingerprintDataset } from './DatasetFingerprint';

const sha=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
export interface SuperSeteCompatibilityAuditReport {
  schemaVersion:'1.0.0'; lottery:'supersete'; generatedAt:string; expectedContexts:378;
  runtimeResolved:number; candidateManifestEntries:number; candidateArtifactsVerified:number; insufficientHistoryContexts:number;
  snapshotFound:boolean; snapshotDrawCount:number|null; snapshotHighestContest:number|null; snapshotMatchesCsv:boolean; candidateDatasetMatchesSnapshot:boolean; snapshotRunMatchesCandidates:boolean;
  checks:{runtimeMatrix:boolean;candidateMatrix:boolean;candidateHashes:boolean;snapshot:boolean;candidateDataset:boolean;runIdentity:boolean};
  compatible:boolean; errors:string[];
}

/** CP-19H — auditoria de compatibilidade entre catálogo operacional, runtime, candidatos e snapshot CSV. */
export class SuperSeteOperationalCompatibilityAudit {
  constructor(private readonly options:{registry?:SuperSetePositionalWeightRegistry;weightsRoot?:string;registryPath?:string;candidatesRoot?:string;snapshotPath?:string;loader?:TrainingDatasetLoader}={}){}
  run():SuperSeteCompatibilityAuditReport {
    const errors:string[]=[];let runtimeResolved=0,candidateManifestEntries=0,candidateArtifactsVerified=0,insufficientHistoryContexts=0;
    const candidateAllHashes:string[]=[];
    const candidateRunIds=new Set<string>();
    const loader=this.options.loader??CsvLoader;
    const expectedInsufficientHistory=new Set<string>();
    try {
      for(const period of PERIOD_KEYS){
        const periodDataset=loader.load('supersete',period);
        if(periodDataset.periodContext?.eligibility==='insufficient-history'){
          for(const engine of GLOBAL_WEIGHT_ENGINES) for(let column=1;column<=7;column++) expectedInsufficientHistory.add(`supersete|${period}|${engine}|column-${column}`);
        }
      }
    } catch(error) {
      errors.push(`Elegibilidade temporal: ${error instanceof Error?error.message:String(error)}`);
    }
    const registry=this.options.registry??new SuperSetePositionalWeightRegistry({weightsRoot:this.options.weightsRoot,registryPath:this.options.registryPath,loader});
    const expected=new Set(PERIOD_KEYS.flatMap(period=>GLOBAL_WEIGHT_ENGINES.flatMap(engine=>Array.from({length:7},(_,i)=>`supersete|${period}|${engine}|column-${i+1}`))));
    try { for(const period of PERIOD_KEYS) { if(expectedInsufficientHistory.has(`supersete|${period}|${GLOBAL_WEIGHT_ENGINES[0]}|column-1`)) continue; for(const engine of GLOBAL_WEIGHT_ENGINES) for(let column=1;column<=7;column++){registry.resolve(period,engine,column);runtimeResolved++;} } }
    catch(error){errors.push(`Runtime/pesos: ${error instanceof Error?error.message:String(error)}`);}
    const candidatesRoot=path.resolve(this.options.candidatesRoot??path.join(process.cwd(),'artifacts','training','supersete','candidates'));
    const manifestPath=path.join(candidatesRoot,'manifest.json');
    if(!fs.existsSync(manifestPath)) errors.push('Manifesto de candidatos ausente.');
    else try {
      const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8')) as {lottery:string;entries:Array<{key:string;file?:string;sha256?:string;datasetHash:string;runId?:string;status?:string}>;runs?:Array<{runId:string}>};
      if(manifest.lottery!=='supersete'||!Array.isArray(manifest.entries))throw new Error('Manifesto incompatível.');
      candidateManifestEntries=manifest.entries.length;
      for(const run of manifest.runs??[])if(run.runId)candidateRunIds.add(run.runId);
      const keys=new Set<string>();
      for(const entry of manifest.entries){
        if(keys.has(entry.key))throw new Error(`Chave duplicada: ${entry.key}`);keys.add(entry.key);
        if(entry.key.startsWith('supersete|all|'))candidateAllHashes.push(entry.datasetHash);
        const shouldBeInsufficientHistory=expectedInsufficientHistory.has(entry.key);
        if(shouldBeInsufficientHistory!== (entry.status==='insufficient-history')) throw new Error(`Status de elegibilidade temporal diverge do CSV atual: ${entry.key}`);
        if(entry.status==='insufficient-history'){
          insufficientHistoryContexts++;
          if(entry.file!==undefined||entry.sha256!==undefined)throw new Error(`Contexto de histórico insuficiente não pode possuir artefato de pesos: ${entry.key}`);
          continue;
        }
        if(!entry.file||!entry.sha256)throw new Error(`Artefato não registrado: ${entry.key}`);
        const file=path.resolve(candidatesRoot,entry.file);
        if(file!==candidatesRoot&&!file.startsWith(candidatesRoot+path.sep))throw new Error(`Caminho fora da raiz: ${entry.key}`);
        if(!fs.existsSync(file))throw new Error(`Arquivo ausente: ${entry.key}`);
        if(sha(fs.readFileSync(file))!==entry.sha256)throw new Error(`Hash divergente: ${entry.key}`);
        candidateArtifactsVerified++;
      }
      if(keys.size!==378||[...expected].some(key=>!keys.has(key)))throw new Error(`Matriz de candidatos divergente: ${keys.size}/378.`);
      if(insufficientHistoryContexts!==expectedInsufficientHistory.size)throw new Error(`Quantidade de contextos indisponíveis diverge do CSV: manifesto=${insufficientHistoryContexts}, esperado=${expectedInsufficientHistory.size}.`);
    } catch(error){errors.push(`Candidatos: ${error instanceof Error?error.message:String(error)}`);}
    const snapshotPath=path.resolve(this.options.snapshotPath??path.join(process.cwd(),'artifacts','training-state','csv-training-snapshot.json'));
    let snapshotFound=false,snapshotDrawCount:number|null=null,snapshotHighestContest:number|null=null,snapshotDatasetHash:string|null=null,snapshotMatchesCsv=false,snapshotRunId:string|null=null;
    if(!fs.existsSync(snapshotPath))errors.push('Snapshot CSV ausente.');
    else try{
      const state=JSON.parse(fs.readFileSync(snapshotPath,'utf8')) as {trainingRunId?:string;snapshot?:{files?:Array<{lottery:string;drawCount:number;highestContest:number|null;datasetHash:string}>}};
      const file=state.snapshot?.files?.find(item=>item.lottery==='supersete');
      if(!file)throw new Error('Snapshot não contém Super Sete.');
      snapshotFound=true;snapshotDrawCount=file.drawCount;snapshotHighestContest=file.highestContest;snapshotDatasetHash=file.datasetHash;snapshotRunId=state.trainingRunId??null;
      const current=TrainingDatasetFactory.criar('supersete','all',undefined,loader);
      const currentHash=fingerprintDataset({lottery:'supersete',draws:current.draws});
      snapshotMatchesCsv=currentHash===file.datasetHash&&current.selectedDraws===file.drawCount&&current.draws.reduce<number|null>((max,draw)=>max===null?draw.contest:Math.max(max,draw.contest),null)===file.highestContest;
    }catch(error){errors.push(`Snapshot: ${error instanceof Error?error.message:String(error)}`);}
    const candidateDatasetMatchesSnapshot=Boolean(snapshotDatasetHash)&&candidateAllHashes.length===63&&candidateAllHashes.every(hash=>hash===snapshotDatasetHash);
    if(snapshotFound&&!snapshotMatchesCsv)errors.push('Snapshot CSV não corresponde ao conteúdo atual do CSV normalizado.');
    if(snapshotFound&&!candidateDatasetMatchesSnapshot)errors.push('Fingerprint dos 63 contextos do período all não corresponde ao snapshot confirmado.');
    const snapshotRunMatchesCandidates=Boolean(snapshotRunId)&&candidateRunIds.has(snapshotRunId!);
    if(snapshotFound&&!snapshotRunMatchesCandidates)errors.push('trainingRunId do snapshot não existe no histórico do manifesto de candidatos.');
    const expectedRuntimeContexts=378-expectedInsufficientHistory.size;
    const checks={runtimeMatrix:runtimeResolved===expectedRuntimeContexts,candidateMatrix:candidateManifestEntries===378,candidateHashes:candidateArtifactsVerified===candidateManifestEntries-insufficientHistoryContexts,snapshot:snapshotFound&&!!snapshotDrawCount&&snapshotDrawCount>0&&snapshotMatchesCsv,candidateDataset:candidateDatasetMatchesSnapshot,runIdentity:snapshotRunMatchesCandidates};
    return {schemaVersion:'1.0.0',lottery:'supersete',generatedAt:new Date().toISOString(),expectedContexts:378,runtimeResolved,candidateManifestEntries,candidateArtifactsVerified,insufficientHistoryContexts,snapshotFound,snapshotDrawCount,snapshotHighestContest,snapshotMatchesCsv,candidateDatasetMatchesSnapshot,snapshotRunMatchesCandidates,checks,compatible:Object.values(checks).every(Boolean)&&errors.length===0,errors};
  }
  static save(report:SuperSeteCompatibilityAuditReport,file=path.join(process.cwd(),'artifacts','analysis','supersete-cp19gh-compatibility.json')):string{
    fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n','utf8');return file;
  }
}
