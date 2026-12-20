// ============================================
// CAMINHO: src/ai/services/EngineActivationLedgerBackup.ts
// DATA: 18/11/2026
// MOTIVO: Criar backup verificável e restauração isolada do ledger/keyring CP-8.
// RESPONSABILIDADE: Capturar bytes consistentes, validar assinaturas/cadeia, detectar adulteração e restaurar em nova geração.
// INTEGRAÇÕES: EngineActivationAuthorizationLedger, EngineActivationSignatureService e EngineActivationLedgerCheckpointStore.
// CONTRATOS: Backup schema 1.0.0 inclui somente ledger e keyring público; restauração exige checkpoint monotônico compatível.
// DEPENDÊNCIAS FUTURAS: Cópia externa imutável, custódia HSM e armazenamento off-host devem ser operados separadamente.
// RESTRIÇÕES: Não inclui chaves privadas; não sobrescreve destinos; arquivo local não substitui backup externo/WORM.
// ============================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { EngineActivationAuthorizationLedger } from './EngineActivationAuthorizationLedger';
import { EngineActivationSignatureService } from './EngineActivationSignature';
import { EngineActivationLedgerCheckpointStore } from './EngineActivationLedgerCheckpoint';

const SCHEMA_VERSION = '1.0.0' as const;
const HASH = /^[a-f0-9]{64}$/;

interface BackupFilePayload {
    fileName: string;
    sha256: string;
    contentBase64: string;
}

interface EngineActivationLedgerBackupDocument {
    schemaVersion: typeof SCHEMA_VERSION;
    backupId: string;
    createdAt: string;
    ledger: BackupFilePayload;
    keyring: BackupFilePayload;
    head: { sequence: number; eventHash: string };
    backupHash: string;
}

export interface EngineActivationLedgerBackupSummary {
    backupId: string;
    createdAt: string;
    ledgerSequence: number;
    ledgerHeadHash: string;
    ledgerSha256: string;
    keyringSha256: string;
}

export interface EngineActivationLedgerRestoreResult {
    directory: string;
    ledgerFilePath: string;
    keyringFilePath: string;
    summary: EngineActivationLedgerBackupSummary;
}

function sha256(bytes: Buffer | string): string {
    return createHash('sha256').update(bytes).digest('hex');
}

function canonicalize(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).filter(key => record[key] !== undefined).sort();
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalize(record[key])}`).join(',')}}`;
}

function requiredText(value: unknown, field: string): asserts value is string {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`[EngineActivationLedgerBackup] ${field} é obrigatório.`);
}

function readRegularFile(filePath: string, allowMissing = false, requireOwnerOnly = true): Buffer {
    const absolute = path.resolve(filePath);
    let stat: fs.Stats;
    try { stat = fs.lstatSync(absolute); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            if (allowMissing) return Buffer.alloc(0);
            throw new Error(`[EngineActivationLedgerBackup] arquivo não encontrado: ${absolute}`);
        }
        throw error;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new Error(`[EngineActivationLedgerBackup] arquivo deve ser regular e não pode ser link simbólico: ${absolute}`);
    }
    if (process.platform !== 'win32' && (requireOwnerOnly ? (stat.mode & 0o077) !== 0 : (stat.mode & 0o022) !== 0)) {
        throw new Error(`[EngineActivationLedgerBackup] permissões POSIX inseguras no arquivo operacional: ${absolute}`);
    }
    return fs.readFileSync(absolute);
}

function writeExclusive(filePath: string, bytes: Buffer): void {
    let fd: number | undefined;
    try {
        fd = fs.openSync(filePath, 'wx', 0o600);
        fs.writeFileSync(fd, bytes);
        fs.fsyncSync(fd);
    } finally {
        if (fd !== undefined) fs.closeSync(fd);
    }
}

function validateBase64(value: unknown, field: string): Buffer {
    if (typeof value !== 'string') throw new Error(`[EngineActivationLedgerBackup] ${field} deve ser base64.`);
    const bytes = Buffer.from(value, 'base64');
    if (bytes.toString('base64') !== value) throw new Error(`[EngineActivationLedgerBackup] ${field} não está em base64 canônico.`);
    return bytes;
}

export class EngineActivationLedgerBackupService {
    constructor(private readonly checkpointStore: EngineActivationLedgerCheckpointStore) {
        if (!checkpointStore || typeof checkpointStore.validarEAvancar !== 'function') {
            throw new Error('[EngineActivationLedgerBackup] checkpointStore é obrigatório para backup/restauração operacional.');
        }
    }

    criarBackup(input: { ledgerFilePath: string; keyringFilePath: string; backupFilePath: string }): EngineActivationLedgerBackupSummary {
        requiredText(input?.ledgerFilePath, 'ledgerFilePath');
        requiredText(input?.keyringFilePath, 'keyringFilePath');
        requiredText(input?.backupFilePath, 'backupFilePath');
        const ledgerPath = path.resolve(input.ledgerFilePath);
        const keyringPath = path.resolve(input.keyringFilePath);
        const backupPath = path.resolve(input.backupFilePath);
        if (ledgerPath === keyringPath || backupPath === ledgerPath || backupPath === keyringPath) {
            throw new Error('[EngineActivationLedgerBackup] ledger, keyring e destino do backup devem ser caminhos distintos.');
        }
        try { fs.lstatSync(backupPath); throw new Error('[EngineActivationLedgerBackup] backup de destino já existe; não sobrescrever.'); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        fs.mkdirSync(path.dirname(backupPath), { recursive: true, mode: 0o700 });

        const lockPath = `${ledgerPath}.lock`;
        let lockFd: number | undefined;
        try {
            try { lockFd = fs.openSync(lockPath, 'wx', 0o600); }
            catch (error) { throw new Error(`[EngineActivationLedgerBackup] ledger ocupado ou lock residual: ${error instanceof Error ? error.message : String(error)}`); }

            // Bytes capturados uma única vez: a validação e o backup usam exatamente o mesmo conteúdo.
            const ledgerBytes = readRegularFile(ledgerPath, true);
            const keyringBytes = readRegularFile(keyringPath, false, false);
            const validated = this.validarParTemporario(ledgerBytes, keyringBytes, this.checkpointStore);
            const payload = {
                schemaVersion: SCHEMA_VERSION,
                backupId: randomUUID(),
                createdAt: new Date().toISOString(),
                ledger: { fileName: 'activation-ledger.jsonl', sha256: sha256(ledgerBytes), contentBase64: ledgerBytes.toString('base64') },
                keyring: { fileName: 'activation-keyring.json', sha256: sha256(keyringBytes), contentBase64: keyringBytes.toString('base64') },
                head: {
                    sequence: validated.events.length,
                    eventHash: validated.events.length ? validated.events[validated.events.length - 1].eventHash : '0'.repeat(64)
                }
            };
            const document: EngineActivationLedgerBackupDocument = {
                ...payload,
                backupHash: sha256(canonicalize(payload))
            };
            const bytes = Buffer.from(`${JSON.stringify(document, null, 2)}\n`, 'utf8');
            const temporary = `${backupPath}.${randomUUID()}.tmp`;
            try {
                writeExclusive(temporary, bytes);
                // hard link garante criação exclusiva do destino sem substituir backup anterior.
                fs.linkSync(temporary, backupPath);
            } finally {
                if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
            }
            return this.summary(document);
        } finally {
            if (lockFd !== undefined) {
                fs.closeSync(lockFd);
                try { fs.unlinkSync(lockPath); } catch { /* lock residual será tratado como bloqueio */ }
            }
        }
    }

    verificarBackup(backupFilePath: string): EngineActivationLedgerBackupSummary {
        return this.validarDocumentoBackup(readRegularFile(backupFilePath)).summary;
    }

    restaurarEmNovaGeracao(backupFilePath: string, restoreRoot: string): EngineActivationLedgerRestoreResult {
        // Uma única leitura impede TOCTOU entre a verificação e os bytes efetivamente restaurados.
        const verified = this.validarDocumentoBackup(readRegularFile(backupFilePath));
        const { doc: backup, ledgerBytes, keyringBytes, summary } = verified;
        const root = path.resolve(restoreRoot);
        fs.mkdirSync(root, { recursive: true, mode: 0o700 });
        const rootStat = fs.lstatSync(root);
        if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('[EngineActivationLedgerBackup] restoreRoot deve ser diretório real, não link simbólico.');
        const generation = `${backup.backupId}-restore-${randomUUID()}`;
        const staging = path.join(root, `.${generation}.tmp`);
        const finalDirectory = path.join(root, generation);
        fs.mkdirSync(staging, { mode: 0o700 });
        try {
            writeExclusive(path.join(staging, 'activation-ledger.jsonl'), ledgerBytes);
            writeExclusive(path.join(staging, 'activation-keyring.json'), keyringBytes);
            // Primeiro valida bytes e assinaturas; checkpoint só é reconciliado depois da promoção atômica da pasta.
            this.validarParTemporario(ledgerBytes, keyringBytes);
            fs.renameSync(staging, finalDirectory);
            const ledgerFilePath = path.join(finalDirectory, 'activation-ledger.jsonl');
            const keyringFilePath = path.join(finalDirectory, 'activation-keyring.json');
            try {
                const verifier = new EngineActivationSignatureService({ publicKeyringPath: keyringFilePath });
                new EngineActivationAuthorizationLedger(ledgerFilePath, verifier, this.checkpointStore).listarEventos();
            } catch (error) {
                const rejected = `${finalDirectory}.REJECTED`;
                fs.renameSync(finalDirectory, rejected);
                throw new Error(`[EngineActivationLedgerBackup] restauração incompatível com checkpoint; arquivos preservados em quarentena ${rejected}: ${error instanceof Error ? error.message : String(error)}`);
            }
            return { directory: finalDirectory, ledgerFilePath, keyringFilePath, summary };
        } catch (error) {
            if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true });
            throw error;
        }
    }

    private validarDocumentoBackup(bytes: Buffer): {
        doc: EngineActivationLedgerBackupDocument;
        ledgerBytes: Buffer;
        keyringBytes: Buffer;
        summary: EngineActivationLedgerBackupSummary;
    } {
        let raw: unknown;
        try { raw = JSON.parse(bytes.toString('utf8')); }
        catch { throw new Error('[EngineActivationLedgerBackup] JSON do backup inválido.'); }
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('[EngineActivationLedgerBackup] documento de backup inválido.');
        const doc = raw as EngineActivationLedgerBackupDocument;
        if (doc.schemaVersion !== SCHEMA_VERSION || typeof doc.backupId !== 'string' || !doc.backupId ||
            typeof doc.createdAt !== 'string' || !Number.isFinite(Date.parse(doc.createdAt)) ||
            new Date(doc.createdAt).toISOString() !== doc.createdAt || !doc.ledger || !doc.keyring || !doc.head ||
            !Number.isSafeInteger(doc.head.sequence) || doc.head.sequence < 0 || !HASH.test(doc.head.eventHash) ||
            !HASH.test(doc.backupHash)) {
            throw new Error('[EngineActivationLedgerBackup] schema/metadados do backup inválidos.');
        }
        const ledgerBytes = validateBase64(doc.ledger.contentBase64, 'ledger.contentBase64');
        const keyringBytes = validateBase64(doc.keyring.contentBase64, 'keyring.contentBase64');
        if (doc.ledger.fileName !== 'activation-ledger.jsonl' || doc.keyring.fileName !== 'activation-keyring.json' ||
            sha256(ledgerBytes) !== doc.ledger.sha256 || sha256(keyringBytes) !== doc.keyring.sha256) {
            throw new Error('[EngineActivationLedgerBackup] hash/nome dos arquivos do backup inválido.');
        }
        const { backupHash, ...payload } = doc;
        if (sha256(canonicalize(payload)) !== backupHash) throw new Error('[EngineActivationLedgerBackup] hash global do backup inválido.');
        const validated = this.validarParTemporario(ledgerBytes, keyringBytes);
        const headHash = validated.events.length ? validated.events[validated.events.length - 1].eventHash : '0'.repeat(64);
        if (validated.events.length !== doc.head.sequence || headHash !== doc.head.eventHash) {
            throw new Error('[EngineActivationLedgerBackup] head do ledger não corresponde ao conteúdo do backup.');
        }
        return { doc, ledgerBytes, keyringBytes, summary: this.summary(doc) };
    }

    private validarParTemporario(
        ledgerBytes: Buffer,
        keyringBytes: Buffer,
        checkpointStore?: EngineActivationLedgerCheckpointStore
    ): { events: readonly { eventHash: string }[] } {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'loterias-ia-cp8-backup-'));
        try {
            const ledgerPath = path.join(directory, 'activation-ledger.jsonl');
            const keyringPath = path.join(directory, 'activation-keyring.json');
            writeExclusive(ledgerPath, ledgerBytes);
            writeExclusive(keyringPath, keyringBytes);
            const keyringText = keyringBytes.toString('utf8');
            if (/PRIVATE KEY|privateKeyPem|privateKey\s*:/i.test(keyringText)) {
                throw new Error('[EngineActivationLedgerBackup] keyring contém material privado; backup público recusado.');
            }
            const verifier = new EngineActivationSignatureService({ publicKeyringPath: keyringPath });
            verifier.validarKeyring();
            const events = new EngineActivationAuthorizationLedger(ledgerPath, verifier, checkpointStore).listarEventos();
            return { events };
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    }

    private summary(doc: EngineActivationLedgerBackupDocument): EngineActivationLedgerBackupSummary {
        return {
            backupId: doc.backupId,
            createdAt: doc.createdAt,
            ledgerSequence: doc.head.sequence,
            ledgerHeadHash: doc.head.eventHash,
            ledgerSha256: doc.ledger.sha256,
            keyringSha256: doc.keyring.sha256
        };
    }
}
