/** CP-19D — avaliação exploratória OOS por motor, período e coluna. Não confirma artefatos persistidos. */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CsvLoader, type LotteryDataset } from '../../services/CsvLoader';
import { PeriodContext } from '../../services/PeriodContext';
import { PERIOD_KEYS, type PeriodKey } from '../config/periods';
import { GLOBAL_WEIGHT_ENGINES, type GlobalWeightEngine } from './GlobalProvisionalWeightCatalog';

type Draw = { contest:number; date:string; digits:number[] };
type Sample = { features:number[][]; target:number };
export type SuperSeteValidationStatus = 'promising-unconfirmed'|'below-baseline'|'unstable'|'insufficient-evidence'|'insufficient-history';
export interface SuperSeteFoldResult { fold:number; trainingSamples:number; holdoutSamples:number; hits:number; score:number; baseline:number; improvement:number; }
export interface SuperSeteContextValidation {
  lottery:'supersete'; column:number; engine:GlobalWeightEngine; period:PeriodKey; status:SuperSeteValidationStatus;
  evidence:{datasetHash:string;referenceDate:string;contests:number;folds:number;holdoutSamples:number;hits:number;meanScore:number|null;baselineScore:number;meanImprovement:number|null;positiveFolds:number;positiveFoldRate:number|null;pValue:number|null;holmAdjustedPValue:number|null;foldResults:SuperSeteFoldResult[];warnings:string[]};
}
export interface SuperSeteWalkForwardReport {
  schemaVersion:'1.0.0'; lottery:'supersete'; protocol:'expanding-window-oos-holm-378'; referenceDate:string; requested:378; validated:number; eligibleContexts:number;
  insufficientEvidence:number; insufficientHistory:number;promisingUnconfirmed:number;belowBaseline:number;unstable:number;familySize:378;alpha:number;
  persistedCandidateConfirmationPerformed:false;publicationPerformed:false;activationPerformed:false;contexts:SuperSeteContextValidation[];
}
const BASELINE=0.1, ALPHA=0.05;
const PRIORS:Record<GlobalWeightEngine,number[]>={
 predictive:[.20,.30,.25,.10,.15],probability:[.35,.25,.15,.10,.15],statistical:[.35,.15,.15,.15,.20],hybrid:[.25,.25,.20,.10,.20],specialist:[.25,.25,.20,.10,.20],smartrandom:[.15,.30,.20,.10,.25],conservative:[.35,.15,.10,.20,.20],balanced:[.25,.20,.20,.15,.20],aggressive:[.15,.35,.25,.05,.15]
};
const mean=(v:number[])=>v.length?v.reduce((a,b)=>a+b,0)/v.length:0;
const sha=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const normalize=(v:number[])=>{const a=v.map(x=>Math.max(0,x)+1e-6),s=a.reduce((x,y)=>x+y,0);return a.map(x=>x/s);};
function rowsFrom(data:LotteryDataset):Draw[]{
 const rows=data.dados.map((digits,i)=>{if(!Array.isArray(digits)||digits.length!==7||digits.some(n=>!Number.isInteger(n)||n<0||n>9))throw Error(`[CP-19D] Concurso ${data.concursos[i]} inválido: esperado sete dígitos 0..9.`);return {contest:data.concursos[i],date:data.datas[i],digits:[...digits]};});
 rows.sort((a,b)=>PeriodContext.parseDate(a.date).getTime()-PeriodContext.parseDate(b.date).getTime()||a.contest-b.contest);
 for(let i=1;i<rows.length;i++)if(PeriodContext.parseDate(rows[i-1].date).getTime()>=PeriodContext.parseDate(rows[i].date).getTime())throw Error('[CP-19D] Datas duplicadas ou não crescentes.');
 return rows;
}
function feature(history:Draw[],column:number,digit:number):number[]{
 const hits=history.map(r=>r.digits[column]===digit?1:0),n=hits.length;if(!n)throw Error('[CP-19D] Histórico posicional vazio.');
 const recent=mean(hits.slice(-Math.min(10,n))),prior=mean(hits.slice(Math.max(0,n-20),Math.max(0,n-10)));let delay=0;for(let i=n-1;i>=0&&!hits[i];i--)delay++;
 return [mean(hits),recent,recent-prior,Math.min(delay,30)/30,1-Math.min(1,Math.abs(recent-prior))];
}
function samples(rows:Draw[],column:number):Sample[]{const out:Sample[]=[];for(let i=1;i<rows.length;i++)out.push({features:Array.from({length:10},(_,d)=>feature(rows.slice(0,i),column,d)),target:rows[i].digits[column]});return out;}
function factorSignals(data:Sample[]):number[]{const pos=Array(5).fill(0),neg=Array(5).fill(0),pn=Array(5).fill(0),nn=Array(5).fill(0);for(const s of data)s.features.forEach((f,d)=>f.forEach((v,j)=>{if(d===s.target){pos[j]+=v;pn[j]++;}else{neg[j]+=v;nn[j]++;}}));return pos.map((v,i)=>(pn[i]?v/pn[i]:0)-(nn[i]?neg[i]/nn[i]:0));}
function predict(sample:Sample,weights:number[]):number{let best=-1,bestScore=-Infinity;sample.features.forEach((f,d)=>{const score=f.reduce((s,v,i)=>s+v*weights[i],0);if(score>bestScore){best=d;bestScore=score;}});return best;}
function folds(data:Sample[],minimumTrain=12,minimumHoldout=4,maxFolds=5):Array<{train:Sample[];holdout:Sample[]}>{
 if(data.length<minimumTrain+minimumHoldout*3)return[];const count=Math.min(maxFolds,Math.floor((data.length-minimumTrain)/minimumHoldout));if(count<3)return[];
 const block=Math.floor((data.length-minimumTrain)/count),out=[] as Array<{train:Sample[];holdout:Sample[]}>;let cursor=minimumTrain;
 for(let i=0;i<count;i++){const end=i===count-1?data.length:Math.min(data.length,cursor+block);if(end-cursor>=minimumHoldout)out.push({train:data.slice(0,cursor),holdout:data.slice(cursor,end)});cursor=end;}return out;
}
/** Exact one-sided binomial tail P[X >= observed | n,p]. */
export function binomialUpperTail(observed:number,n:number,p=BASELINE):number{
 if(!Number.isInteger(observed)||!Number.isInteger(n)||observed<0||n<0||observed>n||p<0||p>1)throw Error('[CP-19D] Parâmetros binomiais inválidos.');
 if(observed===0)return 1;let probability=Math.pow(1-p,n),sum=0;for(let k=0;k<=n;k++){if(k>=observed)sum+=probability;if(k<n)probability=probability*((n-k)/(k+1))*(p/(1-p));}return Math.min(1,sum);
}
/** Holm step-down adjusted p-values; ties are handled conservatively and output order is preserved. */
export function holmAdjust(pValues:number[]):number[]{
 if(pValues.some(p=>!Number.isFinite(p)||p<0||p>1))throw Error('[CP-19D] p-value inválido.');const order=pValues.map((p,i)=>({p,i})).sort((a,b)=>a.p-b.p||a.i-b.i),out=Array(pValues.length).fill(1);let running=0;
 order.forEach((item,rank)=>{running=Math.max(running,Math.min(1,(order.length-rank)*item.p));out[item.i]=running;});return out;
}
export class SuperSeteWalkForwardValidation{
 static executar(options:{loader?:typeof CsvLoader;referenceDate?:Date}={}):SuperSeteWalkForwardReport{
  const loader=options.loader??CsvLoader,complete=loader.load('supersete','all'),referenceDate=options.referenceDate??complete.referenceDate??PeriodContext.resolveReferenceDate(complete.datas),contexts:SuperSeteContextValidation[]=[];
  for(const period of PERIOD_KEYS){const dataset=loader.load('supersete',period,referenceDate),rows=rowsFrom(dataset),unavailable=dataset.periodContext?.eligibility,datasetHash=sha(unavailable&&unavailable!=='eligible'?{lottery:'supersete',period,referenceDate:PeriodContext.formatDate(referenceDate),eligibility:unavailable,historyFirstDate:dataset.periodContext?.historyFirstDate,minimumAvailableDate:dataset.periodContext?.minimumAvailableDate}:rows.map(r=>[r.contest,r.date,r.digits]));
   for(let column=0;column<7;column++){const data=samples(rows,column),windows=folds(data);
    for(const engine of GLOBAL_WEIGHT_ENGINES){const foldResults:SuperSeteFoldResult[]=[];
     if(unavailable&&unavailable!=='eligible'){
      contexts.push({lottery:'supersete',column:column+1,engine,period,status:unavailable==='insufficient-history'?'insufficient-history':'insufficient-evidence',evidence:{datasetHash,referenceDate:PeriodContext.formatDate(referenceDate),contests:0,folds:0,holdoutSamples:0,hits:0,meanScore:null,baselineScore:BASELINE,meanImprovement:null,positiveFolds:0,positiveFoldRate:null,pValue:null,holmAdjustedPValue:null,foldResults,warnings:[unavailable==='insufficient-history'?`Período indisponível: histórico inicia em ${dataset.periodContext?.historyFirstDate??'data desconhecida'}; janela integral disponível a partir de ${dataset.periodContext?.minimumAvailableDate??'data a determinar'}. Não foi validado.`:'Período sem dados; não foi validado.','Walk-forward exploratório: não confirma os artefatos CP-19B, pois estes foram ajustados/selecionados no histórico de treinamento.']}});
      continue;
     }
     for(let i=0;i<windows.length;i++){const {train,holdout}=windows[i],signals=factorSignals(train),prior=PRIORS[engine],weights=normalize(signals.map((v,j)=>(Math.max(0,v)+1e-6)*prior[j]));let hits=0;for(const sample of holdout)if(predict(sample,weights)===sample.target)hits++;
      foldResults.push({fold:i+1,trainingSamples:train.length,holdoutSamples:holdout.length,hits,score:hits/holdout.length,baseline:BASELINE,improvement:hits/holdout.length-BASELINE});
     }
     const n=foldResults.reduce((s,f)=>s+f.holdoutSamples,0),hits=foldResults.reduce((s,f)=>s+f.hits,0),meanScore=n?hits/n:null,meanImprovement=meanScore===null?null:meanScore-BASELINE,positiveFolds=foldResults.filter(f=>f.improvement>0).length,enough=foldResults.length>=3&&foldResults.every(f=>f.trainingSamples>=12&&f.holdoutSamples>=4),pValue=enough?binomialUpperTail(hits,n):null;
     contexts.push({lottery:'supersete',column:column+1,engine,period,status:!enough?'insufficient-evidence':meanImprovement!<=0?'below-baseline':'unstable',evidence:{datasetHash,referenceDate:PeriodContext.formatDate(referenceDate),contests:rows.length,folds:foldResults.length,holdoutSamples:n,hits,meanScore,baselineScore:BASELINE,meanImprovement,positiveFolds,positiveFoldRate:foldResults.length?positiveFolds/foldResults.length:null,pValue,holmAdjustedPValue:null,foldResults,warnings:[]}});
    }
   }
  }
  if(contexts.length!==378||new Set(contexts.map(c=>`${c.period}|${c.engine}|${c.column}`)).size!==378)throw Error(`[CP-19D] Matriz inválida: ${contexts.length}/378.`);
  const adjusted=holmAdjust(contexts.map(c=>c.evidence.pValue??1));contexts.forEach((c,i)=>{c.evidence.holmAdjustedPValue=c.evidence.pValue===null?null:adjusted[i];const e=c.evidence;
   if(c.status==='insufficient-history')return;
   if(c.status==='insufficient-evidence')e.warnings.push('Menos de três janelas OOS válidas; contexto não testável.');
   else if(c.status==='below-baseline')e.warnings.push('Desempenho agregado não superou o baseline aleatório de 10%.');
   else if(e.holmAdjustedPValue!==null&&e.holmAdjustedPValue<ALPHA&&(e.positiveFoldRate??0)>=.6)c.status='promising-unconfirmed';
   else {c.status='unstable';e.warnings.push('Evidência não passou simultaneamente pelo teste global de Holm e estabilidade entre janelas.');}
   e.warnings.push('Walk-forward exploratório: não confirma os artefatos CP-19B, pois estes foram ajustados/selecionados no histórico de treinamento.');
  });
  const count=(s:SuperSeteValidationStatus)=>contexts.filter(c=>c.status===s).length;
  return {schemaVersion:'1.0.0',lottery:'supersete',protocol:'expanding-window-oos-holm-378',referenceDate:PeriodContext.formatDate(referenceDate),requested:378,eligibleContexts:contexts.filter(c=>c.status!=='insufficient-history').length,validated:contexts.filter(c=>c.evidence.folds>=3).length,insufficientEvidence:count('insufficient-evidence'),insufficientHistory:count('insufficient-history'),promisingUnconfirmed:count('promising-unconfirmed'),belowBaseline:count('below-baseline'),unstable:count('unstable'),familySize:378,alpha:ALPHA,persistedCandidateConfirmationPerformed:false,publicationPerformed:false,activationPerformed:false,contexts};
 }
 static salvar(report:SuperSeteWalkForwardReport,file=path.join(process.cwd(),'artifacts','analysis','supersete-cp19d-walk-forward.json')):string{
  if(report.lottery!=='supersete'||report.requested!==378||report.contexts.length!==378||report.persistedCandidateConfirmationPerformed!==false||report.publicationPerformed!==false||report.activationPerformed!==false)throw Error('[CP-19D] Relatório inválido ou com efeito proibido.');
  fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n','utf8');return file;
 }
}
