/** CP-19B — Persistência imutável e versionada dos 378 candidatos posicionais. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { SuperSeteEligibleTrainingCandidate, SuperSeteTrainingCandidate, SuperSeteTrainingReport } from './SuperSeteIndependentTraining';
import { GLOBAL_WEIGHT_ENGINES } from './GlobalProvisionalWeightCatalog';
import { PERIOD_KEYS } from '../config/periods';
import { validarPredictiveScoringWeights } from './PredictiveScoring';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const canonical = (value: any): string => value === null || typeof value !== 'object' ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
function atomicWrite(file: string, content: string, immutable = false): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (immutable && fs.existsSync(file)) {
    if (fs.readFileSync(file, 'utf8') === content) return;
    throw new Error(`[SuperSeteArtifacts] Colisão em artefato imutável: ${file}`);
  }
  const temp = `${file}.${randomUUID()}.tmp`;
  let fd: number | undefined;
  try { fd = fs.openSync(temp, 'wx', 0o600); fs.writeFileSync(fd, content, 'utf8'); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined; fs.renameSync(temp, file); }
  catch (error) { if (fd !== undefined) fs.closeSync(fd); try { fs.unlinkSync(temp); } catch {} throw error; }
}
interface ManifestEntry { key: string; status: string; datasetHash: string; file?: string; sha256?: string; runId?: string; promotionEligible: false; }
export interface VerifiedSuperSeteCandidateArtifact { key: string; runId: string; artifactHash: string; modelHash: string; candidate: SuperSeteEligibleTrainingCandidate; }
interface Manifest { schemaVersion: '1.0.0'; lottery: 'supersete'; updatedAt: string; entries: ManifestEntry[]; runs: Array<{ runId: string; fingerprint: string; referenceDate: string; contextCount: number; eligibleContexts: number; candidateCount: number; belowBaseline: number; insufficientEvidence: number; insufficientHistory: number }> }
export class SuperSeteCandidateArtifactStore {
  constructor(private readonly root = path.join(process.cwd(), 'artifacts', 'training', 'supersete', 'candidates')) {}
  private manifestPath() { return path.join(this.root, 'manifest.json'); }
  private read(): Manifest {
    const file = this.manifestPath();
    if (!fs.existsSync(file)) return { schemaVersion: '1.0.0', lottery: 'supersete', updatedAt: new Date(0).toISOString(), entries: [], runs: [] };
    let value: any; try { value = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error('[SuperSeteArtifacts] Manifesto JSON corrompido.'); }
    if (value?.schemaVersion !== '1.0.0' || value.lottery !== 'supersete' || !Array.isArray(value.entries) || !Array.isArray(value.runs)) throw new Error('[SuperSeteArtifacts] Manifesto inválido.');
    for (const entry of value.entries) {
      if (entry.promotionEligible !== false || !/^[a-f0-9]{64}$/i.test(entry.datasetHash)) throw new Error('[SuperSeteArtifacts] Entrada ou elegibilidade inválida.');
      if (entry.file) {
        const artifactPath = path.resolve(this.root, entry.file);
        if (artifactPath !== path.resolve(this.root) && !artifactPath.startsWith(path.resolve(this.root) + path.sep)) throw new Error('[SuperSeteArtifacts] Caminho de artefato fora da raiz.');
        // Arquivo ausente é reparável a partir do relatório idêntico; arquivo adulterado não é sobrescrito.
        if (fs.existsSync(artifactPath) && (!entry.sha256 || sha(fs.readFileSync(artifactPath, 'utf8')) !== entry.sha256)) throw new Error('[SuperSeteArtifacts] Artefato adulterado; reparo automático recusado.');
      }
    }
    return value as Manifest;
  }
  persist(report: SuperSeteTrainingReport, trainedAt = new Date().toISOString()) {
    if (report?.lottery !== 'supersete' || report.requested !== 378 || report.candidates?.length !== 378) throw new Error('[SuperSeteArtifacts] Relatório deve conter 378 contextos.');
    const expected = new Set<string>();
    for (const period of PERIOD_KEYS) for (const engine of GLOBAL_WEIGHT_ENGINES) for (let column = 1; column <= 7; column++) expected.add(`supersete|${period}|${engine}|column-${column}`);
    const seen = new Set<string>();
    for (const c of report.candidates) {
      const key = `supersete|${c.period}|${c.engine}|column-${c.column}`;
      if (!expected.has(key) || seen.has(key) || !/^[a-f0-9]{64}$/i.test(c.evidence.datasetHash)) throw new Error(`[SuperSeteArtifacts] Contexto inválido/duplicado: ${key}`);
      if (c.status === 'insufficient-history') {
        if ('weights' in c || 'scoringWeights' in c || 'engineParameters' in c) throw new Error(`[SuperSeteArtifacts] Contexto indisponível não pode carregar pesos: ${key}`);
        seen.add(key);
        continue;
      }
      if (Object.keys(c.weights).length !== 12 || Object.values(c.weights).some(v => !Number.isFinite(v) || v < 0)) throw new Error(`[SuperSeteArtifacts] Pesos nativos inválidos: ${key}`);
      validarPredictiveScoringWeights(c.scoringWeights);
      const sum = Object.values(c.scoringWeights).reduce((a, b) => a + b, 0);
      if (Math.abs(sum - 1) > 1e-6) throw new Error(`[SuperSeteArtifacts] Pesos de runtime não normalizados: ${key}`);
      seen.add(key);
    }
    if (seen.size !== 378) throw new Error('[SuperSeteArtifacts] Matriz incompleta.');
    fs.mkdirSync(this.root, { recursive: true });
    const lock = `${this.manifestPath()}.lock`; let lockFd: number | undefined;
    try {
      lockFd = fs.openSync(lock, 'wx', 0o600);
      const manifest = this.read();
      const fingerprint = sha(canonical(report.candidates.map(c => [c.period, c.engine, c.column, c.status, c.evidence.datasetHash, c.status === 'insufficient-history' ? null : c.weights, c.status === 'insufficient-history' ? null : c.scoringWeights])));
      const prior = manifest.runs.find(run => run.fingerprint === fingerprint);
      const runId = prior?.runId ?? `supersete-${trainedAt.replace(/\D/g, '').slice(0, 17)}-${fingerprint.slice(0, 8)}`;
      const entries: ManifestEntry[] = report.candidates.map(c => {
        const key = `supersete|${c.period}|${c.engine}|column-${c.column}`;
        if (c.status === 'insufficient-history') {
          // Contexto preservado na matriz, mas sem artefato de pesos/candidato.
          return { key, status: c.status, datasetHash: c.evidence.datasetHash, runId, promotionEligible: false };
        }
        const modelHash = sha(canonical({ key, datasetHash: c.evidence.datasetHash, weights: c.weights, scoringWeights: c.scoringWeights, engineParameters: c.engineParameters }));
        const artifactSuffix = c.status === 'candidate' ? 'candidate' : 'evaluation';
        const body = JSON.stringify({ schemaVersion: '1.0.0', artifactType: c.status === 'candidate' ? 'supersete-training-candidate' : 'supersete-training-evaluation', status: c.status, promotionEligible: false, key, runId, candidate: c, modelHash }, null, 2) + '\n';
        const digest = sha(body);
        const folder = path.posix.join(c.period, c.engine, `column-${c.column}`);
        const legacyRelative = path.posix.join(folder, `${modelHash}.${artifactSuffix}.json`);
        const contentAddressedRelative = path.posix.join(folder, `${digest}.${artifactSuffix}.json`);
        const legacyAbsolute = path.resolve(this.root, legacyRelative);
        const relative = fs.existsSync(legacyAbsolute) && fs.readFileSync(legacyAbsolute, 'utf8') !== body ? contentAddressedRelative : legacyRelative;
        atomicWrite(path.resolve(this.root, relative), body, true);
        return { key, status: c.status, datasetHash: c.evidence.datasetHash, file: relative, sha256: digest, runId, promotionEligible: false };
      });
      const entryKeys = new Set(entries.map(entry => entry.key));
      // Corrige manifesto legado/incompleto do mesmo dataset sem duplicar a execução.
      const preserved = manifest.entries.filter(entry => !entryKeys.has(entry.key));
      const runSummary = { runId, fingerprint, referenceDate: report.referenceDate, contextCount: report.requested, eligibleContexts: report.eligibleContexts, candidateCount: report.completed, belowBaseline: report.belowBaseline, insufficientEvidence: report.insufficientEvidence, insufficientHistory: report.insufficientHistory };
      const nextRuns = prior
        ? manifest.runs.map(run => run.runId === prior.runId ? { ...run, ...runSummary } : run)
        : [...manifest.runs, runSummary];
      const next: Manifest = { schemaVersion: '1.0.0', lottery: 'supersete', updatedAt: trainedAt, entries: [...preserved, ...entries], runs: nextRuns };
      atomicWrite(this.manifestPath(), JSON.stringify(next, null, 2) + '\n');
      const repaired = entries.filter(entry => Boolean(entry.file) && !manifest.entries.some(old => old.key === entry.key && old.datasetHash === entry.datasetHash && old.file && fs.existsSync(path.resolve(this.root, old.file)))).length;
      return { runId, persisted: entries.length, repaired, skippedUnchanged: Boolean(prior), manifestPath: this.manifestPath(), publicationPerformed: false as const, activationPerformed: false as const };
    } catch (error: any) { if (error?.code === 'EEXIST') throw new Error('[SuperSeteArtifacts] Persistência concorrente detectada.'); throw error; }
    finally { if (lockFd !== undefined) fs.closeSync(lockFd); try { fs.unlinkSync(lock); } catch {} }
  }
  readCandidate(key: string): VerifiedSuperSeteCandidateArtifact {
    const entry = this.read().entries.find(item => item.key === key);
    if (!entry || entry.status !== 'candidate' || entry.promotionEligible !== false || !entry.file || !entry.sha256 || !entry.runId) {
      throw new Error(`[SuperSeteArtifacts] Candidato elegível ausente no manifesto: ${key}.`);
    }
    const root = path.resolve(this.root);
    const file = path.resolve(root, entry.file);
    if (file !== root && !file.startsWith(root + path.sep)) throw new Error('[SuperSeteArtifacts] Caminho do candidato fora da raiz.');
    if (!fs.existsSync(file)) throw new Error(`[SuperSeteArtifacts] Arquivo do candidato ausente: ${key}.`);
    const body = fs.readFileSync(file, 'utf8');
    const artifactHash = sha(body);
    if (artifactHash !== entry.sha256) throw new Error(`[SuperSeteArtifacts] Hash do candidato diverge do manifesto: ${key}.`);
    let artifact: any;
    try { artifact = JSON.parse(body); } catch { throw new Error(`[SuperSeteArtifacts] JSON do candidato inválido: ${key}.`); }
    if (artifact?.schemaVersion !== '1.0.0' || artifact.artifactType !== 'supersete-training-candidate' || artifact.status !== 'candidate' || artifact.promotionEligible !== false || artifact.key !== key || artifact.runId !== entry.runId || !artifact.candidate || artifact.candidate.status !== 'candidate') {
      throw new Error(`[SuperSeteArtifacts] Identidade interna do candidato diverge: ${key}.`);
    }
    const candidate = artifact.candidate as SuperSeteEligibleTrainingCandidate;
    const expectedModelHash = sha(canonical({ key, datasetHash: candidate.evidence.datasetHash, weights: candidate.weights, scoringWeights: candidate.scoringWeights, engineParameters: candidate.engineParameters }));
    if (artifact.modelHash !== expectedModelHash || candidate.evidence.datasetHash !== entry.datasetHash || `supersete|${candidate.period}|${candidate.engine}|column-${candidate.column}` !== key) {
      throw new Error(`[SuperSeteArtifacts] Hash/modelo/identidade do candidato inválidos: ${key}.`);
    }
    return { key, runId: entry.runId, artifactHash, modelHash: expectedModelHash, candidate };
  }

  listar() { return this.read().entries.map(entry => ({ ...entry })); }
}
