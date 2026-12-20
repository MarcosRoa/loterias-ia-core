/**
 * CP-21 — Contrato matemático único do Super Sete.
 *
 * Este módulo é a fonte única para:
 * - extração cronológica das 12 features por coluna;
 * - scoring adaptativo + analítico;
 * - penalização de concentração, expoentes e limite de candidatos.
 *
 * Treinamento, walk-forward e runtime devem consumir estas funções.
 * Não mistura colunas e não utiliza observações posteriores ao alvo.
 */
import type { SuperSeteEngineParameters } from './SuperSeteEngineParameters';

export const SUPERSETE_FEATURE_CONTRACT_VERSION = 'supersete-features-v1';
export const SUPERSETE_FEATURE_KEYS = [
  'frequencia','tendenciaFrequencia','estabilidadeFrequencia',
  'atraso','atrasoRelativo','regularidadeAtraso',
  'taxaRecente','intensidadeRecente','persistenciaRecente','distanciaRecente',
  'probabilidade','suportePadrao'
] as const;

export interface SuperSeteFeatureDraw { digits: readonly number[] }
export interface SuperSeteFeatureSample { features: number[][]; target: number }
export interface SuperSeteScoredDigit { numero: number; score: number }

function upperBound(values: number[], target: number): number {
  let low=0, high=values.length;
  while(low<high){const mid=(low+high)>>>1;if(values[mid]<=target)low=mid+1;else high=mid;}
  return low;
}
function countRange(positions:number[],start:number,end:number):number {
  return upperBound(positions,end-1)-upperBound(positions,start-1);
}

export function extractSuperSeteFeatureSamples(
  rows: readonly SuperSeteFeatureDraw[], column: number, recentWindow = 10
): SuperSeteFeatureSample[] {
  if(!Number.isInteger(column)||column<0||column>6) throw new Error(`[SuperSeteFeatureContract] Coluna inválida: ${column}.`);
  if(!Number.isInteger(recentWindow)||recentWindow<1) throw new Error(`[SuperSeteFeatureContract] Janela recente inválida: ${recentWindow}.`);
  if(!Array.isArray(rows)) throw new Error('[SuperSeteFeatureContract] Histórico deve ser uma lista de concursos.');
  rows.forEach((row,index)=>{if(!Array.isArray(row.digits)||row.digits.length!==7||row.digits.some((v:number)=>!Number.isInteger(v)||v<0||v>9))throw new Error(`[SuperSeteFeatureContract] Concurso ${index+1} deve conter sete dígitos de 0 a 9.`);});

  const out:SuperSeteFeatureSample[]=[];
  if(rows.length<2) return out;
  const positions=Array.from({length:10},()=>[] as number[]),counts=Array(10).fill(0),lastSeen=Array(10).fill(-1);
  const gapSums=Array(10).fill(0),gapSquares=Array(10).fill(0),gapCounts=Array(10).fill(0);
  const transitions=Array.from({length:10},()=>Array(10).fill(0)),fromCounts=Array(10).fill(0);
  for(let i=1;i<rows.length;i++){
    const recentStart=Math.max(0,i-recentWindow),previousStart=Math.max(0,i-2*recentWindow);
    const blockA=recentStart,blockB=previousStart,blockC=Math.max(0,i-3*recentWindow),lastDigit=rows[i-1].digits[column];
    const vectors=Array.from({length:10},(_,digit)=>{
      const count=counts[digit],recentCount=countRange(positions[digit],recentStart,i),previousCount=countRange(positions[digit],previousStart,Math.max(previousStart,recentStart));
      const recentLength=i-recentStart,previousLength=Math.max(1,recentStart-previousStart),recent=recentCount/recentLength,previous=previousCount/previousLength;
      const gap=i-1-lastSeen[digit],avgGap=gapCounts[digit]?gapSums[digit]/gapCounts[digit]:i+1;
      const variance=gapCounts[digit]?Math.max(0,gapSquares[digit]/gapCounts[digit]-avgGap*avgGap):avgGap*avgGap;
      const regularity=1/(1+Math.sqrt(variance)/Math.max(1,avgGap));
      const blocks=[blockA,blockB,blockC].filter(start=>start<i);
      const persistence=blocks.length?blocks.filter(start=>countRange(positions[digit],start,i)>0).length/blocks.length:0;
      const frequency=count/i,probability=(count+1)/(i+10),intensity=Math.min(1,recent/Math.max(frequency,1/i));
      const transitionSupport=(transitions[lastDigit][digit]+1)/(fromCounts[lastDigit]+10);
      return [frequency,Math.max(0,Math.min(1,(recent-previous+1)/2)),1-Math.min(1,Math.abs(recent-previous)),Math.min(gap,30)/30,Math.min(3,gap/Math.max(1,avgGap))/3,regularity,recent,intensity,persistence,1-Math.min(gap,20)/20,probability,transitionSupport];
    });
    out.push({features:vectors,target:rows[i].digits[column]});
    const previous=rows[i-1].digits[column],current=rows[i].digits[column];transitions[previous][current]++;fromCounts[previous]++;
    for(let digit=0;digit<10;digit++)if(rows[i].digits[column]===digit){if(lastSeen[digit]>=0){const gap=i-lastSeen[digit];gapSums[digit]+=gap;gapSquares[digit]+=gap*gap;gapCounts[digit]++;}lastSeen[digit]=i;counts[digit]++;positions[digit].push(i);}
  }
  return out;
}

/** Extrai a próxima previsão usando todo o histórico observado, sem alvo futuro. */
export function extractSuperSeteNextFeatures(
  rows: readonly SuperSeteFeatureDraw[], column: number, recentWindow = 10
): number[][] {
  if (rows.length < 2) throw new Error('[SuperSeteFeatureContract] A previsão exige ao menos dois concursos históricos.');
  // A linha terminal é apenas um marcador de alvo; suas features são calculadas
  // antes de ela ser incorporada ao histórico, portanto nenhum valor futuro entra.
  const marker = { digits: [...rows[rows.length - 1].digits] };
  const samples = extractSuperSeteFeatureSamples([...rows, marker], column, recentWindow);
  const next = samples[samples.length - 1];
  if (!next) throw new Error('[SuperSeteFeatureContract] Não foi possível extrair features para a próxima previsão.');
  return next.features;
}

/** Aplica a fórmula que calibração e inferência precisam compartilhar. */
export function scoreSuperSeteFeatureVector(
  features:number[][], weights:readonly number[], profile:SuperSeteEngineParameters
):SuperSeteScoredDigit[] {
  if(features.length!==10||features.some(vector=>vector.length!==12))throw new Error('[SuperSeteFeatureContract] Esperadas 10 alternativas com 12 features cada.');
  if(weights.length!==12||weights.some(value=>!Number.isFinite(value)||value<0))throw new Error('[SuperSeteFeatureContract] Pesos inválidos: são exigidos 12 coeficientes não negativos.');
  const a=profile.analyticsWeights;
  const raw=features.map(vector=>{
    const base=vector.reduce((sum,value,index)=>sum+value*weights[index],0);
    const analytics=a.frequency*((vector[0]+vector[1]+vector[2])/3)+a.delay*((vector[3]+vector[4]+vector[5])/3)+a.recent*((vector[6]+vector[7]+vector[8]+vector[9])/4)+a.transition*vector[11]+a.stability*((vector[2]+vector[5])/2);
    const penalty=1-profile.diversityPenalty*vector[6];
    return Math.pow(Math.max(Number.EPSILON,(profile.adaptiveBlend*base+(1-profile.adaptiveBlend)*analytics)*penalty),profile.scoreExponent*profile.selectionExponent);
  });
  const ordered=raw.map((score,numero)=>({numero,score})).sort((x,y)=>y.score-x.score||x.numero-y.numero);
  const allowed=new Set(ordered.slice(0,profile.candidateLimit).map(item=>item.numero));
  return raw.map((score,numero)=>({numero,score:allowed.has(numero)?score:0}));
}

export function rankSuperSeteFeatureVector(features:number[][],target:number,weights:readonly number[],profile:SuperSeteEngineParameters):{rank:number;probabilities:number[]} {
  const scored=scoreSuperSeteFeatureVector(features,weights,profile);
  const targetScores=scored.map(item=>item.score);
  const allowed=targetScores.filter(value=>value>0);
  const max=Math.max(...allowed,Number.EPSILON);
  const exp=targetScores.map(value=>value>0?Math.exp(Math.max(-40,Math.min(40,(value-max)*8))):0);
  const total=exp.reduce((sum,value)=>sum+value,0);
  const targetScore=targetScores[target];
  const rank=targetScore<=0?10:1+targetScores.filter((score,digit)=>score>0&&(score>targetScore||(score===targetScore&&digit<target))).length;
  return {rank,probabilities:exp.map(value=>total>0?value/total:0)};
}
