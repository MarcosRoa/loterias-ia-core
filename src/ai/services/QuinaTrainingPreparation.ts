/**
 * CP-20C — Preparação rastreável dos 54 contextos de treinamento da Quina.
 * Não executa treino, avaliação, promoção, publicação ou ativação de pesos.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { CsvLoader } from '../../services/CsvLoader';
import { PeriodContext } from '../../services/PeriodContext';
import { PERIOD_KEYS, PeriodKey, normalizePeriod } from '../config/periods';
import { TrainingDatasetFactory, TrainingDatasetLoader } from './TrainingDatasetFactory';
import { GLOBAL_WEIGHT_ENGINES } from './GlobalProvisionalWeightCatalog';

const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');
const canonical = (value: unknown): string => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonical(object[key])}`).join(',')}}`;
};

export interface QuinaTrainingPreparationContext {
    lottery: 'quina';
    dimension: 'main';
    engine: typeof GLOBAL_WEIGHT_ENGINES[number];
    period: PeriodKey;
    dataset: {
        fingerprint: string;
        referenceDate: string;
        startDate: string | null;
        endDate: string;
        firstDate: string | null;
        lastDate: string | null;
        minimumAvailableDate?: string | null;
        sourceDraws: number;
        selectedDraws: number;
    };
    sourceVersion: string;
    trainingConfigFingerprint: string;
    status: 'prepared' | 'insufficient-history' | 'insufficient-data';
    trainingExecuted: false;
    promotionEligible: false;
    publicationPerformed: false;
    activationPerformed: false;
}

export interface QuinaTrainingPreparationReport {
    lottery: 'quina';
    dimension: 'main';
    requested: 54;
    prepared: number;
    insufficientHistory: number;
    insufficientData: number;
    failed: 0;
    referenceDate: string;
    sourceVersion: string;
    trainingConfigFingerprint: string;
    contexts: QuinaTrainingPreparationContext[];
}

export interface QuinaTrainingPreparationOptions {
    referenceDate: Date;
    sourceVersion?: string;
    trainingConfig?: Readonly<Record<string, unknown>>;
    loader?: TrainingDatasetLoader;
}

export class QuinaTrainingPreparationService {
    static preparar(options: QuinaTrainingPreparationOptions): QuinaTrainingPreparationReport {
        if (!options || !(options.referenceDate instanceof Date) || Number.isNaN(options.referenceDate.getTime())) {
            throw new Error('[CP-20C] referenceDate inválida.');
        }
        const sourceVersion = options.sourceVersion ?? 'quina-parser-cp20a';
        if (!sourceVersion.trim()) throw new Error('[CP-20C] sourceVersion não pode ser vazia.');
        const config = options.trainingConfig ?? { protocol: 'expanding-window', version: '1' };
        const trainingConfigFingerprint = sha256(canonical(config));
        const referenceDate = PeriodContext.formatDate(options.referenceDate);
        const contexts: QuinaTrainingPreparationContext[] = [];

        // Dataset é preparado uma vez por período; cada motor recebe identidade própria,
        // mas compartilha somente o fingerprint do mesmo recorte histórico.
        for (const period of PERIOD_KEYS) {
            const dataset = TrainingDatasetFactory.criar('quina', period, options.referenceDate, options.loader ?? CsvLoader);
            if (!/^[a-f0-9]{64}$/i.test(dataset.datasetHash)) {
                throw new Error(`[CP-20C] Fingerprint inválido para Quina/${period}.`);
            }
            for (const engine of GLOBAL_WEIGHT_ENGINES) {
                contexts.push({
                    lottery: 'quina', dimension: 'main', engine, period,
                    dataset: {
                        fingerprint: dataset.datasetHash,
                        referenceDate: dataset.referenceDate,
                        startDate: dataset.startDate,
                        endDate: dataset.endDate,
                        firstDate: dataset.firstDate,
                        lastDate: dataset.lastDate,
                        minimumAvailableDate: dataset.minimumAvailableDate ?? null,
                        sourceDraws: dataset.sourceDraws,
                        selectedDraws: dataset.selectedDraws
                    },
                    sourceVersion,
                    trainingConfigFingerprint,
                    status: dataset.eligibility === 'insufficient-history' ? 'insufficient-history' : dataset.eligibility === 'insufficient-data' ? 'insufficient-data' : 'prepared',
                    trainingExecuted: false,
                    promotionEligible: false,
                    publicationPerformed: false,
                    activationPerformed: false
                });
            }
        }
        const keys = new Set(contexts.map(item => `${item.lottery}|${item.dimension}|${item.engine}|${item.period}`));
        if (contexts.length !== 54 || keys.size !== 54) throw new Error('[CP-20C] Matriz Quina incompleta ou duplicada.');
        return { lottery: 'quina', dimension: 'main', requested: 54, prepared: contexts.filter(c => c.status === 'prepared').length, insufficientHistory: contexts.filter(c => c.status === 'insufficient-history').length, insufficientData: contexts.filter(c => c.status === 'insufficient-data').length, failed: 0, referenceDate, sourceVersion, trainingConfigFingerprint, contexts };
    }
}

export interface QuinaPreparationPersistResult {
    runId: string;
    persisted: number;
    skippedUnchanged: boolean;
    manifestPath: string;
    trainingExecuted: false;
    promotionPerformed: false;
    publicationPerformed: false;
    activationPerformed: false;
}

interface Manifest {
    schemaVersion: '1.0.0';
    lottery: 'quina';
    dimension: 'main';
    updatedAt: string;
    runs: Array<{ runId: string; fingerprint: string; referenceDate: string; sourceVersion: string; trainingConfigFingerprint: string; contextCount: number; insufficientHistory?: number; insufficientData?: number }>;
    entries: Array<{ contextKey: string; artifactId: string; status?: 'prepared' | 'insufficient-history' | 'insufficient-data'; file?: string; artifactSha256?: string; datasetFingerprint: string; trainingConfigFingerprint: string; sourceVersion: string; runId: string }>;
}

function writeAtomic(file: string, content: string, immutable = false): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (immutable && fs.existsSync(file)) throw new Error(`[CP-20C] Artefato imutável já existe: ${file}`);
    const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
    let fd: number | undefined;
    try {
        fd = fs.openSync(temporary, 'wx', 0o600);
        fs.writeFileSync(fd, content, 'utf8');
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = undefined;
        fs.renameSync(temporary, file);
    } catch (error) {
        if (fd !== undefined) fs.closeSync(fd);
        try { fs.unlinkSync(temporary); } catch { /* cleanup best effort */ }
        throw error;
    }
}

export class QuinaTrainingPreparationStore {
    private readonly root: string;
    private readonly manifestPath: string;
    constructor(rootDir = path.join(process.cwd(), 'artifacts', 'training', 'quina', 'preparation')) {
        this.root = path.resolve(rootDir);
        this.manifestPath = path.join(this.root, 'manifest.json');
    }

    private read(): Manifest {
        if (!fs.existsSync(this.manifestPath)) return {
            schemaVersion: '1.0.0', lottery: 'quina', dimension: 'main',
            updatedAt: new Date(0).toISOString(), runs: [], entries: []
        };
        let manifest: any;
        try { manifest = JSON.parse(fs.readFileSync(this.manifestPath, 'utf8')); }
        catch { throw new Error('[CP-20C] Manifesto de preparação corrompido.'); }
        if (manifest?.schemaVersion !== '1.0.0' || manifest.lottery !== 'quina' || manifest.dimension !== 'main' || !Array.isArray(manifest.runs) || !Array.isArray(manifest.entries)) {
            throw new Error('[CP-20C] Manifesto de preparação inválido.');
        }
        for (const entry of manifest.entries) {
            if (entry.file) {
                const file = path.resolve(this.root, entry.file);
                if (!file.startsWith(`${this.root}${path.sep}`) || !fs.existsSync(file) || sha256(fs.readFileSync(file, 'utf8')) !== entry.artifactSha256) {
                    throw new Error(`[CP-20C] Artefato ausente, fora da raiz ou adulterado: ${entry.contextKey}`);
                }
            } else if (entry.status !== 'insufficient-history' && entry.status !== 'insufficient-data') {
                throw new Error(`[CP-20C] Contexto preparado sem artefato: ${entry.contextKey}`);
            }
        }
        return manifest as Manifest;
    }

    persist(report: QuinaTrainingPreparationReport, persistedAt = new Date().toISOString()): QuinaPreparationPersistResult {
        if (!report || report.lottery !== 'quina' || report.dimension !== 'main' || report.requested !== 54 || report.prepared + report.insufficientHistory + report.insufficientData !== 54 || report.failed !== 0 || report.contexts?.length !== 54) {
            throw new Error('[CP-20C] O relatório deve conter exatamente 54 contextos preparados.');
        }
        if (!Number.isFinite(Date.parse(persistedAt))) throw new Error('[CP-20C] persistedAt inválido.');
        const seen = new Set<string>();
        for (const context of report.contexts) {
            const key = `quina|main|${context.engine}|${normalizePeriod(context.period)}`;
            if (context.lottery !== 'quina' || context.dimension !== 'main' || !GLOBAL_WEIGHT_ENGINES.includes(context.engine) || seen.has(key) || !['prepared', 'insufficient-history', 'insufficient-data'].includes(context.status) || context.trainingExecuted !== false || context.promotionEligible !== false || context.publicationPerformed !== false || context.activationPerformed !== false || context.sourceVersion !== report.sourceVersion || context.trainingConfigFingerprint !== report.trainingConfigFingerprint || !/^[a-f0-9]{64}$/i.test(context.dataset.fingerprint) || !/^[a-f0-9]{64}$/i.test(context.trainingConfigFingerprint)) {
                throw new Error(`[CP-20C] Contexto de preparação inválido: ${key}`);
            }
            seen.add(key);
        }
        if (seen.size !== 54) throw new Error('[CP-20C] Matriz de identidades incompleta.');

        fs.mkdirSync(this.root, { recursive: true });
        const lock = `${this.manifestPath}.lock`;
        let lockFd: number | undefined;
        try {
            lockFd = fs.openSync(lock, 'wx', 0o600);
            const manifest = this.read();
            const runFingerprint = sha256(canonical(report.contexts.map(context => [context.lottery, context.dimension, context.engine, context.period, context.dataset.fingerprint, context.dataset.referenceDate, context.dataset.startDate, context.dataset.endDate, context.dataset.firstDate, context.dataset.lastDate, context.dataset.minimumAvailableDate, context.dataset.sourceDraws, context.dataset.selectedDraws, context.sourceVersion, context.trainingConfigFingerprint])));
            const prior = manifest.runs.find(run => run.fingerprint === runFingerprint);
            if (prior) return {
                runId: prior.runId, persisted: 0, skippedUnchanged: true, manifestPath: this.manifestPath,
                trainingExecuted: false, promotionPerformed: false, publicationPerformed: false, activationPerformed: false
            };
            const runId = `quina-prep-${persistedAt.replace(/\D/g, '').slice(0, 17)}-${runFingerprint.slice(0, 10)}`;
            const entries: Manifest['entries'] = [];
            for (const context of report.contexts) {
                const contextKey = `quina|main|${context.engine}|${context.period}`;
                if (context.status === 'prepared') {
                    const artifact = { schemaVersion: '1.0.0', artifactType: 'quina-training-preparation', status: 'prepared', runId, preparedAt: persistedAt, context, trainingExecuted: false, promotionEligible: false, publicationPerformed: false, activationPerformed: false };
                    const content = `${JSON.stringify(artifact, null, 2)}\n`;
                    const artifactHash = sha256(content);
                    const file = path.posix.join(context.period, context.engine, `${artifactHash}.preparation.json`);
                    writeAtomic(path.resolve(this.root, file), content, true);
                    entries.push({ contextKey, artifactId: `${runId}|${contextKey}`, status: context.status, file, artifactSha256: artifactHash, datasetFingerprint: context.dataset.fingerprint, trainingConfigFingerprint: report.trainingConfigFingerprint, sourceVersion: report.sourceVersion, runId });
                } else {
                    entries.push({ contextKey, artifactId: `${runId}|${contextKey}`, status: context.status, datasetFingerprint: context.dataset.fingerprint, trainingConfigFingerprint: report.trainingConfigFingerprint, sourceVersion: report.sourceVersion, runId });
                }
            }
            const next: Manifest = {
                schemaVersion: '1.0.0', lottery: 'quina', dimension: 'main', updatedAt: new Date().toISOString(),
                runs: [...manifest.runs, { runId, fingerprint: runFingerprint, referenceDate: report.referenceDate, sourceVersion: report.sourceVersion, trainingConfigFingerprint: report.trainingConfigFingerprint, contextCount: 54, insufficientHistory: report.insufficientHistory, insufficientData: report.insufficientData }],
                entries: [...manifest.entries, ...entries]
            };
            writeAtomic(this.manifestPath, `${JSON.stringify(next, null, 2)}\n`);
            return { runId, persisted: entries.filter(entry => Boolean(entry.file)).length, skippedUnchanged: false, manifestPath: this.manifestPath, trainingExecuted: false, promotionPerformed: false, publicationPerformed: false, activationPerformed: false };
        } catch (error: any) {
            if (error?.code === 'EEXIST') throw new Error('[CP-20C] Outra persistência de preparação está em andamento.');
            throw error;
        } finally {
            if (lockFd !== undefined) fs.closeSync(lockFd);
            try { fs.unlinkSync(lock); } catch { /* cleanup best effort */ }
        }
    }

    listar() { return this.read().entries.map(entry => ({ ...entry })); }
}
