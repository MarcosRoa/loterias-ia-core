/** CP-29A: estado atual por contexto; versões substituídas permanecem somente no histórico. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { MilionariaTrainingReport, MilionariaTrainingDimension } from './MilionariaIndependentTraining';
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

export interface MilionariaCandidateEntry {
    artifactId: string;
    key: string;
    dimension: MilionariaTrainingDimension;
    engine: string;
    period: string;
    status: 'candidate' | 'insufficient-evidence' | 'insufficient-history' | 'insufficient-data';
    file?: string;
    artifactSha256?: string;
    datasetHash: string;
    modelHash: string;
    trainedAt: string;
    promotionEligible: false;
}

export interface MilionariaSupersededEntry extends MilionariaCandidateEntry {
    operational: false;
    supersededAt: string;
    supersededByRunId: string;
    supersededReason: 'newer-context-state' | 'legacy-duplicate-normalization';
}

interface Manifest {
    schemaVersion: '1.0.0';
    lottery: 'milionaria';
    updatedAt: string;
    /** Uma única entrada operacional por chave loteria|dimensão|motor|período. */
    entries: MilionariaCandidateEntry[];
    /** Artefatos anteriores preservados para auditoria, nunca resolvidos operacionalmente. */
    history?: MilionariaSupersededEntry[];
    currentFingerprint?: string;
    runs: {
        runId: string; trainedAt: string; referenceDate: string; datasetFingerprint: string;
        candidateCount: number; insufficientEvidence: number; insufficientHistory?: number; insufficientData?: number;
    }[];
}

export interface PersistResult {
    runId: string; persisted: number; insufficientEvidence: number; insufficientHistory: number;
    insufficientData: number; skippedUnchanged: boolean; manifestPath: string;
    publicationPerformed: false; activationPerformed: false;
}

export class MilionariaCandidateArtifactStore {
    private readonly root: string;
    private readonly manifestPath: string;

    constructor(rootDir = path.join(process.cwd(), 'artifacts', 'training', 'milionaria', 'candidates')) {
        this.root = path.resolve(rootDir);
        this.manifestPath = path.join(this.root, 'manifest.json');
    }

    private read(): Manifest {
        if (!fs.existsSync(this.manifestPath)) {
            return { schemaVersion: '1.0.0', lottery: 'milionaria', updatedAt: new Date(0).toISOString(), entries: [], history: [], runs: [] };
        }
        let manifest: any;
        try { manifest = JSON.parse(fs.readFileSync(this.manifestPath, 'utf8')); }
        catch { throw new Error('[CP-29A] Manifesto da +Milionária corrompido.'); }
        if (manifest?.schemaVersion !== '1.0.0' || manifest.lottery !== 'milionaria' || !Array.isArray(manifest.entries) || !Array.isArray(manifest.runs)) {
            throw new Error('[CP-29A] Manifesto da +Milionária inválido.');
        }
        manifest.history ??= [];
        if (!Array.isArray(manifest.history)) throw new Error('[CP-29A] Histórico do manifesto inválido.');
        const ids = new Set<string>();
        for (const entry of [...manifest.entries, ...manifest.history]) {
            if (!entry.artifactId || ids.has(entry.artifactId) || entry.promotionEligible !== false ||
                !['candidate', 'insufficient-evidence', 'insufficient-history', 'insufficient-data'].includes(entry.status) ||
                !/^milionaria\|/.test(entry.key)) throw new Error('[CP-29A] Entrada do manifesto inválida.');
            ids.add(entry.artifactId);
            if (entry.file) {
                const file = path.resolve(this.root, entry.file);
                if (!file.startsWith(this.root + path.sep) || !fs.existsSync(file) || hash(fs.readFileSync(file, 'utf8')) !== entry.artifactSha256) {
                    throw new Error('[CP-29A] Artefato da +Milionária ausente ou adulterado.');
                }
            }
        }
        return manifest as Manifest;
    }

    private normalizeLegacy(manifest: Manifest, at: string, byRunId: string): Manifest {
        const latest = new Map<string, MilionariaCandidateEntry>();
        const archived: MilionariaSupersededEntry[] = [...(manifest.history ?? [])];
        for (const entry of manifest.entries) {
            const previous = latest.get(entry.key);
            if (previous) archived.push({ ...previous, operational: false, supersededAt: at, supersededByRunId: byRunId, supersededReason: 'legacy-duplicate-normalization' });
            latest.set(entry.key, entry);
        }
        return { ...manifest, entries: [...latest.values()], history: archived };
    }

    persist(report: MilionariaTrainingReport, trainedAt = new Date().toISOString()): PersistResult {
        if (!report || report.lottery !== 'milionaria' || report.requested !== 162 || report.candidates?.length !== 162) {
            throw new Error('[CP-29A] Relatório da +Milionária deve conter exatamente 162 contextos.');
        }
        if (!Number.isFinite(Date.parse(trainedAt))) throw new Error('[CP-29A] Timestamp de treinamento inválido.');
        const expected = new Set<string>();
        for (const dimension of ['numbers', 'trevo-1', 'trevo-2'] as const) for (const engine of GLOBAL_WEIGHT_ENGINES) for (const period of PERIOD_KEYS) {
            expected.add(`milionaria|${dimension}|${engine}|${period}`);
        }
        const seen = new Set<string>();
        for (const candidate of report.candidates) {
            const key = `milionaria|${candidate.dimension}|${candidate.engine}|${candidate.period}`;
            if (!expected.has(key) || seen.has(key)) throw new Error(`[CP-29A] Contexto inválido ou duplicado: ${key}`);
            seen.add(key);
            if (!/^[a-f0-9]{64}$/i.test(candidate.evidence.datasetHash) || !candidate.weights ||
                Object.values(candidate.weights).some(value => !Number.isFinite(value) || value < 0) ||
                (!['insufficient-history', 'insufficient-data'].includes(candidate.status) && Object.keys(candidate.weights).length === 0)) {
                throw new Error(`[CP-29A] Candidato inválido: ${key}`);
            }
            if (['insufficient-history', 'insufficient-data'].includes(candidate.status) && Object.keys(candidate.weights).length !== 0) {
                throw new Error(`[CP-29A] Contexto indisponível não pode persistir pesos: ${key}`);
            }
        }
        if (seen.size !== 162) throw new Error('[CP-29A] Matriz da +Milionária incompleta.');

        fs.mkdirSync(this.root, { recursive: true });
        const lockPath = this.manifestPath + '.lock';
        let lockFd: number | undefined;
        try {
            lockFd = fs.openSync(lockPath, 'wx', 0o600);
            const existing = this.read();
            const fingerprint = hash(canonical(report.candidates.map(candidate => ({
                key: `milionaria|${candidate.dimension}|${candidate.engine}|${candidate.period}`,
                status: candidate.status,
                datasetHash: candidate.evidence.datasetHash,
                weights: candidate.weights,
                evidence: candidate.evidence
            }))));
            const priorRun = existing.runs.find(run => run.datasetFingerprint === fingerprint);
            const proposedRunId = `milionaria-${trainedAt.replace(/[^0-9]/g, '').slice(0, 17)}-${fingerprint.slice(0, 8)}`;
            let manifest = this.normalizeLegacy(existing, trainedAt, proposedRunId);
            const alreadyCurrent = priorRun !== undefined && manifest.currentFingerprint === fingerprint && manifest.entries.length === 162;

            if (alreadyCurrent) {
                manifest = { ...manifest, updatedAt: trainedAt };
                atomic(this.manifestPath, JSON.stringify(manifest, null, 2) + '\n');
                return {
                    runId: priorRun.runId, persisted: 0, insufficientEvidence: report.insufficientEvidence,
                    insufficientHistory: report.insufficientHistory, insufficientData: report.insufficientData,
                    skippedUnchanged: true, manifestPath: this.manifestPath, publicationPerformed: false, activationPerformed: false
                };
            }

            const runId = proposedRunId;
            const artifactTrainedAt = trainedAt;
            const nextEntries: MilionariaCandidateEntry[] = [];
            for (const candidate of report.candidates) {
                const key = `milionaria|${candidate.dimension}|${candidate.engine}|${candidate.period}`;
                const weightsHash = hash(canonical(candidate.weights));
                const modelHash = hash(canonical({ key, datasetHash: candidate.evidence.datasetHash, weights: candidate.weights }));
                const artifact = {
                    schemaVersion: '1.0.0', artifactType: 'milionaria-training-candidate', status: candidate.status,
                    promotionEligible: false, runId, key, lottery: 'milionaria', dimension: candidate.dimension,
                    engine: candidate.engine, period: candidate.period, trainedAt: artifactTrainedAt,
                    dataset: { hash: candidate.evidence.datasetHash, referenceDate: candidate.evidence.referenceDate,
                        contests: candidate.evidence.contests, trainingSamples: candidate.evidence.trainingSamples,
                        holdoutSamples: candidate.evidence.holdoutSamples },
                    evidence: candidate.evidence, weights: candidate.weights,
                    hashes: { datasetSha256: candidate.evidence.datasetHash, weightsSha256: weightsHash, modelSha256: modelHash }
                };
                const content = JSON.stringify(artifact, null, 2) + '\n';
                const file = path.posix.join(candidate.dimension, candidate.period, candidate.engine, `${modelHash}.${runId}.candidate.json`);
                let artifactSha256: string | undefined;
                if (candidate.status === 'candidate') {
                    atomic(path.resolve(this.root, file), content, true);
                    artifactSha256 = hash(content);
                }
                nextEntries.push({ artifactId: `${runId}|${key}`, key, dimension: candidate.dimension, engine: candidate.engine,
                    period: candidate.period, status: candidate.status, file: candidate.status === 'candidate' ? file : undefined,
                    artifactSha256, datasetHash: candidate.evidence.datasetHash, modelHash, trainedAt: artifactTrainedAt, promotionEligible: false });
            }

            const archived = (manifest.entries ?? []).map(entry => ({
                ...entry, operational: false as const, supersededAt: trainedAt, supersededByRunId: runId,
                supersededReason: 'newer-context-state' as const
            }));
            manifest = {
                ...manifest, updatedAt: trainedAt, currentFingerprint: fingerprint, entries: nextEntries,
                history: [...(manifest.history ?? []), ...archived],
                runs: [...manifest.runs, { runId, trainedAt, referenceDate: report.referenceDate,
                    datasetFingerprint: fingerprint, candidateCount: report.completed,
                    insufficientEvidence: report.insufficientEvidence, insufficientHistory: report.insufficientHistory,
                    insufficientData: report.insufficientData }]
            };
            atomic(this.manifestPath, JSON.stringify(manifest, null, 2) + '\n');
            return { runId, persisted: nextEntries.filter(entry => entry.status === 'candidate').length,
                insufficientEvidence: report.insufficientEvidence, insufficientHistory: report.insufficientHistory,
                insufficientData: report.insufficientData, skippedUnchanged: false, manifestPath: this.manifestPath,
                publicationPerformed: false, activationPerformed: false };
        } catch (error: any) {
            if (error?.code === 'EEXIST') throw new Error('[CP-29A] Outra persistência da +Milionária está em andamento.');
            throw error;
        } finally {
            if (lockFd !== undefined) fs.closeSync(lockFd);
            try { fs.unlinkSync(lockPath); } catch { /* lock cleanup não mascara o resultado principal */ }
        }
    }

    listar(): readonly MilionariaCandidateEntry[] {
        const manifest = this.read();
        const latest = new Map<string, MilionariaCandidateEntry>();
        for (const entry of manifest.entries) latest.set(entry.key, entry);
        return [...latest.values()].map(entry => ({ ...entry }));
    }

    listarHistorico(): readonly MilionariaSupersededEntry[] {
        const manifest = this.read();
        return [...(manifest.history ?? [])].map(entry => ({ ...entry }));
    }
}
