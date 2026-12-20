// ============================================
// CAMINHO: src/ai/services/OfflineTrainingDeploymentBundleLoader.ts
// DATA: 18/11/2026
// MOTIVO: Validar bundle offline e calcular hash dos bytes exatos consumidos pelo runtime.
// RESPONSABILIDADE: Validar manifesto, artefatos, pesos, perfil OOS e seleção canônica sem fallback.
// INTEGRAÇÕES: OfflineTrainingRuntimeArtifactProvider e EngineActivationAuthorizationLedger.
// CONTRATOS: bundle e artefato precisam ser íntegros, aprovados e compatíveis com loteria/período/motor.
// DEPENDÊNCIAS FUTURAS: carregadores específicos para modalidades posicionais e engines sem adaptador.
// RESTRIÇÕES: não publica, não altera arquivos, não acessa banco/API e não executa treinamento.
// ============================================
// IMPLEMENTA:
// - Valida schema, identidade, datas e integridade SHA-256 do manifesto e de cada artefato.
// - Revalida metadados estatísticos dos pesos aprovados e o fingerprint dos pesos.
// - Revalida o perfil isotônico, métricas do holdout e vínculo com modalidade/período/motor.
// - Resolve somente chaves exatas; nunca usa fallback entre períodos, motores ou modalidades.
// - Mantém a Super Sete fora do bundle global, exigindo carregador posicional próprio.
// - Não publica, altera arquivos, acessa banco/API ou executa treinamento.
// ============================================

import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { isPeriodKey } from '../config/periods';
import { validateWeightMetadata, WeightMetadata } from './WeightMetadata';
import {
    ProbabilityCalibrationMetrics,
    ProbabilityCalibrationProfile,
    ProbabilityCalibrationProfileService
} from './ProbabilityCalibrationProfile';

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

export interface OfflineTrainingDeploymentBundleLoadInput {
    bundleFilePath: string;
    /** Chaves exatas no formato loteria|período|motor. Omitir carrega todos os artefatos. */
    requestedKeys?: readonly string[];
}

export interface OfflineTrainingDeploymentBundleLoadResult {
    bundle: OfflineTrainingDeploymentBundle;
    selectedArtifacts: OfflineTrainingDeploymentArtifact[];
    /** SHA-256 dos bytes exatos lidos e validados pelo loader (evita TOCTOU no Provider). */
    bundleFileSha256: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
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

function assertHash(value: unknown, field: string): asserts value is string {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/i.test(value)) {
        throw new Error(`[OfflineTrainingDeploymentBundleLoader] ${field} deve ser SHA-256 hexadecimal.`);
    }
}

function assertIsoTimestamp(value: unknown, field: string): asserts value is string {
    if (typeof value !== 'string' || !value.includes('T') || !Number.isFinite(Date.parse(value)) ||
        new Date(value).toISOString() !== value) {
        throw new Error(`[OfflineTrainingDeploymentBundleLoader] ${field} deve ser timestamp ISO-8601 canônico.`);
    }
}

function assertDate(value: unknown, field: string): asserts value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new Error(`[OfflineTrainingDeploymentBundleLoader] ${field} deve estar no formato YYYY-MM-DD.`);
    }
    const timestamp = Date.parse(`${value}T00:00:00.000Z`);
    if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value) {
        throw new Error(`[OfflineTrainingDeploymentBundleLoader] ${field} contém uma data inválida.`);
    }
}

function parseKey(key: unknown): { lottery: string; period: string; engine: string } {
    if (typeof key !== 'string' || !key.trim()) {
        throw new Error('[OfflineTrainingDeploymentBundleLoader] Chave do artefato ausente.');
    }
    const parts = key.split('|');
    if (parts.length !== 3 || parts.some(part => !part.trim()) || parts.some(part => part !== part.trim())) {
        throw new Error(`[OfflineTrainingDeploymentBundleLoader] Chave inválida: ${key}.`);
    }
    const [lottery, period, engine] = parts;
    if (lottery !== lottery.toLowerCase() || engine !== engine.toLowerCase() || !/^[a-z0-9+_-]+$/.test(lottery) ||
        !/^[a-z0-9_-]+$/.test(engine) || !isPeriodKey(period)) {
        throw new Error(`[OfflineTrainingDeploymentBundleLoader] Identidade inválida: ${key}.`);
    }
    // A Super Sete requer sete perfis posicionais e não pode ser carregada como perfil global.
    if (lottery.replace(/[^a-z0-9]/g, '') === 'supersete') {
        throw new Error('[OfflineTrainingDeploymentBundleLoader] Super Sete exige bundle posicional independente por coluna.');
    }
    return { lottery, period, engine };
}

function validateMetrics(metrics: unknown): asserts metrics is ProbabilityCalibrationMetrics {
    if (!isObject(metrics) || !Number.isInteger(metrics.observations) || (metrics.observations as number) < 1 ||
        !Number.isInteger(metrics.positiveEvents) || (metrics.positiveEvents as number) < 1 ||
        (metrics.positiveEvents as number) > (metrics.observations as number) ||
        ![metrics.observedRate, metrics.brierScore, metrics.logLoss, metrics.expectedCalibrationError,
            metrics.baselineBrierScore, metrics.baselineLogLoss].every(Number.isFinite) ||
        (metrics.observedRate as number) < 0 || (metrics.observedRate as number) > 1 ||
        (metrics.brierScore as number) < 0 || (metrics.brierScore as number) > 1 ||
        (metrics.logLoss as number) < 0 || (metrics.expectedCalibrationError as number) < 0 ||
        (metrics.expectedCalibrationError as number) > 1 ||
        (metrics.baselineBrierScore as number) < 0 || (metrics.baselineBrierScore as number) > 1 ||
        (metrics.baselineLogLoss as number) < 0 || !Array.isArray(metrics.reliabilityBins)) {
        throw new Error('[OfflineTrainingDeploymentBundleLoader] Métricas de calibração ausentes ou inválidas.');
    }
    if (Math.abs((metrics.observedRate as number) - (metrics.positiveEvents as number) / (metrics.observations as number)) > 1e-12) {
        throw new Error('[OfflineTrainingDeploymentBundleLoader] observedRate diverge da contagem de eventos positivos.');
    }
    let binObservations = 0;
    for (const bin of metrics.reliabilityBins) {
        if (!isObject(bin) || ![bin.lowerProbability, bin.upperProbability, bin.meanPredictedProbability, bin.observedRate]
            .every(Number.isFinite) || !Number.isInteger(bin.observations) || (bin.observations as number) < 1 ||
            (bin.lowerProbability as number) < 0 || (bin.upperProbability as number) > 1 ||
            (bin.lowerProbability as number) >= (bin.upperProbability as number) ||
            (bin.meanPredictedProbability as number) < 0 || (bin.meanPredictedProbability as number) > 1 ||
            (bin.observedRate as number) < 0 || (bin.observedRate as number) > 1) {
            throw new Error('[OfflineTrainingDeploymentBundleLoader] Reliability bin inválido.');
        }
        binObservations += bin.observations as number;
    }
    if (binObservations !== metrics.observations) {
        throw new Error('[OfflineTrainingDeploymentBundleLoader] Reliability bins não cobrem todas as observações do holdout.');
    }
    if (!((metrics.brierScore as number) < (metrics.baselineBrierScore as number)) ||
        !((metrics.logLoss as number) < (metrics.baselineLogLoss as number))) {
        throw new Error('[OfflineTrainingDeploymentBundleLoader] Holdout não supera simultaneamente Brier Score e Log Loss do baseline.');
    }
}

function validateSourceRun(value: unknown): void {
    if (!isObject(value) || typeof value.runId !== 'string' || !value.runId.trim()) {
        throw new Error('[OfflineTrainingDeploymentBundleLoader] sourceRun inválido.');
    }
    assertIsoTimestamp(value.completedAt, 'sourceRun.completedAt');
    assertDate(value.referenceDate, 'sourceRun.referenceDate');
    if (value.familyId !== null && (typeof value.familyId !== 'string' || !value.familyId.trim())) {
        throw new Error('[OfflineTrainingDeploymentBundleLoader] sourceRun.familyId inválido.');
    }
    if (value.familyHash !== null) assertHash(value.familyHash, 'sourceRun.familyHash');
}

function validateArtifact(value: unknown): asserts value is OfflineTrainingDeploymentArtifact {
    if (!isObject(value)) throw new Error('[OfflineTrainingDeploymentBundleLoader] Artefato deve ser um objeto.');
    const identity = parseKey(value.key);
    if (typeof value.modelVersion !== 'string' || !value.modelVersion.trim()) {
        throw new Error('[OfflineTrainingDeploymentBundleLoader] modelVersion ausente.');
    }
    assertHash(value.datasetHash, 'datasetHash');
    assertHash(value.weightsFingerprint, 'weightsFingerprint');
    assertHash(value.sha256, 'artifact.sha256');

    const { sha256: artifactHash, ...artifactPayload } = value;
    if (artifactHash !== sha256(artifactPayload)) {
        throw new Error(`[OfflineTrainingDeploymentBundleLoader] Hash do artefato inválido: ${String(value.key)}.`);
    }

    try {
        validateWeightMetadata(value.model);
    } catch (error) {
        throw new Error(`[OfflineTrainingDeploymentBundleLoader] Metadados do modelo rejeitados: ${error instanceof Error ? error.message : String(error)}`);
    }
    const model = value.model as WeightMetadata;
    if (model.status !== 'approved' || model.lottery !== identity.lottery || model.period !== identity.period ||
        model.engine !== identity.engine || model.modelVersion !== value.modelVersion ||
        model.sourceDatasetHash !== value.datasetHash) {
        throw new Error(`[OfflineTrainingDeploymentBundleLoader] Modelo não corresponde à identidade/versão/dataset do artefato: ${String(value.key)}.`);
    }
    if (sha256(model.weights) !== value.weightsFingerprint) {
        throw new Error(`[OfflineTrainingDeploymentBundleLoader] Fingerprint dos pesos inválido: ${String(value.key)}.`);
    }

    try {
        ProbabilityCalibrationProfileService.validarPerfil(value.calibration as ProbabilityCalibrationProfile);
    } catch (error) {
        throw new Error(`[OfflineTrainingDeploymentBundleLoader] Perfil de calibração rejeitado: ${error instanceof Error ? error.message : String(error)}`);
    }
    const profile = value.calibration as ProbabilityCalibrationProfile;
    if (profile.lottery !== identity.lottery || profile.period !== identity.period || profile.dimension !== 'global') {
        throw new Error(`[OfflineTrainingDeploymentBundleLoader] Perfil incompatível com a identidade global do artefato: ${String(value.key)}.`);
    }
    validateMetrics(value.calibrationMetrics);
}

function validateBundle(value: unknown): asserts value is OfflineTrainingDeploymentBundle {
    if (!isObject(value) || value.schemaVersion !== '1.0.0' || value.kind !== 'loterias-ia-offline-deployment-bundle' ||
        !Array.isArray(value.artifacts) || value.artifacts.length === 0) {
        throw new Error('[OfflineTrainingDeploymentBundleLoader] Bundle ausente, vazio ou com schema/kind não suportado.');
    }
    assertIsoTimestamp(value.createdAt, 'createdAt');
    validateSourceRun(value.sourceRun);
    assertHash(value.manifestSha256, 'manifestSha256');

    const seen = new Set<string>();
    for (const artifact of value.artifacts) {
        validateArtifact(artifact);
        if (seen.has(artifact.key)) {
            throw new Error(`[OfflineTrainingDeploymentBundleLoader] Artefato duplicado: ${artifact.key}.`);
        }
        seen.add(artifact.key);
    }
    const { manifestSha256, ...manifestPayload } = value;
    if (manifestSha256 !== sha256(manifestPayload)) {
        throw new Error('[OfflineTrainingDeploymentBundleLoader] Hash do manifesto inválido.');
    }
}

export class OfflineTrainingDeploymentBundleLoader {
    static carregar(input: OfflineTrainingDeploymentBundleLoadInput): OfflineTrainingDeploymentBundleLoadResult {
        if (!input || typeof input.bundleFilePath !== 'string' || !input.bundleFilePath.trim()) {
            throw new Error('[OfflineTrainingDeploymentBundleLoader] bundleFilePath é obrigatório.');
        }
        if (!fs.existsSync(input.bundleFilePath) || !fs.statSync(input.bundleFilePath).isFile()) {
            throw new Error(`[OfflineTrainingDeploymentBundleLoader] Bundle não encontrado: ${input.bundleFilePath}`);
        }
        let parsed: unknown;
        let bundleFileSha256: string;
        try {
            const rawBytes = fs.readFileSync(input.bundleFilePath);
            bundleFileSha256 = createHash('sha256').update(rawBytes).digest('hex');
            parsed = JSON.parse(rawBytes.toString('utf8'));
        } catch (error) {
            throw new Error(`[OfflineTrainingDeploymentBundleLoader] JSON do bundle inválido: ${error instanceof Error ? error.message : String(error)}`);
        }
        validateBundle(parsed);

        let selectedArtifacts = parsed.artifacts;
        if (input.requestedKeys !== undefined) {
            if (!Array.isArray(input.requestedKeys) || input.requestedKeys.length === 0) {
                throw new Error('[OfflineTrainingDeploymentBundleLoader] requestedKeys deve conter ao menos uma chave exata.');
            }
            const requested = new Set<string>();
            for (const key of input.requestedKeys) {
                parseKey(key);
                if (requested.has(key)) throw new Error(`[OfflineTrainingDeploymentBundleLoader] Chave solicitada duplicada: ${key}.`);
                requested.add(key);
            }
            const byKey = new Map(parsed.artifacts.map(artifact => [artifact.key, artifact]));
            const missing = [...requested].filter(key => !byKey.has(key));
            if (missing.length) {
                throw new Error(`[OfflineTrainingDeploymentBundleLoader] Não existe artefato para a chave exata solicitada: ${missing.join(', ')}. Sem fallback.`);
            }
            selectedArtifacts = [...requested].map(key => byKey.get(key)!);
        }
        return { bundle: parsed, selectedArtifacts: [...selectedArtifacts], bundleFileSha256 }; 
    }
}

export default OfflineTrainingDeploymentBundleLoader;
