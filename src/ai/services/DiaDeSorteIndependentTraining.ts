/**
 * CAMINHO: src/ai/services/DiaDeSorteIndependentTraining.ts
 * DATA: 03/12/2026
 * MOTIVO: Alinhar o treinamento local aos contratos de pesos realmente consumidos pelo runtime.
 * RESPONSABILIDADE: Treinar separadamente dezenas (main) e Mês da Sorte (month), nos nove motores e seis períodos.
 * SEGURANÇA: Gera candidatos locais; não publica, promove ou ativa pesos.
 */
import { createHash } from 'node:crypto';
import { CsvLoader, type LotteryDataset } from '../../services/CsvLoader';
import { PeriodContext } from '../../services/PeriodContext';
import { PERIOD_KEYS, type PeriodKey } from '../config/periods';
import { TrainingDatasetFactory, type TrainingDatasetLoader } from './TrainingDatasetFactory';
import { fingerprintDataset } from './DatasetFingerprint';
import { GLOBAL_WEIGHT_ENGINES, type GlobalWeightEngine } from './GlobalProvisionalWeightCatalog';

export const DIA_DE_SORTE_NUMBER_FACTORS = [
  'frequencia','tendenciaFrequencia','estabilidadeFrequencia','atraso','atrasoRelativo',
  'regularidadeAtraso','taxaRecente','intensidadeRecente','persistenciaRecente',
  'distanciaRecente','probabilidade','suportePadrao'
] as const;
export const DIA_DE_SORTE_MONTH_FACTORS = ['frequency','delay','recent','transition','stability'] as const;
export type DiaDeSorteDimension = 'main' | 'month';
type Draw = { contest:number; date:string; numbers:number[]; month:number };
type Sample = { features:number[][]; target:Set<number> };
export interface DiaDeSorteCandidate {
  lottery:'diadesorte'; dimension:DiaDeSorteDimension; engine:GlobalWeightEngine; period:PeriodKey;
  campaignId:string; status:'candidate'|'insufficient-evidence'|'insufficient-history'|'insufficient-data'; source:'local-expanding-window';
  /** Pesos nativos consumidos diretamente pelo motor/dimensão. */
  weights:Record<string,number>;
  /** Scoring compartilhado de 12 fatores numéricos; separado do schema nativo. */
  scoringWeights?:Record<string,number>;
  evidence:{datasetHash:string;referenceDate:string;contests:number;trainingSamples:number;holdoutSamples:number;meanScore:number|null;baselineScore:number|null;improvement:number|null;factorSignal:Record<string,number>;warnings:string[]};
}
export interface DiaDeSorteTrainingReport {
  lottery:'diadesorte'; referenceDate:string; sourceDatasetHash:string; requested:108; completed:number; insufficientEvidence:number; insufficientHistory:number; insufficientData:number;
  publicationPerformed:false; activationPerformed:false; candidates:DiaDeSorteCandidate[];
}
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const mean=(a:number[])=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
const std=(a:number[])=>{const m=mean(a);return Math.sqrt(mean(a.map(x=>(x-m)**2)));};
function normalize(a:number[]):number[]{const p=a.map(x=>Number.isFinite(x)&&x>0?x:0),s=p.reduce((x,y)=>x+y,0);return s>1e-12?p.map(x=>x/s):p.map(()=>1/p.length);}
function rowsOf(d:LotteryDataset):Draw[]{
  if(d.dadosExtras.length!==d.dados.length)throw Error('[DiaDeSorteTraining] dadosExtras desalinhado.');
  const rows=d.dados.map((numbers,i)=>{const month=Number(d.dadosExtras[i]);if(!Array.isArray(numbers)||numbers.length!==7||new Set(numbers).size!==7||numbers.some(n=>!Number.isInteger(n)||n<1||n>31))throw Error(`[DiaDeSorteTraining] Dezenas inválidas no índice ${i}.`);if(!Number.isInteger(month)||month<1||month>12)throw Error(`[DiaDeSorteTraining] Mês inválido no índice ${i}.`);return {contest:d.concursos[i],date:d.datas[i],numbers:[...numbers],month};});
  rows.sort((a,b)=>PeriodContext.parseDate(a.date).getTime()-PeriodContext.parseDate(b.date).getTime()||a.contest-b.contest);
  for(let i=1;i<rows.length;i++)if(PeriodContext.parseDate(rows[i-1].date).getTime()>=PeriodContext.parseDate(rows[i].date).getTime())throw Error('[DiaDeSorteTraining] Datas duplicadas.');
  return rows;
}
function numberFeatures(history:Draw[],n:number):number[]{
  const hits=history.map(r=>r.numbers.includes(n)?1:0),len=hits.length;if(!len)throw Error('[DiaDeSorteTraining] Histórico numérico vazio.');
  const r=(size:number)=>hits.slice(-size),r5=r(5),r10=r(10),r20=r(20),prior20=hits.slice(Math.max(0,len-40),Math.max(0,len-20));
  const positions=hits.map((v,i)=>v?i:-1).filter(i=>i>=0),gaps=positions.slice(1).map((p,i)=>p-positions[i]);
  let delay=0;for(let i=len-1;i>=0&&!hits[i];i--)delay++;
  const recentRate=mean(r20),priorRate=mean(prior20.length?prior20:[0]);
  const sameEnding=history.reduce((sum,row)=>sum+row.numbers.filter(x=>x%10===n%10).length,0)/(len*7);
  return [mean(hits),recentRate-priorRate,1-Math.min(1,Math.abs(recentRate-priorRate)),Math.min(delay,50)/50,delay/len,1/(1+std(gaps)),mean(r10),mean(r5),recentRate-priorRate,1/(1+delay),(positions.length+1)/(len+50),sameEnding];
}
function monthFeatures(history:Draw[],month:number):number[]{
  const hits=history.map(r=>r.month===month?1:0),len=hits.length;if(!len)throw Error('[DiaDeSorteTraining] Histórico do mês vazio.');
  let delay=0;for(let i=len-1;i>=0&&!hits[i];i--)delay++;
  const half=Math.max(1,Math.floor(len/2)),first=hits.slice(0,half),second=hits.slice(half);
  const firstRate=mean(first),secondRate=mean(second),lastMonth=history[len-1].month;
  let transitionTotal=0,transitionHits=0;
  for(let i=1;i<history.length;i++)if(history[i-1].month===lastMonth){transitionTotal++;if(history[i].month===month)transitionHits++;}
  return [mean(hits),Math.min(delay,50)/50,mean(hits.slice(-Math.min(20,len))),transitionTotal?transitionHits/transitionTotal:0,1-Math.min(1,Math.abs(firstRate-secondRate))];
}
function samples(rows:Draw[],dimension:DiaDeSorteDimension):Sample[]{
  const count=dimension==='main'?31:12,out:Sample[]=[];
  const start=Math.max(30,rows.length-41);
  for(let i=start;i<rows.length;i++){const history=rows.slice(0,i),target=rows[i];out.push({features:Array.from({length:count},(_,j)=>dimension==='main'?numberFeatures(history,j+1):monthFeatures(history,j+1)),target:new Set(dimension==='main'?target.numbers:[target.month])});}
  return out;
}
function signals(data:Sample[]):number[]{
  const factorCount=data[0]?.features[0]?.length??0,pos=Array(factorCount).fill(0),neg=Array(factorCount).fill(0),pn=Array(factorCount).fill(0),nn=Array(factorCount).fill(0);
  for(const s of data)s.features.forEach((f,i)=>f.forEach((v,j)=>{if(s.target.has(i+1)){pos[j]+=v;pn[j]++;}else{neg[j]+=v;nn[j]++;}}));
  return pos.map((v,i)=>(pn[i]?v/pn[i]:0)-(nn[i]?neg[i]/nn[i]:0));
}
const ENGINE_PRIOR:Record<GlobalWeightEngine,[number,number,number]>={predictive:[.35,.45,.20],probability:[.60,.30,.10],statistical:[.65,.25,.10],hybrid:[.40,.40,.20],specialist:[.50,.35,.15],smartrandom:[.30,.45,.25],conservative:[.70,.20,.10],balanced:[.55,.35,.10],aggressive:[.25,.55,.20]};
const NATIVE_MAIN_FACTORS:Partial<Record<GlobalWeightEngine,readonly string[]>>={
  hybrid:['frequencia','atraso','probabilidade','padrao'],specialist:['frequencia','atraso','padrao'],
  conservative:['frequencia','atraso'],balanced:['frequencia','atraso','probabilidade','padrao'],
  aggressive:['padrao','probabilidade','frequencia','atraso']
};
const MONTH_PRIOR:Record<GlobalWeightEngine,number[]>={
  predictive:[.20,.08,.25,.32,.15],probability:[.32,.08,.22,.20,.18],statistical:[.38,.12,.18,.17,.15],hybrid:[.22,.10,.24,.27,.17],specialist:[.30,.10,.22,.23,.15],smartrandom:[.18,.12,.20,.22,.28],conservative:[.42,.08,.12,.13,.25],balanced:[.25,.12,.22,.21,.20],aggressive:[.14,.08,.30,.32,.16]
};
function prior(engine:GlobalWeightEngine,dimension:DiaDeSorteDimension):number[]{
  if(dimension==='month')return MONTH_PRIOR[engine];
  const [frequency,recent,delay]=ENGINE_PRIOR[engine],trend=(frequency+recent)/2;
  return DIA_DE_SORTE_NUMBER_FACTORS.map(f=>f==='frequencia'||f==='probabilidade'||f==='suportePadrao'?frequency:f==='tendenciaFrequencia'||f==='estabilidadeFrequencia'||f==='persistenciaRecente'?trend:f==='taxaRecente'||f==='intensidadeRecente'?recent:delay);
}
function score(data:Sample[],w:number[],dimension:DiaDeSorteDimension):number{
  return mean(data.map(s=>s.features.map((f,i)=>({id:i+1,v:f.reduce((a,x,j)=>a+x*w[j],0)})).sort((a,b)=>b.v-a.v||a.id-b.id).slice(0,dimension==='main'?7:1).filter(x=>s.target.has(x.id)).length));
}
export class DiaDeSorteIndependentTraining {
 static executar(options:{loader?:TrainingDatasetLoader}={}):DiaDeSorteTrainingReport{
  const loader=options.loader??CsvLoader,all=loader.load('diadesorte','all'),reference=all.referenceDate??PeriodContext.resolveReferenceDate(all.datas);
  const sourceDataset=TrainingDatasetFactory.criar('diadesorte','all',reference,loader);
  const sourceDatasetHash=fingerprintDataset({lottery:'diadesorte',draws:sourceDataset.draws}),out:DiaDeSorteCandidate[]=[];
  for(const period of PERIOD_KEYS){
   const ds=loader.load('diadesorte',period,reference),rows=rowsOf(ds),unavailable=ds.periodContext?.eligibility;
   const datasetHash=unavailable && unavailable!=='eligible'
    ? hash({lottery:'diadesorte',period,referenceDate:PeriodContext.formatDate(reference),eligibility:unavailable,historyFirstDate:ds.periodContext?.historyFirstDate,historyLastDate:ds.periodContext?.historyLastDate,minimumAvailableDate:ds.periodContext?.minimumAvailableDate})
    : hash(rows.map(r=>[r.contest,r.date,r.numbers,r.month]));
   if(unavailable && unavailable!=='eligible'){
    for(const dimension of ['main','month'] as const) for(const engine of GLOBAL_WEIGHT_ENGINES){
     out.push({lottery:'diadesorte',dimension,engine,period,campaignId:`diadesorte|${dimension}|${engine}|${period}`,status:unavailable,source:'local-expanding-window',weights:{},evidence:{datasetHash,referenceDate:PeriodContext.formatDate(reference),contests:0,trainingSamples:0,holdoutSamples:0,meanScore:null,baselineScore:null,improvement:null,factorSignal:{},warnings:[unavailable==='insufficient-history'?`Período indisponível: histórico inicia em ${ds.periodContext?.historyFirstDate??'data desconhecida'}; janela integral disponível a partir de ${ds.periodContext?.minimumAvailableDate??'data a determinar'}. Nenhum candidato ou peso foi criado.`:'Período sem dados suficientes; nenhum candidato ou peso foi criado.']}});
    }
    continue;
   }
   for(const dimension of ['main','month'] as const){
    const ss=samples(rows,dimension),split=Math.floor(ss.length*.7),train=ss.slice(0,split),hold=ss.slice(split),factors=dimension==='main'?DIA_DE_SORTE_NUMBER_FACTORS:DIA_DE_SORTE_MONTH_FACTORS;
    const enough=train.length>=12&&hold.length>=4,raw=enough?signals(train):Array(factors.length).fill(0),base=dimension==='main'?49/31:1/12;
    for(const engine of GLOBAL_WEIGHT_ENGINES){
     const w=normalize(raw.map((x,i)=>(Math.max(0,x)+1e-6)*prior(engine,dimension)[i]));
     const meanScore=enough?score(hold,w,dimension):null,improvement=meanScore===null?null:meanScore-base;
     const eligible=enough&&raw.some(x=>x>1e-9)&&meanScore!==null&&meanScore>base;
     const scoringWeights=dimension==='main'?Object.fromEntries(DIA_DE_SORTE_NUMBER_FACTORS.map((f,i)=>[f,w[i]])):undefined;
     let nativeWeights:Record<string,number>;
     if(dimension==='month') nativeWeights=Object.fromEntries(DIA_DE_SORTE_MONTH_FACTORS.map((f,i)=>[f,w[i]]));
     else {
       const scoring=scoringWeights!;
       const nativeFactors=NATIVE_MAIN_FACTORS[engine];
       nativeWeights=nativeFactors?Object.fromEntries(nativeFactors.map(f=>[f,scoring[f==='padrao'?'suportePadrao':f]])):scoring;
       const total=Object.values(nativeWeights).reduce((a,b)=>a+b,0);
       if(total>0)nativeWeights=Object.fromEntries(Object.entries(nativeWeights).map(([f,v])=>[f,v/total]));
     }
     const warnings:string[]=[];if(!enough)warnings.push('Amostra insuficiente: mínimo 12 treino e 4 holdout.');if(enough&&!raw.some(x=>x>1e-9))warnings.push('Sem sinal positivo nos fatores.');if(meanScore!==null&&meanScore<=base)warnings.push('Resultado exploratório no holdout não superou o baseline; candidato não elegível.');
     out.push({lottery:'diadesorte',dimension,engine,period,campaignId:`diadesorte|${dimension}|${engine}|${period}`,status:eligible?'candidate':'insufficient-evidence',source:'local-expanding-window',weights:nativeWeights,scoringWeights,evidence:{datasetHash,referenceDate:PeriodContext.formatDate(reference),contests:rows.length,trainingSamples:train.length,holdoutSamples:hold.length,meanScore,baselineScore:base,improvement,factorSignal:Object.fromEntries(factors.map((f,i)=>[f,raw[i]])),warnings}});
    }
   }
  }
  if(out.length!==108)throw Error(`[DiaDeSorteTraining] Matriz incompleta ${out.length}/108.`);
  const completed=out.filter(x=>x.status==='candidate').length;
  const insufficientHistory=out.filter(x=>x.status==='insufficient-history').length;
  const insufficientEvidence=out.filter(x=>x.status==='insufficient-evidence').length;
  const insufficientData=out.filter(x=>x.status==='insufficient-data').length;
  return {lottery:'diadesorte',referenceDate:PeriodContext.formatDate(reference),sourceDatasetHash,requested:108,completed,insufficientEvidence,insufficientHistory,insufficientData,publicationPerformed:false,activationPerformed:false,candidates:out};
 }
}
