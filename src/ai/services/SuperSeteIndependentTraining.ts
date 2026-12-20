/** CP-19D — calibração individual de 12 coeficientes por motor, período e coluna. */
import { createHash } from 'node:crypto';
import { CsvLoader, type LotteryDataset } from '../../services/CsvLoader';
import { TrainingDatasetFactory, type TrainingDatasetLoader } from './TrainingDatasetFactory';
import { fingerprintDataset } from './DatasetFingerprint';
import { PeriodContext } from '../../services/PeriodContext';
import { PERIOD_KEYS, type PeriodKey } from '../config/periods';
import { GLOBAL_WEIGHT_ENGINES, type GlobalWeightEngine } from './GlobalProvisionalWeightCatalog';
import { adaptSuperSeteTrainingWeights } from './SuperSeteTrainingWeightAdapter';
import { SuperSetePositionalWeightRegistry } from './SuperSetePositionalWeightRegistry';
import type { PredictiveScoringWeights } from './PredictiveScoring';
import { baselineSuperSeteEngineParameters, validateSuperSeteEngineParameters, type SuperSeteEngineParameters } from './SuperSeteEngineParameters';
import { extractSuperSeteFeatureSamples, rankSuperSeteFeatureVector, SUPERSETE_FEATURE_KEYS, SUPERSETE_FEATURE_CONTRACT_VERSION } from './SuperSeteFeatureContract';
export const SUPERSETE_TRAINING_RECIPE_VERSION = 'supersete-cp30.2-canonical-period-positional-v1';

export const SUPERSETE_TRAINING_FACTORS = SUPERSETE_FEATURE_KEYS satisfies readonly (keyof PredictiveScoringWeights)[];
export type SuperSeteTrainingFactor = typeof SUPERSETE_TRAINING_FACTORS[number];

interface SuperSeteTrainingContextIdentity {
  lottery:'supersete'; column:number; engine:GlobalWeightEngine; period:PeriodKey;
  campaignId:string; source:'local-engine-objective-optimization';
}
export interface SuperSeteInsufficientHistoryContext extends SuperSeteTrainingContextIdentity {
  status:'insufficient-history';
  /** Cobertura temporal apenas: não contém pesos, baseline ou parâmetros de runtime. */
  evidence:{datasetHash:string;referenceDate:string;contests:0;trainingSamples:0;holdoutSamples:0;
    meanScore:null;baselineScore:null;improvement:null;metricName:string;warnings:string[]};
}
export interface SuperSeteEligibleTrainingCandidate extends SuperSeteTrainingContextIdentity {
  status:'candidate'|'below-baseline'|'insufficient-evidence';
  weights:Record<SuperSeteTrainingFactor,number>; scoringWeights:PredictiveScoringWeights; engineParameters:SuperSeteEngineParameters;
  evidence:{datasetHash:string;referenceDate:string;contests:number;trainingSamples:number;holdoutSamples:number;
    meanScore:number|null;baselineScore:number|null;improvement:number|null;metricName:string;baselineModelVersion:string;baselineModelHash:string;baselineOperationalRole:'baseline'|'trained'; parameterBaselineScore?:number|null; parameterCandidateScore?:number|null; parameterImprovement?:number|null; parameterSearchTrials?:number;
    factorSignal:Record<SuperSeteTrainingFactor,number>;warnings:string[]};
}
/** Contexto indisponível é cobertura, não candidato e não contém artefato de pesos. */
export type SuperSeteTrainingCandidate = SuperSeteEligibleTrainingCandidate | SuperSeteInsufficientHistoryContext;
export interface SuperSeteTrainingReport {lottery:'supersete';referenceDate:string;requested:378;eligibleContexts:number;completed:number;belowBaseline:number;insufficientEvidence:number;insufficientHistory:number;publicationPerformed:false;activationPerformed:false;candidates:SuperSeteTrainingCandidate[];}
export type SuperSeteTrainingDraw={contest:number;date:string;digits:number[]};
export type SuperSeteTrainingSample={features:number[][];target:number};
type Draw=SuperSeteTrainingDraw;
type Sample=SuperSeteTrainingSample;

/** Objetivos independentes coerentes com a especialização funcional de cada motor.
 * Eles definem como o motor avalia uma estratégia; não são priors nem pesos pré-fixados.
 */
export const SUPERSETE_ENGINE_OBJECTIVES:Record<GlobalWeightEngine,{metric:string;score:(ranks:number[],probabilities:number[][],targets:number[])=>number}>={
 predictive:{metric:'reciprocal-log-loss-score',score:(r,p,t)=>mean(p.map((row,i)=>1/(1-Math.log(Math.max(1e-12,row[t[i]])))))},
 probability:{metric:'brier-calibration',score:(r,p,t)=>mean(p.map((row,i)=>{const b=row.reduce((s,v,d)=>s+(v-(d===t[i]?1:0))**2,0);return 1/(1+b);}))},
 statistical:{metric:'mean-reciprocal-rank',score:r=>mean(r.map(x=>1/x))},
 hybrid:{metric:'hybrid-rank-and-top3',score:r=>.5*mean(r.map(x=>1/x))+.5*mean(r.map(x=>x<=3?1:0))},
 specialist:{metric:'top3-hit-rate',score:r=>mean(r.map(x=>x<=3?1:0))},
 smartrandom:{metric:'rank-and-distribution-entropy',score:(r,p)=>.7*mean(r.map(x=>1/x))+.3*mean(p.map(row=>{const h=-row.reduce((s,v)=>s+(v>0?v*Math.log(v):0),0);return h/Math.log(10);}))},
 conservative:{metric:'lower-quartile-reciprocal-rank',score:r=>{const ordered=r.map(x=>1/x).sort((a,b)=>a-b);return mean(ordered.slice(0,Math.max(1,Math.ceil(ordered.length*.25))));}},
 balanced:{metric:'balanced-top1-top3-mrr',score:r=>.34*mean(r.map(x=>x===1?1:0))+.33*mean(r.map(x=>x<=3?1:0))+.33*mean(r.map(x=>1/x))},
 aggressive:{metric:'recent-top1-and-top3',score:r=>{const recent=r.slice(Math.floor(r.length/2));return .7*mean(recent.map(x=>x===1?1:0))+.3*mean(recent.map(x=>x<=3?1:0));}}
};
const mean=(v:number[])=>v.length?v.reduce((a,b)=>a+b,0)/v.length:0;
const sha=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const normalize=(v:number[])=>{const x=v.map(n=>Math.max(0,n)+1e-9),s=x.reduce((a,b)=>a+b,0);if(!Number.isFinite(s)||s<=0)throw Error('[CP-19D] Vetor de pesos sem massa positiva.');return x.map(n=>n/s);};
export function rowsFrom(data:LotteryDataset):Draw[]{
 const rows=data.dados.map((digits,i)=>{if(!Array.isArray(digits)||digits.length!==7||digits.some(n=>!Number.isInteger(n)||n<0||n>9))throw Error(`[CP-19D] Concurso ${data.concursos[i]} deve conter exatamente sete dígitos de 0 a 9.`);return {contest:data.concursos[i],date:data.datas[i],digits:[...digits]};});
 rows.sort((a,b)=>PeriodContext.parseDate(a.date).getTime()-PeriodContext.parseDate(b.date).getTime()||a.contest-b.contest);
 for(let i=1;i<rows.length;i++)if(PeriodContext.parseDate(rows[i-1].date).getTime()>=PeriodContext.parseDate(rows[i].date).getTime())throw Error('[CP-19D] Datas duplicadas ou não crescentes no histórico.');
 return rows;
}
function upperBound(values:number[], target:number):number{let low=0,high=values.length;while(low<high){const mid=(low+high)>>>1;if(values[mid]<=target)low=mid+1;else high=mid;}return low;}
function countRange(positions:number[],start:number,end:number):number{return upperBound(positions,end-1)-upperBound(positions,start-1);}
export function samples(rows:Draw[],column:number,recentWindow=10):Sample[]{
 return extractSuperSeteFeatureSamples(rows,column,recentWindow);
}
function signals(data:Sample[]):number[]{
 const pos=Array(12).fill(0),neg=Array(12).fill(0),pn=Array(12).fill(0),nn=Array(12).fill(0);
 for(const sample of data)sample.features.forEach((vector,digit)=>vector.forEach((value,index)=>{if(digit===sample.target){pos[index]+=value;pn[index]++;}else{neg[index]+=value;nn[index]++;}}));
 return pos.map((value,index)=>(pn[index]?value/pn[index]:0)-(nn[index]?neg[index]/nn[index]:0));
}
function deterministicRandom(seedText:string):()=>number{let state=parseInt(sha(seedText).slice(0,8),16)>>>0;if(!state)state=1;return()=>{state=(1664525*state+1013904223)>>>0;return (state+1)/4294967297;};}
function probabilityRow(sample:Sample,weights:number[]):number[]{
 const logits=sample.features.map(vector=>vector.reduce((sum,value,index)=>sum+value*weights[index],0));
 const max=Math.max(...logits),exp=logits.map(value=>Math.exp(Math.max(-40,Math.min(40,value-max))*8)),total=exp.reduce((a,b)=>a+b,0);
 return exp.map(value=>value/total);
}
export function ranksAndProbabilities(data:Sample[],weights:number[]):{ranks:number[];probabilities:number[][]}{
 const ranks:number[]=[],probabilities:number[][]=[];
 for(const sample of data){const scores=sample.features.map(vector=>vector.reduce((sum,value,index)=>sum+value*weights[index],0));const targetScore=scores[sample.target];const rank=1+scores.filter((score,digit)=>score>targetScore||(score===targetScore&&digit<sample.target)).length;ranks.push(rank);probabilities.push(probabilityRow(sample,weights));}
 return {ranks,probabilities};
}
export function objective(data:Sample[],weights:number[],engine:GlobalWeightEngine):number{if(!data.length)return 0;const result=ranksAndProbabilities(data,weights);return SUPERSETE_ENGINE_OBJECTIVES[engine].score(result.ranks,result.probabilities,data.map(sample=>sample.target));}
export function optimizeSuperSeteWeights(data:Sample[],engine:GlobalWeightEngine,seed:string,baselineWeights:number[],profile:SuperSeteEngineParameters):number[]{
 if(data.length===0)throw Error('[CP-19D] Não há amostras para otimizar.');
 const random=deterministicRandom(seed),count=20;const trainingSubset=data.length<=120?data:Array.from({length:120},(_,i)=>data[Math.floor(i*(data.length-1)/119)]);let best=normalize(baselineWeights),bestScore=parameterizedObjective(trainingSubset,best,engine,profile);
 // Busca determinística no simplex; cada motor usa sua própria função objetivo e sequência independente.
 for(let trial=0;trial<count;trial++){
  const candidate=normalize(Array.from({length:12},()=>-Math.log(Math.max(Number.EPSILON,random()))));
  const score=parameterizedObjective(trainingSubset,candidate,engine,profile);
  if(score>bestScore+1e-12){best=candidate;bestScore=score;}
 }
 // Refinamento coordenado local sem impor pesos-prior específicos ao motor.
 for(let round=0;round<1;round++){
  let improved=false;
  for(let index=0;index<12;index++)for(const delta of [-.08,-.03,.03,.08]){
   const candidate=[...best];candidate[index]=Math.max(1e-6,candidate[index]+delta);const normalized=normalize(candidate),score=parameterizedObjective(trainingSubset,normalized,engine,profile);
   if(score>bestScore+1e-12){best=normalized;bestScore=score;improved=true;}
  }
  if(!improved)break;
 }
 return best;
}
export function parameterizedObjective(data:Sample[],weights:number[],engine:GlobalWeightEngine,profile:SuperSeteEngineParameters):number{
 if(!data.length)return 0;
 const evaluated=data.map(sample=>rankSuperSeteFeatureVector(sample.features,sample.target,weights,profile));
 return SUPERSETE_ENGINE_OBJECTIVES[engine].score(evaluated.map(item=>item.rank),evaluated.map(item=>item.probabilities),data.map(sample=>sample.target));
}
export function parameterizedRank(sample:Sample,weights:number[],profile:SuperSeteEngineParameters):number{
 return rankSuperSeteFeatureVector(sample.features,sample.target,weights,profile).rank;
}
export function optimizeEngineParameters(data:Sample[],engine:GlobalWeightEngine,seed:string,baseline:SuperSeteEngineParameters,weights:number[]):SuperSeteEngineParameters{
 if(!data.length)throw Error('[CP-19K] Não há amostras para calibrar parâmetros internos.');
 const random=deterministicRandom(seed+'|engine-parameters'),trials=8;
 const subset=data.length<=64?data:Array.from({length:64},(_,i)=>data[Math.floor(i*(data.length-1)/63)]);
 let best=validateSuperSeteEngineParameters(baseline),bestScore=parameterizedObjective(subset,weights,engine,best);
 const blends=[.5,.65,.8,.9,1],exponents=[.7,1,1.2,1.45],penalties=[0,.05,.1,.2,.35],limits=[3,5,7,10];
 for(let trial=0;trial<trials;trial++){
  const raw=Array.from({length:5},()=>-Math.log(Math.max(Number.EPSILON,random()))),sum=raw.reduce((a,b)=>a+b,0);
  const candidate:SuperSeteEngineParameters={...best,
   analyticsWeights:{frequency:raw[0]/sum,delay:raw[1]/sum,recent:raw[2]/sum,transition:raw[3]/sum,stability:raw[4]/sum},
   adaptiveBlend:blends[Math.floor(random()*blends.length)],
   scoreExponent:exponents[Math.floor(random()*exponents.length)],
   selectionExponent:exponents[Math.floor(random()*exponents.length)],
   diversityPenalty:penalties[Math.floor(random()*penalties.length)],
   candidateLimit:limits[Math.floor(random()*limits.length)]
  };
  const score=parameterizedObjective(subset,weights,engine,candidate);
  if(score>bestScore+1e-12){best=validateSuperSeteEngineParameters(candidate);bestScore=score;}
 }
 return best;
}
function asWeights(values:number[]):Record<SuperSeteTrainingFactor,number>{return Object.fromEntries(SUPERSETE_TRAINING_FACTORS.map((factor,index)=>[factor,values[index]])) as Record<SuperSeteTrainingFactor,number>;}

export class SuperSeteIndependentTraining{
 static executar(options:{loader?:TrainingDatasetLoader;referenceDate?:Date;weightRegistry?:Pick<SuperSetePositionalWeightRegistry,'resolve'>}={}):SuperSeteTrainingReport{
  const loader=options.loader??CsvLoader,complete=loader.load('supersete','all'),weightRegistry=options.weightRegistry??new SuperSetePositionalWeightRegistry({loader});
  const referenceDate=options.referenceDate??complete.referenceDate??PeriodContext.resolveReferenceDate(complete.datas);
  const candidates:SuperSeteTrainingCandidate[]=[];
  for(const period of PERIOD_KEYS){
   const normalized=TrainingDatasetFactory.criar('supersete',period,referenceDate,loader),dataset=loader.load('supersete',period,referenceDate),draws=rowsFrom(dataset),datasetHash=fingerprintDataset({lottery:'supersete',draws:normalized.draws});
   if(normalized.eligibility==='insufficient-history'){
    for(let column=0;column<7;column++) for(const engine of GLOBAL_WEIGHT_ENGINES){
     candidates.push({lottery:'supersete',column:column+1,engine,period,campaignId:`supersete|column-${column+1}|${engine}|${period}`,status:'insufficient-history',source:'local-engine-objective-optimization',evidence:{datasetHash,referenceDate:PeriodContext.formatDate(referenceDate),contests:0,trainingSamples:0,holdoutSamples:0,meanScore:null,baselineScore:null,improvement:null,metricName:SUPERSETE_ENGINE_OBJECTIVES[engine].metric,warnings:[`feature-contract:${SUPERSETE_FEATURE_CONTRACT_VERSION}`,`Período ${period} indisponível: o histórico começa em ${normalized.historyFirstDate??'data não identificada'} e não cobre a janela solicitada. Nenhum baseline, treinamento, peso ou candidato foi consultado ou produzido.`]}});
    }
    continue;
   }
   for(let column=0;column<7;column++){
    const windowOptions=[10,20,30,50].map(window=>({window,data:samples(draws,column,window)}));
    for(const engine of GLOBAL_WEIGHT_ENGINES){
     const baselineResolved=weightRegistry.resolve(period,engine,column+1);
     const baselineEngineParameters=validateSuperSeteEngineParameters(baselineResolved.engineParameters);
     const baselineWeights=normalize(SUPERSETE_TRAINING_FACTORS.map(factor=>{const value=baselineResolved.weights[factor];if(typeof value!=='number'||!Number.isFinite(value)||value<0)throw new Error(`[CP-19D] Baseline operacional incompleto: ${period}/${engine}/C${column+1}/${factor}.`);return value;}));
     const chosenWindow=windowOptions.map(item=>({ ...item, score:item.data.length?parameterizedObjective(item.data.slice(0,Math.min(64,Math.floor(item.data.length*.7))),baselineWeights,engine,baselineEngineParameters):0 })).sort((a,b)=>b.score-a.score||a.window-b.window)[0];
     const all=chosenWindow.data,baselineAll=windowOptions.find(item=>item.window===baselineEngineParameters.recentWindow)?.data;
     if(!baselineAll)throw new Error(`[CP-19K] Janela baseline ausente para ${period}/${engine}/C${column+1}.`);
     const split=Math.floor(all.length*.7),train=all.slice(0,split),holdout=all.slice(split),baselineTrain=baselineAll.slice(0,split),baselineHoldout=baselineAll.slice(split),enough=train.length>=12&&holdout.length>=4,raw=train.length?signals(train):Array(12).fill(0);
     const metricName=SUPERSETE_ENGINE_OBJECTIVES[engine].metric;
     const operational=baselineResolved;
     const baselineModelHash=sha({identity:baselineResolved.identity,modelVersion:baselineResolved.modelVersion,weights:baselineResolved.weights,engineParameters:baselineEngineParameters});
     if(!enough){
      const native=asWeights(baselineWeights);
      candidates.push({lottery:'supersete',column:column+1,engine,period,campaignId:`supersete|column-${column+1}|${engine}|${period}`,status:'insufficient-evidence',source:'local-engine-objective-optimization',weights:native,scoringWeights:adaptSuperSeteTrainingWeights(native),engineParameters:baselineEngineParameters,evidence:{datasetHash,referenceDate:PeriodContext.formatDate(referenceDate),contests:draws.length,trainingSamples:train.length,holdoutSamples:holdout.length,meanScore:null,baselineScore:null,improvement:null,metricName,baselineModelVersion:operational.modelVersion,baselineModelHash,baselineOperationalRole:operational.operationalRole,parameterBaselineScore:null,parameterCandidateScore:null,parameterImprovement:null,parameterSearchTrials:0,factorSignal:asWeights(raw),warnings:[`feature-contract:${SUPERSETE_FEATURE_CONTRACT_VERSION}`,'Amostra insuficiente: mínimo de 12 amostras de treino e 4 de holdout; pesos operacionais atuais preservados.']}});
      continue;
     }
     const optimized=optimizeSuperSeteWeights(train,engine,`${datasetHash}|${period}|${column+1}|${engine}`,baselineWeights,{...baselineEngineParameters,recentWindow:chosenWindow.window}),native=asWeights(optimized),engineParameters=optimizeEngineParameters(train,engine,`${datasetHash}|${period}|${column+1}|${engine}`,{...baselineEngineParameters,recentWindow:chosenWindow.window},optimized),parameterCandidateScore=parameterizedObjective(train,optimized,engine,engineParameters),parameterBaselineScore=parameterizedObjective(baselineTrain,baselineWeights,engine,baselineEngineParameters),parameterImprovement=parameterCandidateScore-parameterBaselineScore,meanScore=parameterizedObjective(holdout,optimized,engine,engineParameters),baselineScore=parameterizedObjective(baselineHoldout,baselineWeights,engine,baselineEngineParameters),improvement=meanScore-baselineScore;
     const status:SuperSeteTrainingCandidate['status']=improvement>1e-9?'candidate':'below-baseline';
     const warnings=[`feature-contract:${SUPERSETE_FEATURE_CONTRACT_VERSION}`,...(status==='below-baseline'?['Objetivo específico do motor não superou os pesos operacionais vigentes no holdout; pesos não elegíveis para promoção.']:[])];
     candidates.push({lottery:'supersete',column:column+1,engine,period,campaignId:`supersete|column-${column+1}|${engine}|${period}`,status,source:'local-engine-objective-optimization',weights:native,scoringWeights:adaptSuperSeteTrainingWeights(native),engineParameters,evidence:{datasetHash,referenceDate:PeriodContext.formatDate(referenceDate),contests:draws.length,trainingSamples:train.length,holdoutSamples:holdout.length,meanScore,baselineScore,improvement,metricName,baselineModelVersion:operational.modelVersion,baselineModelHash,baselineOperationalRole:operational.operationalRole,parameterBaselineScore,parameterCandidateScore,parameterImprovement,parameterSearchTrials:8,factorSignal:asWeights(raw),warnings}});
    }
   }
  }
  if(candidates.length!==378)throw Error(`[CP-19D] Matriz incompleta: ${candidates.length}/378.`);
  if(new Set(candidates.map(c=>c.campaignId)).size!==378)throw Error('[CP-19D] Há contextos duplicados.');
  return {lottery:'supersete',referenceDate:PeriodContext.formatDate(referenceDate),requested:378,eligibleContexts:candidates.filter(c=>c.status!=='insufficient-history').length,completed:candidates.filter(c=>c.status==='candidate').length,belowBaseline:candidates.filter(c=>c.status==='below-baseline').length,insufficientEvidence:candidates.filter(c=>c.status==='insufficient-evidence').length,insufficientHistory:candidates.filter(c=>c.status==='insufficient-history').length,publicationPerformed:false,activationPerformed:false,candidates};
 }
}
