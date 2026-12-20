/**
 * CP-17C — treinamento local walk-forward dos 162 contextos da +Milionária.
 * Dezenas, Trevo 1 e Trevo 2 são treinados em matrizes independentes.
 * Gera candidatos exploratórios e evidência OOS; não publica, ativa ou persiste pesos.
 */
import { createHash } from 'node:crypto';
import { CsvLoader, type LotteryDataset } from '../../services/CsvLoader';
import { PeriodContext } from '../../services/PeriodContext';
import { PERIOD_KEYS, type PeriodKey } from '../config/periods';
import { GLOBAL_WEIGHT_ENGINES, type GlobalWeightEngine } from './GlobalProvisionalWeightCatalog';
import { TrainingDatasetFactory, type TrainingDatasetLoader } from './TrainingDatasetFactory';
import { fingerprintDataset } from './DatasetFingerprint';

export const MILIONARIA_NUMBER_FACTORS = [
  'frequencia','tendenciaFrequencia','estabilidadeFrequencia','atraso','atrasoRelativo',
  'regularidadeAtraso','taxaRecente','intensidadeRecente','persistenciaRecente',
  'distanciaRecente','probabilidade','suportePadrao'
] as const;
export const MILIONARIA_TREVO_FACTORS = ['frequency','recent','delay'] as const;
export type MilionariaTrainingDimension = 'numbers' | 'trevo-1' | 'trevo-2';
export type MilionariaDraw = { contest:number; date:string; numbers:number[]; trevo1:number; trevo2:number };
export type MilionariaSample = { features:number[][]; targets:Set<number> };

export interface MilionariaTrainingCandidate {
  lottery:'milionaria'; dimension:MilionariaTrainingDimension; engine:GlobalWeightEngine; period:PeriodKey;
  campaignId:string; status:'candidate'|'insufficient-evidence'|'insufficient-history'|'insufficient-data'; source:'local-expanding-window';
  weights:Record<string,number>;
  evidence:{datasetHash:string;referenceDate:string;contests:number;trainingSamples:number;holdoutSamples:number;
    meanScore:number|null;baselineScore:number|null;improvement:number|null;factorSignal:Record<string,number>;warnings:string[]};
}
export interface MilionariaTrainingReport {
  lottery:'milionaria';referenceDate:string;requested:162;completed:number;insufficientEvidence:number;insufficientHistory:number;insufficientData:number;
  sourceDatasetHash:string; sourceContestCount:number;
  publicationPerformed:false;activationPerformed:false;candidates:MilionariaTrainingCandidate[];
}

function hash(value:unknown):string{return createHash('sha256').update(JSON.stringify(value)).digest('hex');}
function mean(values:number[]):number{return values.length?values.reduce((a,b)=>a+b,0)/values.length:0;}
function std(values:number[]):number{const m=mean(values);return Math.sqrt(mean(values.map(v=>(v-m)**2)));}
export function normalizeMilionariaWeights(values:number[]):number[]{const positive=values.map(v=>Number.isFinite(v)&&v>0?v:0);const total=positive.reduce((a,b)=>a+b,0);return total>1e-12?positive.map(v=>v/total):positive.map(()=>1/positive.length);}
export function toMilionariaRows(data:LotteryDataset):MilionariaDraw[]{
  if(!Array.isArray(data.dadosExtras)||data.dadosExtras.length!==data.dados.length)throw new Error('[MilionariaIndependentTraining] dadosExtras desalinhado.');
  const rows=data.dados.map((numbers,i)=>{
    const extra=data.dadosExtras[i] as {trevo1?:number;trevo2?:number;trevos?:readonly number[]};
    const trevo1=extra?.trevo1??extra?.trevos?.[0],trevo2=extra?.trevo2??extra?.trevos?.[1];
    if(!Array.isArray(numbers)||numbers.length!==6||new Set(numbers).size!==6||numbers.some(n=>!Number.isInteger(n)||n<1||n>50))throw new Error(`[MilionariaIndependentTraining] Dezenas inválidas no índice ${i}.`);
    if(!Number.isInteger(trevo1)||!Number.isInteger(trevo2)||trevo1!<1||trevo1!>6||trevo2!<1||trevo2!>6||trevo1===trevo2)throw new Error(`[MilionariaIndependentTraining] Trevos inválidos no índice ${i}.`);
    return {contest:data.concursos[i],date:data.datas[i],numbers:[...numbers],trevo1:trevo1!,trevo2:trevo2!};
  });
  rows.sort((a,b)=>PeriodContext.parseDate(a.date).getTime()-PeriodContext.parseDate(b.date).getTime()||a.contest-b.contest);
  for(let i=1;i<rows.length;i++)if(PeriodContext.parseDate(rows[i-1].date).getTime()>=PeriodContext.parseDate(rows[i].date).getTime())throw new Error('[MilionariaIndependentTraining] Datas duplicadas ou fora de ordem após ordenação.');
  return rows;
}
function numberFeatures(history:MilionariaDraw[],n:number):number[]{
  const hits=history.map(r=>r.numbers.includes(n)?1:0),len=hits.length;if(!len)throw new Error('Histórico numérico vazio.');
  const recent=(size:number)=>hits.slice(-size),r5=recent(5),r10=recent(10),r20=recent(20),prior20=hits.slice(Math.max(0,len-40),Math.max(0,len-20));
  const positions=hits.map((v,i)=>v?i:-1).filter(i=>i>=0),gaps=positions.slice(1).map((p,i)=>p-positions[i]);
  let delay=0;for(let i=len-1;i>=0&&!hits[i];i--)delay++;
  const recentRate=mean(r20),priorRate=mean(prior20.length?prior20:[0]);
  const endingRate=history.reduce((sum,row)=>sum+row.numbers.filter(x=>x%10===n%10).length,0)/(len*6);
  return [mean(hits),recentRate-priorRate,1-Math.min(1,Math.abs(recentRate-priorRate)),Math.min(delay,50)/50,delay/len,1/(1+std(gaps)),mean(r10),mean(r5),recentRate-priorRate,1/(1+delay),(positions.length+1)/(len+50),endingRate];
}
function trevoFeatures(history:MilionariaDraw[],value:number,dimension:'trevo-1'|'trevo-2'):number[]{
  const key=dimension==='trevo-1'?'trevo1':'trevo2',hits=history.map(r=>r[key]===value?1:0),len=hits.length;
  if(!len)throw new Error('Histórico posicional vazio.');
  let delay=0;for(let i=len-1;i>=0&&!hits[i];i--)delay++;
  return [mean(hits),mean(hits.slice(-Math.min(20,len))),Math.min(delay,50)/50];
}
export function buildMilionariaSamples(rows:MilionariaDraw[],dimension:MilionariaTrainingDimension):MilionariaSample[]{
  const samples:MilionariaSample[]=[];
  for(let i=1;i<rows.length;i++){
    const history=rows.slice(0,i),target=rows[i];
    if(dimension==='numbers')samples.push({features:Array.from({length:50},(_,j)=>numberFeatures(history,j+1)),targets:new Set(target.numbers)});
    else {const value=dimension==='trevo-1'?target.trevo1:target.trevo2;samples.push({features:Array.from({length:6},(_,j)=>trevoFeatures(history,j+1,dimension)),targets:new Set([value])});}
  }
  return samples;
}
export function calculateMilionariaFactorSignals(samples:MilionariaSample[],dimension:MilionariaTrainingDimension):number[]{
  const factorCount=dimension==='numbers'?MILIONARIA_NUMBER_FACTORS.length:MILIONARIA_TREVO_FACTORS.length;
  const pos=Array(factorCount).fill(0),neg=Array(factorCount).fill(0),posN=Array(factorCount).fill(0),negN=Array(factorCount).fill(0);
  for(const sample of samples)sample.features.forEach((features,index)=>features.forEach((v,j)=>{
    if(sample.targets.has(index+1)){pos[j]+=v;posN[j]++;}else{neg[j]+=v;negN[j]++;}
  }));
  return pos.map((v,i)=>(posN[i]?v/posN[i]:0)-(negN[i]?neg[i]/negN[i]:0));
}
const ENGINE_PRIOR:Record<GlobalWeightEngine,[number,number,number]>={
  predictive:[.35,.45,.20],probability:[.60,.30,.10],statistical:[.65,.25,.10],hybrid:[.40,.40,.20],specialist:[.50,.35,.15],
  smartrandom:[.30,.45,.25],conservative:[.70,.20,.10],balanced:[.55,.35,.10],aggressive:[.25,.55,.20]
};
export function getMilionariaPrior(engine:GlobalWeightEngine,dimension:MilionariaTrainingDimension,factors:readonly string[]):number[]{
  const [frequency,recent,delay]=ENGINE_PRIOR[engine];
  if(dimension!=='numbers')return [frequency,recent,delay];
  const trend=(frequency+recent)/2;
  return factors.map(f=>f==='frequencia'||f==='probabilidade'||f==='suportePadrao'?frequency:
    f==='tendenciaFrequencia'||f==='estabilidadeFrequencia'||f==='persistenciaRecente'?trend:
    f==='taxaRecente'||f==='intensidadeRecente'?recent:delay);
}
export function evaluateMilionariaSamples(samples:MilionariaSample[],weights:number[],dimension:MilionariaTrainingDimension):number{
  const hits=samples.map(sample=>{
    const ranked=sample.features.map((f,i)=>({id:i+1,score:f.reduce((s,v,j)=>s+v*weights[j],0)})).sort((a,b)=>b.score-a.score||a.id-b.id);
    const selected=ranked.slice(0,dimension==='numbers'?6:1).map(x=>x.id);
    return selected.filter(id=>sample.targets.has(id)).length;
  });return mean(hits);
}
export function getMilionariaBaseline(dimension:MilionariaTrainingDimension):number{return dimension==='numbers'?36/50:1/6;}

export class MilionariaIndependentTraining{
  static executar(options:{loader?:TrainingDatasetLoader;referenceDate?:Date;now?:()=>Date}={}):MilionariaTrainingReport{
    const loader=options.loader??CsvLoader,complete=loader.load('milionaria','all',options.referenceDate);
    const sourceDataset=TrainingDatasetFactory.criar('milionaria','all',options.referenceDate,loader);
    const sourceDatasetHash=fingerprintDataset({lottery:'milionaria',draws:sourceDataset.draws});
    const referenceDate=complete.referenceDate??PeriodContext.resolveReferenceDate(complete.datas);
    const candidates:MilionariaTrainingCandidate[]=[];
    for(const period of PERIOD_KEYS){
      const dataset=loader.load('milionaria',period,referenceDate),rows=toMilionariaRows(dataset);
      const unavailable = dataset.periodContext?.eligibility;
      const datasetHash=unavailable && unavailable !== 'eligible'
        ? hash({lottery:'milionaria',period,referenceDate:PeriodContext.formatDate(referenceDate),eligibility:unavailable,historyFirstDate:dataset.periodContext?.historyFirstDate,historyLastDate:dataset.periodContext?.historyLastDate,minimumAvailableDate:dataset.periodContext?.minimumAvailableDate})
        : hash(rows.map(r=>[r.contest,r.date,r.numbers,r.trevo1,r.trevo2]));
      if(unavailable && unavailable !== 'eligible') {
        for(const dimension of ['numbers','trevo-1','trevo-2'] as const) for(const engine of GLOBAL_WEIGHT_ENGINES) {
          candidates.push({lottery:'milionaria',dimension,engine,period,campaignId:`milionaria|${dimension}|${engine}|${period}`,status:unavailable,source:'local-expanding-window',weights:{},evidence:{datasetHash,referenceDate:PeriodContext.formatDate(referenceDate),contests:0,trainingSamples:0,holdoutSamples:0,meanScore:null,baselineScore:null,improvement:null,factorSignal:{},warnings:[unavailable==='insufficient-history'?`Período indisponível: histórico inicia em ${dataset.periodContext?.historyFirstDate??'data desconhecida'}; janela integral disponível a partir de ${dataset.periodContext?.minimumAvailableDate??'data a determinar'}. Nenhum candidato ou peso foi criado.`:'Período sem dados suficientes; nenhum candidato ou peso foi criado.']}});
        }
        continue;
      }
      for(const dimension of ['numbers','trevo-1','trevo-2'] as const){
        const samples=buildMilionariaSamples(rows,dimension),split=Math.floor(samples.length*.7),train=samples.slice(0,split),holdout=samples.slice(split);
        const factors=dimension==='numbers'?[...MILIONARIA_NUMBER_FACTORS]:[...MILIONARIA_TREVO_FACTORS];
        const enough=train.length>=12&&holdout.length>=4,raw=enough?calculateMilionariaFactorSignals(train,dimension):factors.map(()=>0);
        const hasSignal=raw.some(v=>v>1e-9),eligible=enough&&hasSignal;
        const warnings:string[]=[];if(!enough)warnings.push('Amostra insuficiente: exige pelo menos 12 amostras de treino e 4 de holdout.');
        if(enough&&!hasSignal)warnings.push('Nenhum sinal positivo foi detectado nos fatores; candidato não elegível.');
        for(const engine of GLOBAL_WEIGHT_ENGINES){
          const prior=getMilionariaPrior(engine,dimension,factors),weights=normalizeMilionariaWeights(raw.map((v,i)=>(Math.max(0,v)+1e-6)*prior[i]));
          const meanScore=eligible?evaluateMilionariaSamples(holdout,weights,dimension):null,base=eligible?getMilionariaBaseline(dimension):null;
          candidates.push({lottery:'milionaria',dimension,engine,period,campaignId:`milionaria|${dimension}|${engine}|${period}`,status:eligible?'candidate':'insufficient-evidence',source:'local-expanding-window',weights:Object.fromEntries(factors.map((f,i)=>[f,weights[i]])),evidence:{datasetHash,referenceDate:PeriodContext.formatDate(referenceDate),contests:rows.length,trainingSamples:train.length,holdoutSamples:holdout.length,meanScore,baselineScore:base,improvement:meanScore!==null&&base!==null?meanScore-base:null,factorSignal:Object.fromEntries(factors.map((f,i)=>[f,raw[i]])),warnings:[...warnings]}});
        }
      }
    }
    if(candidates.length!==162)throw new Error(`[MilionariaIndependentTraining] Matriz incompleta: ${candidates.length}/162.`);
    const completed=candidates.filter(c=>c.status==='candidate').length;
    const insufficientHistory=candidates.filter(c=>c.status==='insufficient-history').length;
    const insufficientEvidence=candidates.filter(c=>c.status==='insufficient-evidence').length;
    const insufficientData=candidates.filter(c=>c.status==='insufficient-data').length;
    return {lottery:'milionaria',referenceDate:PeriodContext.formatDate(referenceDate),requested:162,completed,insufficientEvidence,insufficientHistory,insufficientData,sourceDatasetHash,sourceContestCount:sourceDataset.selectedDraws,publicationPerformed:false,activationPerformed:false,candidates};
  }
}
