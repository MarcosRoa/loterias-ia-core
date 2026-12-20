/**
 * CP-15D — persistência imutável dos candidatos de treinamento da Lotomania.
 *
 * Esta store NÃO publica pesos no WeightRegistry, NÃO aprova candidatos e NÃO
 * ativa motores. A publicação oficial continua exclusivamente em WeightPublisher
 * + WeightRegistry + HumanPromotionAuthorizationLedger.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { normalizePeriod, PeriodKey } from '../config/periods';
import { TrainingPipelineReport, TrainingJobResult } from './TrainingPipeline';
import { LOTOMANIA_TRAINING_ENGINE_IDS } from './LotomaniaTrainingCampaignService';

export type LotomaniaCandidateStatus = 'candidate' | 'failed';

export interface LotomaniaCandidateManifestEntry {
    artifactId: string;
    key: string;
    lottery: 'lotomania';
    period: PeriodKey;
    engine: string;
    status: LotomaniaCandidateStatus;
    artifactFile?: string;
    artifactSha256?: string;
    datasetHash?: string;
    modelHash?: string;
    trainedAt: string;
    promotionEligible: false;
    failureReason?: string;
}

export interface LotomaniaCandidateManifest {
    schemaVersion: '1.0.0';
    lottery: 'lotomania';
    updatedAt: string;
    entries: LotomaniaCandidateManifestEntry[];
}

export interface LotomaniaCandidateArtifact<TWeights = Record<string, number>> {
    schemaVersion: '1.0.0';
    artifactType: 'lotomania-training-candidate';
    status: 'candidate';
    promotionEligible: false;
    key: string;
    lottery: 'lotomania';
    period: PeriodKey;
    engine: string;
    trainedAt: string;
    dataset: {
        hash: string;
        referenceDate: string;
        period: PeriodKey;
        selectedDraws: number;
    };
    training: {
        passed: boolean;
        trainingDraws: number;
        validationDraws: number;
        trainingWindow: { startDate: string; endDate: string };
        validationWindow: { startDate: string; endDate: string };
        meanHits: number;
        baselineMeanHits: number;
        liftPercent: number;
        pValue: number | null;
        pValueAdjusted: number | null;
        stabilityReasons: string[];
    };
    weights: TWeights;
    hashes: {
        datasetSha256: string;
        weightsSha256: string;
        modelSha256: string;
    };
}

export interface LotomaniaCandidatePersistenceReport {
    lottery: 'lotomania';
    totalJobs: number;
    persistedCandidates: number;
    failedJobs: number;
    manifestPath: string;
    entries: LotomaniaCandidateManifestEntry[];
    publicationPerformed: false;
    activationPerformed: false;
}

function sha256(value: string): string {
    return createHash('sha256').update(value).digest('hex');
}

function canonical(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
}

function atomicWrite(filePath: string, content: string, refuseExisting = false): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    if (refuseExisting && fs.existsSync(filePath)) {
        throw new Error(`[LotomaniaCandidateArtifactStore] Artefato imutável já existe: ${filePath}`);
    }
    const temporary = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomUUID()}.tmp`);
    let fd: number | undefined;
    try {
        fd = fs.openSync(temporary, 'wx', 0o600);
        fs.writeFileSync(fd, content, 'utf8');
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = undefined;
        fs.renameSync(temporary, filePath);
    } catch (error) {
        if (fd !== undefined) fs.closeSync(fd);
        try { fs.unlinkSync(temporary); } catch { /* cleanup best effort */ }
        throw error;
    }
}

function numericWeights(value: unknown): value is Record<string, number> {
    return !!value && typeof value === 'object' && !Array.isArray(value) &&
        Object.entries(value as Record<string, unknown>).length > 0 &&
        Object.entries(value as Record<string, unknown>).every(([key, weight]) =>
            key.trim().length > 0 && typeof weight === 'number' && Number.isFinite(weight) && weight >= 0
        );
}

function validateReport<TWeights>(
    report: TrainingPipelineReport<TWeights>
): void {
    if (!report || !Array.isArray(report.results) || report.totalJobs !== report.results.length) {
        throw new Error('[LotomaniaCandidateArtifactStore] Relatório de treinamento inválido.');
    }
    const expected = new Set(
        LOTOMANIA_TRAINING_ENGINE_IDS.flatMap(engine =>
            (['1y', '3y', '5y', '7y', '9y', 'all'] as const).map(period => `lotomania|${period}|${engine}`)
        )
    );
    const seen = new Set<string>();
    for (const result of report.results) {
        const lottery = result.context?.lottery;
        if (lottery !== 'lotomania') {
            throw new Error('[LotomaniaCandidateArtifactStore] O relatório contém job de outra loteria.');
        }
        const period = normalizePeriod(result.context.period);
        const engine = String(result.context.engine).trim().toLowerCase();
        const key = `${lottery}|${period}|${engine}`;
        if (!expected.has(key) || seen.has(key)) {
            throw new Error(`[LotomaniaCandidateArtifactStore] Identidade de job inesperada ou duplicada: ${key}.`);
        }
        if (result.context.drawNumber !== undefined) {
            throw new Error('[LotomaniaCandidateArtifactStore] Lotomania não aceita drawNumber.');
        }
        seen.add(key);
    }
    if (seen.size !== 54) {
        throw new Error(`[LotomaniaCandidateArtifactStore] Cobertura incompleta: ${seen.size}/54 jobs.`);
    }
}

function toArtifact<TWeights>(
    result: TrainingJobResult<TWeights>,
    trainedAt: string
): LotomaniaCandidateArtifact<Record<string, number>> {
    if (result.status !== 'completed' || !result.report) {
        throw new Error('[LotomaniaCandidateArtifactStore] Job não concluído não pode gerar candidato.');
    }
    const report = result.report;
    const context = result.context;
    const dataset = context.dataset;
    if (!dataset?.datasetHash || !/^[a-f0-9]{64}$/i.test(dataset.datasetHash)) {
        throw new Error(`[LotomaniaCandidateArtifactStore] Dataset sem SHA-256 válido: ${result.key}.`);
    }
    if (!dataset.referenceDate || !Number.isInteger(dataset.selectedDraws) || dataset.selectedDraws < 2) {
        throw new Error(`[LotomaniaCandidateArtifactStore] Metadados do dataset incompletos: ${result.key}.`);
    }
    if (!numericWeights(report.candidateWeights)) {
        throw new Error(`[LotomaniaCandidateArtifactStore] Pesos candidatos não são um mapa numérico plano: ${result.key}.`);
    }
    if (!report.chanceBaseline) {
        throw new Error(`[LotomaniaCandidateArtifactStore] Baseline hipergeométrico ausente: ${result.key}.`);
    }
    const trainingStart = report.trainingWindow.startDate;
    const trainingEnd = report.trainingWindow.endDate;
    const validationStart = report.validationWindow.startDate;
    const validationEnd = report.validationWindow.endDate;
    if (!trainingStart || !trainingEnd || !validationStart || !validationEnd) {
        throw new Error(`[LotomaniaCandidateArtifactStore] Janelas cronológicas incompletas: ${result.key}.`);
    }
    const weights = { ...report.candidateWeights };
    const weightsSha256 = sha256(canonical(weights));
    const modelSha256 = sha256(canonical({
        lottery: 'lotomania',
        period: context.period,
        engine: context.engine,
        datasetHash: dataset.datasetHash,
        weights
    }));
    return {
        schemaVersion: '1.0.0',
        artifactType: 'lotomania-training-candidate',
        status: 'candidate',
        promotionEligible: false,
        key: result.key,
        lottery: 'lotomania',
        period: normalizePeriod(context.period),
        engine: context.engine,
        trainedAt,
        dataset: {
            hash: dataset.datasetHash,
            referenceDate: dataset.referenceDate,
            period: normalizePeriod(context.period),
            selectedDraws: dataset.selectedDraws
        },
        training: {
            passed: report.passed,
            trainingDraws: report.trainingDraws,
            validationDraws: report.validationDraws,
            trainingWindow: { startDate: trainingStart, endDate: trainingEnd },
            validationWindow: { startDate: validationStart, endDate: validationEnd },
            meanHits: report.candidate.meanHits,
            baselineMeanHits: report.chanceBaseline.expectedMeanHits,
            liftPercent: report.chanceBaseline.liftPercent,
            pValue: report.chanceBaseline.pValue,
            pValueAdjusted: result.promotionAssessment?.pValueAdjusted ?? null,
            stabilityReasons: [...report.stabilityReasons]
        },
        weights,
        hashes: {
            datasetSha256: dataset.datasetHash,
            weightsSha256,
            modelSha256
        }
    };
}

export class LotomaniaCandidateArtifactStore {
    private readonly root: string;
    private readonly manifestPath: string;

    constructor(options: { rootDir?: string } = {}) {
        this.root = path.resolve(options.rootDir ??
            path.join(process.cwd(), 'artifacts', 'training', 'lotomania', 'candidates'));
        this.manifestPath = path.join(this.root, 'manifest.json');
    }

    private readManifest(): LotomaniaCandidateManifest {
        if (!fs.existsSync(this.manifestPath)) {
            return {
                schemaVersion: '1.0.0',
                lottery: 'lotomania',
                updatedAt: new Date(0).toISOString(),
                entries: []
            };
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(fs.readFileSync(this.manifestPath, 'utf8'));
        } catch (error) {
            throw new Error(`[LotomaniaCandidateArtifactStore] Manifesto inválido: ${error instanceof Error ? error.message : String(error)}`);
        }
        const manifest = parsed as LotomaniaCandidateManifest;
        if (!manifest || manifest.schemaVersion !== '1.0.0' || manifest.lottery !== 'lotomania' ||
            !Array.isArray(manifest.entries) || !Number.isFinite(Date.parse(manifest.updatedAt))) {
            throw new Error('[LotomaniaCandidateArtifactStore] Estrutura do manifesto inválida.');
        }
        const ids = new Set<string>();
        for (const entry of manifest.entries) {
            if (!entry || typeof entry.artifactId !== 'string' || !entry.artifactId ||
                typeof entry.key !== 'string' || !entry.key.startsWith('lotomania|') ||
                entry.lottery !== 'lotomania' || !['candidate', 'failed'].includes(entry.status) ||
                entry.promotionEligible !== false || !Number.isFinite(Date.parse(entry.trainedAt))) {
                throw new Error('[LotomaniaCandidateArtifactStore] Entrada inválida no manifesto de candidatos.');
            }
            if (ids.has(entry.artifactId)) {
                throw new Error(`[LotomaniaCandidateArtifactStore] artifactId duplicado: ${entry.artifactId}.`);
            }
            ids.add(entry.artifactId);
            if (entry.status === 'candidate') {
                if (!entry.artifactFile || !/^[a-f0-9]{64}$/i.test(entry.artifactSha256 ?? '') ||
                    !/^[a-f0-9]{64}$/i.test(entry.datasetHash ?? '') ||
                    !/^[a-f0-9]{64}$/i.test(entry.modelHash ?? '')) {
                    throw new Error('[LotomaniaCandidateArtifactStore] Integridade de candidato incompleta no manifesto.');
                }
                const resolved = path.resolve(this.root, entry.artifactFile);
                if (!resolved.startsWith(`${this.root}${path.sep}`)) {
                    throw new Error('[LotomaniaCandidateArtifactStore] Manifesto contém caminho fora da raiz de candidatos.');
                }
            }
        }
        return manifest;
    }

    persistir<TWeights>(
        report: TrainingPipelineReport<TWeights>,
        trainedAt: string
    ): LotomaniaCandidatePersistenceReport {
        if (!trainedAt || !Number.isFinite(Date.parse(trainedAt)) || !trainedAt.includes('T')) {
            throw new Error('[LotomaniaCandidateArtifactStore] trainedAt deve ser timestamp ISO válido.');
        }
        validateReport(report);
        const lockPath = `${this.manifestPath}.lock`;
        fs.mkdirSync(this.root, { recursive: true });
        let lockFd: number | undefined;
        try {
            lockFd = fs.openSync(lockPath, 'wx', 0o600);
            fs.writeFileSync(lockFd, JSON.stringify({ createdAt: new Date().toISOString() }));
            fs.fsyncSync(lockFd);
            const manifest = this.readManifest();
            const nextEntries: LotomaniaCandidateManifestEntry[] = [];
            let persistedCandidates = 0;
            let failedJobs = 0;

            for (const result of report.results) {
                const period = normalizePeriod(result.context.period);
                const engine = String(result.context.engine).trim().toLowerCase();
                if (result.status === 'failed') {
                    failedJobs += 1;
                    nextEntries.push({
                        artifactId: `${result.key}|failed|${trainedAt.replace(/[^0-9]/g, '').slice(0, 14)}`,
                        key: result.key,
                        lottery: 'lotomania',
                        period,
                        engine,
                        status: 'failed',
                        trainedAt,
                        promotionEligible: false,
                        failureReason: result.error ?? 'Falha sem detalhe informado.'
                    });
                    continue;
                }

                const artifact = toArtifact(result, trainedAt);
                const artifactContent = JSON.stringify(artifact, null, 2) + '\n';
                const artifactSha256 = sha256(artifactContent);
                const versionStamp = trainedAt.replace(/[^0-9]/g, '').slice(0, 14);
                const artifactId = `${result.key}|${artifact.hashes.modelSha256}|${versionStamp}`;
                const relativeFile = path.posix.join(period, engine, `${artifact.hashes.modelSha256}-${versionStamp}.candidate.json`);
                const absoluteFile = path.resolve(this.root, relativeFile);
                if (!absoluteFile.startsWith(`${this.root}${path.sep}`)) {
                    throw new Error('[LotomaniaCandidateArtifactStore] Caminho de artefato fora da raiz permitida.');
                }
                atomicWrite(absoluteFile, artifactContent, true);
                nextEntries.push({
                    artifactId,
                    key: result.key,
                    lottery: 'lotomania',
                    period,
                    engine,
                    status: 'candidate',
                    artifactFile: relativeFile,
                    artifactSha256,
                    datasetHash: artifact.dataset.hash,
                    modelHash: artifact.hashes.modelSha256,
                    trainedAt,
                    promotionEligible: false
                });
                persistedCandidates += 1;
            }

            const byArtifact = new Map(manifest.entries.map(entry => [entry.artifactId, entry]));
            for (const entry of nextEntries) {
                const existing = byArtifact.get(entry.artifactId);
                if (existing && JSON.stringify(existing) !== JSON.stringify(entry)) {
                    throw new Error(`[LotomaniaCandidateArtifactStore] Colisão de versão imutável: ${entry.artifactId}.`);
                }
                byArtifact.set(entry.artifactId, entry);
            }
            const nextManifest: LotomaniaCandidateManifest = {
                schemaVersion: '1.0.0',
                lottery: 'lotomania',
                updatedAt: new Date().toISOString(),
                entries: [...byArtifact.values()].sort((a, b) =>
                    a.key.localeCompare(b.key) || a.trainedAt.localeCompare(b.trainedAt)
                )
            };
            atomicWrite(this.manifestPath, JSON.stringify(nextManifest, null, 2) + '\n');
            return {
                lottery: 'lotomania',
                totalJobs: report.totalJobs,
                persistedCandidates,
                failedJobs,
                manifestPath: this.manifestPath,
                entries: nextEntries,
                publicationPerformed: false,
                activationPerformed: false
            };
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
                throw new Error('[LotomaniaCandidateArtifactStore] Outra persistência está em andamento (lock existente).');
            }
            throw error;
        } finally {
            if (lockFd !== undefined) fs.closeSync(lockFd);
            try { fs.unlinkSync(lockPath); } catch { /* lock cleanup */ }
        }
    }
}
