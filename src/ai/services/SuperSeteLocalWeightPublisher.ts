/** CP-19F — publicação local transacional dos pesos Super Sete aprovados pelo CP-19E. */
import fs from 'node:fs';
import path from 'node:path';
import { resolveProjectPath } from './ProjectPaths';
import { createHash } from 'node:crypto';
import { PERIOD_KEYS, type PeriodKey } from '../config/periods';
import { GLOBAL_WEIGHT_ENGINES, type GlobalWeightEngine } from './GlobalProvisionalWeightCatalog';
import { SUPERSETE_TRAINING_FACTORS, type SuperSeteTrainingFactor } from './SuperSeteIndependentTraining';
import { adaptSuperSeteTrainingWeights } from './SuperSeteTrainingWeightAdapter';
import { type SuperSeteSequentialReport, type SequentialContext } from './SuperSeteSequentialWalkForward';
import type { SuperSeteTrainingCandidate, SuperSeteTrainingReport } from './SuperSeteIndependentTraining';
import { SuperSeteCandidateArtifactStore } from './SuperSeteCandidateArtifactStore';
import { SuperSetePositionalWeightRegistry } from './SuperSetePositionalWeightRegistry';
import { validateSuperSeteEngineParameters, type SuperSeteEngineParameters } from './SuperSeteEngineParameters';

const shaBytes=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const shaJson=(value:unknown)=>shaBytes(JSON.stringify(value));
const safeSegment=(value:string)=>value.replace(/[^a-zA-Z0-9._-]/g,'_');
interface RegistryEntry {lottery:'supersete';period:PeriodKey;engine:GlobalWeightEngine;column:number;file:string;status:string;modelVersion:string;operationalRole:'baseline'|'trained';}
interface RegistryFile {schemaVersion:'1.0.0';updatedAt:string;lottery:'supersete';dimensions:unknown;entryCount:number;entries:RegistryEntry[];[key:string]:unknown;}
interface WeightFile {schemaVersion:'1.0.0';status:'provisional'|'trained'|'approved';validated:boolean;source:string;identity:{lottery:'supersete';period:PeriodKey;engine:GlobalWeightEngine;column:number};modelVersion:string;createdAt:string;weights:Record<string,number>;engineParameters:SuperSeteEngineParameters;operationalRole:'baseline'|'trained';trainingEvidence?:{candidateArtifactHash:string;candidateModelHash:string;datasetHash:string;referenceDate:string;metricName:string;trainingSamples:number;holdoutSamples:number;holdoutImprovement:number;baselineModelVersion:string;statisticalApproval:false;validationProtocol:'holdout-70-30-local-mini-training'};}
export interface PublishSuperSeteWeightsResult {published:number;unchanged:number;reportHash:string;backupDirectory:string|null;registryPath:string;publishedContexts:string[];publicationPerformed:boolean;activationPerformed:false;blockedReason?:string;}

function canonicalHash(report:SuperSeteSequentialReport):string{const copy={...report} as unknown as Record<string,unknown>;delete copy.reportHash;return shaJson(copy);}
function expectedKeys():string[]{return PERIOD_KEYS.flatMap(period=>GLOBAL_WEIGHT_ENGINES.flatMap(engine=>Array.from({length:7},(_,i)=>`${period}|${engine}|${i+1}`)));}
function keyOf(context:SequentialContext):string{return `${context.period}|${context.engine}|${context.column}`;}
function relativeWeightFile(period:PeriodKey,engine:GlobalWeightEngine,column:number):string{return path.posix.join('supersete',period,engine,`column-${column}.json`);}
function validateCandidate(context:SequentialContext):void{
  const e=context.evidence;
  if(context.status!=='approved'||e.holmAdjustedPValue===null||!Number.isFinite(e.holmAdjustedPValue)||e.holmAdjustedPValue>=.05||e.pValue===null||!Number.isFinite(e.pValue)||(e.meanImprovement??0)<=0||e.wins<=e.losses||e.forecasts<90||e.windows.length!==3||e.windows.some(w=>w.observations<30||w.meanImprovement<=0))throw new Error(`[CP-19F] Contexto não elegível para publicação: ${keyOf(context)}.`);
  if(!/^[a-f0-9]{64}$/i.test(e.datasetHash)||!/^[a-f0-9]{64}$/i.test(e.candidateModelHash)||!e.baselineModelVersion)throw new Error(`[CP-19F] Evidência/hash incompleto: ${keyOf(context)}.`);
  const keys=Object.keys(context.weights).sort(),required=[...SUPERSETE_TRAINING_FACTORS].sort();
  if(JSON.stringify(keys)!==JSON.stringify(required))throw new Error(`[CP-19F] Contrato de pesos incompleto: ${keyOf(context)}.`);
  const values=Object.values(context.weights);if(values.some(v=>!Number.isFinite(v)||v<0)||Math.abs(values.reduce((a,b)=>a+b,0)-1)>1e-8)throw new Error(`[CP-19F] Coeficientes não normalizados: ${keyOf(context)}.`);
  validateSuperSeteEngineParameters(context.engineParameters);
  if(!/^[a-f0-9]{64}$/i.test(e.baselineEngineParametersHash))throw new Error(`[CP-19F] Hash do baseline de parâmetros ausente: ${keyOf(context)}.`);
  const adapted=adaptSuperSeteTrainingWeights(context.weights as Record<SuperSeteTrainingFactor,number>);
  if(shaJson(adapted)!==shaJson(context.scoringWeights))throw new Error(`[CP-19F] Adaptador de scoring diverge do candidato: ${keyOf(context)}.`);
}

export class SuperSeteLocalWeightPublisher {
  private readonly weightsRoot:string;private readonly registryPath:string;private readonly governanceRoot:string;
  constructor(options:{weightsRoot?:string;registryPath?:string;governanceRoot?:string}={}){
    this.weightsRoot=path.resolve(options.weightsRoot??resolveProjectPath('src','ai','config','weights'));
    this.registryPath=path.resolve(options.registryPath??resolveProjectPath('src','ai','config','supersete-positional-weight-registry.json'));
    this.governanceRoot=path.resolve(options.governanceRoot??path.join(process.cwd(),'artifacts','weight-governance'));
  }
  /**
   * CP-22: mini-treino produz somente candidatos persistidos. A promoção operacional
   * fica reservada ao publish() após aprovação sequencial e autorização explícita.
   * Mantido como guarda de compatibilidade para impedir scripts antigos de publicar.
   */
  publishMiniTrainingCandidates(
    _report: SuperSeteTrainingReport,
    _artifactStore: SuperSeteCandidateArtifactStore,
    _authorization: { confirmationText: string }
  ): PublishSuperSeteWeightsResult {
    throw new Error('[CP-22] Publicação por mini-treinamento desativada. Preserve os candidatos; use apenas o fluxo sequencial estatisticamente aprovado para promover pesos.');
  }

  publish(report:SuperSeteSequentialReport,authorization:{expectedReportHash:string;confirmationText:string}):PublishSuperSeteWeightsResult{
    if(authorization?.confirmationText!=='PUBLICAR-PESOS-SUPERSETE')throw new Error('[CP-19F] Confirmação explícita do operador ausente.');
    if(!report||report.lottery!=='supersete'||report.protocol!=='sequential-expanding-adaptive-history-engine-objective-holm-378-cp19m-v4'||report.requested!==378||report.familySize!==378||report.alpha!==.05||report.contexts.length!==378||Number.isNaN(Date.parse(report.generatedAt))||Number.isNaN(Date.parse(report.referenceDate)))throw new Error('[CP-19F] Relatório CP-19E incompatível ou matriz incompleta.');
    const calculated=canonicalHash(report);
    if(calculated!==report.reportHash||authorization.expectedReportHash!==calculated)throw new Error('[CP-19F] Hash do relatório não confere com a confirmação do operador.');
    const expected=expectedKeys(),actual=report.contexts.map(keyOf);
    if(new Set(actual).size!==378||expected.some(key=>!actual.includes(key)))throw new Error('[CP-19F] Matriz de identidades não corresponde aos 378 contextos oficiais.');
    const count=(status:string)=>report.contexts.filter(context=>context.status===status).length;
    if(report.approved!==count('approved')||report.belowBaseline!==count('below-baseline')||report.unstable!==count('unstable')||report.insufficientEvidence!==count('insufficient-evidence')||(report.insufficientHistory??0)!==count('insufficient-history'))throw new Error('[CP-19F] Contadores do relatório divergem dos status da matriz.');
    if(count('approved')===0)return {published:0,unchanged:378,reportHash:calculated,backupDirectory:null,registryPath:this.registryPath,publishedContexts:[],publicationPerformed:false,activationPerformed:false};
    throw new Error('[CP-28-A] Publicação local por confirmação textual foi desativada. Gere metadados CP-5/CP-6 aprovados e publique pelo SuperSetePositionalWeightPublisher com ledger CP-11 exato por coluna.');
  }
  rollback(backupDirectory:string):{restored:number;registryRestored:boolean}{
    const backup=path.resolve(backupDirectory),root=path.resolve(this.governanceRoot,'history','supersete');if(backup!==root&&!backup.startsWith(root+path.sep))throw new Error('[CP-19F] Backup fora da raiz de governança.');
    const manifestPath=path.join(backup,'backup-manifest.json');if(!fs.existsSync(manifestPath))throw new Error('[CP-19F] Manifesto de backup ausente.');
    const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8')) as {files:Array<{file:string;sha256:string}>;registryFile:string};
    let restored=0;for(const file of manifest.files){const source=this.containedPath(path.join(backup,'weights'),file.file),target=this.containedPath(this.weightsRoot,file.file);const bytes=fs.readFileSync(source);if(shaBytes(bytes)!==file.sha256)throw new Error(`[CP-19F] Hash do backup inválido: ${file.file}.`);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,bytes);restored++;}
    const registrySource=this.containedPath(backup,manifest.registryFile);fs.copyFileSync(registrySource,this.registryPath);return {restored,registryRestored:true};
  }
  private readRegistry():RegistryFile{
    if(!fs.existsSync(this.registryPath))throw new Error('[CP-19F] Registro operacional ausente.');const value=JSON.parse(fs.readFileSync(this.registryPath,'utf8')) as RegistryFile;
    if(value.schemaVersion!=='1.0.0'||value.lottery!=='supersete'||!Array.isArray(value.entries))throw new Error('[CP-19F] Registro operacional inválido.');
    const seen=new Set(value.entries.map(e=>`${e.period}|${e.engine}|${e.column}`));if(seen.size!==value.entries.length)throw new Error('[CP-19F] Registro operacional contém identidades duplicadas.');return value;
  }
  private containedPath(root:string,relative:string):string{if(path.isAbsolute(relative))throw new Error('[CP-19F] Caminho absoluto proibido.');const target=path.resolve(root,relative);if(target!==root&&!target.startsWith(root+path.sep))throw new Error('[CP-19F] Caminho fora da raiz permitida.');return target;}
}

export function calculateSuperSeteSequentialReportHash(report:SuperSeteSequentialReport):string{return canonicalHash(report);}
