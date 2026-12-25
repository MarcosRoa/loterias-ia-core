/** CP-25 — adaptação do catálogo compartilhado para o scoring independente dos dois sorteios.
 * Resolve a chave exata loteria|dimensão|motor|período|sorteio. Pesos provisórios são
 * explicitamente identificados; pesos aprovados publicados têm precedência no resolver.
 */
import { EngineRuntimeWeightResolver, type RuntimeResolvedWeightConfiguration } from './EngineRuntimeWeightResolver';
import { normalizePeriod, type PeriodKey } from '../config/periods';
import { DUPLA_SENA_ENGINES, type DuplaSenaEngineId } from './DuplaSenaIndependentWeightRegistry';

import type { DuplaPolicy } from './DuplaSenaJointSelection';

export const DUPLA_SENA_RUNTIME_SCORING_FACTORS = [
  'frequency', 'recent', 'delay', 'crossDrawRepeat'
] as const;
export type DuplaSenaRuntimeScoringWeights = Record<typeof DUPLA_SENA_RUNTIME_SCORING_FACTORS[number], number>;

export const GROUPS: Readonly<Record<keyof DuplaSenaRuntimeScoringWeights, readonly string[]>> = {
  frequency: ['frequencia', 'tendenciaFrequencia', 'estabilidadeFrequencia', 'probabilidade'],
  recent: ['taxaRecente', 'intensidadeRecente', 'persistenciaRecente', 'distanciaRecente'],
  delay: ['atraso', 'atrasoRelativo', 'regularidadeAtraso'],
  crossDrawRepeat: ['suportePadrao']
};

export interface DuplaSenaResolvedDrawWeights {
  lottery: 'duplasena'; dimension: 'draw-1' | 'draw-2'; drawNumber: 1 | 2;
  engine: DuplaSenaEngineId; period: PeriodKey; status: 'approved' | 'provisional';
  source: RuntimeResolvedWeightConfiguration['source']; duplaPolicy?: DuplaPolicy; weights: DuplaSenaRuntimeScoringWeights;
}

export function aggregate(source: Record<string, number>, engine: string, period: PeriodKey, draw: number): DuplaSenaRuntimeScoringWeights {
  const expected = Object.values(GROUPS).flat().sort();
  const actual = Object.keys(source).sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new Error(`[DuplaSenaRuntimeWeights] Schema de scoring incompatível em duplasena|draw-${draw}|${engine}|${period}.`);
  }
  const result = Object.fromEntries(Object.entries(GROUPS).map(([group, keys]) => [
    group, keys.reduce((sum, key) => sum + source[key], 0)
  ])) as DuplaSenaRuntimeScoringWeights;
  const values = Object.values(result);
  const total = values.reduce((sum, value) => sum + value, 0);
  if (values.some(value => !Number.isFinite(value) || value < 0) || Math.abs(total - 1) > 1e-8) {
    throw new Error(`[DuplaSenaRuntimeWeights] Distribuição agregada inválida em duplasena|draw-${draw}|${engine}|${period}; soma=${total}.`);
  }
  return result;
}

export class DuplaSenaRuntimeWeightAdapter {
  constructor(private readonly resolver = new EngineRuntimeWeightResolver()) {}

  resolve(drawNumber: 1 | 2, engineValue: string, periodValue: string | number): DuplaSenaResolvedDrawWeights {
    const engine = engineValue.trim().toLowerCase() as DuplaSenaEngineId;
    const period = normalizePeriod(periodValue);
    if (!DUPLA_SENA_ENGINES.includes(engine)) throw new Error(`[DuplaSenaRuntimeWeights] Motor inválido: ${engineValue}.`);
    if (drawNumber !== 1 && drawNumber !== 2) throw new Error('[DuplaSenaRuntimeWeights] Sorteio deve ser 1 ou 2.');
    const dimension = `draw-${drawNumber}` as const;
    const resolved = this.resolver.resolve('duplasena', period, engine, drawNumber, dimension);
    return { lottery: 'duplasena', dimension, drawNumber, engine, period, status: resolved.status, source: resolved.source, duplaPolicy:resolved.duplaPolicy, weights: aggregate(resolved.weights, engine, period, drawNumber) };
  }

  resolvePair(engine: string, period: string | number): { first: DuplaSenaResolvedDrawWeights; second: DuplaSenaResolvedDrawWeights } {
    const first=this.resolve(1, engine, period),second=this.resolve(2, engine, period);
    if(first.duplaPolicy!==second.duplaPolicy)throw Error('Políticas Dupla Sena divergentes');
    return {first,second};
  }

  auditMatrix(): { expected: number; resolved: number; missing: string[] } {
    const missing: string[] = []; let resolved = 0;
    for (const engine of DUPLA_SENA_ENGINES) for (const period of ['1y','3y','5y','7y','9y','all'] as const) for (const draw of [1,2] as const) {
      try { this.resolve(draw, engine, period); resolved += 1; }
      catch (error) { missing.push(`draw-${draw}|${engine}|${period}: ${error instanceof Error ? error.message : String(error)}`); }
    }
    return { expected: 108, resolved, missing };
  }
}
