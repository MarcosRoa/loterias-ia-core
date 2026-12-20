// ============================================
// CAMINHO: src/ai/services/WeightRegistry.ts
// DATA: 18/11/2026
// MOTIVO: CP-11 exige aprovação humana individual registrada e vigente antes de qualquer nova publicação de pesos.
// RESPONSABILIDADE: Resolver pesos por chave exata e publicar versões imutáveis após validar metadados e decisão humana.
// INTEGRAÇÕES: WeightMetadata, HumanPromotionAuthorizationLedger e OfflineTrainingArtifactExporter.
// CONTRATOS: publishApproved exige ledger CP-11; schemas históricos permanecem somente leitura.
// DEPENDÊNCIAS FUTURAS: Assinatura própria CP-6, WORM e checkpoint anti-rollback.
// RESTRIÇÕES: Não cria aprovações, não treina, não publica bundles e não ativa engines.
// ============================================
// IMPLEMENTA:
// - Resolução exata sem fallback entre períodos ou motores.
// - Publicação somente de metadados aprovados pelo gate estatístico.
// - Arquivos versionados e imutáveis por modelo.
// - Atualização atômica do manifesto após gravação do modelo.
// - Proteção contra caminhos fora da pasta de pesos e escritores simultâneos.
// ============================================

import fs from 'node:fs';
import path from 'node:path';
import { resolveProjectPath } from './ProjectPaths';
import { randomUUID, createHash } from 'node:crypto';
import { normalizePeriod, PeriodKey } from '../config/periods';
import { validateWeightMetadata, WeightMetadata } from './WeightMetadata';
import { HumanPromotionAuthorizationLedger } from './HumanPromotionAuthorizationLedger';

export interface WeightRegistryEntry {
    lottery: string;
    period: PeriodKey;
    engine: string;
    /** Dimensão independente; ausente em manifestos antigos equivale a main (ou draw-N na Dupla Sena). */
    dimension?: string;
    /** Obrigatório para entradas Dupla Sena; ausente nas demais modalidades. */
    drawNumber?: 1 | 2;
    file: string;
    modelVersion?: string;
    datasetHash?: string;
    /** SHA-256 dos bytes exatos do arquivo de metadados publicado (obrigatório para schema 2.5.0). */
    fileSha256?: string;
}

export interface WeightRegistryManifest {
    schemaVersion: string;
    updatedAt: string;
    entries: WeightRegistryEntry[];
}

export interface ResolvedWeightConfiguration {
    metadata: WeightMetadata;
    weights: Record<string, number>;
    filePath: string;
}

export interface WeightPublicationResult {
    entry: WeightRegistryEntry;
    filePath: string;
    manifestPath: string;
    replacedVersion: string | null;
    fileSha256: string;
}

const LOTTERY_ID_PATTERN = /^[a-z0-9+_-]+$/i;
const ENGINE_ID_PATTERN = /^[a-z0-9_-]+$/i;
const VERSION_PATTERN = /^[A-Za-z0-9._-]+$/;

function atomicWrite(filePath: string, content: string, refuseExisting = false): void {
    const directory = path.dirname(filePath);
    fs.mkdirSync(directory, { recursive: true });
    if (refuseExisting && fs.existsSync(filePath)) {
        throw new Error(`[WeightRegistry] Versão imutável já existe: ${filePath}`);
    }
    const temporaryPath = path.join(directory, `.${path.basename(filePath)}.${randomUUID()}.tmp`);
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

export class WeightRegistry {
    private readonly manifestPath: string;
    private readonly weightsRoot: string;

    constructor(options: { manifestPath?: string; weightsRoot?: string } = {}) {
        this.manifestPath = options.manifestPath ??
            resolveProjectPath('src', 'ai', 'config', 'weight-registry.json');
        this.weightsRoot = options.weightsRoot ??
            resolveProjectPath('src', 'ai', 'config', 'weights');
    }

    readManifest(): WeightRegistryManifest {
        if (!fs.existsSync(this.manifestPath)) {
            throw new Error(`[WeightRegistry] Manifesto não encontrado: ${this.manifestPath}`);
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(fs.readFileSync(this.manifestPath, 'utf8'));
        } catch (error) {
            throw new Error(`[WeightRegistry] JSON do manifesto inválido: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('[WeightRegistry] O manifesto deve ser um objeto.');
        }
        const manifest = parsed as Partial<WeightRegistryManifest>;
        if (manifest.schemaVersion !== '2.1.0') {
            throw new Error('[WeightRegistry] schemaVersion deve ser 2.1.0; migre o manifesto antes de carregar pesos.');
        }
        if (typeof manifest.updatedAt !== 'string' || Number.isNaN(Date.parse(manifest.updatedAt)) ||
            !manifest.updatedAt.includes('T') || new Date(manifest.updatedAt).toISOString() !== manifest.updatedAt) {
            throw new Error('[WeightRegistry] updatedAt deve ser timestamp ISO-8601 válido.');
        }
        if (!Array.isArray(manifest.entries)) throw new Error('[WeightRegistry] entries deve ser uma lista.');

        const seen = new Set<string>();
        for (const entry of manifest.entries) {
            this.validateEntry(entry);
            const dimension = entry.dimension ?? (entry.lottery === 'duplasena' ? `draw-${entry.drawNumber}` : 'main');
            const key = `${entry.lottery}|${dimension}|${entry.period}|${entry.engine}`;
            if (seen.has(key)) throw new Error(`[WeightRegistry] Entrada duplicada: ${key}.`);
            seen.add(key);
        }
        return manifest as WeightRegistryManifest;
    }

    resolve(lotteryValue: string, periodValue: unknown, engineValue: string, drawNumber?: 1 | 2, dimensionValue = 'main'): ResolvedWeightConfiguration {
        const lottery = this.normalizeLottery(lotteryValue);
        const period = normalizePeriod(periodValue);
        const engine = this.normalizeEngine(engineValue);
        const rawDimension = dimensionValue.trim();
        const dimension = lottery === 'supersete' ? rawDimension : rawDimension.toLowerCase();
        if (lottery === 'supersete' ? !/^C[1-7]$/.test(dimension) : !/^[a-z0-9-]+$/.test(dimension)) {
            throw new Error('[WeightRegistry] dimension inválida para a modalidade.');
        }
        if (lottery === 'duplasena' && drawNumber !== 1 && drawNumber !== 2) throw new Error('[WeightRegistry] Dupla Sena exige drawNumber 1 ou 2 na consulta.');
        if (lottery !== 'duplasena' && drawNumber !== undefined) throw new Error('[WeightRegistry] drawNumber só pode ser usado na Dupla Sena.');
        const manifest = this.readManifest();
        const expectedDimension = lottery === 'duplasena' && dimension === 'main' && drawNumber ? `draw-${drawNumber}` : dimension;
        const entry = manifest.entries.find(item =>
            item.lottery === lottery && item.period === period && item.engine === engine && item.drawNumber === drawNumber &&
            (item.dimension ?? (lottery === 'duplasena' ? `draw-${item.drawNumber}` : 'main')) === expectedDimension
        );
        if (!entry) {
            throw new Error(
                `[WeightRegistry] Nenhum peso registrado para loteria="${lottery}", dimensão="${expectedDimension}", período="${period}", motor="${engine}". Não será usado fallback para outra configuração.`
            );
        }

        const filePath = this.resolveContainedPath(entry.file);
        if (!fs.existsSync(filePath)) throw new Error(`[WeightRegistry] Arquivo de pesos não encontrado: ${filePath}`);
        const fileBytes = fs.readFileSync(filePath);
        let parsed: unknown;
        try {
            parsed = JSON.parse(fileBytes.toString('utf8'));
        } catch (error) {
            throw new Error(`[WeightRegistry] Arquivo de pesos inválido: ${error instanceof Error ? error.message : String(error)}`);
        }
        validateWeightMetadata(parsed);
        const metadata = parsed as WeightMetadata;
        if (entry.fileSha256 !== undefined) {
            if (!/^[a-f0-9]{64}$/i.test(entry.fileSha256)) {
                throw new Error('[WeightRegistry] fileSha256 inválido no manifesto.');
            }
            const actualFileHash = createHash('sha256').update(fileBytes).digest('hex');
            if (actualFileHash !== entry.fileSha256.toLowerCase()) {
                throw new Error('[WeightRegistry] SHA-256 do arquivo de pesos diverge do manifesto.');
            }
        } else if (metadata.schemaVersion === '2.5.0') {
            throw new Error('[WeightRegistry] Modelo aprovado schema 2.5.0 sem SHA-256 integral do arquivo no manifesto.');
        }
        if (metadata.status !== 'approved') {
            throw new Error(`[WeightRegistry] Os pesos encontrados estão com estado "${metadata.status}", não "approved".`);
        }
        const metadataDimension = metadata.dimension ?? (lottery === 'duplasena' ? `draw-${metadata.drawNumber}` : 'main');
        if (metadata.lottery !== lottery || metadata.period !== period || metadata.engine !== engine || metadata.drawNumber !== drawNumber || metadataDimension !== expectedDimension) {
            throw new Error('[WeightRegistry] Os metadados do arquivo não correspondem à chave solicitada.');
        }
        if (entry.modelVersion && entry.modelVersion !== metadata.modelVersion) {
            throw new Error('[WeightRegistry] A versão do manifesto diverge do arquivo de pesos.');
        }
        if (entry.datasetHash && entry.datasetHash !== metadata.sourceDatasetHash) {
            throw new Error('[WeightRegistry] O hash do manifesto diverge do arquivo de pesos.');
        }
        return { metadata, weights: { ...metadata.weights }, filePath };
    }

    /** Publica de forma imutável e só troca o ponteiro do manifesto após o arquivo estar íntegro. */
    publishApproved(metadata: WeightMetadata, promotionLedger?: Pick<HumanPromotionAuthorizationLedger, 'exigirAprovacao'>): WeightPublicationResult {
        if (metadata?.schemaVersion !== '2.5.0') {
            throw new Error('[WeightRegistry] Publicação direta exige metadados v2.5.0 com autorização humana CP-6R.2; registros v2.3.0/v2.4.0 são somente históricos.');
        }
        validateWeightMetadata(metadata);
        if (metadata.status !== 'approved') {
            throw new Error('[WeightRegistry] Somente metadados com status approved podem ser publicados.');
        }
        if (!promotionLedger || !metadata.promotionAuthorization) {
            throw new Error('[WeightRegistry] Ledger CP-11 de decisões humanas é obrigatório para publicar pesos.');
        }
        promotionLedger.exigirAprovacao(metadata.promotionAuthorization);

        const lottery = this.normalizeLottery(metadata.lottery);
        const period = normalizePeriod(metadata.period);
        const engine = this.normalizeEngine(metadata.engine);
        const drawNumber = metadata.drawNumber;
        const dimension = metadata.dimension ?? (lottery === 'duplasena' ? `draw-${drawNumber}` : 'main');
        if (!/^[a-z0-9-]+$/i.test(dimension)) throw new Error('[WeightRegistry] dimension inválida.');
        if (lottery === 'duplasena' && drawNumber !== 1 && drawNumber !== 2) throw new Error('[WeightRegistry] Publicação Dupla Sena exige drawNumber 1 ou 2.');
        if (lottery !== 'duplasena' && drawNumber !== undefined) throw new Error('[WeightRegistry] drawNumber só pode ser usado na Dupla Sena.');
        if (!VERSION_PATTERN.test(metadata.modelVersion)) {
            throw new Error('[WeightRegistry] modelVersion contém caracteres inválidos.');
        }

        const lockPath = `${this.manifestPath}.lock`;
        fs.mkdirSync(path.dirname(this.manifestPath), { recursive: true });
        let lockDescriptor: number | undefined;
        let ownsLock = false;
        let modelPath: string | undefined;
        try {
            try {
                lockDescriptor = fs.openSync(lockPath, 'wx', 0o600);
                ownsLock = true;
                fs.writeFileSync(lockDescriptor, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
                fs.fsyncSync(lockDescriptor);
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
                    throw new Error('[WeightRegistry] Já existe outra publicação em andamento (lock do manifesto).');
                }
                throw error;
            }

            const manifest = this.readManifest();
            const relativeFile = dimension === 'main'
                ? (lottery === 'duplasena' ? path.posix.join(lottery, period, engine, `draw-${drawNumber}`, `${metadata.modelVersion}.json`) : path.posix.join(lottery, period, engine, `${metadata.modelVersion}.json`))
                : path.posix.join(lottery, period, engine, dimension, `${metadata.modelVersion}.json`);
            modelPath = this.resolveContainedPath(relativeFile);
            const metadataBytes = Buffer.from(JSON.stringify(metadata, null, 2) + '\n', 'utf8');
            const fileSha256 = createHash('sha256').update(metadataBytes).digest('hex');
            const entry: WeightRegistryEntry = {
                lottery,
                period,
                engine,
                ...(dimension === 'main' ? {} : { dimension }),
                ...(drawNumber === undefined ? {} : { drawNumber }),
                file: relativeFile,
                modelVersion: metadata.modelVersion,
                datasetHash: metadata.sourceDatasetHash,
                fileSha256
            };

            // O arquivo de versão é gravado primeiro. O manifesto fixa o hash dos bytes
            // exatos publicados; qualquer adulteração posterior é detectada no resolve.
            atomicWrite(modelPath, metadataBytes.toString('utf8'), true);
            const replaced = manifest.entries.find(item =>
                item.lottery === lottery && item.period === period && item.engine === engine && item.drawNumber === drawNumber &&
                (item.dimension ?? (lottery === 'duplasena' ? `draw-${item.drawNumber}` : 'main')) === dimension
            );
            const nextManifest: WeightRegistryManifest = {
                schemaVersion: '2.1.0',
                updatedAt: metadata.createdAt,
                entries: [
                    ...manifest.entries.filter(item =>
                        !(item.lottery === lottery && item.period === period && item.engine === engine && item.drawNumber === drawNumber &&
                          (item.dimension ?? (lottery === 'duplasena' ? `draw-${item.drawNumber}` : 'main')) === dimension)
                    ),
                    entry
                ]
            };
            atomicWrite(this.manifestPath, JSON.stringify(nextManifest, null, 2) + '\n');
            return {
                entry,
                filePath: modelPath,
                manifestPath: this.manifestPath,
                replacedVersion: replaced?.modelVersion ?? null,
                fileSha256
            };
        } finally {
            if (lockDescriptor !== undefined) fs.closeSync(lockDescriptor);
            if (ownsLock) {
                try { fs.unlinkSync(lockPath); } catch { /* lock pode já ter sido removido */ }
            }
        }
    }

    private validateEntry(value: unknown): asserts value is WeightRegistryEntry {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error('[WeightRegistry] Cada entrada deve ser um objeto.');
        }
        const entry = value as Partial<WeightRegistryEntry>;
        if (
            typeof entry.lottery !== 'string' || !LOTTERY_ID_PATTERN.test(entry.lottery) ||
            typeof entry.engine !== 'string' || !ENGINE_ID_PATTERN.test(entry.engine) ||
            typeof entry.file !== 'string' || !entry.file.trim()
        ) throw new Error('[WeightRegistry] Entrada com loteria, motor ou arquivo inválido.');
        if (normalizePeriod(entry.period) !== entry.period) {
            throw new Error(`[WeightRegistry] A chave de período deve ser canônica: ${String(entry.period)}.`);
        }
        if (typeof entry.modelVersion !== 'string' || !VERSION_PATTERN.test(entry.modelVersion)) {
            throw new Error('[WeightRegistry] modelVersion ausente ou inválido no manifesto v2.1.0.');
        }
        if (typeof entry.datasetHash !== 'string' || !/^[a-f0-9]{64}$/i.test(entry.datasetHash)) {
            throw new Error('[WeightRegistry] datasetHash ausente ou inválido no manifesto v2.1.0.');
        }
        if (entry.fileSha256 !== undefined && (typeof entry.fileSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(entry.fileSha256))) {
            throw new Error('[WeightRegistry] fileSha256 inválido no manifesto.');
        }
        if (entry.dimension !== undefined) {
            const validDimension = entry.lottery === 'supersete'
                ? /^C[1-7]$/.test(entry.dimension)
                : /^[a-z0-9-]+$/.test(entry.dimension);
            if (typeof entry.dimension !== 'string' || !validDimension) throw new Error('[WeightRegistry] dimension inválida no manifesto para a modalidade.');
        }
        if (entry.lottery !== 'supersete' && /^C[1-7]$/.test(entry.dimension ?? '')) throw new Error('[WeightRegistry] Dimensão C1..C7 só pode ser usada por Super Sete.');
        if (entry.lottery !== entry.lottery.toLowerCase() || entry.engine !== entry.engine.toLowerCase()) {
            throw new Error('[WeightRegistry] Identificadores no manifesto devem estar normalizados em minúsculas.');
        }
        if (entry.lottery === 'duplasena' && entry.drawNumber !== 1 && entry.drawNumber !== 2) throw new Error('[WeightRegistry] Entrada Dupla Sena exige drawNumber 1 ou 2.');
        if (entry.lottery !== 'duplasena' && entry.drawNumber !== undefined) throw new Error('[WeightRegistry] drawNumber só pode ser usado pela Dupla Sena.');
        const dimension = entry.dimension ?? (entry.lottery === 'duplasena' ? `draw-${entry.drawNumber}` : 'main');
        const expectedFile = dimension === 'main'
            ? (entry.lottery === 'duplasena'
                ? path.posix.join(entry.lottery, entry.period, entry.engine, `draw-${entry.drawNumber}`, `${entry.modelVersion}.json`)
                : path.posix.join(entry.lottery, entry.period, entry.engine, `${entry.modelVersion}.json`))
            : path.posix.join(entry.lottery, entry.period, entry.engine, dimension, `${entry.modelVersion}.json`);
        if (entry.file !== expectedFile) {
            throw new Error('[WeightRegistry] Caminho do arquivo não corresponde à identidade versionada do manifesto.');
        }
        this.resolveContainedPath(entry.file);
    }

    private normalizeLottery(value: string): string {
        if (typeof value !== 'string' || !LOTTERY_ID_PATTERN.test(value.trim())) {
            throw new Error(`[WeightRegistry] Identificador de loteria inválido: ${String(value)}.`);
        }
        return value.trim().toLowerCase();
    }

    private normalizeEngine(value: string): string {
        if (typeof value !== 'string' || !ENGINE_ID_PATTERN.test(value.trim())) {
            throw new Error(`[WeightRegistry] Identificador de motor inválido: ${String(value)}.`);
        }
        return value.trim().toLowerCase();
    }

    private resolveContainedPath(relativeFile: string): string {
        if (path.isAbsolute(relativeFile)) throw new Error('[WeightRegistry] Caminhos absolutos não são permitidos no manifesto.');
        const root = path.resolve(this.weightsRoot);
        const target = path.resolve(root, relativeFile);
        if (target !== root && !target.startsWith(root + path.sep)) {
            throw new Error('[WeightRegistry] Caminho de arquivo fora da pasta de pesos.');
        }
        return target;
    }
}

export default WeightRegistry;
