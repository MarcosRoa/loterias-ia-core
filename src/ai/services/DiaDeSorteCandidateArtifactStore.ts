/** CP-29A: manifesto do Dia de Sorte mantém um estado operacional por contexto. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { DiaDeSorteTrainingReport, DiaDeSorteCandidate } from './DiaDeSorteIndependentTraining';
import { GLOBAL_WEIGHT_ENGINES } from './GlobalProvisionalWeightCatalog';
import { PERIOD_KEYS } from '../config/periods';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const canonical = (value: any): string => value === null || typeof value !== 'object'
    ? JSON.stringify(value)
    : Array.isArray(value)
        ? `[${value.map(canonical).join(',')}]`
        : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;

function atomic(file: string, content: string, immutable = false): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (immutable && fs.existsSync(file)) {
        if (fs.readFileSync(file, 'utf8') === content) return;
        throw new Error(`[CP-29A] Colisão de conteúdo em artefato imutável: ${file}`);
    }
    const temp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
    let fd: number | undefined;
    try {
        fd = fs.openSync(temp, 'wx', 0o600);
        fs.writeFileSync(fd, content, 'utf8');
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = undefined;
        fs.renameSync(temp, file);
    } catch (error) {
        if (fd !== undefined) fs.closeSync(fd);
        try { fs.unlinkSync(temp); } catch { /* mantém a exceção original */ }
        throw error;
    }
}

interface Entry {
    artifactId: string;
    key: string;
    dimension: 'main' | 'month';
    engine: string;
    period: string;
    status: DiaDeSorteCandidate['status'];
    file?: string;
    sha256?: string;
    datasetHash: string;
    modelHash: string;
    trainedAt: string;
    promotionEligible: false;
}
interface SupersededEntry extends Entry {
    operational: false;
    supersededAt: string;
    supersededByRunId: string;
    supersededReason: 'newer-context-state' | 'legacy-duplicate-normalization';
}
interface Manifest {
    schemaVersion: '1.0.0';
    lottery: 'diadesorte';
    updatedAt: string;
    /** Estado corrente: uma única entrada por chave. */
    entries: Entry[];
    /** Histórico imutável de estados anteriores; nunca é fonte operacional. */
    history?: SupersededEntry[];
    currentFingerprint?: string;
    runs: { runId: string; referenceDate: string; fingerprint: string; candidateCount: number;
        insufficientEvidence: number; insufficientHistory?: number; insufficientData?: number }[];
}

export class DiaDeSorteCandidateArtifactStore {
    constructor(private readonly root = path.join(process.cwd(), 'artifacts', 'training', 'diadesorte', 'candidates')) {}

    private manifestPath(): string { return path.join(this.root, 'manifest.json'); }

    private read(): Manifest {
        const file = this.manifestPath();
        if (!fs.existsSync(file)) return { schemaVersion: '1.0.0', lottery: 'diadesorte', updatedAt: new Date(0).toISOString(), entries: [], history: [], runs: [] };
        let manifest: any;
        try { manifest = JSON.parse(fs.readFileSync(file, 'utf8')); }
        catch { throw new Error('[CP-29A] Manifesto do Dia de Sorte corrompido.'); }
        if (manifest.schemaVersion !== '1.0.0' || manifest.lottery !== 'diadesorte' || !Array.isArray(manifest.entries) || !Array.isArray(manifest.runs)) {
            throw new Error('[CP-29A] Manifesto do Dia de Sorte inválido.');
        }
        manifest.history ??= [];
        if (!Array.isArray(manifest.history)) throw new Error('[CP-29A] Histórico do manifesto inválido.');
        const ids = new Set<string>();
        for (const entry of [...manifest.entries, ...manifest.history]) {
            if (!entry.artifactId || ids.has(entry.artifactId) || entry.promotionEligible !== false ||
                !/^diadesorte\|(main|month)\|/.test(entry.key) ||
                !['candidate', 'insufficient-evidence', 'insufficient-history', 'insufficient-data'].includes(entry.status)) {
                throw new Error('[CP-29A] Entrada do manifesto inválida.');
            }
            ids.add(entry.artifactId);
            if (entry.file) {
                const artifactPath = path.resolve(this.root, entry.file);
                if (!artifactPath.startsWith(this.root + path.sep) || !fs.existsSync(artifactPath) || hash(fs.readFileSync(artifactPath, 'utf8')) !== entry.sha256) {
                    throw new Error('[CP-29A] Artefato do Dia de Sorte ausente ou adulterado.');
                }
            }
        }
        return manifest as Manifest;
    }

    private normalizeLegacy(manifest: Manifest, at: string, byRunId: string): Manifest {
        const latest = new Map<string, Entry>();
        const history: SupersededEntry[] = [...(manifest.history ?? [])];
        for (const entry of manifest.entries) {
            const previous = latest.get(entry.key);
            if (previous) history.push({ ...previous, operational: false, supersededAt: at,
                supersededByRunId: byRunId, supersededReason: 'legacy-duplicate-normalization' });
            latest.set(entry.key, entry);
        }
        return { ...manifest, entries: [...latest.values()], history };
    }

    persist(report: DiaDeSorteTrainingReport, trainedAt = new Date().toISOString()) {
        if (report?.lottery !== 'diadesorte' || report.requested !== 108 || report.candidates?.length !== 108) {
            throw new Error('[CP-29A] Relatório do Dia de Sorte deve conter 108 campanhas.');
        }
        if (!Number.isFinite(Date.parse(trainedAt))) throw new Error('[CP-29A] Timestamp inválido.');
        const expected = new Set<string>();
        for (const dimension of ['main', 'month'] as const) for (const engine of GLOBAL_WEIGHT_ENGINES) for (const period of PERIOD_KEYS) {
            expected.add(`diadesorte|${dimension}|${engine}|${period}`);
        }
        const seen = new Set<string>();
        for (const candidate of report.candidates) {
            const key = `diadesorte|${candidate.dimension}|${candidate.engine}|${candidate.period}`;
            if (!expected.has(key) || seen.has(key) || !/^[a-f0-9]{64}$/i.test(candidate.evidence.datasetHash)) {
                throw new Error(`[CP-29A] Candidato inválido ou duplicado: ${key}`);
            }
            const unavailable = candidate.status === 'insufficient-history' || candidate.status === 'insufficient-data';
            if (unavailable && (Object.keys(candidate.weights).length > 0 || candidate.scoringWeights !== undefined)) {
                throw new Error(`[CP-29A] Contexto indisponível não pode persistir pesos: ${key}`);
            }
            if (!unavailable && (Object.keys(candidate.weights).length === 0 ||
                Object.values(candidate.weights).some(value => !Number.isFinite(value) || value < 0) ||
                Object.values(candidate.scoringWeights ?? {}).some(value => !Number.isFinite(value) || value < 0))) {
                throw new Error(`[CP-29A] Pesos inválidos: ${key}`);
            }
            if (!unavailable) {
                const nativeSum = Object.values(candidate.weights).reduce((sum, value) => sum + value, 0);
                if (Math.abs(nativeSum - 1) > 1e-6) throw new Error(`[CP-29A] Pesos nativos não normalizados: ${key}`);
                if (candidate.dimension === 'month' && Object.keys(candidate.weights).sort().join('|') !== ['delay', 'frequency', 'recent', 'stability', 'transition'].sort().join('|')) {
                    throw new Error(`[CP-29A] Schema de pesos do mês incompatível: ${key}`);
                }
                if (candidate.dimension === 'main') {
                    if (!candidate.scoringWeights || Object.keys(candidate.scoringWeights).length !== 12) throw new Error(`[CP-29A] Scoring numérico deve conter 12 fatores: ${key}`);
                    const scoringSum = Object.values(candidate.scoringWeights).reduce((sum, value) => sum + value, 0);
                    if (Math.abs(scoringSum - 1) > 1e-6) throw new Error(`[CP-29A] Scoring numérico não normalizado: ${key}`);
                }
            }
            seen.add(key);
        }
        if (seen.size !== 108) throw new Error('[CP-29A] Matriz do Dia de Sorte incompleta.');

        fs.mkdirSync(this.root, { recursive: true });
        const lockPath = this.manifestPath() + '.lock';
        let lockFd: number | undefined;
        try {
            lockFd = fs.openSync(lockPath, 'wx', 0o600);
            const existing = this.read();
            const fingerprint = hash(canonical(report.candidates.map(candidate => ({
                key: `diadesorte|${candidate.dimension}|${candidate.engine}|${candidate.period}`,
                status: candidate.status, datasetHash: candidate.evidence.datasetHash,
                weights: candidate.weights, scoringWeights: candidate.scoringWeights ?? null,
                evidence: candidate.evidence
            }))));
            const priorRun = existing.runs.find(run => run.fingerprint === fingerprint);
            const proposedRunId = `diadesorte-${trainedAt.replace(/\D/g, '').slice(0, 17)}-${fingerprint.slice(0, 8)}`;
            let manifest = this.normalizeLegacy(existing, trainedAt, proposedRunId);
            const alreadyCurrent = priorRun !== undefined && manifest.currentFingerprint === fingerprint && manifest.entries.length === 108;
            if (alreadyCurrent) {
                atomic(this.manifestPath(), JSON.stringify({ ...manifest, updatedAt: trainedAt }, null, 2) + '\n');
                return { runId: priorRun.runId, persisted: 0, skippedUnchanged: true, manifestPath: this.manifestPath(), publicationPerformed: false as const, activationPerformed: false as const };
            }

            const entries: Entry[] = [];
            for (const candidate of report.candidates) {
                const key = `diadesorte|${candidate.dimension}|${candidate.engine}|${candidate.period}`;
                const modelHash = hash(canonical({ key, weights: candidate.weights, scoringWeights: candidate.scoringWeights ?? null, datasetHash: candidate.evidence.datasetHash }));
                const file = path.posix.join(candidate.dimension, candidate.period, candidate.engine, `${modelHash}.${proposedRunId}.candidate.json`);
                let sha256: string | undefined;
                if (candidate.status === 'candidate') {
                    const body = JSON.stringify({ schemaVersion: '1.0.0', artifactType: 'diadesorte-training-candidate',
                        status: candidate.status, promotionEligible: false, key, candidate, modelHash }, null, 2) + '\n';
                    atomic(path.resolve(this.root, file), body, true);
                    sha256 = hash(body);
                }
                entries.push({ artifactId: `${proposedRunId}|${key}`, key, dimension: candidate.dimension,
                    engine: candidate.engine, period: candidate.period, status: candidate.status,
                    file: candidate.status === 'candidate' ? file : undefined, sha256,
                    datasetHash: candidate.evidence.datasetHash, modelHash, trainedAt, promotionEligible: false });
            }
            const archived: SupersededEntry[] = manifest.entries.map(entry => ({ ...entry, operational: false,
                supersededAt: trainedAt, supersededByRunId: proposedRunId, supersededReason: 'newer-context-state' }));
            manifest = { ...manifest, updatedAt: trainedAt, currentFingerprint: fingerprint, entries,
                history: [...(manifest.history ?? []), ...archived],
                runs: [...manifest.runs, { runId: proposedRunId, referenceDate: report.referenceDate,
                    fingerprint, candidateCount: report.completed, insufficientEvidence: report.insufficientEvidence,
                    insufficientHistory: report.insufficientHistory, insufficientData: report.insufficientData }] };
            atomic(this.manifestPath(), JSON.stringify(manifest, null, 2) + '\n');
            return { runId: proposedRunId, persisted: entries.filter(entry => entry.status === 'candidate').length,
                skippedUnchanged: false, manifestPath: this.manifestPath(), publicationPerformed: false as const, activationPerformed: false as const };
        } catch (error: any) {
            if (error?.code === 'EEXIST') throw new Error('[CP-29A] Persistência concorrente do Dia de Sorte detectada.');
            throw error;
        } finally {
            if (lockFd !== undefined) fs.closeSync(lockFd);
            try { fs.unlinkSync(lockPath); } catch { /* lock cleanup não mascara a exceção original */ }
        }
    }

    listar(): readonly Entry[] {
        const manifest = this.read();
        const latest = new Map<string, Entry>();
        for (const entry of manifest.entries) latest.set(entry.key, entry);
        return [...latest.values()].map(entry => ({ ...entry }));
    }

    listarHistorico(): readonly SupersededEntry[] {
        return [...(this.read().history ?? [])].map(entry => ({ ...entry }));
    }
}
