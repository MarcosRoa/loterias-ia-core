import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const SUPERSETE_SEQUENTIAL_CHECKPOINT_SCHEMA = '1.0.0' as const;
export const SUPERSETE_SEQUENTIAL_CHECKPOINT_RECIPE = 'supersete-cp23-sequential-online-v1' as const;

export interface SuperSeteSequentialCheckpoint {
  key: string;
  recipeVersion: typeof SUPERSETE_SEQUENTIAL_CHECKPOINT_RECIPE;
  period: string;
  engine: string;
  column: number;
  baselineModelVersion: string;
  processedSamples: number;
  prefixDrawCount: number;
  prefixDatasetHash: string;
  lastContest: number;
  lastDate: string;
  recentWindow: number;
  learnedWeights: number[];
  engineParameters: Record<string, unknown>;
  forecasts: Array<Record<string, unknown>>;
  updatedAt: string;
}
interface CheckpointDocument {
  schemaVersion: typeof SUPERSETE_SEQUENTIAL_CHECKPOINT_SCHEMA;
  updatedAt: string;
  checkpoints: SuperSeteSequentialCheckpoint[];
}
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function fingerprintSuperSetePrefix(rows: readonly { contest: number; date: string; digits: number[] }[]): string {
  return sha(rows.map(row => [row.contest, row.date, row.digits]));
}


export function isSuperSeteCheckpointCompatible(
  checkpoint: SuperSeteSequentialCheckpoint | null,
  input: { rows: readonly { contest: number; date: string; digits: number[] }[]; baselineModelVersion: string }
): boolean {
  if (!checkpoint || checkpoint.recipeVersion !== SUPERSETE_SEQUENTIAL_CHECKPOINT_RECIPE ||
      checkpoint.baselineModelVersion !== input.baselineModelVersion ||
      checkpoint.processedSamples > input.rows.length - 1 ||
      checkpoint.prefixDrawCount !== checkpoint.processedSamples + 1) return false;
  const prefix = input.rows.slice(0, checkpoint.prefixDrawCount);
  const last = prefix[prefix.length - 1];
  return Boolean(last && last.contest === checkpoint.lastContest && last.date === checkpoint.lastDate &&
    fingerprintSuperSetePrefix(prefix) === checkpoint.prefixDatasetHash);
}

export class SuperSeteSequentialCheckpointStore {
  private readonly filePath: string;
  constructor(filePath = path.join(process.cwd(), 'artifacts', 'training', 'supersete', 'sequential-checkpoints.json')) {
    this.filePath = path.resolve(filePath);
  }
  get(key: string): SuperSeteSequentialCheckpoint | null {
    const document = this.read();
    const checkpoint = document.checkpoints.find(item => item.key === key);
    return checkpoint ? JSON.parse(JSON.stringify(checkpoint)) as SuperSeteSequentialCheckpoint : null;
  }
  save(checkpoint: SuperSeteSequentialCheckpoint): void {
    this.validate(checkpoint);
    const document = this.read();
    const checkpoints = document.checkpoints.filter(item => item.key !== checkpoint.key);
    checkpoints.push({ ...checkpoint, updatedAt: new Date().toISOString() });
    checkpoints.sort((a, b) => a.key.localeCompare(b.key));
    this.atomicWrite({ schemaVersion: SUPERSETE_SEQUENTIAL_CHECKPOINT_SCHEMA, updatedAt: new Date().toISOString(), checkpoints });
  }
  list(): SuperSeteSequentialCheckpoint[] { return this.read().checkpoints.map(item => JSON.parse(JSON.stringify(item)) as SuperSeteSequentialCheckpoint); }
  private read(): CheckpointDocument {
    if (!fs.existsSync(this.filePath)) return { schemaVersion: SUPERSETE_SEQUENTIAL_CHECKPOINT_SCHEMA, updatedAt: new Date(0).toISOString(), checkpoints: [] };
    let value: unknown;
    try { value = JSON.parse(fs.readFileSync(this.filePath, 'utf8')); }
    catch (error) { throw new Error(`[SuperSeteCheckpoint] JSON corrompido: ${error instanceof Error ? error.message : String(error)}`); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('[SuperSeteCheckpoint] Documento inválido.');
    const doc = value as CheckpointDocument;
    if (doc.schemaVersion !== SUPERSETE_SEQUENTIAL_CHECKPOINT_SCHEMA || !Array.isArray(doc.checkpoints)) throw new Error('[SuperSeteCheckpoint] Schema incompatível.');
    const keys = new Set<string>();
    for (const item of doc.checkpoints) { this.validate(item); if (keys.has(item.key)) throw new Error(`[SuperSeteCheckpoint] Chave duplicada: ${item.key}`); keys.add(item.key); }
    return doc;
  }
  private validate(item: SuperSeteSequentialCheckpoint): void {
    if (!item || typeof item !== 'object' || !item.key || item.recipeVersion !== SUPERSETE_SEQUENTIAL_CHECKPOINT_RECIPE ||
      !item.period || !item.engine || !Number.isInteger(item.column) || item.column < 1 || item.column > 7 ||
      !item.baselineModelVersion || !Number.isInteger(item.processedSamples) || item.processedSamples < 0 ||
      !Number.isInteger(item.prefixDrawCount) || item.prefixDrawCount !== item.processedSamples + 1 ||
      !/^[a-f0-9]{64}$/i.test(item.prefixDatasetHash) || !Number.isInteger(item.lastContest) || item.lastContest <= 0 ||
      !Number.isFinite(Date.parse(item.lastDate)) || !Number.isInteger(item.recentWindow) || item.recentWindow < 1 ||
      !Array.isArray(item.learnedWeights) || item.learnedWeights.length !== 12 || item.learnedWeights.some(v => !Number.isFinite(v) || v < 0) ||
      !item.engineParameters || typeof item.engineParameters !== 'object' || !Array.isArray(item.forecasts) ||
      !Number.isFinite(Date.parse(item.updatedAt))) throw new Error('[SuperSeteCheckpoint] Contexto de checkpoint inválido.');
    const sum = item.learnedWeights.reduce((a, b) => a + b, 0);
    if (Math.abs(sum - 1) > 1e-6) throw new Error('[SuperSeteCheckpoint] Pesos do checkpoint não estão normalizados.');
  }
  private atomicWrite(document: CheckpointDocument): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temporary = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    let fd: number | undefined;
    try {
      fd = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(fd, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
      fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
      fs.renameSync(temporary, this.filePath);
    } catch (error) {
      if (fd !== undefined) fs.closeSync(fd);
      try { fs.unlinkSync(temporary); } catch { /* best effort */ }
      throw error;
    }
  }
}
