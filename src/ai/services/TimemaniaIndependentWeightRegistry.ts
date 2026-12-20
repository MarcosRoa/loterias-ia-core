/** CP-16B: catálogo único de 108 contextos independentes da Timemania. */
import fs from 'node:fs';
import path from 'node:path';
import { resolveProjectPath } from './ProjectPaths';
import { normalizePeriod, type PeriodKey } from '../config/periods';

export const TIMEMANIA_ENGINES = ['predictive','probability','statistical','hybrid','specialist','smartrandom','conservative','balanced','aggressive'] as const;
export type TimemaniaEngineId = typeof TIMEMANIA_ENGINES[number];
export const TIMEMANIA_PERIODS = ['1y','3y','5y','7y','9y','all'] as const;
export type TimemaniaDimension = 'numbers' | 'team';
export interface TimemaniaWeightProfile {
  lottery: 'timemania'; dimension: TimemaniaDimension; engine: TimemaniaEngineId; period: PeriodKey;
  status: 'provisional'; source: 'structural-neutral'; weights: Record<string, number>;
}
interface Catalog { schemaVersion: '1.0.0'; lottery: 'timemania'; status: 'provisional'; engines: string[]; periods: string[]; dimensions: string[]; entries: TimemaniaWeightProfile[]; }
const FACTORS: Record<TimemaniaDimension, readonly string[]> = {
  numbers: ['frequencia','tendenciaFrequencia','estabilidadeFrequencia','atraso','atrasoRelativo','regularidadeAtraso','taxaRecente','intensidadeRecente','persistenciaRecente','distanciaRecente','probabilidade','suportePadrao'],
  team: ['frequencia','recencia','atraso']
};
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export class TimemaniaIndependentWeightRegistry {
  private cache: Catalog | null = null;
  constructor(private readonly catalogPath = resolveProjectPath('src','ai','config','timemania-independent-weights.json')) {}
  readCatalog(): Catalog {
    if (this.cache) return this.cache;
    if (!fs.existsSync(this.catalogPath)) throw new Error(`[TimemaniaWeights] Catálogo ausente: ${this.catalogPath}`);
    let raw: unknown;
    try { raw = JSON.parse(fs.readFileSync(this.catalogPath,'utf8')); } catch (e) { throw new Error(`[TimemaniaWeights] JSON inválido: ${e instanceof Error ? e.message : String(e)}`); }
    if (!record(raw) || raw.schemaVersion !== '1.0.0' || raw.lottery !== 'timemania' || raw.status !== 'provisional' || !Array.isArray(raw.entries) || raw.engines?.toString() !== TIMEMANIA_ENGINES.toString() || raw.periods?.toString() !== TIMEMANIA_PERIODS.toString() || raw.dimensions?.toString() !== 'numbers,team') throw new Error('[TimemaniaWeights] Cabeçalho ou dimensões inválidos.');
    if (raw.entries.length !== 108) throw new Error(`[TimemaniaWeights] Esperadas 108 entradas; recebidas ${raw.entries.length}.`);
    const seen = new Set<string>();
    for (const item of raw.entries) {
      if (!record(item)) throw new Error('[TimemaniaWeights] Entrada inválida.');
      const d = item.dimension as TimemaniaDimension;
      if (item.lottery !== 'timemania' || !['numbers','team'].includes(d) || !TIMEMANIA_ENGINES.includes(item.engine as TimemaniaEngineId) || !TIMEMANIA_PERIODS.includes(item.period as PeriodKey) || item.status !== 'provisional' || item.source !== 'structural-neutral') throw new Error('[TimemaniaWeights] Identidade/status inválido.');
      const key = `${d}|${item.engine}|${item.period}`;
      if (seen.has(key)) throw new Error(`[TimemaniaWeights] Chave duplicada: ${key}.`); seen.add(key);
      if (!record(item.weights)) throw new Error(`[TimemaniaWeights] Pesos ausentes: ${key}.`);
      const expected = [...FACTORS[d]].sort(), actual = Object.keys(item.weights).sort();
      if (expected.toString() !== actual.toString()) throw new Error(`[TimemaniaWeights] Fatores incompatíveis: ${key}.`);
      const vals = Object.values(item.weights);
      if (vals.some(v => typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) || Math.abs((vals as number[]).reduce((a,b)=>a+b,0)-1)>1e-9) throw new Error(`[TimemaniaWeights] Distribuição inválida: ${key}.`);
    }
    this.cache = raw as unknown as Catalog; return this.cache;
  }
  resolve(dimension: TimemaniaDimension, engine: string, period: string | number): TimemaniaWeightProfile {
    if (!['numbers','team'].includes(dimension)) throw new Error(`[TimemaniaWeights] Dimensão inválida: ${dimension}.`);
    if (!TIMEMANIA_ENGINES.includes(engine as TimemaniaEngineId)) throw new Error(`[TimemaniaWeights] Motor inválido: ${engine}.`);
    const canonical = normalizePeriod(period);
    const found = this.readCatalog().entries.find(x => x.dimension === dimension && x.engine === engine && x.period === canonical);
    if (!found) throw new Error(`[TimemaniaWeights] Perfil ausente para timemania|${dimension}|${engine}|${canonical}; fallback proibido.`);
    return {...found, weights:{...found.weights}};
  }
  clearCache(): void { this.cache = null; }
}
