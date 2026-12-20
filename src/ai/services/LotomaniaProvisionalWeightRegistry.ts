/**
 * CP-15A — Catálogo estrutural de pesos provisórios da Lotomania.
 * Estes perfis permitem validar contratos e roteamento futuro; não representam
 * aprendizado, evidência estatística, aprovação ou autorização de publicação.
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveProjectPath } from './ProjectPaths';

export const LOTOMANIA_ENGINES = [
  'predictive', 'probability', 'statistical', 'hybrid', 'specialist',
  'smartrandom', 'conservative', 'balanced', 'aggressive'
] as const;
export type LotomaniaEngineId = typeof LOTOMANIA_ENGINES[number];
export const LOTOMANIA_PERIODS = ['1y', '3y', '5y', '7y', '9y', 'all'] as const;
export type LotomaniaPeriodId = typeof LOTOMANIA_PERIODS[number];

export interface LotomaniaProvisionalWeightEntry {
  lottery: 'lotomania';
  engine: LotomaniaEngineId;
  period: LotomaniaPeriodId;
  status: 'provisional';
  source: 'structural-neutral';
  weights: Record<string, number>;
}
interface Catalog {
  schemaVersion: '1.0.0';
  lottery: 'lotomania';
  status: 'provisional';
  description: string;
  engines: LotomaniaEngineId[];
  periods: LotomaniaPeriodId[];
  entries: LotomaniaProvisionalWeightEntry[];
}

/** Esquemas alinhados aos contratos atuais dos adaptadores de calibração. */
export const LOTOMANIA_ENGINE_FACTORS: Readonly<Record<LotomaniaEngineId, readonly string[]>> = Object.freeze({
  predictive: ['frequencia','tendenciaFrequencia','estabilidadeFrequencia','atraso','atrasoRelativo','regularidadeAtraso','taxaRecente','intensidadeRecente','persistenciaRecente','distanciaRecente','probabilidade','suportePadrao'],
  probability: ['frequencia','tendenciaFrequencia','estabilidadeFrequencia','atraso','atrasoRelativo','regularidadeAtraso','taxaRecente','intensidadeRecente','persistenciaRecente','distanciaRecente','probabilidade','suportePadrao'],
  statistical: ['frequencia','tendenciaFrequencia','estabilidadeFrequencia','atraso','atrasoRelativo','regularidadeAtraso','taxaRecente','intensidadeRecente','persistenciaRecente','distanciaRecente','probabilidade','suportePadrao'],
  hybrid: ['frequencia','tendenciaFrequencia','estabilidadeFrequencia','atraso','atrasoRelativo','regularidadeAtraso','taxaRecente','intensidadeRecente','persistenciaRecente','distanciaRecente','probabilidade','suportePadrao'],
  specialist: ['frequencia','tendenciaFrequencia','estabilidadeFrequencia','atraso','atrasoRelativo','regularidadeAtraso','taxaRecente','intensidadeRecente','persistenciaRecente','distanciaRecente','probabilidade','suportePadrao'],
  smartrandom: ['frequencia','tendenciaFrequencia','estabilidadeFrequencia','atraso','atrasoRelativo','regularidadeAtraso','taxaRecente','intensidadeRecente','persistenciaRecente','distanciaRecente','probabilidade','suportePadrao'],
  conservative: ['frequencia','atraso'],
  balanced: ['frequencia','atraso','probabilidade','padrao'],
  aggressive: ['padrao','probabilidade','frequencia','atraso']
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export class LotomaniaProvisionalWeightRegistry {
  private readonly configPath: string;
  private cache: Catalog | null = null;

  constructor(configPath = resolveProjectPath('src', 'ai', 'config', 'lotomania-provisional-weights.json')) {
    this.configPath = configPath;
  }

  readCatalog(): Catalog {
    if (this.cache) return this.cache;
    if (!fs.existsSync(this.configPath)) throw new Error(`[LotomaniaProvisionalWeightRegistry] Catálogo não encontrado: ${this.configPath}`);
    let raw: unknown;
    try { raw = JSON.parse(fs.readFileSync(this.configPath, 'utf8')); }
    catch (error) { throw new Error(`[LotomaniaProvisionalWeightRegistry] JSON inválido: ${error instanceof Error ? error.message : String(error)}`); }
    if (!isRecord(raw) || raw.schemaVersion !== '1.0.0' || raw.lottery !== 'lotomania' || raw.status !== 'provisional' || !Array.isArray(raw.entries)) {
      throw new Error('[LotomaniaProvisionalWeightRegistry] Cabeçalho ou estrutura do catálogo inválidos.');
    }
    if (raw.engines?.toString() !== LOTOMANIA_ENGINES.toString() || raw.periods?.toString() !== LOTOMANIA_PERIODS.toString()) {
      throw new Error('[LotomaniaProvisionalWeightRegistry] Catálogo não contém exatamente os nove motores e seis períodos na ordem contratual.');
    }
    const expected = LOTOMANIA_ENGINES.length * LOTOMANIA_PERIODS.length;
    if (raw.entries.length !== expected) throw new Error(`[LotomaniaProvisionalWeightRegistry] Esperadas ${expected} entradas; recebidas ${raw.entries.length}.`);
    const seen = new Set<string>();
    for (const item of raw.entries) {
      if (!isRecord(item)) throw new Error('[LotomaniaProvisionalWeightRegistry] Entrada inválida.');
      const engine = item.engine as LotomaniaEngineId;
      const period = item.period as LotomaniaPeriodId;
      if (item.lottery !== 'lotomania' || !LOTOMANIA_ENGINES.includes(engine) || !LOTOMANIA_PERIODS.includes(period) || item.status !== 'provisional' || item.source !== 'structural-neutral') {
        throw new Error('[LotomaniaProvisionalWeightRegistry] Identidade ou status de entrada inválido.');
      }
      const key = `${item.lottery}|${engine}|${period}`;
      if (seen.has(key)) throw new Error(`[LotomaniaProvisionalWeightRegistry] Entrada duplicada: ${key}.`);
      seen.add(key);
      const weights = item.weights;
      const factors = LOTOMANIA_ENGINE_FACTORS[engine];
      if (!isRecord(weights)) throw new Error(`[LotomaniaProvisionalWeightRegistry] Pesos ausentes em ${key}.`);
      const keys = Object.keys(weights).sort();
      const expectedKeys = [...factors].sort();
      if (keys.length !== expectedKeys.length || keys.some((factor, index) => factor !== expectedKeys[index])) {
        throw new Error(`[LotomaniaProvisionalWeightRegistry] Fatores incompatíveis em ${key}.`);
      }
      let sum = 0;
      for (const factor of factors) {
        const value = weights[factor];
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw new Error(`[LotomaniaProvisionalWeightRegistry] Peso inválido em ${key}/${factor}.`);
        sum += value;
      }
      if (Math.abs(sum - 1) > 1e-9) throw new Error(`[LotomaniaProvisionalWeightRegistry] Pesos de ${key} somam ${sum}; esperado 1.`);
    }
    this.cache = raw as unknown as Catalog;
    return this.cache;
  }

  resolve(engineValue: string, periodValue: string): LotomaniaProvisionalWeightEntry {
    if (!LOTOMANIA_ENGINES.includes(engineValue as LotomaniaEngineId)) throw new Error(`[LotomaniaProvisionalWeightRegistry] Motor não suportado: ${engineValue}.`);
    if (!LOTOMANIA_PERIODS.includes(periodValue as LotomaniaPeriodId)) throw new Error(`[LotomaniaProvisionalWeightRegistry] Período não suportado: ${periodValue}.`);
    const catalog = this.readCatalog();
    const entry = catalog.entries.find(item => item.engine === engineValue && item.period === periodValue);
    if (!entry) throw new Error(`[LotomaniaProvisionalWeightRegistry] Perfil ausente para lotomania|${engineValue}|${periodValue}; fallback proibido.`);
    return { ...entry, weights: { ...entry.weights } };
  }

  clearCache(): void { this.cache = null; }
}
