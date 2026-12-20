/**
 * CP-19M — validação sequencial expanding-window adaptativa; preserva 100 concursos quando há histórico e reduz apenas o warm-up para caberem 3 janelas OOS.
 * Cada previsão é emitida antes de incorporar o resultado do concurso previsto.
 * A família completa de 378 contextos é corrigida por Holm; evidência insuficiente nunca é promovida.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { CsvLoader } from '../../services/CsvLoader';
import { PeriodContext } from '../../services/PeriodContext';
import { PERIOD_KEYS, type PeriodKey } from '../config/periods';
import { GLOBAL_WEIGHT_ENGINES, type GlobalWeightEngine } from './GlobalProvisionalWeightCatalog';
import { SuperSetePositionalWeightRegistry } from './SuperSetePositionalWeightRegistry';
import {
  SUPERSETE_TRAINING_FACTORS, SUPERSETE_ENGINE_OBJECTIVES, rowsFrom, samples,
  optimizeEngineParameters, parameterizedObjective, parameterizedRank, type SuperSeteTrainingSample, type SuperSeteTrainingFactor
} from './SuperSeteIndependentTraining';
import { adaptSuperSeteTrainingWeights } from './SuperSeteTrainingWeightAdapter';
import { holmAdjust } from './SuperSeteWalkForwardValidation';
import type { TrainingDatasetLoader } from './TrainingDatasetFactory';
import { validateSuperSeteEngineParameters, type SuperSeteEngineParameters } from './SuperSeteEngineParameters';
import { SuperSeteSequentialCheckpointStore, fingerprintSuperSetePrefix, isSuperSeteCheckpointCompatible, SUPERSETE_SEQUENTIAL_CHECKPOINT_RECIPE } from './SuperSeteSequentialCheckpointStore';

export type SequentialStatus = 'approved'|'below-baseline'|'unstable'|'insufficient-evidence'|'insufficient-history';
export interface SequentialForecast {
  targetContest:number; targetDate:string; historyContests:number; trainingSamples:number;
  candidateScore:number; baselineScore:number; improvement:number; candidateRank:number; baselineRank:number;
}
export interface SequentialWindow { index:number; observations:number; meanImprovement:number; positiveObservations:number; }
interface SequentialContextIdentity { lottery:'supersete'; period:PeriodKey; engine:GlobalWeightEngine; column:number; }
export interface SequentialInsufficientHistoryContext extends SequentialContextIdentity {
  status:'insufficient-history';
  /** Cobertura de janela sem resolução de baseline nem materialização de pesos. */
  evidence:{datasetHash:string;referenceDate:string;contests:0;firstForecastContest:null;forecasts:0;
    minimumHistoryContests:0;wins:0;losses:0;ties:0;meanCandidateScore:null;meanBaselineScore:null;
    meanImprovement:null;metricName:string;pValue:null;holmAdjustedPValue:null;windows:[];warnings:string[]};
}
export interface SequentialEligibleContext extends SequentialContextIdentity {
  status:Exclude<SequentialStatus,'insufficient-history'>;
  weights:Record<SuperSeteTrainingFactor,number>;
  scoringWeights:ReturnType<typeof adaptSuperSeteTrainingWeights>;
  engineParameters:SuperSeteEngineParameters;
  evidence:{datasetHash:string;referenceDate:string;contests:number;firstForecastContest:number|null;forecasts:number;
    minimumHistoryContests:number;wins:number;losses:number;ties:number;meanCandidateScore:number|null;meanBaselineScore:number|null;
    meanImprovement:number|null;metricName:string;pValue:number|null;holmAdjustedPValue:number|null;windows:SequentialWindow[];
    baselineModelVersion:string;baselineEngineParametersHash:string;candidateModelHash:string;warnings:string[]};
}
export type SequentialContext = SequentialInsufficientHistoryContext | SequentialEligibleContext;
export interface SuperSeteSequentialReport {
  schemaVersion:'1.0.0';lottery:'supersete';protocol:'sequential-expanding-adaptive-history-engine-objective-holm-378-cp19m-v4';
  generatedAt:string;referenceDate:string;requested:378;validated:number;approved:number;belowBaseline:number;unstable:number;insufficientEvidence:number;insufficientHistory?:number;
  familySize:378;alpha:number;publicationPerformed:false;activationPerformed:false;reportHash:string;contexts:SequentialContext[];
}

const MAX_INITIAL_HISTORY=100, MIN_INITIAL_HISTORY=30, MIN_WINDOW=30, WINDOW_COUNT=3, ALPHA=.05;
const REQUIRED_OOS_FORECASTS=MIN_WINDOW*WINDOW_COUNT;
function resolveMinimumHistory(contests:number):number {
  if(!Number.isInteger(contests)||contests<0)throw new Error('[CP-19M] Quantidade de concursos inválida.');
  return Math.max(MIN_INITIAL_HISTORY,Math.min(MAX_INITIAL_HISTORY,contests-REQUIRED_OOS_FORECASTS));
}
const FACTORS=[...SUPERSETE_TRAINING_FACTORS];
const sha=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const mean=(values:number[])=>values.length?values.reduce((a,b)=>a+b,0)/values.length:0;
const normalize=(values:number[])=>{const safe=values.map(v=>Math.max(1e-9,v));const total=safe.reduce((a,b)=>a+b,0);if(!Number.isFinite(total)||total<=0)throw Error('[CP-19E] Vetor de pesos inválido.');return safe.map(v=>v/total);};

/** Cauda binomial unilateral P[X >= wins | n, p]. */
export function sequentialBinomialTail(wins:number,n:number,p=.5):number{
  if(!Number.isInteger(wins)||!Number.isInteger(n)||wins<0||n<0||wins>n||p<0||p>1)throw Error('[CP-19E] Parâmetros do teste de sinais inválidos.');
  if(wins===0)return 1;if(p===0)return 0;if(p===1)return 1;
  let term=Math.pow(1-p,n),sum=0;
  for(let k=0;k<=n;k++){if(k>=wins)sum+=term;if(k<n)term*=((n-k)/(k+1))*(p/(1-p));}
  return Math.min(1,sum);
}

/** Resumo do teste pareado de sinais: qualquer melhoria positiva conta como vitória,
 * qualquer melhoria negativa como derrota; somente zero exato é empate.
 * Não usar igualdade com +/-1: as métricas dos motores são contínuas e limitadas.
 */
export function summarizePairedImprovements(improvements:number[]):{wins:number;losses:number;ties:number;pValue:number|null}{
  if(!Array.isArray(improvements)||improvements.some(value=>!Number.isFinite(value)))
    throw Error('[CP-19E] Melhorias pareadas inválidas: todos os valores devem ser finitos.');
  const wins=improvements.filter(value=>value>0).length;
  const losses=improvements.filter(value=>value<0).length;
  const ties=improvements.length-wins-losses;
  const informative=wins+losses;
  return {wins,losses,ties,pValue:informative>0?sequentialBinomialTail(wins,informative):null};
}

interface EngineUpdateConfig { learningRate:number; crossEntropy:number; pairwise:number; regularization:number; recency:number; }
const UPDATE_CONFIG:Record<GlobalWeightEngine,EngineUpdateConfig>={
  predictive:{learningRate:.018,crossEntropy:1,pairwise:0,regularization:.001,recency:1},
  probability:{learningRate:.014,crossEntropy:.55,pairwise:.15,regularization:.002,recency:1},
  statistical:{learningRate:.012,crossEntropy:0,pairwise:1,regularization:.001,recency:1},
  hybrid:{learningRate:.014,crossEntropy:.5,pairwise:.5,regularization:.0015,recency:1},
  specialist:{learningRate:.016,crossEntropy:.15,pairwise:.85,regularization:.001,recency:1},
  smartrandom:{learningRate:.01,crossEntropy:.7,pairwise:.3,regularization:.004,recency:.9},
  conservative:{learningRate:.008,crossEntropy:.25,pairwise:.75,regularization:.006,recency:.8},
  balanced:{learningRate:.013,crossEntropy:.4,pairwise:.6,regularization:.002,recency:1},
  aggressive:{learningRate:.024,crossEntropy:.25,pairwise:.75,regularization:.0005,recency:1.25}
};
function softmax(scores:number[]):number[]{const max=Math.max(...scores);const exps=scores.map(v=>Math.exp(Math.max(-30,Math.min(30,(v-max)*5))));const total=exps.reduce((a,b)=>a+b,0);return exps.map(v=>v/total);}
function rank(sample:SuperSeteTrainingSample,weights:number[]):number{
  const scores=sample.features.map(vector=>vector.reduce((sum,value,index)=>sum+value*weights[index],0));
  const target=scores[sample.target];return 1+scores.filter((score,digit)=>score>target||(score===target&&digit<sample.target)).length;
}
function onlineUpdate(sample:SuperSeteTrainingSample,weights:number[],baseline:number[],engine:GlobalWeightEngine,step:number):number[]{
  const cfg=UPDATE_CONFIG[engine],scores=sample.features.map(vector=>vector.reduce((sum,value,index)=>sum+value*weights[index],0)),probabilities=softmax(scores);
  const gradient=Array(12).fill(0),target=sample.target;
  if(cfg.crossEntropy>0){
    for(let digit=0;digit<10;digit++){const error=probabilities[digit]-(digit===target?1:0);for(let j=0;j<12;j++)gradient[j]+=cfg.crossEntropy*error*sample.features[digit][j];}
  }
  if(cfg.pairwise>0){
    const competitors=Array.from({length:10},(_,i)=>i).filter(i=>i!==target).sort((a,b)=>(scores[b]-scores[target])-(scores[a]-scores[target]));
    const selected=engine==='specialist'||engine==='aggressive'?competitors.slice(0,3):competitors;
    for(const digit of selected){const diff=Math.max(-25,Math.min(25,scores[digit]-scores[target]));const probability=1/(1+Math.exp(-diff));const factor=cfg.pairwise*probability/selected.length;for(let j=0;j<12;j++)gradient[j]+=factor*(sample.features[digit][j]-sample.features[target][j]);}
  }
  const recency=cfg.recency===1?1:Math.pow(cfg.recency,Math.min(1,step/Math.max(1,step+100)));
  const updated=weights.map((value,j)=>Math.max(1e-8,value-cfg.learningRate*recency*(Math.max(-4,Math.min(4,gradient[j]))+cfg.regularization*(value-baseline[j]))));
  return normalize(updated);
}
function getBaseline(registry:Pick<SuperSetePositionalWeightRegistry,'resolve'>,period:PeriodKey,engine:GlobalWeightEngine,column:number):{values:number[];version:string;engineParameters:SuperSeteEngineParameters}{
  const resolved=registry.resolve(period,engine,column);
  const values=FACTORS.map(factor=>{const value=resolved.weights[factor];if(typeof value!=='number'||!Number.isFinite(value)||value<0)throw Error(`[CP-19E] Baseline inválido: ${period}/${engine}/C${column}/${factor}.`);return value;});
  return {values:normalize(values),version:resolved.modelVersion,engineParameters:validateSuperSeteEngineParameters(resolved.engineParameters)};
}
function buildWindows(forecasts:SequentialForecast[]):SequentialWindow[]{
  if(forecasts.length<MIN_WINDOW*WINDOW_COUNT)return[];
  const size=Math.floor(forecasts.length/WINDOW_COUNT),out:SequentialWindow[]=[];
  for(let i=0;i<WINDOW_COUNT;i++){const start=i*size,end=i===WINDOW_COUNT-1?forecasts.length:start+size,items=forecasts.slice(start,end),improvements=items.map(x=>x.improvement);out.push({index:i+1,observations:items.length,meanImprovement:mean(improvements),positiveObservations:improvements.filter(x=>x>0).length});}
  return out;
}
function canonicalReportHash(report:Omit<SuperSeteSequentialReport,'reportHash'>|SuperSeteSequentialReport):string{
  const copy={...report} as Record<string,unknown>;delete copy.reportHash;return sha(copy);
}

export class SuperSeteSequentialWalkForward {
  static executar(options:{loader?:TrainingDatasetLoader;referenceDate?:Date;weightRegistry?:Pick<SuperSetePositionalWeightRegistry,'resolve'>;generatedAt?:string;checkpointStore?:Pick<SuperSeteSequentialCheckpointStore,'get'|'save'>}={}):SuperSeteSequentialReport{
    const loader=options.loader??CsvLoader,registry=options.weightRegistry??new SuperSetePositionalWeightRegistry({loader});
    const complete=loader.load('supersete','all'),referenceDate=options.referenceDate??complete.referenceDate??PeriodContext.resolveReferenceDate(complete.datas);
    const contexts:SequentialContext[]=[];
    for(const period of PERIOD_KEYS){
      const dataset=loader.load('supersete',period,referenceDate),rows=rowsFrom(dataset),datasetHash=sha(rows.map(r=>[r.contest,r.date,r.digits]));
      const minimumHistory=resolveMinimumHistory(rows.length),calibrationSamples=Math.max(1,minimumHistory-1);
      for(let column=0;column<7;column++){
        const windowOptions=[10,20,30,50].map(window=>({window,data:samples(rows,column,window)}));
        for(const engine of GLOBAL_WEIGHT_ENGINES){
          if(dataset.periodContext?.eligibility==='insufficient-history'){
            contexts.push({lottery:'supersete',period,engine,column:column+1,status:'insufficient-history',evidence:{datasetHash,referenceDate:PeriodContext.formatDate(referenceDate),contests:0,firstForecastContest:null,forecasts:0,minimumHistoryContests:0,wins:0,losses:0,ties:0,meanCandidateScore:null,meanBaselineScore:null,meanImprovement:null,metricName:SUPERSETE_ENGINE_OBJECTIVES[engine].metric,pValue:null,holmAdjustedPValue:null,windows:[],warnings:[`Período ${period} não validado: histórico iniciado em ${dataset.periodContext.historyFirstDate??'data não identificada'} não cobre a janela solicitada. Nenhum baseline, peso ou checkpoint foi consultado ou produzido.`]}});
            continue;
          }
          const baseline=getBaseline(registry,period,engine,column+1);
          const contextKey=`supersete|${period}|${engine}|column-${column+1}`;
          const saved=options.checkpointStore?.get(contextKey)??null;
          const prefixValid=isSuperSeteCheckpointCompatible(saved,{rows,baselineModelVersion:baseline.version});
          const initialScores=windowOptions.map(option=>({window:option.window,data:option.data,score:parameterizedObjective(option.data.slice(0,Math.min(calibrationSamples,option.data.length)),baseline.values,engine,baseline.engineParameters)}));
          const selectedWindow=initialScores.sort((a,b)=>b.score-a.score||a.window-b.window)[0];
          const resumedWindow=prefixValid?windowOptions.find(option=>option.window===saved!.recentWindow):undefined;
          const recentWindow=resumedWindow?saved!.recentWindow:selectedWindow.window;
          const candidateParameters=prefixValid?validateSuperSeteEngineParameters(saved!.engineParameters as unknown as SuperSeteEngineParameters):optimizeEngineParameters(selectedWindow.data.slice(0,Math.min(calibrationSamples,selectedWindow.data.length)),engine,
            `${datasetHash}|${period}|${engine}|${column+1}|initial-${minimumHistory}`,{...baseline.engineParameters,recentWindow:selectedWindow.window},baseline.values);
          const candidateSamples=windowOptions.find(option=>option.window===recentWindow)!.data;
          const baselineSamples=windowOptions.find(option=>option.window===baseline.engineParameters.recentWindow)!.data;
          const forecastLength=Math.min(candidateSamples.length,baselineSamples.length);
          const resumeCount=prefixValid?Math.min(saved!.processedSamples,forecastLength):0;
          let learned=prefixValid?[...saved!.learnedWeights]:[...baseline.values];
          const forecasts:SequentialForecast[]=prefixValid?JSON.parse(JSON.stringify(saved!.forecasts)) as SequentialForecast[]:[];
          for(let index=resumeCount;index<forecastLength;index++){
            const sample=candidateSamples[index],baselineSample=baselineSamples[index];
            if(index>=minimumHistory-1){
              const candidateScore=parameterizedObjective([sample],learned,engine,candidateParameters);
              const baselineScore=parameterizedObjective([baselineSample],baseline.values,engine,baseline.engineParameters);
              const candidateRank=parameterizedRank(sample,learned,candidateParameters);
              const baselineRank=parameterizedRank(baselineSample,baseline.values,baseline.engineParameters);
              const improvement=candidateScore-baselineScore;
              forecasts.push({targetContest:rows[index+1].contest,targetDate:rows[index+1].date,historyContests:index+1,trainingSamples:index,candidateScore,baselineScore,improvement,candidateRank,baselineRank});
            }
            // O alvo só entra no aprendizado depois da previsão; o perfil de parâmetros
            // foi calibrado exclusivamente com os primeiros minimumHistory concursos.
            learned=onlineUpdate(sample,learned,baseline.values,engine,index+1);
          }
          if(options.checkpointStore&&forecastLength>0){
            const prefixRows=rows.slice(0,forecastLength+1),last=prefixRows[prefixRows.length-1];
            options.checkpointStore.save({key:contextKey,recipeVersion:SUPERSETE_SEQUENTIAL_CHECKPOINT_RECIPE,period,engine,column:column+1,baselineModelVersion:baseline.version,processedSamples:forecastLength,prefixDrawCount:prefixRows.length,prefixDatasetHash:fingerprintSuperSetePrefix(prefixRows),lastContest:last.contest,lastDate:last.date,recentWindow,learnedWeights:[...learned],engineParameters:candidateParameters as unknown as Record<string,unknown>,forecasts:forecasts as unknown as Array<Record<string,unknown>>,updatedAt:new Date().toISOString()});
          }
          const windows=buildWindows(forecasts),signs=summarizePairedImprovements(forecasts.map(x=>x.improvement));
          const {wins,losses,ties}=signs;
          const pValue=windows.length===WINDOW_COUNT?signs.pValue:null;
          const improvements=forecasts.map(x=>x.improvement),meanImprovement=forecasts.length?mean(improvements):null;
          const finalWeights=Object.fromEntries(FACTORS.map((factor,index)=>[factor,learned[index]])) as Record<SuperSeteTrainingFactor,number>;
          const scoringWeights=adaptSuperSeteTrainingWeights(finalWeights);
          const candidateModelHash=sha({lottery:'supersete',period,engine,column:column+1,datasetHash,baselineModelVersion:baseline.version,weights:finalWeights,engineParameters:candidateParameters});
          contexts.push({lottery:'supersete',period,engine,column:column+1,status:forecasts.length<MIN_WINDOW*WINDOW_COUNT?'insufficient-evidence':'unstable',weights:finalWeights,scoringWeights,engineParameters:candidateParameters,evidence:{datasetHash,referenceDate:PeriodContext.formatDate(referenceDate),contests:rows.length,firstForecastContest:forecasts[0]?.targetContest??null,forecasts:forecasts.length,minimumHistoryContests:minimumHistory,wins,losses,ties,meanCandidateScore:forecasts.length?mean(forecasts.map(x=>x.candidateScore)):null,meanBaselineScore:forecasts.length?mean(forecasts.map(x=>x.baselineScore)):null,meanImprovement,metricName:SUPERSETE_ENGINE_OBJECTIVES[engine].metric,pValue,holmAdjustedPValue:null,windows,baselineModelVersion:baseline.version,baselineEngineParametersHash:sha(baseline.engineParameters),candidateModelHash,warnings:[`Parâmetros calibrados apenas nos primeiros ${minimumHistory} concursos; avaliação sequencial começa no concurso ${minimumHistory+1}.`,...(prefixValid?[`Checkpoint incremental retomado em ${resumeCount}/${forecastLength} amostras após validação SHA-256 do prefixo histórico.`]:saved?[`Checkpoint anterior descartado: prefixo histórico, baseline ou receita divergente; contexto reconstruído desde o início.`]:[]),...(minimumHistory<MAX_INITIAL_HISTORY?[`Warm-up adaptativo de ${minimumHistory} concursos aplicado para preservar três janelas OOS de pelo menos ${MIN_WINDOW} previsões no período com histórico menor.`]:[])]}});
        }
      }
    }
    if(contexts.length!==378||new Set(contexts.map(c=>`${c.period}|${c.engine}|${c.column}`)).size!==378)throw Error(`[CP-19E] Matriz inválida: ${contexts.length}/378.`);
    const adjusted=holmAdjust(contexts.map(c=>c.evidence.pValue??1));
    contexts.forEach((context,index)=>{
      const evidence=context.evidence;evidence.holmAdjustedPValue=evidence.pValue===null?null:adjusted[index];
      if(context.status==='insufficient-history'){evidence.holmAdjustedPValue=null;return;}
      if(context.status==='insufficient-evidence'){evidence.warnings.push(`Protocolo exige warm-up adaptativo de pelo menos ${MIN_INITIAL_HISTORY} concursos e ${REQUIRED_OOS_FORECASTS} previsões OOS em três janelas; observado ${evidence.forecasts} previsões após ${evidence.minimumHistoryContests} concursos iniciais.`);return;}
      const stable=evidence.windows.length===3&&evidence.windows.every(window=>window.observations>=MIN_WINDOW&&window.meanImprovement>0);
      if((evidence.meanImprovement??0)<=0||evidence.wins<=evidence.losses){context.status='below-baseline';evidence.warnings.push(`A métrica específica do motor (${evidence.metricName}) não superou o baseline operacional no teste pareado sequencial.`);}
      else if(stable&&evidence.holmAdjustedPValue!==null&&evidence.holmAdjustedPValue<ALPHA){context.status='approved';}
      else {context.status='unstable';evidence.warnings.push(`A métrica específica do motor (${evidence.metricName}) não passou simultaneamente pela estabilidade nas três janelas e pelo teste pareado de sinais com correção Holm da família de 378 contextos.`);}
    });
    const count=(status:SequentialStatus)=>contexts.filter(c=>c.status===status).length;
    const unsigned={schemaVersion:'1.0.0' as const,lottery:'supersete' as const,protocol:'sequential-expanding-adaptive-history-engine-objective-holm-378-cp19m-v4' as const,generatedAt:options.generatedAt??new Date().toISOString(),referenceDate:PeriodContext.formatDate(referenceDate),requested:378 as const,validated:contexts.filter(c=>c.status!=='insufficient-evidence'&&c.status!=='insufficient-history').length,approved:count('approved'),belowBaseline:count('below-baseline'),unstable:count('unstable'),insufficientEvidence:count('insufficient-evidence'),insufficientHistory:count('insufficient-history'),familySize:378 as const,alpha:0.05 as const,publicationPerformed:false as const,activationPerformed:false as const,contexts};
    return {...unsigned,reportHash:canonicalReportHash(unsigned)};
  }
  static salvar(report:SuperSeteSequentialReport,file=path.join(process.cwd(),'artifacts','analysis','supersete-cp19e-sequential-walk-forward.json')):string{
    if(report.lottery!=='supersete'||report.protocol!=='sequential-expanding-adaptive-history-engine-objective-holm-378-cp19m-v4'||report.contexts.length!==378||canonicalReportHash(report)!==report.reportHash)throw Error('[CP-19E] Relatório inválido ou hash divergente.');
    fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n','utf8');return file;
  }
}

export function calculateSuperSeteSequentialReportHash(report:SuperSeteSequentialReport):string{return canonicalReportHash(report);}
