/** CP-16C — treinamento local walk-forward dos 108 contextos Timemania.
 * Os dados numéricos e categóricos são processados em pipelines separados.
 * Gera candidatos exploratórios e evidência OOS; não publica nem ativa pesos.
 */
import { createHash } from 'node:crypto';
import { CsvLoader, type LotteryDataset } from '../../services/CsvLoader';
import { PeriodContext } from '../../services/PeriodContext';
import { PERIOD_KEYS, type PeriodKey } from '../config/periods';
import { TIMEMANIA_ENGINES, type TimemaniaDimension, type TimemaniaEngineId } from './TimemaniaIndependentWeightRegistry';

export const TIMEMANIA_NUMBER_FACTORS = ['frequencia','tendenciaFrequencia','estabilidadeFrequencia','atraso','atrasoRelativo','regularidadeAtraso','taxaRecente','intensidadeRecente','persistenciaRecente','distanciaRecente','probabilidade','suportePadrao'] as const;
export const TIMEMANIA_TEAM_FACTORS = ['frequencia','recencia','atraso'] as const;

type Row = { contest: number; date: string; numbers: number[]; team: string };
type Sample = { features: number[][]; targets: Set<number | string> };
export interface TimemaniaTrainingCandidate {
  lottery: 'timemania'; dimension: TimemaniaDimension; engine: TimemaniaEngineId; period: PeriodKey;
  campaignId: string; status: 'candidate' | 'insufficient-evidence' | 'insufficient-history' | 'insufficient-data'; source: 'local-walk-forward';
  weights: Record<string, number>; evidence: { datasetHash: string; referenceDate: string; contests: number; trainingSamples: number; holdoutSamples: number; meanScore: number | null; baselineScore: number | null; improvement: number | null; factorSignal: Record<string, number>; warnings: string[] };
}
export interface TimemaniaTrainingReport { lottery: 'timemania'; referenceDate: string; requested: 108; completed: number; insufficientEvidence: number; insufficientHistory: number; insufficientData: number; publicationPerformed: false; activationPerformed: false; candidates: TimemaniaTrainingCandidate[]; }

function hash(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
function normalizeWeights(values: number[]): number[] {
  const positive = values.map(v => Number.isFinite(v) && v > 0 ? v : 0);
  const total = positive.reduce((a,b)=>a+b,0);
  return total > 1e-12 ? positive.map(v=>v/total) : positive.map(()=>1/positive.length);
}
function mean(values: number[]): number { return values.length ? values.reduce((a,b)=>a+b,0)/values.length : 0; }
function std(values: number[]): number { const m=mean(values); return Math.sqrt(mean(values.map(v=>(v-m)**2))); }
function dateSort(rows: Row[]): Row[] { return [...rows].sort((a,b)=>PeriodContext.parseDate(a.date).getTime()-PeriodContext.parseDate(b.date).getTime() || a.contest-b.contest); }
function toRows(data: LotteryDataset): Row[] {
  if (!Array.isArray(data.dadosExtras) || data.dadosExtras.length !== data.dados.length) throw new Error('[TimemaniaTraining] dadosExtras desalinhado; treinamento categórico bloqueado.');
  return dateSort(data.dados.map((numbers,i)=>({contest:data.concursos[i],date:data.datas[i],numbers:[...numbers],team:String(data.dadosExtras[i]??'').trim()})));
}
function numberFeatures(history: Row[], n: number): number[] {
  const all=history.map(r=>r.numbers.includes(n)?1:0), len=all.length;
  const count=all.reduce<number>((a,b)=>a+b,0), last=(size:number)=>all.slice(-size), recent20=last(20), prior20=all.slice(Math.max(0,len-40),Math.max(0,len-20));
  const positions=all.map((v,i)=>v?i:-1).filter(i=>i>=0), gaps=positions.slice(1).map((p,i)=>p-positions[i]);
  let delay=0; for(let i=len-1;i>=0 && !all[i];i--) delay++;
  const recentRate=mean(recent20), priorRate=mean(prior20.length?prior20:[0]);
  const last5=last(5), last10=last(10);
  const sameEnding=history.reduce((sum,r)=>sum+r.numbers.filter(x=>x%10===n%10).length,0)/(len*7);
  return [count/len, recentRate-priorRate, 1-Math.min(1,Math.abs(recentRate-priorRate)), Math.min(delay,50)/50, delay/len, 1/(1+std(gaps)), mean(last10), mean(last5), recentRate-priorRate, 1/(1+delay), (count+1)/(len+80), sameEnding];
}
function canonicalTeam(team: string): string { return team.trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleUpperCase('pt-BR').replace(/\s+/g,' '); }
function buildSamples(rows: Row[], dimension: TimemaniaDimension): Sample[] {
  const out: Sample[]=[];
  const start=Math.max(30, rows.length-41);
  if(dimension==='numbers') {
    for(let i=start;i<rows.length;i++) {
      const history=rows.slice(0,i), current=rows[i];
      out.push({features:Array.from({length:80},(_,j)=>numberFeatures(history,j+1)),targets:new Set(current.numbers)});
    }
    return out;
  }
  const ids=rows.map(r=>canonicalTeam(r.team));
  for(let i=start;i<rows.length;i++) {
    const counts=new Map<string,number>(), lastIndex=new Map<string,number>(), display=new Map<string,string>();
    for(let j=0;j<i;j++) { const id=ids[j]; counts.set(id,(counts.get(id)??0)+1); lastIndex.set(id,j); display.set(id,rows[j].team); }
    const labels=[...counts.keys()].sort();
    const recentStart=Math.max(0,i-20);
    const recentCounts=new Map<string,number>();
    for(let j=recentStart;j<i;j++) recentCounts.set(ids[j],(recentCounts.get(ids[j])??0)+1);
    const features=labels.map(id=>[(counts.get(id)??0)/i,(recentCounts.get(id)??0)/Math.min(20,i),Math.min(i-1-(lastIndex.get(id)??0),50)/50]);
    out.push({features,targets:new Set<string>([ids[i]])});
    (out[out.length-1] as Sample & {labels?:string[]}).labels=labels;
  }
  return out;
}
function signals(samples: Sample[], dimension: TimemaniaDimension): number[] {
  const count=dimension==='numbers'?80:0, factorCount=dimension==='numbers'?TIMEMANIA_NUMBER_FACTORS.length:TIMEMANIA_TEAM_FACTORS.length;
  const sumsPos=Array(factorCount).fill(0), sumsNeg=Array(factorCount).fill(0), nPos=Array(factorCount).fill(0), nNeg=Array(factorCount).fill(0);
  for(const sample of samples) {
    const labels=(sample as Sample & {labels?:string[]}).labels;
    sample.features.forEach((features,index)=>{
      const positive=dimension==='numbers'?sample.targets.has(index+1):sample.targets.has(labels?.[index]??'');
      features.forEach((v,j)=>{ if(positive){sumsPos[j]+=v;nPos[j]++;}else{sumsNeg[j]+=v;nNeg[j]++;} });
    });
  }
  return sumsPos.map((v,i)=>(nPos[i]?v/nPos[i]:0)-(nNeg[i]?sumsNeg[i]/nNeg[i]:0));
}
function enginePrior(engine: TimemaniaEngineId, dimension: TimemaniaDimension, factors: readonly string[]): number[] {
  const profile: Record<TimemaniaEngineId, [number,number,number]> = {
    statistical:[.65,.25,.10], hybrid:[.40,.40,.20], specialist:[.50,.35,.15], smartrandom:[.30,.45,.25],
    probability:[.60,.30,.10], predictive:[.35,.45,.20], conservative:[.70,.20,.10], balanced:[.55,.35,.10], aggressive:[.25,.55,.20]
  };
  const [frequency,recent,delay]=profile[engine];
  if(dimension==='team') return [frequency,recent,delay];
  const trend=(frequency+recent)/2;
  return factors.map(f=> f==='frequencia'||f==='probabilidade'||f==='suportePadrao' ? frequency
    : f==='tendenciaFrequencia'||f==='estabilidadeFrequencia'||f==='persistenciaRecente' ? trend
    : f==='taxaRecente'||f==='intensidadeRecente' ? recent : delay);
}
function evaluate(samples: Sample[], weights: number[], dimension: TimemaniaDimension): number {
  const scores:number[]=[];
  for(const sample of samples) {
    const labels=(sample as Sample & {labels?:string[]}).labels;
    const ranked=sample.features.map((f,i)=>({id:dimension==='numbers'?String(i+1):(labels?.[i]??''),score:f.reduce((s,v,j)=>s+v*weights[j],0)})).sort((a,b)=>b.score-a.score || a.id.localeCompare(b.id));
    if(dimension==='numbers') scores.push(ranked.slice(0,7).filter(x=>sample.targets.has(Number(x.id))).length);
    else scores.push(ranked[0]?.id=== [...sample.targets][0] ? 1 : 0);
  }
  return mean(scores);
}
function baseline(samples: Sample[], dimension: TimemaniaDimension): number {
  if(dimension==='numbers') return 7*7/80;
  return mean(samples.map(s=>1/Math.max(1,(s as Sample & {labels?:string[]}).labels?.length??1)));
}

export class TimemaniaIndependentTraining {
  static executar(options: { loader?: typeof CsvLoader; now?: ()=>Date } = {}): TimemaniaTrainingReport {
    const loader=options.loader??CsvLoader;
    const complete=loader.load('timemania','all');
    const referenceDate=complete.referenceDate??PeriodContext.resolveReferenceDate(complete.datas);
    const candidates:TimemaniaTrainingCandidate[]=[];
    for(const period of PERIOD_KEYS) {
      const data=loader.load('timemania',period,referenceDate);
      const rows=toRows(data);
      const unavailable=data.periodContext?.eligibility;
      const datasetHash=unavailable && unavailable!=='eligible'
        ? hash({lottery:'timemania',period,referenceDate:PeriodContext.formatDate(referenceDate),eligibility:unavailable,historyFirstDate:data.periodContext?.historyFirstDate,historyLastDate:data.periodContext?.historyLastDate,minimumAvailableDate:data.periodContext?.minimumAvailableDate})
        : hash(rows.map(r=>[r.contest,r.date,r.numbers,r.team]));
      if(unavailable && unavailable!=='eligible') {
        for(const dimension of ['numbers','team'] as const) for(const engine of TIMEMANIA_ENGINES) {
          candidates.push({lottery:'timemania',dimension,engine,period,campaignId:`timemania|${dimension}|${engine}|${period}`,status:unavailable,source:'local-walk-forward',weights:{},evidence:{datasetHash,referenceDate:PeriodContext.formatDate(referenceDate),contests:0,trainingSamples:0,holdoutSamples:0,meanScore:null,baselineScore:null,improvement:null,factorSignal:{},warnings:[unavailable==='insufficient-history'?`Período indisponível: histórico inicia em ${data.periodContext?.historyFirstDate??'data desconhecida'}; janela integral disponível a partir de ${data.periodContext?.minimumAvailableDate??'data a determinar'}. Nenhum candidato ou peso foi criado.`:'Período sem dados suficientes; nenhum candidato ou peso foi criado.']}});
        }
        continue;
      }
      for(const dimension of ['numbers','team'] as const) {
        const samples=buildSamples(rows,dimension);
        const split=Math.floor(samples.length*0.7);
        const train=samples.slice(0,split), holdout=samples.slice(split);
        const factors=dimension==='numbers'?[...TIMEMANIA_NUMBER_FACTORS]:[...TIMEMANIA_TEAM_FACTORS];
        const raw=train.length>=12 && holdout.length>=4 ? signals(train,dimension) : factors.map(()=>0);
        const hasSignal=raw.some(v=>v>1e-9);
        const trained=hasSignal && train.length>=12 && holdout.length>=4;
        const base=trained?baseline(holdout,dimension):null;
        const warnings:string[]=[];
        if(!trained) warnings.push('Amostra insuficiente ou nenhum sinal positivo detectável; candidato não elegível.');
        if(dimension==='team' && rows.some(r=>/[\uFFFD\u0080-\u009F]/.test(r.team))) warnings.push('CSV contém caracteres suspeitos em nomes de clubes; identidade categórica requer correção da fonte.');
        for(const engine of TIMEMANIA_ENGINES) {
          const prior=enginePrior(engine,dimension,factors);
          const weights=normalizeWeights(raw.map((v,i)=>(Math.max(0,v)+1e-6)*prior[i]));
          const meanScore=trained?evaluate(holdout,weights,dimension):null;
          const campaignId=`timemania|${dimension}|${engine}|${period}`;
          candidates.push({lottery:'timemania',dimension,engine,period,campaignId,status:trained?'candidate':'insufficient-evidence',source:'local-walk-forward',weights:Object.fromEntries(factors.map((f,i)=>[f,weights[i]])),evidence:{datasetHash,referenceDate:PeriodContext.formatDate(referenceDate),contests:rows.length,trainingSamples:train.length,holdoutSamples:holdout.length,meanScore,baselineScore:base,improvement:meanScore!==null&&base!==null?meanScore-base:null,factorSignal:Object.fromEntries(factors.map((f,i)=>[f,raw[i]])),warnings}});
        }
      }
    }
    const completed=candidates.filter(c=>c.status==='candidate').length;
    const insufficientHistory=candidates.filter(c=>c.status==='insufficient-history').length;
    const insufficientEvidence=candidates.filter(c=>c.status==='insufficient-evidence').length;
    const insufficientData=candidates.filter(c=>c.status==='insufficient-data').length;
    return {lottery:'timemania',referenceDate:PeriodContext.formatDate(referenceDate),requested:108,completed,insufficientEvidence,insufficientHistory,insufficientData,publicationPerformed:false,activationPerformed:false,candidates};
  }
}
