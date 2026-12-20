// ============================================
// CAMINHO: src/ai/services/RailwayDeploymentReleasePublisher.ts
// DATA: 18/11/2026
// MOTIVO: Criar pacote imutável de entrega ao Railway, separado da publicação de pesos e da ativação CP-8.
// RESPONSABILIDADE: Recortar escopo exato do bundle, congelar release, vincular autorizações CP-8 assinadas e verificar integridade antes da transferência.
// INTEGRAÇÕES: OfflineTrainingDeploymentBundleLoader, EngineActivationAuthorizationLedger e DatasetFingerprint.
// CONTRATOS: Release é artefato preparado, não implantação ativa; cada chave incluída exige autorização CP-8 válida para os hashes exatos do bundle.
// DEPENDÊNCIAS FUTURAS: A transferência pela API do Railway e telemetria remota dependem de credenciais/contratos externos não fornecidos nesta fase.
// RESTRIÇÕES: Não treina, não aprova perfis, não publica pesos, não altera Registry, não ativa engines, não acessa Railway/API e não contém chaves privadas.
// ============================================

import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fingerprintDataset } from './DatasetFingerprint';
import {
    EngineActivationAuthorization,
    EngineActivationTarget
} from './EngineActivationAuthorization';
import { EngineActivationAuthorizationLedger } from './EngineActivationAuthorizationLedger';
import {
    OfflineTrainingDeploymentArtifact,
    OfflineTrainingDeploymentBundle,
    OfflineTrainingDeploymentBundleLoader
} from './OfflineTrainingDeploymentBundleLoader';

type BundleLoader = Pick<typeof OfflineTrainingDeploymentBundleLoader, 'carregar'>;
type ActivationLedger = Pick<EngineActivationAuthorizationLedger, 'exigirAutorizacao'>;

export interface RailwayReleaseArtifactRecord {
    key: string;
    modelVersion: string;
    datasetHash: string;
    weightsFingerprint: string;
    artifactSha256: string;
}

export interface RailwayDeploymentReleaseManifest {
    schemaVersion: '1.0.0';
    kind: 'loterias-ia-railway-deployment-release';
    releaseId: string;
    createdAt: string;
    bundleFileName: 'deployment-bundle.json';
    bundleSha256: string;
    bundleManifestSha256: string;
    artifacts: RailwayReleaseArtifactRecord[];
    releaseManifestSha256: string;
}

export interface RailwayReleaseAuthorizationRecord {
    key: string;
    target: EngineActivationTarget;
    authorization: EngineActivationAuthorization;
}

export interface RailwayReleaseAuthorizationDocument {
    schemaVersion: '1.0.0';
    kind: 'loterias-ia-railway-activation-authorizations';
    releaseId: string;
    releaseManifestSha256: string;
    bundleSha256: string;
    createdAt: string;
    records: RailwayReleaseAuthorizationRecord[];
    authorizationsSha256: string;
}

export interface RailwayReleasePrepareInput {
    bundleFilePath: string;
    releaseRoot: string;
    /** Chaves exatas loteria|período|motor. Omitir inclui todos os artefatos validados. */
    requestedKeys?: readonly string[];
    now?: () => Date;
}

export interface RailwayReleaseResult {
    releaseId: string;
    releaseDirectory: string;
    bundleFilePath: string;
    releaseManifestPath: string;
    bundleSha256: string;
    bundleManifestSha256: string;
    releaseManifestSha256: string;
    artifactKeys: string[];
}

export interface RailwayReleaseVerifyInput {
    releaseDirectory: string;
    activationLedger?: ActivationLedger;
    now?: () => string;
    requireActivationAuthorization?: boolean;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function canonicalize(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (isObject(value)) {
        return Object.fromEntries(Object.entries(value)
            .filter(([, item]) => item !== undefined)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, item]) => [key, canonicalize(item)]));
    }
    return value;
}

function hashObject(value: unknown): string {
    return createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex');
}

function hashBytes(value: Buffer): string {
    return createHash('sha256').update(value).digest('hex');
}

function assertTimestamp(value: unknown, field: string): asserts value is string {
    if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)) ||
        !value.includes('T') || new Date(value).toISOString() !== value) {
        throw new Error(`[RailwayDeploymentReleasePublisher] ${field} deve ser timestamp ISO-8601 canônico.`);
    }
}

function assertHash(value: unknown, field: string): asserts value is string {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) {
        throw new Error(`[RailwayDeploymentReleasePublisher] ${field} deve ser SHA-256 hexadecimal minúsculo.`);
    }
}

function assertRegularFile(filePath: string, field: string): void {
    let stat: fs.Stats;
    try { stat = fs.lstatSync(filePath); }
    catch (error) {
        throw new Error(`[RailwayDeploymentReleasePublisher] ${field} não encontrado: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new Error(`[RailwayDeploymentReleasePublisher] ${field} deve ser arquivo regular, sem link simbólico.`);
    }
}

function assertRegularDirectory(directoryPath: string, field: string): void {
    let stat: fs.Stats;
    try { stat = fs.lstatSync(directoryPath); }
    catch (error) {
        throw new Error(`[RailwayDeploymentReleasePublisher] ${field} não encontrado: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
        throw new Error(`[RailwayDeploymentReleasePublisher] ${field} deve ser diretório regular, sem link simbólico.`);
    }
}

function writeExclusiveAtomic(filePath: string, bytes: Buffer): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    if (fs.existsSync(filePath)) {
        throw new Error(`[RailwayDeploymentReleasePublisher] Arquivo imutável já existe: ${filePath}`);
    }
    const temporary = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    let descriptor: number | undefined;
    try {
        descriptor = fs.openSync(temporary, 'wx', 0o600);
        fs.writeFileSync(descriptor, bytes);
        fs.fsyncSync(descriptor);
        fs.closeSync(descriptor);
        descriptor = undefined;
        fs.linkSync(temporary, filePath);
        fs.unlinkSync(temporary);
        if (process.platform !== 'win32') {
            const directoryFd = fs.openSync(path.dirname(filePath), 'r');
            try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
        }
    } catch (error) {
        if (descriptor !== undefined) fs.closeSync(descriptor);
        try { fs.unlinkSync(temporary); } catch { /* limpeza best effort */ }
        throw error;
    }
}

function makeTarget(
    artifact: OfflineTrainingDeploymentArtifact,
    bundleSha256: string,
    manifestSha256: string
): EngineActivationTarget {
    const model = artifact.model;
    const promotionAuthorization = model.promotionAuthorization;
    if (!promotionAuthorization) {
        throw new Error(`[RailwayDeploymentReleasePublisher] Autorização de publicação CP-6 ausente: ${artifact.key}.`);
    }
    return {
        key: artifact.key,
        lottery: model.lottery,
        period: model.period,
        engine: model.engine,
        modelVersion: artifact.modelVersion,
        bundleSha256,
        manifestSha256,
        artifactSha256: artifact.sha256,
        weightsFingerprint: artifact.weightsFingerprint,
        datasetHash: artifact.datasetHash,
        publicationAuthorizationHash: fingerprintDataset(promotionAuthorization)
    };
}

function validateReleaseManifest(value: unknown): asserts value is RailwayDeploymentReleaseManifest {
    if (!isObject(value) || value.schemaVersion !== '1.0.0' ||
        value.kind !== 'loterias-ia-railway-deployment-release' ||
        value.bundleFileName !== 'deployment-bundle.json' ||
        typeof value.releaseId !== 'string' || !/^[a-f0-9]{64}$/.test(value.releaseId) ||
        !Array.isArray(value.artifacts) || value.artifacts.length === 0) {
        throw new Error('[RailwayDeploymentReleasePublisher] Manifesto de release ausente ou incompatível.');
    }
    assertTimestamp(value.createdAt, 'createdAt');
    assertHash(value.bundleSha256, 'bundleSha256');
    assertHash(value.bundleManifestSha256, 'bundleManifestSha256');
    assertHash(value.releaseManifestSha256, 'releaseManifestSha256');
    if (value.releaseId !== value.bundleSha256) {
        throw new Error('[RailwayDeploymentReleasePublisher] releaseId não corresponde ao hash do bundle.');
    }
    const { releaseManifestSha256, ...payload } = value;
    if (releaseManifestSha256 !== hashObject(payload)) {
        throw new Error('[RailwayDeploymentReleasePublisher] Hash do manifesto de release inválido.');
    }
    const seen = new Set<string>();
    for (const item of value.artifacts) {
        if (!isObject(item) || typeof item.key !== 'string' || !item.key.trim() ||
            typeof item.modelVersion !== 'string' || !item.modelVersion.trim()) {
            throw new Error('[RailwayDeploymentReleasePublisher] Registro de artefato inválido.');
        }
        assertHash(item.datasetHash, 'artifact.datasetHash');
        assertHash(item.weightsFingerprint, 'artifact.weightsFingerprint');
        assertHash(item.artifactSha256, 'artifact.artifactSha256');
        if (seen.has(item.key)) throw new Error(`[RailwayDeploymentReleasePublisher] Chave duplicada no release: ${item.key}.`);
        seen.add(item.key);
    }
}

function validateAuthorizationDocument(value: unknown): asserts value is RailwayReleaseAuthorizationDocument {
    if (!isObject(value) || value.schemaVersion !== '1.0.0' ||
        value.kind !== 'loterias-ia-railway-activation-authorizations' ||
        typeof value.releaseId !== 'string' || !Array.isArray(value.records) || value.records.length === 0) {
        throw new Error('[RailwayDeploymentReleasePublisher] Documento de autorizações ausente ou incompatível.');
    }
    assertHash(value.releaseManifestSha256, 'authorization.releaseManifestSha256');
    assertHash(value.bundleSha256, 'authorization.bundleSha256');
    assertHash(value.authorizationsSha256, 'authorization.authorizationsSha256');
    assertTimestamp(value.createdAt, 'authorization.createdAt');
    const { authorizationsSha256, ...payload } = value;
    if (authorizationsSha256 !== hashObject(payload)) {
        throw new Error('[RailwayDeploymentReleasePublisher] Hash do conjunto de autorizações inválido.');
    }
}

export class RailwayDeploymentReleasePublisher {
    constructor(
        private readonly loader: BundleLoader = OfflineTrainingDeploymentBundleLoader
    ) {}

    preparar(input: RailwayReleasePrepareInput): RailwayReleaseResult {
        if (!input || typeof input.bundleFilePath !== 'string' || !input.bundleFilePath.trim() ||
            typeof input.releaseRoot !== 'string' || !input.releaseRoot.trim()) {
            throw new Error('[RailwayDeploymentReleasePublisher] bundleFilePath e releaseRoot são obrigatórios.');
        }
        assertRegularFile(input.bundleFilePath, 'Bundle de origem');
        const loaded = this.loader.carregar({
            bundleFilePath: input.bundleFilePath,
            ...(input.requestedKeys === undefined ? {} : { requestedKeys: input.requestedKeys })
        });
        if (!loaded.selectedArtifacts.length) {
            throw new Error('[RailwayDeploymentReleasePublisher] Não há artefatos selecionados para o release.');
        }

        // Só o motor com contrato OOS/runtime atualmente integrado pode entrar no pacote Railway.
        for (const artifact of loaded.selectedArtifacts) {
            if (artifact.model.engine !== 'predictive') {
                throw new Error(`[RailwayDeploymentReleasePublisher] Engine sem contrato de runtime CP-8: ${artifact.model.engine}.`);
            }
        }

        // Releitura após o loader: evita copiar bytes diferentes dos que foram validados.
        const sourceBytes = fs.readFileSync(input.bundleFilePath);
        if (hashBytes(sourceBytes) !== loaded.bundleFileSha256) {
            throw new Error('[RailwayDeploymentReleasePublisher] Bundle de origem mudou após a validação (TOCTOU).');
        }

        const selectedBundle: OfflineTrainingDeploymentBundle = {
            ...loaded.bundle,
            artifacts: [...loaded.selectedArtifacts]
        };
        const { manifestSha256: _oldManifestHash, ...selectedPayload } = selectedBundle;
        selectedBundle.manifestSha256 = hashObject(selectedPayload);
        const bundleBytes = Buffer.from(`${JSON.stringify(selectedBundle, null, 2)}\n`, 'utf8');
        const bundleSha256 = hashBytes(bundleBytes);
        const releaseId = bundleSha256;
        const now = input.now ?? (() => new Date());
        const createdAt = now().toISOString();
        assertTimestamp(createdAt, 'now');

        const artifacts: RailwayReleaseArtifactRecord[] = selectedBundle.artifacts.map(artifact => ({
            key: artifact.key,
            modelVersion: artifact.modelVersion,
            datasetHash: artifact.datasetHash,
            weightsFingerprint: artifact.weightsFingerprint,
            artifactSha256: artifact.sha256
        }));
        const releasePayload = {
            schemaVersion: '1.0.0' as const,
            kind: 'loterias-ia-railway-deployment-release' as const,
            releaseId,
            createdAt,
            bundleFileName: 'deployment-bundle.json' as const,
            bundleSha256,
            bundleManifestSha256: selectedBundle.manifestSha256,
            artifacts
        };
        const manifest: RailwayDeploymentReleaseManifest = {
            ...releasePayload,
            releaseManifestSha256: hashObject(releasePayload)
        };

        const releaseRoot = path.resolve(input.releaseRoot);
        const releaseDirectory = path.join(releaseRoot, 'releases', releaseId);
        fs.mkdirSync(path.dirname(releaseDirectory), { recursive: true });
        assertRegularDirectory(releaseRoot, 'Raiz de releases');
        assertRegularDirectory(path.dirname(releaseDirectory), 'Diretório de releases');
        const lockPath = path.join(releaseRoot, '.railway-release.lock');
        fs.mkdirSync(releaseRoot, { recursive: true });
        let lockFd: number | undefined;
        let ownsLock = false;
        let createdReleaseDirectory = false;
        try {
            lockFd = fs.openSync(lockPath, 'wx', 0o600);
            ownsLock = true;
            fs.writeFileSync(lockFd, JSON.stringify({ pid: process.pid, createdAt }));
            fs.fsyncSync(lockFd);
            if (fs.existsSync(releaseDirectory)) {
                throw new Error('[RailwayDeploymentReleasePublisher] Release já existe; não será sobrescrito.');
            }
            fs.mkdirSync(releaseDirectory, { recursive: false });
            createdReleaseDirectory = true;
            writeExclusiveAtomic(path.join(releaseDirectory, 'deployment-bundle.json'), bundleBytes);
            writeExclusiveAtomic(
                path.join(releaseDirectory, 'release-manifest.json'),
                Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
            );
        } catch (error) {
            if (createdReleaseDirectory) {
                try { fs.rmSync(releaseDirectory, { recursive: true, force: true }); } catch { /* release parcial removido best effort */ }
            }
            throw new Error(`[RailwayDeploymentReleasePublisher] Não foi possível preparar release imutável: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            if (lockFd !== undefined) fs.closeSync(lockFd);
            if (ownsLock) {
                try { fs.unlinkSync(lockPath); } catch { /* lock residual permanece como falha operacional */ }
            }
        }

        return {
            releaseId,
            releaseDirectory,
            bundleFilePath: path.join(releaseDirectory, 'deployment-bundle.json'),
            releaseManifestPath: path.join(releaseDirectory, 'release-manifest.json'),
            bundleSha256,
            bundleManifestSha256: manifest.bundleManifestSha256,
            releaseManifestSha256: manifest.releaseManifestSha256,
            artifactKeys: artifacts.map(item => item.key)
        };
    }

    autorizarTransferencia(input: {
        releaseDirectory: string;
        activationLedger: ActivationLedger;
        now?: () => string;
    }): RailwayReleaseAuthorizationDocument {
        if (!input?.activationLedger) {
            throw new Error('[RailwayDeploymentReleasePublisher] Ledger CP-8 é obrigatório para autorizar a transferência.');
        }
        const verified = this.verificar({
            releaseDirectory: input.releaseDirectory,
            requireActivationAuthorization: false
        });
        const now = input.now ?? (() => new Date().toISOString());
        const bundlePath = path.join(verified.releaseDirectory, 'deployment-bundle.json');
        const loaded = this.loader.carregar({ bundleFilePath: bundlePath });
        const records: RailwayReleaseAuthorizationRecord[] = loaded.selectedArtifacts.map(artifact => {
            const target = makeTarget(artifact, verified.bundleSha256, verified.bundleManifestSha256);
            const authorization = input.activationLedger.exigirAutorizacao(target, now());
            return { key: artifact.key, target, authorization };
        });
        const payload = {
            schemaVersion: '1.0.0' as const,
            kind: 'loterias-ia-railway-activation-authorizations' as const,
            releaseId: verified.releaseId,
            releaseManifestSha256: verified.releaseManifestSha256,
            bundleSha256: verified.bundleSha256,
            createdAt: now(),
            records
        };
        const document: RailwayReleaseAuthorizationDocument = {
            ...payload,
            authorizationsSha256: hashObject(payload)
        };
        assertTimestamp(document.createdAt, 'authorization.createdAt');
        const filePath = path.join(verified.releaseDirectory, 'activation-authorizations.json');
        writeExclusiveAtomic(filePath, Buffer.from(`${JSON.stringify(document, null, 2)}\n`, 'utf8'));
        return document;
    }

    verificar(input: RailwayReleaseVerifyInput): RailwayReleaseResult {
        if (!input || typeof input.releaseDirectory !== 'string' || !input.releaseDirectory.trim()) {
            throw new Error('[RailwayDeploymentReleasePublisher] releaseDirectory é obrigatório.');
        }
        const releaseDirectory = path.resolve(input.releaseDirectory);
        assertRegularDirectory(releaseDirectory, 'Diretório do release');
        const manifestPath = path.join(releaseDirectory, 'release-manifest.json');
        const bundlePath = path.join(releaseDirectory, 'deployment-bundle.json');
        assertRegularFile(manifestPath, 'Manifesto do release');
        assertRegularFile(bundlePath, 'Bundle do release');
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as unknown;
        validateReleaseManifest(manifest);
        const bundleBytes = fs.readFileSync(bundlePath);
        const bundleSha256 = hashBytes(bundleBytes);
        if (bundleSha256 !== manifest.bundleSha256 || bundleSha256 !== manifest.releaseId) {
            throw new Error('[RailwayDeploymentReleasePublisher] Hash do bundle não corresponde ao release imutável.');
        }
        const loaded = this.loader.carregar({ bundleFilePath: bundlePath });
        if (loaded.bundle.manifestSha256 !== manifest.bundleManifestSha256 ||
            loaded.selectedArtifacts.length !== manifest.artifacts.length) {
            throw new Error('[RailwayDeploymentReleasePublisher] Conteúdo do bundle diverge do manifesto do release.');
        }
        const expected = new Map(manifest.artifacts.map(item => [item.key, item]));
        for (const artifact of loaded.selectedArtifacts) {
            const record = expected.get(artifact.key);
            if (!record || record.modelVersion !== artifact.modelVersion ||
                record.datasetHash !== artifact.datasetHash ||
                record.weightsFingerprint !== artifact.weightsFingerprint ||
                record.artifactSha256 !== artifact.sha256) {
                throw new Error(`[RailwayDeploymentReleasePublisher] Artefato diverge do manifesto: ${artifact.key}.`);
            }
        }

        const result: RailwayReleaseResult = {
            releaseId: manifest.releaseId,
            releaseDirectory,
            bundleFilePath: bundlePath,
            releaseManifestPath: manifestPath,
            bundleSha256,
            bundleManifestSha256: manifest.bundleManifestSha256,
            releaseManifestSha256: manifest.releaseManifestSha256,
            artifactKeys: manifest.artifacts.map(item => item.key)
        };
        const requireAuthorization = input.requireActivationAuthorization !== false;
        const authorizationPath = path.join(releaseDirectory, 'activation-authorizations.json');
        if (!fs.existsSync(authorizationPath)) {
            if (requireAuthorization) {
                throw new Error('[RailwayDeploymentReleasePublisher] Release ainda não possui autorizações CP-8 para todas as chaves; transferência bloqueada.');
            }
            return result;
        }
        assertRegularFile(authorizationPath, 'Documento de autorizações');
        const authorizationDocument = JSON.parse(fs.readFileSync(authorizationPath, 'utf8')) as unknown;
        validateAuthorizationDocument(authorizationDocument);
        if (authorizationDocument.releaseId !== manifest.releaseId ||
            authorizationDocument.releaseManifestSha256 !== manifest.releaseManifestSha256 ||
            authorizationDocument.bundleSha256 !== manifest.bundleSha256 ||
            authorizationDocument.records.length !== loaded.selectedArtifacts.length) {
            throw new Error('[RailwayDeploymentReleasePublisher] Autorizações não correspondem ao release completo.');
        }
        if (requireAuthorization && !input.activationLedger) {
            throw new Error('[RailwayDeploymentReleasePublisher] Ledger CP-8 é obrigatório para revalidar autorizações antes da transferência.');
        }
        if (input.activationLedger) {
            const now = input.now ?? (() => new Date().toISOString());
            const byKey = new Map(authorizationDocument.records.map(record => [record.key, record]));
            for (const artifact of loaded.selectedArtifacts) {
                const record = byKey.get(artifact.key);
                if (!record) throw new Error(`[RailwayDeploymentReleasePublisher] Autorização ausente: ${artifact.key}.`);
                const expectedTarget = makeTarget(artifact, bundleSha256, manifest.bundleManifestSha256);
                if (hashObject(record.target) !== hashObject(expectedTarget)) {
                    throw new Error(`[RailwayDeploymentReleasePublisher] Target de autorização adulterado: ${artifact.key}.`);
                }
                const current = input.activationLedger.exigirAutorizacao(expectedTarget, now());
                if (current.authorizationHash !== record.authorization.authorizationHash ||
                    current.authorizationId !== record.authorization.authorizationId) {
                    throw new Error(`[RailwayDeploymentReleasePublisher] Ledger CP-8 não confirma a autorização exportada: ${artifact.key}.`);
                }
            }
        }
        return result;
    }

    listarReleases(releaseRoot: string): RailwayReleaseResult[] {
        if (typeof releaseRoot !== 'string' || !releaseRoot.trim()) {
            throw new Error('[RailwayDeploymentReleasePublisher] releaseRoot é obrigatório.');
        }
        const absoluteRoot = path.resolve(releaseRoot);
        if (!fs.existsSync(absoluteRoot)) return [];
        assertRegularDirectory(absoluteRoot, 'Raiz de releases');
        const directory = path.join(absoluteRoot, 'releases');
        if (!fs.existsSync(directory)) return [];
        assertRegularDirectory(directory, 'Diretório de releases');
        const entries = fs.readdirSync(directory, { withFileTypes: true })
            .filter(entry => entry.isDirectory())
            .map(entry => path.join(directory, entry.name))
            .sort();
        return entries.map(releaseDirectory => this.verificar({
            releaseDirectory,
            requireActivationAuthorization: false
        }));
    }
}

export default RailwayDeploymentReleasePublisher;
