/** CAMINHO: src/ai/services/DuplaSenaEngineGeneration.ts | PACOTE: CP30.3-B-REV1 | FINALIDADE: integração empírica descritiva no fluxo nativo. */
// CAMINHO: src/ai/services/DuplaSenaEngineGeneration.ts
// DATA: 27/11/2026
// MOTIVO: Integrar a especialização dos dois sorteios à geração efetiva dos nove motores.
// RESPONSABILIDADE: Gerar uma aposta simples de seis dezenas usando estatísticas separadas e pesos independentes aprovados ou provisórios do catálogo compartilhado.
// INTEGRAÇÕES: DuplaSenaAnalytics; SpecializedLotteryContracts; EngineExtras.
// CONTRATOS: A mesma aposta concorre nos dois sorteios; resultados são analisados separadamente; seleção é determinística por seed.
// RESTRIÇÕES: Consulta chave exata sem fallback; identifica pesos provisórios; não declara eficácia preditiva nem altera publicação ou autorização.

import { applyEmpiricalScores } from './EmpiricalReferenceRuntime';
import { analyzeDuplaSena, type DuplaSenaAnalyticsReport, type DuplaSenaSeriesAnalytics } from './DuplaSenaAnalytics';
import { evaluateDuplaSenaTicket, groupDuplaSenaContests } from './SpecializedLotteryContracts';
import type { TrainingDraw } from './TrainingDatasetFactory';
import { WeightRegistry } from './WeightRegistry';
import { DuplaSenaRuntimeWeightAdapter } from './DuplaSenaRuntimeWeightAdapter';
import { normalizePeriod, PeriodKey } from '../config/periods';
import { validateEngineWeights } from './PeriodEngineWeightAdapter';
import { duplaPolicyScores, type DuplaPolicy, type DuplaSenaNumberRank } from './DuplaSenaJointSelection';

export type DuplaSenaEngineStrategy =
  | 'statistical' | 'hybrid' | 'specialist' | 'smartrandom' | 'probability'
  | 'predictive' | 'conservative' | 'balanced' | 'aggressive';

export interface DuplaSenaEngineContestInput {
  contest: number;
  date: string;
  first: readonly number[];
  second: readonly number[];
}

export interface DuplaSenaGeneratedGame {
  numeros: number[];
  explicacao: string[];
}

/** Fatores comuns aos dois perfis independentes; cada sorteio mantém seu próprio vetor. */
export const DUPLA_SENA_GENERATION_WEIGHT_FACTORS = ['frequency', 'recent', 'delay', 'crossDrawRepeat'] as const;
export type DuplaSenaGenerationWeights = Record<typeof DUPLA_SENA_GENERATION_WEIGHT_FACTORS[number], number>;

export interface DuplaSenaGenerationOptions {
  period?: string | number;
  /** Injeção para testes; em produção usa o WeightRegistry compartilhado. */
  weightRegistry?: Pick<WeightRegistry, 'resolve'>;
  /** Mantido para compatibilidade de testes; o runtime padrão sempre consulta a matriz aprovada/provisória. */
  useApprovedIndependentWeights?: boolean;
  /** Injeção do adaptador real para testes de integração. */
  runtimeWeightAdapter?: Pick<DuplaSenaRuntimeWeightAdapter, 'resolvePair'>;
}

function resolveIndependentWeights(
  strategy: DuplaSenaEngineStrategy, periodValue: string | number | undefined, registry: Pick<WeightRegistry, 'resolve'>
): { first: DuplaSenaGenerationWeights; second: DuplaSenaGenerationWeights; period: PeriodKey } {
  if (periodValue === undefined || periodValue === null || periodValue === '') throw new Error('[DuplaSenaEngineGeneration] O período é obrigatório para consultar pesos independentes.');
  const period = normalizePeriod(periodValue);
  const first = registry.resolve('duplasena', period, strategy, 1).weights as DuplaSenaGenerationWeights;
  const second = registry.resolve('duplasena', period, strategy, 2).weights as DuplaSenaGenerationWeights;
  validateEngineWeights(strategy, first, DUPLA_SENA_GENERATION_WEIGHT_FACTORS);
  validateEngineWeights(strategy, second, DUPLA_SENA_GENERATION_WEIGHT_FACTORS);
  return { first, second, period };
}

function buildDrawRanking(
  frequencies: Record<number, number>, recentCounts: Record<number, number>, delays: Record<number, number>,
  repeated: Record<number, number>, weights: DuplaSenaGenerationWeights, dimension:string|null, strategy:DuplaSenaEngineStrategy, period:PeriodKey
): DuplaSenaNumberRank[] {
  const maxFrequency = Math.max(1, ...Object.values(frequencies));
  const maxRecent = Math.max(1, ...Object.values(recentCounts));
  const maxDelay = Math.max(1, ...Object.values(delays));
  const maxRepeated = Math.max(1, ...Object.values(repeated));
  const native = Array.from({ length: 50 }, (_, index) => {
    const number = index + 1;
    const score = weights.frequency * frequencies[number] / maxFrequency +
      weights.recent * recentCounts[number] / maxRecent +
      weights.delay * delays[number] / maxDelay +
      weights.crossDrawRepeat * repeated[number] / maxRepeated;
    return { number, score };
  });
  const items=native.map(item=>({value:item.number,score:item.score}));
  return (dimension?applyEmpiricalScores('duplasena',dimension,items,strategy,period):items).sort((a,b)=>b.score-a.score||a.value-b.value).map((item,index)=>({number:item.value,rank:index+1}));
}

const PROFILE: Readonly<Record<DuplaSenaEngineStrategy, { first: number; second: number; recent: number; delay: number; joint: number; diversity: number }>> = {
  statistical:  { first: .50, second: .50, recent: .20, delay: .10, joint: .00, diversity: .10 },
  hybrid:      { first: .35, second: .35, recent: .20, delay: .05, joint: .05, diversity: .10 },
  specialist:  { first: .40, second: .40, recent: .15, delay: .10, joint: .10, diversity: .10 },
  smartrandom: { first: .30, second: .30, recent: .15, delay: .05, joint: .05, diversity: .15 },
  probability: { first: .45, second: .45, recent: .15, delay: .00, joint: .05, diversity: .05 },
  predictive:  { first: .30, second: .30, recent: .25, delay: .05, joint: .10, diversity: .05 },
  conservative:{ first: .45, second: .45, recent: .10, delay: .15, joint: .00, diversity: .05 },
  balanced:    { first: .40, second: .40, recent: .15, delay: .05, joint: .05, diversity: .10 },
  aggressive:  { first: .25, second: .25, recent: .30, delay: .05, joint: .15, diversity: .05 }
};

function seeded(seed: number): () => number {
  let state = (Math.trunc(seed) >>> 0) || 0x9e3779b9;
  return () => {
    state += 0x6D2B79F5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function toTrainingDraws(contests: readonly DuplaSenaEngineContestInput[]): TrainingDraw[] {
  return contests.flatMap((contest, index) => ([
    { contest: contest.contest, date: contest.date, timestamp: Date.parse(`${contest.date}T12:00:00Z`), numbers: [...contest.first], extras: null, sourceIndex: index * 2, drawNumber: 1 as const },
    { contest: contest.contest, date: contest.date, timestamp: Date.parse(`${contest.date}T12:00:00Z`), numbers: [...contest.second], extras: null, sourceIndex: index * 2 + 1, drawNumber: 2 as const }
  ]));
}

// Shared by the actual generator and local chronological replay.
export function prepareDuplaSenaHistory(contests: readonly DuplaSenaEngineContestInput[]): DuplaSenaAnalyticsReport {
  return analyzeDuplaSena(toTrainingDraws(contests));
}
/**
 * REV1: all features are computed from the same past-only paired history.
 * Pooled exposures are individual six-number results, but lag is measured in
 * full contests so no artificial preference is given to the second result.
 */
type Series = DuplaSenaSeriesAnalytics;
const domain=Array.from({length:50},(_,i)=>i+1);
const add=(a:Readonly<Record<number,number>>,b:Readonly<Record<number,number>>)=>Object.fromEntries(domain.map(n=>[n,a[n]+b[n]]));
export function pooledDuplaSenaSeries(a:Series,b:Series):Series {
  if(a.contests!==b.contests)throw Error('Histórico Dupla Sena sem par');
  const pairs:Record<string,number>={};
  for(const k of new Set([...Object.keys(a.pairFrequencies),...Object.keys(b.pairFrequencies)]))pairs[k]=(a.pairFrequencies[k]??0)+(b.pairFrequencies[k]??0);
  return {contests:a.contests+b.contests,frequencies:add(a.frequencies,b.frequencies),
    windows:Object.fromEntries(([10,20,50,100] as const).map(w=>[w,add(a.windows[w],b.windows[w])])) as Series['windows'],
    delays:Object.fromEntries(domain.map(n=>[n,Math.min(a.delays[n],b.delays[n])])),
    pairFrequencies:pairs};
}
export function pooledDuplaWeights(first:DuplaSenaGenerationWeights,second:DuplaSenaGenerationWeights):DuplaSenaGenerationWeights {
  return Object.fromEntries(DUPLA_SENA_GENERATION_WEIGHT_FACTORS.map(k=>[k,(first[k]+second[k])/2])) as DuplaSenaGenerationWeights;
}
type Features=readonly [number,number,number,number];
const clamp=(x:number)=>Math.max(0,Math.min(1,x));
const normal=(a:readonly number[])=>{const max=Math.max(1e-12,...a);return a.map(x=>x/max);};
const avg=(a:number,b:number)=> (a+b)/2;
function featureMatrix(series:Series,repeated:Readonly<Record<number,number>>,paired:boolean):Record<DuplaSenaEngineStrategy,Features[]> {
  const exposures=series.contests,perContest=paired?2:1;
  const f=domain.map(n=>series.frequencies[n]/exposures);
  const win=(w:10|20|50|100)=>domain.map(n=>series.windows[w][n]/Math.min(exposures,w*perContest));
  const [r10,r20,r50,r100]=[win(10),win(20),win(50),win(100)];
  const d=normal(domain.map(n=>series.delays[n]));
  const repeat=normal(domain.map(n=>repeated[n]));
  const freq=normal(f),short=normal(r10),recent=normal(r20),medium=normal(r50),longRecent=normal(r100);
  // Beta shrinkage towards the fair-draw marginal 6/50; these are descriptive scores.
  const shrink=(v:number,count:number)=>(v*count+12*(6/50))/(count+12);
  const prob=normal(f.map(v=>shrink(v,exposures))),posteriorRecent=normal(r20.map(v=>shrink(v,Math.min(exposures,20*perContest))));
  const trend=normal(f.map((v,i)=>Math.max(.001,v+(r10[i]-r50[i])*.7+(r20[i]-r100[i])*.3)));
  const stable=normal(f.map((v,i)=>v*(1-clamp(Math.abs(r20[i]-r100[i])/.24))));
  const regular=domain.map((n,i)=>{const occurrence=paired?(series.frequencies[n]-repeated[n])/(exposures/2):f[i];const expected=1/Math.max(.01,clamp(occurrence))-1;return 1/(1+Math.abs(series.delays[n]-expected)/(expected+1));});
  // Co-occurrence counts are calculated within individual results, never from 12-number unions.
  const support=normal(domain.map(n=>{
    const links=domain.filter(m=>m!==n).map(m=>{const k=n<m?n+'-'+m:m+'-'+n;return (series.pairFrequencies[k]??0)/Math.max(1,series.frequencies[n]);});
    return links.sort((a,b)=>b-a).slice(0,6).reduce((a,b)=>a+b,0)/6;
  }));
  const statistical:Features[]=domain.map((_,i)=>[freq[i],avg(recent[i],medium[i]),d[i],repeat[i]]);
  const probability:Features[]=domain.map((_,i)=>[prob[i],posteriorRecent[i],regular[i],(.25+repeat[i]) / 1.25]);
  const predictive:Features[]=domain.map((_,i)=>[trend[i],avg(short[i],trend[i]),1/(1+series.delays[i+1]/10),avg(repeat[i],trend[i])]);
  const hybrid:Features[]=domain.map((_,i)=>statistical[i].map((v,j)=>(v+probability[i][j]+predictive[i][j])/3) as unknown as Features);
  const specialist:Features[]=domain.map((_,i)=>[avg(freq[i],support[i]),avg(recent[i],support[i]),regular[i],avg(repeat[i],support[i])]);
  const smartrandom:Features[]=domain.map((_,i)=>[(1+Math.sqrt(freq[i]))/2,(1+Math.sqrt(recent[i]))/2,(1+d[i])/2,(1+Math.sqrt(repeat[i]))/2]);
  const conservative:Features[]=domain.map((_,i)=>[stable[i],longRecent[i],regular[i],avg(repeat[i],stable[i])]);
  const balanced:Features[]=domain.map((_,i)=>[freq[i],recent[i],d[i],repeat[i]]);
  const aggressive:Features[]=domain.map((_,i)=>[trend[i]**2,short[i]**2,d[i]**2,avg(repeat[i],support[i])**2]);
  return {statistical,probability,predictive,hybrid,specialist,smartrandom,conservative,balanced,aggressive};
}
const cache=new WeakMap<DuplaSenaAnalyticsReport,{first:ReturnType<typeof featureMatrix>;second:ReturnType<typeof featureMatrix>;pooled:ReturnType<typeof featureMatrix>}>();
function features(a:DuplaSenaAnalyticsReport){
  let v=cache.get(a);
  if(!v){const repeated=a.jointDraw.repeatedNumberFrequencies;v={first:featureMatrix(a.firstDraw,repeated,false),second:featureMatrix(a.secondDraw,repeated,false),pooled:featureMatrix(pooledDuplaSenaSeries(a.firstDraw,a.secondDraw),repeated,true)};cache.set(a,v);}
  return v;
}
function specialtyRank(matrix:Features[],weights:DuplaSenaGenerationWeights,dimension:string|null,strategy:DuplaSenaEngineStrategy,period:PeriodKey):DuplaSenaNumberRank[]{
  const w=DUPLA_SENA_GENERATION_WEIGHT_FACTORS.map(k=>weights[k]);
  if(w.some(x=>!Number.isFinite(x)||x<0)||Math.abs(w.reduce((a,b)=>a+b,0)-1)>1e-6)throw Error('Pesos Dupla Sena inválidos');
  const items=matrix.map((row,i)=>({value:i+1,score:row.reduce((sum,v,j)=>sum+v*w[j],0)}));
  return (dimension?applyEmpiricalScores('duplasena',dimension,items,strategy,period):items).sort((a,b)=>b.score-a.score||a.value-b.value).map((x,i)=>({number:x.value,rank:i+1}));
}
export function duplaSenaScores(analytics:DuplaSenaAnalyticsReport, first:DuplaSenaGenerationWeights, second:DuplaSenaGenerationWeights, strategy:DuplaSenaEngineStrategy, period:PeriodKey, policy:DuplaPolicy):number[] {
  const a=analytics.firstDraw,b=analytics.secondDraw,repeated=analytics.jointDraw.repeatedNumberFrequencies;
  if(policy==='legacy'){
    // Truly unchanged incumbent: only use this route if no candidate passes the paired promotion gate.
    const r1=buildDrawRanking(a.frequencies,a.windows[20],a.delays,repeated,first,'draw-1',strategy,period);
    const r2=buildDrawRanking(b.frequencies,b.windows[20],b.delays,repeated,second,'draw-2',strategy,period);
    return duplaPolicyScores(r1,r2,r1,policy);
  }
  const f=features(analytics);
  const r1=specialtyRank(f.first[strategy],first,'draw-1',strategy,period);
  const r2=specialtyRank(f.second[strategy],second,'draw-2',strategy,period);
  const pooled=specialtyRank(f.pooled[strategy],pooledDuplaWeights(first,second),null,strategy,period);
  const result=duplaPolicyScores(r1,r2,pooled,policy);
  // Smart random remains a weighted strategy but flattens the distribution; aggressive
  // increases score contrast. Shared sampler, no engine-specific seed or hardcoded picks.
  const total=result.reduce((a,b)=>a+b,0);
  if(strategy==='smartrandom')return result.map(x=>.65*x+.35*total/50);
  if(strategy==='aggressive'){const squared=result.map(x=>x*x),s=squared.reduce((a,b)=>a+b,0);return squared.map(x=>x*total/s);}
  return result;
}
function pickTicket(weights:readonly number[],rng:()=>number):number[] {
  const chosen:number[]=[];
  while(chosen.length<6){
    const available=weights.map((weight,i)=>({number:i+1,weight})).filter(item=>!chosen.includes(item.number));
    const total=available.reduce((sum,item)=>sum+item.weight,0);
    let cursor=rng()*total,selected=available[available.length-1];
    for(const item of available){cursor-=item.weight;if(cursor<=0){selected=item;break;}}
    chosen.push(selected.number);
  }
  return chosen.sort((a,b)=>a-b);
}
export function replayDuplaSenaTicket(scores:readonly number[],seed:number):number[] {
  if(scores.length!==50||scores.some(x=>!Number.isFinite(x)||x<=0))throw Error('Scores Dupla Sena inválidos');
  return pickTicket(scores.map(x=>Math.max(.0001,x)),seeded(seed));
}

/** Executa a rota Dupla Sena para um motor; exige concursos completos e preserva os dois resultados. */
export function generateDuplaSenaGames(
  contests: readonly DuplaSenaEngineContestInput[],
  strategy: DuplaSenaEngineStrategy,
  quantity: number,
  seed: number,
  options: DuplaSenaGenerationOptions = {}
): DuplaSenaGeneratedGame[] {
  if (!Number.isInteger(quantity) || quantity < 1) throw new Error('[DuplaSenaEngineGeneration] Quantidade de jogos inválida.');
  if (!Number.isFinite(seed)) throw new Error('[DuplaSenaEngineGeneration] Seed inválida.');
  if (!PROFILE[strategy]) throw new Error(`[DuplaSenaEngineGeneration] Estratégia desconhecida: ${strategy}.`);
  const grouped = groupDuplaSenaContests(toTrainingDraws(contests));
  if (grouped.length < 10) throw new Error(`[DuplaSenaEngineGeneration] São necessários ao menos 10 concursos completos; recebidos ${grouped.length}.`);
  const analytics = prepareDuplaSenaHistory(contests);
  const profile = PROFILE[strategy];
  // O runtime nunca usa silenciosamente o caminho legado sem pesos. Em produção,
  // consulta primeiro pesos aprovados e, na ausência deles, a matriz provisória
  // compartilhada, sempre pela chave exata de motor/período/sorteio.
  const useIndependentWeights = options.useApprovedIndependentWeights !== false;
  const independentWeights = useIndependentWeights
    ? options.weightRegistry
      ? resolveIndependentWeights(strategy, options.period, options.weightRegistry)
      : (() => {
          if (options.period === undefined || options.period === null || options.period === '') {
            throw new Error('[DuplaSenaEngineGeneration] O período é obrigatório para consultar pesos independentes.');
          }
          const pair = (options.runtimeWeightAdapter ?? new DuplaSenaRuntimeWeightAdapter()).resolvePair(strategy, options.period);
          return { first: pair.first.weights, second: pair.second.weights, period: normalizePeriod(options.period), policy: pair.first.duplaPolicy ?? 'legacy', status: pair.first.status === 'approved' && pair.second.status === 'approved' ? 'approved' as const : 'provisional' as const };
        })()
    : null;
  const rng = seeded(seed);
  const previous: number[][] = [];
  const games: DuplaSenaGeneratedGame[] = [];
  const maxFrequency = Math.max(1, ...Object.values(analytics.firstDraw.frequencies), ...Object.values(analytics.secondDraw.frequencies));
  const maxRecent = Math.max(1, ...Object.values(analytics.firstDraw.windows[20]), ...Object.values(analytics.secondDraw.windows[20]));
  const maxDelay = Math.max(1, ...Object.values(analytics.firstDraw.delays), ...Object.values(analytics.secondDraw.delays));
  const maxJoint = Math.max(1, ...Object.values(analytics.jointDraw.repeatedNumberFrequencies));
  const policy:DuplaPolicy=independentWeights&&'policy' in independentWeights?(independentWeights.policy as DuplaPolicy):'legacy';
  const rankScores=independentWeights?duplaSenaScores(analytics,independentWeights.first,independentWeights.second,strategy,independentWeights.period,policy):null;

  for (let gameIndex = 0; gameIndex < quantity; gameIndex += 1) {
    const scores = Array.from({ length: 50 }, (_, offset) => {
      const number = offset + 1;
      const first = analytics.firstDraw.frequencies[number] / maxFrequency;
      const second = analytics.secondDraw.frequencies[number] / maxFrequency;
      const recent = (analytics.firstDraw.windows[20][number] + analytics.secondDraw.windows[20][number]) / (2 * maxRecent);
      const delay = (analytics.firstDraw.delays[number] + analytics.secondDraw.delays[number]) / (2 * maxDelay);
      const joint = analytics.jointDraw.repeatedNumberFrequencies[number] / maxJoint;
      const frequency = profile.first * first + profile.second * second;
      const legacyScore = frequency + profile.recent * recent + profile.delay * delay + profile.joint * joint + .01;
      const score = Math.max(.0001, rankScores ? rankScores[offset] : legacyScore);
      const repetitionPenalty = previous.filter(game => game.includes(number)).length * profile.diversity;
      return { number, weight: Math.max(.0001, score - repetitionPenalty), first, second };
    });
    const numbers = pickTicket(scores.map(x=>x.weight),rng);
    // Avaliação contratual de uma aposta nos dois resultados do último concurso histórico; não é métrica de previsão.
    evaluateDuplaSenaTicket(numbers, grouped[grouped.length - 1]);
    previous.push(numbers);
    games.push({ numeros: numbers, explicacao: [
      `Estratégia do motor: ${strategy}.`,
      rankScores
        ? `Pesos ${'status' in independentWeights! && independentWeights!.status === 'provisional' ? 'provisórios' : 'aprovados'} consultados separadamente para os sorteios 1 e 2 (${independentWeights!.period}); ${policy==='legacy'?'combinação por ranking Borda.':'política '+policy+' selecionada por comparação histórica dos dois sorteios.'}`
        : 'Pesos independentes desabilitados explicitamente; esta rota não deve ser usada no runtime de produção.',
      'Atrasos, janelas recentes e repetição entre sorteios entram como dimensões distintas.',
      'Uma única aposta de seis dezenas é válida para os dois sorteios.',
      'Evidência preditiva fora da amostra não é inferida por esta geração.'
    ] });
  }
  return games;
}
