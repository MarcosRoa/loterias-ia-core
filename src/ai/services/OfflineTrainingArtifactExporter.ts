// ============================================
// CAMINHO: src/ai/services/OfflineTrainingArtifactExporter.ts
// DATA: 18/11/2026
// MOTIVO: CP-11 revalida aprovação humana vigente antes de exportar artefatos atuais schema 2.5.0.
// RESPONSABILIDADE: Exportar bundle imutável somente com pesos publicados e calibração OOS aprovada.
// INTEGRAÇÕES: WeightRegistry, HumanPromotionAuthorizationLedger e ProbabilityCalibrationProfileService.
// CONTRATOS: Exportação atual schema 2.5.0 exige aprovação CP-11 exata e não revogada; não publica pesos.
// DEPENDÊNCIAS FUTURAS: Verificação remota/WORM e assinatura própria de promoção.
// RESTRIÇÕES: Não treina, não altera Registry, não faz deploy e não ativa engines.
// ============================================
// IMPLEMENTA:
// - Lê o relatório e o arquivo de calibração de uma execução offline concluída.
// - Exige publicação aprovada no WeightRegistry, sem fallback entre loteria/período/motor.
// - Confere versão do modelo, hash do dataset e fingerprint dos pesos.
// - Revalida o perfil isotônico e a melhora simultânea de Brier Score e Log Loss no holdout.
// - Gera bundle versionado com hash SHA-256 por artefato e hash do manifesto.
// - Grava atomicamente, recusa sobrescrita e relê o arquivo para verificar integridade.
// - Não altera o Registry, não publica pesos e não acessa banco, API ou servidor.
// ============================================

import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { WeightMetadata } from './WeightMetadata';
import { WeightRegistry } from './WeightRegistry';
import { HumanPromotionAuthorizationLedger } from './HumanPromotionAuthorizationLedger';
import {
    ProbabilityCalibrationMetrics,
    ProbabilityCalibrationProfile,
    ProbabilityCalibrationProfileService
} from './ProbabilityCalibrationProfile';

export interface OfflineTrainingArtifactExportInput {
    runReportPath: string;
    outputFilePath: string;
    weightRegistry?: WeightRegistry;
    /** CP-11 ledger obrigatório para exportar modelos atuais schema 2.5.0; revalida revogação no instante do bundle. */
    promotionAuthorizationLedger?: Pick<HumanPromotionAuthorizationLedger, 'exigirAprovacao'>;
    now?: () => Date;
}

export interface OfflineTrainingDeploymentArtifact {
    key: string;
    modelVersion: string;
    datasetHash: string;
    weightsFingerprint: string;
    model: WeightMetadata;
    calibration: ProbabilityCalibrationProfile;
    calibrationMetrics: ProbabilityCalibrationMetrics;
    sha256: string;
}

export interface OfflineTrainingDeploymentBundle {
    schemaVersion: '1.0.0';
    kind: 'loterias-ia-offline-deployment-bundle';
    createdAt: string;
    sourceRun: {
        runId: string;
        completedAt: string;
        referenceDate: string;
        familyId: string | null;
        familyHash: string | null;
    };
    artifacts: OfflineTrainingDeploymentArtifact[];
    manifestSha256: string;
}

interface CalibrationRecord {
    key: string;
    status: string;
    passedHoldoutGate: boolean;
    datasetHash: string;
    weightsFingerprint: string;
    profile?: ProbabilityCalibrationProfile;
    metrics?: ProbabilityCalibrationMetrics;
}

interface PublicationRecord {
    key: string;
    status: string;
    modelVersion?: string;
    filePath?: string;
}

interface OfflineRunReportInput {
    schemaVersion: string;
    runId: string;
    status: string;
    completedAt: string;
    referenceDate: string;
    runDirectory: string;
    familyId: string | null;
    familyHash: string | null;
    probabilityCalibrationFilePath: string | null;
    publications: PublicationRecord[];
}

interface CalibrationFileInput {
    schemaVersion: string;
    runId: string;
    profiles: CalibrationRecord[];
}

function isObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseJsonFile<T>(filePath: string, label: string): T {
    let parsed: unknown;
    try {
        parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) {
        throw new Error(`[OfflineTrainingArtifactExporter] ${label} inválido: ${error instanceof Error ? error.message : String(error)}`);
    }
    return parsed as T;
}

function canonicalize(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (isObject(value)) {
        return Object.fromEntries(Object.entries(value)
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([key, item]) => [key, canonicalize(item)]));
    }
    return value;
}

function sha256(value: unknown): string {
    return createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex');
}

function fingerprintWeights(weights: Record<string, number>): string {
    return sha256(weights);
}

function assertIsoTimestamp(value: unknown, field: string): asserts value is string {
    if (typeof value !== 'string' || !value.includes('T') || !Number.isFinite(Date.parse(value)) ||
        new Date(value).toISOString() !== value) {
        throw new Error(`[OfflineTrainingArtifactExporter] ${field} deve ser timestamp ISO-8601 canônico.`);
    }
}

function assertContainedFile(rootDirectory: string, filePath: string, label: string): string {
    const root = path.resolve(rootDirectory);
    const resolved = path.resolve(filePath);
    const relative = path.relative(root, resolved);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new Error(`[OfflineTrainingArtifactExporter] ${label} precisa estar dentro da pasta da execução offline.`);
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        throw new Error(`[OfflineTrainingArtifactExporter] ${label} não encontrado: ${resolved}`);
    }
    return resolved;
}

function validateMetrics(metrics: ProbabilityCalibrationMetrics): void {
    if (!metrics || !Number.isInteger(metrics.observations) || metrics.observations < 1 ||
        !Number.isInteger(metrics.positiveEvents) || metrics.positiveEvents < 1 ||
        metrics.positiveEvents > metrics.observations ||
        ![metrics.observedRate, metrics.brierScore, metrics.logLoss, metrics.expectedCalibrationError,
            metrics.baselineBrierScore, metrics.baselineLogLoss].every(Number.isFinite) ||
        metrics.brierScore < 0 || metrics.logLoss < 0 || metrics.expectedCalibrationError < 0 ||
        metrics.baselineBrierScore < 0 || metrics.baselineLogLoss < 0) {
        throw new Error('[OfflineTrainingArtifactExporter] Métricas de calibração ausentes ou inválidas.');
    }
    if (!(metrics.brierScore < metrics.baselineBrierScore) || !(metrics.logLoss < metrics.baselineLogLoss)) {
        throw new Error('[OfflineTrainingArtifactExporter] O holdout não comprova melhora simultânea de Brier Score e Log Loss.');
    }
}

function validateRunReport(value: unknown): OfflineRunReportInput {
    if (!isObject(value) || value.schemaVersion !== '1.0.0' || typeof value.runId !== 'string' || !value.runId.trim() ||
        !['completed', 'completed-with-errors'].includes(String(value.status)) ||
        typeof value.runDirectory !== 'string' || !value.runDirectory.trim() ||
        typeof value.referenceDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.referenceDate) ||
        !Array.isArray(value.publications)) {
        throw new Error('[OfflineTrainingArtifactExporter] Relatório da execução ausente, inválido ou não concluído.');
    }
    assertIsoTimestamp(value.completedAt, 'completedAt');
    if (value.familyId !== null && typeof value.familyId !== 'string') {
        throw new Error('[OfflineTrainingArtifactExporter] familyId inválido.');
    }
    if (value.familyHash !== null && typeof value.familyHash !== 'string') {
        throw new Error('[OfflineTrainingArtifactExporter] familyHash inválido.');
    }
    if (value.probabilityCalibrationFilePath !== null && typeof value.probabilityCalibrationFilePath !== 'string') {
        throw new Error('[OfflineTrainingArtifactExporter] probabilityCalibrationFilePath inválido.');
    }
    return value as unknown as OfflineRunReportInput;
}

function validatePublication(value: PublicationRecord): void {
    if (!value || typeof value.key !== 'string' || !value.key.trim() || value.status !== 'published' ||
        typeof value.modelVersion !== 'string' || !value.modelVersion.trim() ||
        typeof value.filePath !== 'string' || !value.filePath.trim()) {
        throw new Error('[OfflineTrainingArtifactExporter] Publicação deve estar concluída e conter versão e caminho do modelo.');
    }
}

function validateCalibrationRecord(record: CalibrationRecord): void {
    if (!record || typeof record.key !== 'string' || !record.key.trim() || record.status !== 'validated' ||
        record.passedHoldoutGate !== true || !/^[a-f0-9]{64}$/i.test(record.datasetHash) ||
        !/^[a-f0-9]{64}$/i.test(record.weightsFingerprint) || !record.profile || !record.metrics) {
        throw new Error('[OfflineTrainingArtifactExporter] Registro de calibração não está validado ou não contém vínculo íntegro.');
    }
    ProbabilityCalibrationProfileService.validarPerfil(record.profile);
    validateMetrics(record.metrics);
}

function atomicWriteExclusive(filePath: string, content: string): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    if (fs.existsSync(filePath)) {
        throw new Error(`[OfflineTrainingArtifactExporter] O arquivo de saída já existe; não será sobrescrito: ${filePath}`);
    }
    const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    let descriptor: number | undefined;
    try {
        descriptor = fs.openSync(temporaryPath, 'wx', 0o600);
        fs.writeFileSync(descriptor, content, 'utf8');
        fs.fsyncSync(descriptor);
        fs.closeSync(descriptor);
        descriptor = undefined;
        fs.renameSync(temporaryPath, filePath);
    } catch (error) {
        if (descriptor !== undefined) fs.closeSync(descriptor);
        try { fs.unlinkSync(temporaryPath); } catch { /* limpeza best effort */ }
        throw error;
    }
}

export class OfflineTrainingArtifactExporter {
    static exportar(input: OfflineTrainingArtifactExportInput): OfflineTrainingDeploymentBundle {
        if (!input || typeof input.runReportPath !== 'string' || !input.runReportPath.trim() ||
            typeof input.outputFilePath !== 'string' || !input.outputFilePath.trim()) {
            throw new Error('[OfflineTrainingArtifactExporter] runReportPath e outputFilePath são obrigatórios.');
        }
        const runReportPath = path.resolve(input.runReportPath);
        if (!fs.existsSync(runReportPath) || !fs.statSync(runReportPath).isFile()) {
            throw new Error(`[OfflineTrainingArtifactExporter] Relatório não encontrado: ${runReportPath}`);
        }
        const report = validateRunReport(parseJsonFile<unknown>(runReportPath, 'Relatório da execução'));
        assertContainedFile(report.runDirectory, runReportPath, 'run-report.json');
        if (!report.probabilityCalibrationFilePath) {
            throw new Error('[OfflineTrainingArtifactExporter] A execução não gerou arquivo de calibração probabilística.');
        }
        const calibrationPath = assertContainedFile(
            report.runDirectory,
            report.probabilityCalibrationFilePath,
            'probability-calibrations.json'
        );
        const calibrationFile = parseJsonFile<CalibrationFileInput>(calibrationPath, 'Arquivo de calibrações');
        if (!calibrationFile || calibrationFile.schemaVersion !== '1.0.0' || calibrationFile.runId !== report.runId ||
            !Array.isArray(calibrationFile.profiles)) {
            throw new Error('[OfflineTrainingArtifactExporter] O arquivo de calibrações não corresponde à execução informada.');
        }

        const registry = input.weightRegistry ?? new WeightRegistry();
        const calibrationByKey = new Map<string, CalibrationRecord>();
        for (const record of calibrationFile.profiles) {
            if (!record || typeof record.key !== 'string') {
                throw new Error('[OfflineTrainingArtifactExporter] Registro de calibração sem chave.');
            }
            if (calibrationByKey.has(record.key)) {
                throw new Error(`[OfflineTrainingArtifactExporter] Registro de calibração duplicado: ${record.key}.`);
            }
            calibrationByKey.set(record.key, record);
        }

        const publicationsByKey = new Map<string, PublicationRecord>();
        for (const publication of report.publications) {
            if (!publication || typeof publication.key !== 'string') {
                throw new Error('[OfflineTrainingArtifactExporter] Registro de publicação sem chave.');
            }
            if (publicationsByKey.has(publication.key)) {
                throw new Error(`[OfflineTrainingArtifactExporter] Publicação duplicada: ${publication.key}.`);
            }
            publicationsByKey.set(publication.key, publication);
        }

        const artifacts: OfflineTrainingDeploymentArtifact[] = [];
        for (const [key, calibration] of calibrationByKey) {
            // Perfis não aprovados ou sem modelo publicado permanecem apenas no relatório de treinamento.
            if (calibration.status !== 'validated' || calibration.passedHoldoutGate !== true) continue;
            const publication = publicationsByKey.get(key);
            if (!publication || publication.status !== 'published') continue;
            validatePublication(publication);
            validateCalibrationRecord(calibration);

            const parts = key.split('|');
            if (parts.length !== 3 || parts.some(part => !part.trim())) {
                throw new Error(`[OfflineTrainingArtifactExporter] Chave loteria/período/motor inválida: ${key}.`);
            }
            const [lottery, period, engine] = parts;
            const resolved = registry.resolve(lottery, period, engine);
            const metadata = resolved.metadata;
            if (metadata?.schemaVersion === '2.5.0') {
                if (!input.promotionAuthorizationLedger || !metadata.promotionAuthorization) {
                    throw new Error(`[OfflineTrainingArtifactExporter] Ledger CP-11 obrigatório para exportar modelo atual: ${key}.`);
                }
                input.promotionAuthorizationLedger.exigirAprovacao(metadata.promotionAuthorization);
            }
            if (!metadata || metadata.status !== 'approved' || metadata.lottery !== lottery ||
                metadata.period !== period || metadata.engine !== engine ||
                metadata.modelVersion !== publication.modelVersion ||
                metadata.sourceDatasetHash !== calibration.datasetHash) {
                throw new Error(`[OfflineTrainingArtifactExporter] Pesos aprovados não correspondem à publicação ou ao dataset: ${key}.`);
            }
            if (path.resolve(resolved.filePath) !== path.resolve(publication.filePath!)) {
                throw new Error(`[OfflineTrainingArtifactExporter] Caminho do modelo diverge do WeightRegistry: ${key}.`);
            }
            const actualWeightsFingerprint = fingerprintWeights(metadata.weights);
            if (actualWeightsFingerprint !== calibration.weightsFingerprint) {
                throw new Error(`[OfflineTrainingArtifactExporter] Fingerprint dos pesos diverge do perfil calibrado: ${key}.`);
            }
            const profile = calibration.profile!;
            if (profile.lottery !== lottery || profile.period !== period || profile.dimension !== 'global') {
                throw new Error(`[OfflineTrainingArtifactExporter] Perfil de calibração incompatível com a chave do modelo: ${key}.`);
            }

            const artifactPayload = {
                key,
                modelVersion: metadata.modelVersion,
                datasetHash: calibration.datasetHash,
                weightsFingerprint: actualWeightsFingerprint,
                model: metadata,
                calibration: profile,
                calibrationMetrics: calibration.metrics!
            };
            artifacts.push({ ...artifactPayload, sha256: sha256(artifactPayload) });
        }

        if (artifacts.length === 0) {
            throw new Error('[OfflineTrainingArtifactExporter] Nenhum par de pesos publicados e perfil OOS aprovado está disponível para exportação.');
        }

        const now = input.now ?? (() => new Date());
        const createdAt = now().toISOString();
        const manifestPayload = {
            schemaVersion: '1.0.0' as const,
            kind: 'loterias-ia-offline-deployment-bundle' as const,
            createdAt,
            sourceRun: {
                runId: report.runId,
                completedAt: report.completedAt,
                referenceDate: report.referenceDate,
                familyId: report.familyId,
                familyHash: report.familyHash
            },
            artifacts
        };
        const bundle: OfflineTrainingDeploymentBundle = {
            ...manifestPayload,
            manifestSha256: sha256(manifestPayload)
        };
        const outputFilePath = path.resolve(input.outputFilePath);
        atomicWriteExclusive(outputFilePath, `${JSON.stringify(bundle, null, 2)}\n`);

        // Releitura independente: não declarar exportação concluída sem conferir o arquivo gravado.
        const persisted = parseJsonFile<OfflineTrainingDeploymentBundle>(outputFilePath, 'Bundle exportado');
        const { manifestSha256, ...persistedPayload } = persisted;
        if (manifestSha256 !== sha256(persistedPayload)) {
            throw new Error('[OfflineTrainingArtifactExporter] Hash do manifesto diverge após a gravação.');
        }
        for (const artifact of persisted.artifacts) {
            const { sha256: artifactHash, ...artifactPayload } = artifact;
            if (artifactHash !== sha256(artifactPayload)) {
                throw new Error(`[OfflineTrainingArtifactExporter] Hash do artefato diverge após a gravação: ${artifact.key}.`);
            }
        }
        return persisted;
    }
}

export default OfflineTrainingArtifactExporter;
