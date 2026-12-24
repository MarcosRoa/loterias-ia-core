/** CAMINHO: src/ai/services/MilionariaTrevoAnalytics.ts | PACOTE: CP30.3-B-REV1 | FINALIDADE: integração empírica descritiva no fluxo nativo. */
/**
 * CAMINHO: src/ai/services/MilionariaTrevoAnalytics.ts
 * DATA: 21/11/2026
 * MOTIVO: Implementar inteligência dos trevos da +Milionária em três perspectivas complementares.
 * RESPONSABILIDADE: Analisar Trevo 1 e Trevo 2 separadamente, a distribuição conjunta agregada e pares coocorrentes; selecionar mantendo as posições históricas.
 * INTEGRAÇÕES: GameExtras/BaseEngine e os nove motores por meio do contrato de extras.
 * RESTRIÇÕES: Não recebe dezenas principais nem permite que os trevos alterem sua seleção; não afirma assertividade preditiva sem Walk-Forward.
 */

import { applyEmpiricalScores } from './EmpiricalReferenceRuntime';

export type MilionariaTrevoStrategy = 'statistical' | 'hybrid' | 'specialist' | 'smartrandom' | 'probability' | 'predictive' | 'conservative' | 'balanced' | 'aggressive';
// Strategies are selected by historical comparison, never forced by slot.
export const TREVO_POLICIES = ['legacy','position-only','position-legacy-pair','position-pair-frequency','position-pair-recent','position-pair-delay','position-pair-balanced','position-first','position-second','position-first-only','position-second-only'] as const;
export type TrevoPolicy = typeof TREVO_POLICIES[number];
export function trevoPolicySlots(policy:TrevoPolicy):readonly (1|2)[]{
  if(policy==='legacy')return [];
  if(policy==='position-first'||policy==='position-first-only')return [1];
  if(policy==='position-second'||policy==='position-second-only')return [2];
  return [1,2];
}
export interface MilionariaTrevoPositionWeights { frequency: number; recent: number; delay: number; }

export interface TrevoProfile {
  readonly value: number;
  readonly frequency: number;
  readonly relativeFrequency: number;
  readonly delay: number;
  readonly last10: number;
  readonly last20: number;
  readonly last50: number;
  readonly last100: number;
}
export interface TrevoPairProfile {
  readonly pair: readonly [number, number];
  readonly frequency: number;
  readonly relativeFrequency: number;
  readonly delay: number;
  readonly last10: number;
  readonly last20: number;
  readonly last50: number;
  readonly last100: number;
}
export interface MilionariaTrevoAnalysis {
  readonly contests: number;
  readonly trevo1: readonly TrevoProfile[];
  readonly trevo2: readonly TrevoProfile[];
  readonly combined: readonly TrevoProfile[];
  readonly pairs: readonly TrevoPairProfile[];
  readonly mostFrequentPairs: readonly TrevoPairProfile[];
}

function validate(history: readonly { trevos: number[] }[]): [number, number][] {
  if (!Array.isArray(history) || history.length === 0) throw new Error('[MilionariaTrevoAnalytics] Histórico de trevos vazio.');
  return history.map((row, index) => {
    if (!row || !Array.isArray(row.trevos) || row.trevos.length !== 2) throw new Error(`[MilionariaTrevoAnalytics] Concurso ${index} deve conter exatamente dois trevos.`);
    const [a, b] = row.trevos;
    if (![a, b].every(v => Number.isInteger(v) && v >= 1 && v <= 6) || a === b) throw new Error(`[MilionariaTrevoAnalytics] Par inválido no concurso ${index}: ${String(a)}, ${String(b)}.`);
    return [a, b];
  });
}
function profiles(values: number[], domain: number[]): TrevoProfile[] {
  return domain.map(value => {
    const indices = values.map((v, i) => v === value ? i : -1).filter(i => i >= 0);
    const countWindow = (size: number) => values.slice(-size).filter(v => v === value).length;
    return Object.freeze({ value, frequency: indices.length, relativeFrequency: indices.length / values.length,
      delay: indices.length ? values.length - 1 - indices[indices.length - 1] : values.length,
      last10: countWindow(10), last20: countWindow(20), last50: countWindow(50), last100: countWindow(100) });
  }).sort((a, b) => b.frequency - a.frequency || a.value - b.value);
}
export function analyzeMilionariaTrevos(history: readonly { trevos: number[] }[]): MilionariaTrevoAnalysis {
  const rows = validate(history);
  const first = rows.map(r => r[0]);
  const second = rows.map(r => r[1]);
  const combined = rows.flatMap(r => r);
  const pairMap = new Map<string, number[]>();
  rows.forEach(([a,b], i) => { const key = [a,b].sort((x,y)=>x-y).join('-'); const indices = pairMap.get(key) ?? []; indices.push(i); pairMap.set(key, indices); });
  const pairs = [...pairMap.entries()].map(([key, indices]) => {
    const [a,b] = key.split('-').map(Number); const countWindow = (size:number) => indices.filter(i => i >= rows.length-size).length;
    return Object.freeze({ pair: Object.freeze([a,b]) as readonly [number,number], frequency: indices.length,
      relativeFrequency: indices.length / rows.length, delay: rows.length-1-indices[indices.length-1],
      last10:countWindow(10),last20:countWindow(20),last50:countWindow(50),last100:countWindow(100) });
  }).sort((a,b)=>b.frequency-a.frequency || a.pair[0]-b.pair[0] || a.pair[1]-b.pair[1]);
  return Object.freeze({ contests: rows.length, trevo1:Object.freeze(profiles(first,[1,2,3,4,5,6])),
    trevo2:Object.freeze(profiles(second,[1,2,3,4,5,6])), combined:Object.freeze(profiles(combined,[1,2,3,4,5,6])),
    pairs:Object.freeze(pairs), mostFrequentPairs:Object.freeze(pairs.slice(0,10)) });
}
function random01(seed:number):number { let x = (Math.trunc(seed) ^ 0x9e3779b9) >>> 0; x = Math.imul(x ^ (x>>>16),0x21f0aaad); x = Math.imul(x ^ (x>>>15),0x735a2d97); x ^= x>>>15; return (x>>>0)/4294967296; }
function weightedPick(items: readonly { value:number; weight:number }[], seed:number, excluded?:Set<number>):number {
  const eligible=items.filter(i=>!excluded?.has(i.value)); const total=eligible.reduce((s,i)=>s+i.weight,0);
  if (!eligible.length || !(total>0)) throw new Error('[MilionariaTrevoAnalytics] Não há candidatos válidos para seleção.');
  let cursor=random01(seed)*total; for(const item of eligible){cursor-=item.weight;if(cursor<0)return item.value;} return eligible[eligible.length-1].value;
}
/**
 * Os dois trevos são registrados em ordem crescente no histórico oficial do projeto.
 * A seleção usa as distribuições posicionais (Trevo 1 e Trevo 2) e a frequência
 * conjunta dos pares. A distribuição agregada permanece apenas como diagnóstico:
 * ela não substitui as probabilidades posicionais durante a escolha.
 */
export function milionariaTrevoCandidates(history: readonly { trevos:number[] }[], strategy: MilionariaTrevoStrategy, weightsByPosition: readonly [MilionariaTrevoPositionWeights, MilionariaTrevoPositionWeights], policy:TrevoPolicy='legacy'): Array<{pair:[number,number];weight:number}> {
  if (!TREVO_POLICIES.includes(policy)) throw new Error('[MilionariaTrevoAnalytics] Política inválida.');
  const rows = validate(history);
  const analysis = analyzeMilionariaTrevos(history);
  if (!Array.isArray(weightsByPosition) || weightsByPosition.length !== 2) throw new Error('[MilionariaTrevoAnalytics] Pesos independentes dos dois trevos são obrigatórios.');
  for (const [index, weights] of weightsByPosition.entries()) {
    if (!weights || ![weights.frequency, weights.recent, weights.delay].every(value => Number.isFinite(value) && value >= 0)) throw new Error(`[MilionariaTrevoAnalytics] Pesos inválidos para Trevo ${index + 1}.`);
    if (weights.frequency + weights.recent + weights.delay <= 0) throw new Error(`[MilionariaTrevoAnalytics] Soma dos pesos inválida para Trevo ${index + 1}.`);
  }
  const [firstWeights, secondWeights] = weightsByPosition;
  const average = {
    frequency: (firstWeights.frequency + secondWeights.frequency) / 2,
    recent: (firstWeights.recent + secondWeights.recent) / 2,
    delay: (firstWeights.delay + secondWeights.delay) / 2
  };
  const pairWeights = policy==='position-pair-frequency'?{frequency:1,recent:0,delay:0}:policy==='position-pair-recent'?{frequency:0,recent:1,delay:0}:policy==='position-pair-delay'?{frequency:0,recent:0,delay:1}:policy==='position-pair-balanced'?{frequency:1/3,recent:1/3,delay:1/3}:average;
  const scoreWith = (profile: TrevoProfile, weights: MilionariaTrevoPositionWeights): number =>
    weights.frequency * profile.relativeFrequency +
    weights.recent * ((profile.last20 + 0.5) / Math.min(20, rows.length)) +
    weights.delay * (Math.min(profile.delay, 50) / 50) + 1e-6;
  const firstByValue = new Map(analysis.trevo1.map(profile => [profile.value, profile]));
  const secondByValue = new Map(analysis.trevo2.map(profile => [profile.value, profile]));
  const firstScores=new Map(applyEmpiricalScores('milionaria','trevos',analysis.trevo1.map(p=>({value:p.value,score:scoreWith(p,firstWeights)})),strategy,undefined,trevoPolicySlots(policy).includes(1)?{slot:1,values:rows.map(r=>r[0])}:undefined).map(p=>[p.value,p.score]));
  const secondScores=new Map(applyEmpiricalScores('milionaria','trevos',analysis.trevo2.map(p=>({value:p.value,score:scoreWith(p,secondWeights)})),strategy,undefined,trevoPolicySlots(policy).includes(2)?{slot:2,values:rows.map(r=>r[1])}:undefined).map(p=>[p.value,p.score]));
  const pairByKey = new Map(analysis.pairs.map(profile => [`${profile.pair[0]}-${profile.pair[1]}`, profile]));
  const pairScores = analysis.pairs.map(profile => {
    const score = pairWeights.frequency * profile.relativeFrequency +
      pairWeights.recent * ((profile.last20 + 0.5) / Math.min(20, rows.length)) +
      pairWeights.delay * (Math.min(profile.delay, 50) / 50);
    return score;
  });
  const maxPairScore = Math.max(...pairScores, Number.EPSILON);

  // Os pares são candidatos como combinação sem ordem; a convenção do CSV
  // mantém o menor valor no slot Trevo 1 e o maior no slot Trevo 2.
  const candidates: Array<{ pair: [number, number]; weight: number }> = [];
  for (let first = 1; first <= 5; first += 1) {
    for (let second = first + 1; second <= 6; second += 1) {
      const firstProfile = firstByValue.get(first);
      const secondProfile = secondByValue.get(second);
      if (!firstProfile || !secondProfile) {
        throw new Error('[MilionariaTrevoAnalytics] Perfil posicional incompleto para seleção.');
      }
      const pairProfile = pairByKey.get(`${first}-${second}`);
      const pairScore = pairProfile
        ? (pairWeights.frequency * pairProfile.relativeFrequency +
          pairWeights.recent * ((pairProfile.last20 + 0.5) / Math.min(20, rows.length)) +
          pairWeights.delay * (Math.min(pairProfile.delay, 50) / 50))
        : 0;
      const pairContext = ['position-only','position-first-only','position-second-only'].includes(policy)?1:0.5 + 0.5 * (pairScore / maxPairScore);
      candidates.push({
        pair: [first, second],
        weight: firstScores.get(first)! * secondScores.get(second)! * pairContext
      });
    }
  }

  return candidates;
}
export function selectMilionariaTrevos(history: readonly {trevos:number[]}[], seed:number, strategy:MilionariaTrevoStrategy, weightsByPosition:readonly [MilionariaTrevoPositionWeights,MilionariaTrevoPositionWeights], policy:TrevoPolicy='legacy'): [number,number] {
  if(!Number.isFinite(seed))throw new Error('[MilionariaTrevoAnalytics] Seed inválida.');
  const candidates=milionariaTrevoCandidates(history,strategy,weightsByPosition,policy);
  return pickMilionariaTrevoCandidate(candidates,seed);
}
export function pickMilionariaTrevoCandidate(candidates:readonly {pair:[number,number];weight:number}[],seed:number):[number,number]{
  const selectedIndex = weightedPick(
    candidates.map((candidate, index) => ({ value: index, weight: candidate.weight })),
    seed
  );
  return candidates[selectedIndex].pair;
}
