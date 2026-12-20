import type { GlobalWeightEngine } from './GlobalProvisionalWeightCatalog';

export interface SuperSeteEngineParameters {
  schemaVersion: '1.0.0';
  analyticsWeights: { frequency: number; delay: number; recent: number; transition: number; stability: number };
  recentWindow: number;
  topPatternsCount: number;
  numbersPerPattern: number;
  adaptiveBlend: number;
  scoreExponent: number;
  selectionExponent: number;
  diversityPenalty: number;
  candidateLimit: number;
  candidateMultiplier: number;
  maxSelectionAttempts: number;
}
export const SUPERSETE_BASE_ANALYTICS_WEIGHTS: Record<GlobalWeightEngine, SuperSeteEngineParameters['analyticsWeights']> = {
  conservative:{frequency:.42,delay:.10,recent:.12,transition:.16,stability:.20},
  balanced:{frequency:.25,delay:.15,recent:.20,transition:.20,stability:.20},
  aggressive:{frequency:.15,delay:.08,recent:.27,transition:.32,stability:.18},
  hybrid:{frequency:.22,delay:.10,recent:.22,transition:.28,stability:.18},
  predictive:{frequency:.20,delay:.10,recent:.25,transition:.30,stability:.15},
  probability:{frequency:.28,delay:.10,recent:.22,transition:.22,stability:.18},
  smartrandom:{frequency:.18,delay:.14,recent:.20,transition:.22,stability:.26},
  specialist:{frequency:.30,delay:.12,recent:.20,transition:.23,stability:.15},
  statistical:{frequency:.35,delay:.15,recent:.18,transition:.17,stability:.15}
};
export function baselineSuperSeteEngineParameters(engine: GlobalWeightEngine): SuperSeteEngineParameters {
  return {
    schemaVersion:'1.0.0', analyticsWeights:{...SUPERSETE_BASE_ANALYTICS_WEIGHTS[engine]},
    recentWindow:20, topPatternsCount:10, numbersPerPattern:5, adaptiveBlend:.8,
    scoreExponent:1, selectionExponent:engine==='conservative'?1.45:engine==='aggressive'?.7:1, diversityPenalty:0, candidateLimit:10,
    candidateMultiplier:engine==='specialist'?5:1, maxSelectionAttempts:1000
  };
}
export function validateSuperSeteEngineParameters(value: unknown): SuperSeteEngineParameters {
  if (!value || typeof value!=='object' || Array.isArray(value)) throw new Error('[SuperSeteEngineParameters] Perfil ausente ou inválido.');
  const p=value as SuperSeteEngineParameters;
  const finite=(v:number,min:number,max:number)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
  if(p.schemaVersion!=='1.0.0'||!p.analyticsWeights||!['frequency','delay','recent','transition','stability'].every(k=>finite((p.analyticsWeights as any)[k],0,1))) throw new Error('[SuperSeteEngineParameters] Pesos analíticos inválidos.');
  const sum=Object.values(p.analyticsWeights).reduce((a,b)=>a+b,0);
  if(Math.abs(sum-1)>1e-6) throw new Error('[SuperSeteEngineParameters] Pesos analíticos devem somar 1.');
  if(!Number.isInteger(p.recentWindow)||p.recentWindow<5||p.recentWindow>100||
     !Number.isInteger(p.topPatternsCount)||p.topPatternsCount<1||p.topPatternsCount>30||
     !Number.isInteger(p.numbersPerPattern)||p.numbersPerPattern<1||p.numbersPerPattern>10||
     !finite(p.adaptiveBlend,0,1)||!finite(p.scoreExponent,.25,3)||!finite(p.selectionExponent,.25,3)||!finite(p.diversityPenalty,0,.8)||
     !Number.isInteger(p.candidateLimit)||p.candidateLimit<1||p.candidateLimit>10||
     !Number.isInteger(p.candidateMultiplier)||p.candidateMultiplier<1||p.candidateMultiplier>20||
     !Number.isInteger(p.maxSelectionAttempts)||p.maxSelectionAttempts<1||p.maxSelectionAttempts>5000) {
    throw new Error('[SuperSeteEngineParameters] Parâmetros internos fora dos limites permitidos.');
  }
  return JSON.parse(JSON.stringify(p)) as SuperSeteEngineParameters;
}
