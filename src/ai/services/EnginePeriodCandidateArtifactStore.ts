// ============================================
// CP-19C / CP-20F — Persistência independente de candidatos por contexto de treinamento.
// Serviço compartilhado: deriva a modalidade de cada resultado e não cria registry, motor ou pipeline por modalidade.
// ============================================
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fingerprintDataset } from './DatasetFingerprint';
import { TrainingPipelineReport } from './TrainingPipeline';

export interface EnginePeriodCandidateContext { lottery: string; dimension: string; engine: string; period: string; }
export interface EnginePeriodCandidateMetadata {
    runId: string; referenceDate: string; algorithmFingerprint: string;
    configurationFingerprint: string; profileFingerprint: string;
}
export interface EnginePeriodCandidateState {
    schemaVersion: '1.0.0'; context: EnginePeriodCandidateContext; contextKey: string;
    version: number; status: 'candidate' | 'rejected' | 'failed' | 'empty';
    candidateFingerprint: string | null; datasetFingerprint: string | null;
    algorithmFingerprint: string | null; configurationFingerprint: string | null;
    profileFingerprint: string | null; candidateArtifactPath: string | null;
    lastRunId: string; lastAttemptAt: string; lastError: string | null;
}
export interface EnginePeriodCandidatePersistInput {
    context: EnginePeriodCandidateContext; metadata: EnginePeriodCandidateMetadata;
    datasetFingerprint: string; candidateWeights?: unknown; candidateEvidence?: unknown;
    status: 'candidate' | 'rejected' | 'failed' | 'empty'; error?: string; attemptedAt: string;
}
export interface EnginePeriodCandidatePersistResult {
    contextKey: string; status: 'created' | 'updated' | 'unchanged' | 'failed-recorded' | 'empty-recorded';
    version: number; candidateFingerprint: string | null; statePath: string;
}
const HASH = /^[a-f0-9]{64}$/i;
function sha(value: unknown): string { return fingerprintDataset(value); }
function canonicalContext(context: EnginePeriodCandidateContext): EnginePeriodCandidateContext {
    const normalized = {
        lottery: String(context?.lottery ?? '').trim().toLowerCase(),
        dimension: String(context?.dimension ?? '').trim().toLowerCase(),
        engine: String(context?.engine ?? '').trim().toLowerCase(),
        period: String(context?.period ?? '').trim().toLowerCase()
    };
    if (Object.values(normalized).some(value => !value)) throw new Error('[CP-19C] Contexto exige lottery, dimension, engine e period.');
    return normalized;
}
function contextKey(context: EnginePeriodCandidateContext): string { return [context.lottery, context.dimension, context.engine, context.period].join('|'); }
function atomicWrite(filePath: string, value: unknown): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const temp = `${filePath}.${process.pid}.${createHash('sha1').update(`${Date.now()}-${Math.random()}`).digest('hex')}.tmp`;
    let fd: number | undefined;
    try {
        fd = fs.openSync(temp, 'wx', 0o600); fs.writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
        fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined; fs.renameSync(temp, filePath);
    } catch (error) {
        if (fd !== undefined) fs.closeSync(fd); try { fs.unlinkSync(temp); } catch { /* limpeza best effort */ } throw error;
    }
}
export class EnginePeriodCandidateArtifactStore {
    private readonly root: string;
    constructor(rootDirectory = path.join(process.cwd(), 'artifacts', 'candidate-artifacts')) { this.root = path.resolve(rootDirectory); }
    private paths(context: EnginePeriodCandidateContext) {
        const digest = sha(contextKey(context)); const directory = path.join(this.root, 'contexts', digest);
        return { directory, state: path.join(directory, 'state.json'), versions: path.join(directory, 'versions'), attempts: path.join(directory, 'attempts.ndjson') };
    }
    private validate(input: EnginePeriodCandidatePersistInput): void {
        if (!input.metadata?.runId?.trim()) throw new Error('[CP-19C] runId é obrigatório.');
        if (!input.metadata.referenceDate || Number.isNaN(Date.parse(input.metadata.referenceDate))) throw new Error('[CP-19C] referenceDate inválida.');
        for (const [field, value] of Object.entries({ algorithmFingerprint: input.metadata.algorithmFingerprint, configurationFingerprint: input.metadata.configurationFingerprint, profileFingerprint: input.metadata.profileFingerprint, datasetFingerprint: input.datasetFingerprint })) {
            if (typeof value !== 'string' || !HASH.test(value)) throw new Error(`[CP-19C] ${field} deve ser SHA-256 hexadecimal.`);
        }
        if (!input.attemptedAt || Number.isNaN(Date.parse(input.attemptedAt))) throw new Error('[CP-19C] attemptedAt inválido.');
        if ((input.status === 'candidate' || input.status === 'rejected') && input.candidateWeights === undefined) throw new Error('[CP-19C] Candidato concluído/rejeitado exige candidateWeights.');
        if (input.status === 'failed' && !input.error?.trim()) throw new Error('[CP-19C] Falha deve preservar a mensagem de erro.');
    }
    persist(input: EnginePeriodCandidatePersistInput): EnginePeriodCandidatePersistResult {
        const context = canonicalContext(input.context); const normalized = { ...input, context }; this.validate(normalized);
        const key = contextKey(context); const paths = this.paths(context); fs.mkdirSync(paths.directory, { recursive: true });
        const lockPath = path.join(paths.directory, '.lock'); let lock: number | undefined;
        try { lock = fs.openSync(lockPath, 'wx', 0o600); } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`[CP-19C] Persistência concorrente detectada para ${key}.`); throw error;
        }
        try {
            const previous = fs.existsSync(paths.state) ? JSON.parse(fs.readFileSync(paths.state, 'utf8')) as EnginePeriodCandidateState : null;
            if (previous && previous.contextKey !== key) throw new Error(`[CP-19C] Colisão de identidade no estado persistido: ${key}.`);
            const hasCandidate = input.status === 'candidate' || input.status === 'rejected';
            const candidateFingerprint = hasCandidate ? sha({ weights: input.candidateWeights, evidence: input.candidateEvidence ?? null }) : null;
            const same = !!previous && hasCandidate && previous.candidateFingerprint === candidateFingerprint &&
                previous.datasetFingerprint === input.datasetFingerprint && previous.algorithmFingerprint === input.metadata.algorithmFingerprint &&
                previous.configurationFingerprint === input.metadata.configurationFingerprint && previous.profileFingerprint === input.metadata.profileFingerprint;
            const currentVersion = previous?.version ?? 0; let version = currentVersion;
            let candidateArtifactPath = previous?.candidateArtifactPath ?? null;
            let resultStatus: EnginePeriodCandidatePersistResult['status'];
            if (same) resultStatus = 'unchanged';
            else if (hasCandidate) {
                version = currentVersion + 1; const fileName = `v${String(version).padStart(6, '0')}.json`;
                const artifactPath = path.join(paths.versions, fileName);
                if (fs.existsSync(artifactPath)) throw new Error(`[CP-19C] Artefato imutável já existe: ${artifactPath}.`);
                atomicWrite(artifactPath, { schemaVersion: '1.0.0', context, contextKey: key, version, createdAt: input.attemptedAt,
                    runId: input.metadata.runId, referenceDate: input.metadata.referenceDate, datasetFingerprint: input.datasetFingerprint,
                    algorithmFingerprint: input.metadata.algorithmFingerprint, configurationFingerprint: input.metadata.configurationFingerprint,
                    profileFingerprint: input.metadata.profileFingerprint, candidateFingerprint, status: input.status, weights: input.candidateWeights, evidence: input.candidateEvidence ?? null });
                candidateArtifactPath = path.relative(this.root, artifactPath).split(path.sep).join('/'); resultStatus = previous ? 'updated' : 'created';
            } else resultStatus = input.status === 'failed' ? 'failed-recorded' : 'empty-recorded';
            const state: EnginePeriodCandidateState = { schemaVersion: '1.0.0', context, contextKey: key, version, status: input.status,
                candidateFingerprint: hasCandidate ? candidateFingerprint : previous?.candidateFingerprint ?? null,
                datasetFingerprint: input.datasetFingerprint, algorithmFingerprint: input.metadata.algorithmFingerprint,
                configurationFingerprint: input.metadata.configurationFingerprint, profileFingerprint: input.metadata.profileFingerprint,
                candidateArtifactPath, lastRunId: input.metadata.runId, lastAttemptAt: input.attemptedAt,
                lastError: input.status === 'failed' ? input.error!.trim() : null };
            atomicWrite(paths.state, state);
            const lines = fs.existsSync(paths.attempts) ? fs.readFileSync(paths.attempts, 'utf8').split(/\r?\n/).filter(Boolean) : [];
            const previousHash = lines.length ? (JSON.parse(lines[lines.length - 1]) as { eventHash: string }).eventHash : null;
            const unsigned = { sequence: lines.length + 1, previousEventHash: previousHash, recordedAt: input.attemptedAt, contextKey: key,
                runId: input.metadata.runId, status: input.status, version, candidateFingerprint: hasCandidate ? candidateFingerprint : null,
                datasetFingerprint: input.datasetFingerprint, error: input.status === 'failed' ? input.error!.trim() : null };
            fs.appendFileSync(paths.attempts, `${JSON.stringify({ ...unsigned, eventHash: sha(unsigned) })}\n`, { encoding: 'utf8', mode: 0o600 });
            return { contextKey: key, status: resultStatus, version, candidateFingerprint: hasCandidate ? candidateFingerprint : previous?.candidateFingerprint ?? null, statePath: paths.state };
        } finally { if (lock !== undefined) fs.closeSync(lock); try { fs.unlinkSync(lockPath); } catch { /* limpeza best effort */ } }
    }
    persistPipeline<TWeights>(pipeline: TrainingPipelineReport<TWeights>, options: {
        /** Opcional para compatibilidade; quando informado, todos os resultados devem pertencer à modalidade exata. */
        lottery?: string; dimension: string; runId: string; referenceDate: string; algorithmFingerprint: string;
        configurationFingerprint: string; profileFingerprintByKey: Readonly<Record<string, string>>; attemptedAt?: string;
    }): EnginePeriodCandidatePersistResult[] {
        if (!options.dimension?.trim()) throw new Error('[CP-19C] dimension é obrigatória para persistPipeline.');
        const attemptedAt = options.attemptedAt ?? new Date().toISOString(); const results: EnginePeriodCandidatePersistResult[] = [];
        for (const result of pipeline.results) {
            const lottery = String(result.context.lottery ?? '').trim().toLowerCase();
            if (!lottery) throw new Error('[CP-19C] Resultado do pipeline sem modalidade; persistência interrompida.');
            if (options.lottery && String(options.lottery).trim().toLowerCase() !== lottery) {
                throw new Error(`[CP-19C] Resultado ${lottery} diverge da modalidade explicitamente informada ${options.lottery}.`);
            }
            const context = { lottery, dimension: options.dimension, engine: result.context.engine, period: result.context.period };
            const key = `${lottery}|${result.context.period}|${result.context.engine}`; const datasetFingerprint = result.context.dataset?.datasetHash;
            if (!datasetFingerprint || !HASH.test(datasetFingerprint)) throw new Error(`[CP-19C] Dataset fingerprint ausente/inválido para ${key}; estado não será inventado.`);
            const profileFingerprint = options.profileFingerprintByKey[key]; if (!profileFingerprint) throw new Error(`[CP-19C] Profile fingerprint ausente para ${key}.`);
            const completed = result.status === 'completed' && !!result.report;
            results.push(this.persist({ context, metadata: { runId: options.runId, referenceDate: options.referenceDate,
                algorithmFingerprint: options.algorithmFingerprint, configurationFingerprint: options.configurationFingerprint, profileFingerprint },
                datasetFingerprint, status: completed ? (result.report!.passed ? 'candidate' : 'rejected') : 'failed',
                ...(completed ? { candidateWeights: result.report!.candidateWeights, candidateEvidence: {
                    evaluationProtocol: result.report!.evaluationProtocol, trainingDraws: result.report!.trainingDraws, validationDraws: result.report!.validationDraws,
                    candidate: result.report!.candidate, baseline: result.report!.baseline, chanceBaseline: result.report!.chanceBaseline,
                    trainingWindow: result.report!.trainingWindow, validationWindow: result.report!.validationWindow, absoluteGain: result.report!.absoluteGain,
                    relativeGainPercent: result.report!.relativeGainPercent, passed: result.report!.passed, reasons: result.report!.reasons,
                    stabilityWindows: result.report!.stabilityWindows, confirmatoryOosEvidence: result.report!.confirmatoryOosEvidence,
                    confirmatoryOosEvidenceStatus: result.report!.confirmatoryOosEvidenceStatus, promotionAssessment: result.promotionAssessment ?? null
                } } : { error: result.error ?? 'Job sem relatório de candidato após execução.' }), attemptedAt }));
        }
        return results;
    }
    readState(contextInput: EnginePeriodCandidateContext): EnginePeriodCandidateState | null {
        const context = canonicalContext(contextInput); const file = this.paths(context).state; if (!fs.existsSync(file)) return null;
        const state = JSON.parse(fs.readFileSync(file, 'utf8')) as EnginePeriodCandidateState;
        if (state.contextKey !== contextKey(context) || sha(state.context) !== sha(context)) throw new Error('[CP-19C] Estado persistido não corresponde à identidade solicitada.');
        return state;
    }
    listStates(): EnginePeriodCandidateState[] {
        const root = path.join(this.root, 'contexts'); if (!fs.existsSync(root)) return []; const states: EnginePeriodCandidateState[] = [];
        for (const entry of fs.readdirSync(root, { withFileTypes: true })) { if (!entry.isDirectory()) continue;
            const file = path.join(root, entry.name, 'state.json'); if (fs.existsSync(file)) states.push(JSON.parse(fs.readFileSync(file, 'utf8')) as EnginePeriodCandidateState); }
        return states.sort((a, b) => a.contextKey.localeCompare(b.contextKey));
    }
}
