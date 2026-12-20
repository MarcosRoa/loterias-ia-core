/**
 * CP-17I — validação cronológica walk-forward dos 162 contextos da +Milionária.
 * Produz evidência OOS exploratória; não aprova, persiste, publica ou ativa pesos.
 */
import { createHash } from 'node:crypto';
import { CsvLoader, type LotteryDataset } from '../../services/CsvLoader';
import { PeriodContext } from '../../services/PeriodContext';
import { PERIOD_KEYS, type PeriodKey } from '../config/periods';
import { GLOBAL_WEIGHT_ENGINES, type GlobalWeightEngine } from './GlobalProvisionalWeightCatalog';
import {
  buildMilionariaSamples, calculateMilionariaFactorSignals, evaluateMilionariaSamples,
  getMilionariaBaseline, getMilionariaPrior, normalizeMilionariaWeights, toMilionariaRows,
  MILIONARIA_NUMBER_FACTORS, MILIONARIA_TREVO_FACTORS,
  type MilionariaTrainingDimension
} from './MilionariaIndependentTraining';

export type MilionariaValidationStatus = 'promising-unconfirmed'|'below-baseline'|'unstable'|'insufficient-evidence'|'insufficient-history'|'insufficient-data';
export interface MilionariaFoldResult { fold:number; trainingSamples:number; holdoutSamples:number; score:number; baseline:number; improvement:number; }
export interface MilionariaContextValidation {
  lottery:'milionaria'; dimension:MilionariaTrainingDimension; engine:GlobalWeightEngine; period:PeriodKey;
  status:MilionariaValidationStatus;
  evidence:{datasetHash:string;referenceDate:string;contests:number;folds:number;meanScore:number|null;baselineScore:number;
    meanImprovement:number|null;positiveFolds:number;positiveFoldRate:number|null;improvementStdDev:number|null;
    foldResults:MilionariaFoldResult[];warnings:string[]};
}
export interface MilionariaWalkForwardReport {
  lottery:'milionaria';referenceDate:string;requested:162;validated:number;insufficientEvidence:number;insufficientHistory:number;insufficientData:number;
  promisingUnconfirmed:number;belowBaseline:number;unstable:number;
  publicationPerformed:false;activationPerformed:false;contexts:MilionariaContextValidation[];
}
function hash(value:unknown):string {
  // Dataset identity is derived from normalized lottery records, not file timestamp or row count.
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
function mean(values:number[]):number{return values.length?values.reduce((a,b)=>a+b,0)/values.length:0;}
function std(values:number[]):number{const m=mean(values);return Math.sqrt(mean(values.map(v=>(v-m)**2)));}
function factorsFor(d:MilionariaTrainingDimension):readonly string[]{return d==='numbers'?MILIONARIA_NUMBER_FACTORS:MILIONARIA_TREVO_FACTORS;}
function foldsFor<T>(samples:T[],minimumTrain=12,minimumHoldout=4,maxFolds=5):Array<{train:T[];holdout:T[]}> {
  if(samples.length<minimumTrain+minimumHoldout*3)return [];
  const count=Math.min(maxFolds,Math.floor((samples.length-minimumTrain)/minimumHoldout));
  const block=Math.floor((samples.length-minimumTrain)/count),folds=[] as Array<{train:T[];holdout:T[]}>;
  let cursor=minimumTrain;
  for(let i=0;i<count;i++){
    const end=i===count-1?samples.length:Math.min(samples.length,cursor+block);
    if(end-cursor>=minimumHoldout)folds.push({train:samples.slice(0,cursor),holdout:samples.slice(cursor,end)});
    cursor=end;
  }
  return folds;
}

export class MilionariaWalkForwardValidation {
  static executar(options:{loader?:typeof CsvLoader}={}):MilionariaWalkForwardReport {
    const loader=options.loader??CsvLoader,complete=loader.load('milionaria','all');
    const referenceDate=complete.referenceDate??PeriodContext.resolveReferenceDate(complete.datas);
    const contexts:MilionariaContextValidation[]=[];
    for(const period of PERIOD_KEYS){
      const dataset:LotteryDataset=loader.load('milionaria',period,referenceDate),rows=toMilionariaRows(dataset);
      const unavailable=dataset.periodContext?.eligibility;
      const datasetHash=unavailable && unavailable!=='eligible'
        ? hash({lottery:'milionaria',period,referenceDate:PeriodContext.formatDate(referenceDate),eligibility:unavailable,historyFirstDate:dataset.periodContext?.historyFirstDate,historyLastDate:dataset.periodContext?.historyLastDate,minimumAvailableDate:dataset.periodContext?.minimumAvailableDate})
        : hash(rows.map(r=>[r.contest,r.date,r.numbers,r.trevo1,r.trevo2]));
      for(const dimension of ['numbers','trevo-1','trevo-2'] as const){
        const samples=buildMilionariaSamples(rows,dimension),folds=foldsFor(samples),baseline=getMilionariaBaseline(dimension);
        const factors=factorsFor(dimension);
        for(const engine of GLOBAL_WEIGHT_ENGINES){
          const foldResults:MilionariaFoldResult[]=[];
          for(let i=0;i<folds.length;i++){
            const {train,holdout}=folds[i],signals=calculateMilionariaFactorSignals(train,dimension);
            const prior=getMilionariaPrior(engine,dimension,factors);
            const weights=normalizeMilionariaWeights(signals.map((v,j)=>(Math.max(0,v)+1e-6)*prior[j]));
            const score=evaluateMilionariaSamples(holdout,weights,dimension);
            foldResults.push({fold:i+1,trainingSamples:train.length,holdoutSamples:holdout.length,score,baseline,improvement:score-baseline});
          }
          const improvements=foldResults.map(f=>f.improvement),positiveFolds=improvements.filter(v=>v>0).length;
          const positiveFoldRate=foldResults.length?positiveFolds/foldResults.length:null;
          const meanImprovement=foldResults.length?mean(improvements):null;
          const enough=foldResults.length>=3&&foldResults.every(f=>f.trainingSamples>=12&&f.holdoutSamples>=4);
          const status:MilionariaValidationStatus=unavailable==='insufficient-history'?'insufficient-history':unavailable==='insufficient-data'?'insufficient-data':!enough?'insufficient-evidence':
            meanImprovement!==null&&meanImprovement>0&&positiveFoldRate!==null&&positiveFoldRate>=.6?'promising-unconfirmed':
            meanImprovement!==null&&meanImprovement<=0?'below-baseline':'unstable';
          const warnings:string[]=[];
          if(unavailable==='insufficient-history')warnings.push(`Período indisponível: histórico inicia em ${dataset.periodContext?.historyFirstDate??'data desconhecida'}; janela integral disponível a partir de ${dataset.periodContext?.minimumAvailableDate??'data a determinar'}. Não foi avaliado.`);
          else if(unavailable==='insufficient-data')warnings.push('Período sem dados suficientes; não foi validado.');
          else if(!enough)warnings.push('Evidência insuficiente: são exigidas pelo menos três janelas OOS com treino >=12 e holdout >=4.');
          warnings.push('Resultado exploratório: não substitui validação confirmatória independente nem corrige viés de seleção entre 162 contextos.');
          warnings.push('Status promising-unconfirmed não significa peso aprovado; publicação e ativação permanecem bloqueadas.');
          contexts.push({lottery:'milionaria',dimension,engine,period,status,evidence:{datasetHash,referenceDate:PeriodContext.formatDate(referenceDate),contests:rows.length,folds:foldResults.length,meanScore:foldResults.length?mean(foldResults.map(f=>f.score)):null,baselineScore:baseline,meanImprovement,positiveFolds,positiveFoldRate,improvementStdDev:foldResults.length?std(improvements):null,foldResults,warnings}});
        }
      }
    }
    if(contexts.length!==162)throw new Error(`[MilionariaWalkForwardValidation] Matriz incompleta: ${contexts.length}/162.`);
    const count=(s:MilionariaValidationStatus)=>contexts.filter(c=>c.status===s).length;
    return {lottery:'milionaria',referenceDate:PeriodContext.formatDate(referenceDate),requested:162,validated:contexts.filter(c=>c.evidence.folds>=3).length,insufficientEvidence:count('insufficient-evidence'),insufficientHistory:count('insufficient-history'),insufficientData:count('insufficient-data'),promisingUnconfirmed:count('promising-unconfirmed'),belowBaseline:count('below-baseline'),unstable:count('unstable'),publicationPerformed:false,activationPerformed:false,contexts};
  }
}
