// CAMINHO: src/ai/services/DuplaSenaIndependentWeightRegistry.ts
// DATA: 26/11/2026
// MOTIVO: Implementar a separação independente dos dois sorteios da Dupla Sena.
// RESPONSABILIDADE: Catalogar e resolver pesos por loteria, motor, período, sorteio e versão, sem fallback.
// RESTRIÇÕES: Não treina automaticamente, não publica pesos e não autoriza produção.


import fs from 'node:fs';
import path from 'node:path';
import { PERIOD_KEYS, normalizePeriod, type PeriodKey } from '../config/periods';

export const DUPLA_SENA_ENGINES = [
  'predictive', 'probability', 'statistical', 'hybrid', 'specialist',
  'smartrandom', 'conservative', 'balanced', 'aggressive'
] as const;
export type DuplaSenaEngineId = typeof DUPLA_SENA_ENGINES[number];
export type DuplaSenaDrawNumber = 1 | 2;
export type DuplaSenaWeightStatus = 'draft' | 'trained' | 'validated' | 'approved';

export interface DuplaSenaWeightEntry {
  lottery: 'duplasena';
  engine: DuplaSenaEngineId;
  period: PeriodKey;
  drawNumber: DuplaSenaDrawNumber;
  version: string;
  status: DuplaSenaWeightStatus;
  weights: Record<string, number> | null;
  datasetHash: string | null;
  trainingRunId: string | null;
  trainedAt: string | null;
  approvalRef: string | null;
}
export interface DuplaSenaWeightManifest {
  schemaVersion: '1.0.0';
  updatedAt: string;
  entries: DuplaSenaWeightEntry[];
}
export interface ResolvedDuplaSenaWeights {
  first: DuplaSenaWeightEntry;
  second: DuplaSenaWeightEntry;
}

function key(e: Pick<DuplaSenaWeightEntry, 'lottery'|'engine'|'period'|'drawNumber'|'version'>): string {
  return [e.lottery, e.engine, e.period, e.drawNumber, e.version].join('|');
}
function validateEntry(entry: DuplaSenaWeightEntry): void {
  if (entry.lottery !== 'duplasena' || !(DUPLA_SENA_ENGINES as readonly string[]).includes(entry.engine) ||
      !PERIOD_KEYS.includes(entry.period) || ![1,2].includes(entry.drawNumber) ||
      !entry.version || !['draft','trained','validated','approved'].includes(entry.status)) {
    throw new Error('[DuplaSenaWeightRegistry] Identidade/status da entrada inválidos.');
  }
  if (entry.weights !== null) {
    if (!entry.weights || typeof entry.weights !== 'object' || Array.isArray(entry.weights) ||
        Object.entries(entry.weights).some(([n,v]) => !/^([1-9]|[1-4][0-9]|50)$/.test(n) || !Number.isFinite(v) || v < 0)) {
      throw new Error('[DuplaSenaWeightRegistry] Vetor de pesos inválido.');
    }
  }
  if (entry.status === 'approved' && (!entry.weights || !entry.datasetHash || !entry.trainingRunId || !entry.trainedAt || !entry.approvalRef)) {
    throw new Error('[DuplaSenaWeightRegistry] Peso aprovado exige pesos, hash, run, data e referência de aprovação.');
  }
  if (entry.status !== 'draft' && (!entry.weights || !entry.datasetHash || !entry.trainingRunId || !entry.trainedAt)) {
    throw new Error('[DuplaSenaWeightRegistry] Peso treinado exige pesos e proveniência completa.');
  }
}

/** Cria o catálogo estrutural de 9 motores × 6 períodos × 2 sorteios, sem inventar pesos. */
export function createDuplaSenaDraftManifest(now: Date = new Date()): DuplaSenaWeightManifest {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new Error('[DuplaSenaWeightRegistry] Data inválida.');
  const entries: DuplaSenaWeightEntry[] = [];
  for (const engine of DUPLA_SENA_ENGINES) for (const period of PERIOD_KEYS) for (const drawNumber of [1,2] as const) {
    entries.push({ lottery:'duplasena', engine, period, drawNumber, version:'draft-1',
      status:'draft', weights:null, datasetHash:null, trainingRunId:null, trainedAt:null, approvalRef:null });
  }
  return { schemaVersion:'1.0.0', updatedAt:now.toISOString(), entries };
}

export class DuplaSenaIndependentWeightRegistry {
  constructor(private readonly manifestPath: string) {
    if (!manifestPath || !path.isAbsolute(manifestPath)) throw new Error('[DuplaSenaWeightRegistry] manifestPath absoluto obrigatório.');
  }
  read(): DuplaSenaWeightManifest {
    const parsed = JSON.parse(fs.readFileSync(this.manifestPath, 'utf8')) as DuplaSenaWeightManifest;
    if (!parsed || parsed.schemaVersion !== '1.0.0' || !Array.isArray(parsed.entries)) throw new Error('[DuplaSenaWeightRegistry] Manifesto inválido.');
    const seen = new Set<string>();
    for (const entry of parsed.entries) {
      validateEntry(entry);
      const id = key(entry);
      if (seen.has(id)) throw new Error(`[DuplaSenaWeightRegistry] Entrada duplicada: ${id}.`);
      seen.add(id);
    }
    return parsed;
  }
  resolve(input: { engine: string; period: string|number; drawNumber: DuplaSenaDrawNumber; version: string }): DuplaSenaWeightEntry {
    const engine = input.engine.trim().toLowerCase();
    const period = normalizePeriod(input.period);
    const manifest = this.read();
    const found = manifest.entries.find(e => e.lottery === 'duplasena' && e.engine === engine &&
      e.period === period && e.drawNumber === input.drawNumber && e.version === input.version);
    if (!found) throw new Error(`[DuplaSenaWeightRegistry] Peso ausente para duplasena|${engine}|${period}|sorteio-${input.drawNumber}|${input.version}; fallback proibido.`);
    if (found.status !== 'approved') throw new Error(`[DuplaSenaWeightRegistry] Peso ${key(found)} está em status "${found.status}", não aprovado.`);
    return found;
  }
  resolvePair(input: { engine: string; period: string|number; version: string }): ResolvedDuplaSenaWeights {
    return { first:this.resolve({...input, drawNumber:1}), second:this.resolve({...input, drawNumber:2}) };
  }
}
