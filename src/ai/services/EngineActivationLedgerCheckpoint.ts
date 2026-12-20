// ============================================
// CAMINHO: src/ai/services/EngineActivationLedgerCheckpoint.ts
// DATA: 18/11/2026
// MOTIVO: Detectar rollback/fork do ledger CP-8 por meio de checkpoint monotônico separado.
// RESPONSABILIDADE: Definir contrato de âncora e implementação local atômica com lock exclusivo.
// INTEGRAÇÕES: EngineActivationAuthorizationLedger e AdaptiveWeights; pode ser substituído por âncora externa.
// CONTRATOS: Checkpoint vincula sequência e eventHash; extensão válida avança, regressão/fork bloqueia.
// DEPENDÊNCIAS FUTURAS: Para resistência contra administrador hostil, usar implementação externa/WORM fora do host.
// RESTRIÇÕES: Arquivo local detecta rollback apenas enquanto a âncora permanecer independente e protegida; não é WORM.
// ============================================

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const ZERO_HASH = '0'.repeat(64);
const HASH = /^[a-f0-9]{64}$/;

export interface EngineActivationLedgerCheckpoint {
    schemaVersion: '1.0.0';
    sequence: number;
    headHash: string;
    updatedAt: string;
}

export interface EngineActivationLedgerCheckpointStore {
    /** Confere se o ledger contém o checkpoint como prefixo e avança apenas para uma extensão válida. */
    validarEAvancar(events: readonly { eventHash: string }[]): void;
}

function validateCheckpoint(value: unknown): asserts value is EngineActivationLedgerCheckpoint {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('[EngineActivationLedgerCheckpoint] checkpoint inválido.');
    }
    const record = value as Record<string, unknown>;
    if (record.schemaVersion !== '1.0.0' || !Number.isSafeInteger(record.sequence) ||
        (record.sequence as number) < 0 || typeof record.headHash !== 'string' || !HASH.test(record.headHash) ||
        typeof record.updatedAt !== 'string' || !Number.isFinite(Date.parse(record.updatedAt)) ||
        new Date(record.updatedAt).toISOString() !== record.updatedAt) {
        throw new Error('[EngineActivationLedgerCheckpoint] campos do checkpoint inválidos.');
    }
    if (record.sequence === 0 && record.headHash !== ZERO_HASH) {
        throw new Error('[EngineActivationLedgerCheckpoint] checkpoint genesis deve usar hash zero.');
    }
}

function sameCheckpoint(a: EngineActivationLedgerCheckpoint, b: EngineActivationLedgerCheckpoint): boolean {
    return a.schemaVersion === b.schemaVersion && a.sequence === b.sequence && a.headHash === b.headHash;
}

export class FileEngineActivationLedgerCheckpointStore implements EngineActivationLedgerCheckpointStore {
    constructor(private readonly checkpointFilePath: string) {
        if (typeof checkpointFilePath !== 'string' || !checkpointFilePath.trim()) {
            throw new Error('[EngineActivationLedgerCheckpoint] caminho do checkpoint é obrigatório.');
        }
    }

    read(): EngineActivationLedgerCheckpoint | null {
        const absolute = path.resolve(this.checkpointFilePath);
        let stat: fs.Stats;
        try { stat = fs.lstatSync(absolute); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
        if (!stat.isFile() || stat.isSymbolicLink()) {
            throw new Error('[EngineActivationLedgerCheckpoint] checkpoint deve ser arquivo regular, não link simbólico.');
        }
        if (process.platform !== 'win32' && (stat.mode & 0o022) !== 0) {
            throw new Error('[EngineActivationLedgerCheckpoint] checkpoint não pode ser gravável por grupo/outros.');
        }
        let parsed: unknown;
        try { parsed = JSON.parse(fs.readFileSync(absolute, 'utf8')); }
        catch (error) {
            throw new Error(`[EngineActivationLedgerCheckpoint] checkpoint ilegível: ${error instanceof Error ? error.message : String(error)}`);
        }
        validateCheckpoint(parsed);
        return parsed;
    }

    /** Uso administrativo explícito para ancorar ledger preexistente após validação independente. */
    enrollVerifiedBaseline(sequence: number, headHash: string): void {
        if (!Number.isSafeInteger(sequence) || sequence <= 0 || !HASH.test(headHash)) {
            throw new Error('[EngineActivationLedgerCheckpoint] baseline administrativo exige sequência positiva e SHA-256 válido.');
        }
        this.withLock(() => {
            if (this.read()) throw new Error('[EngineActivationLedgerCheckpoint] checkpoint já existe; baseline não pode ser substituído.');
            this.write({ schemaVersion: '1.0.0', sequence, headHash, updatedAt: new Date().toISOString() });
        });
    }

    validarEAvancar(events: readonly { eventHash: string }[]): void {
        const latestSequence = events.length;
        const latestHash = latestSequence ? events[latestSequence - 1].eventHash : ZERO_HASH;
        if (!HASH.test(latestHash)) throw new Error('[EngineActivationLedgerCheckpoint] headHash do ledger inválido.');

        this.withLock(() => {
            const current = this.read();
            if (!current) {
                if (latestSequence !== 0) {
                    throw new Error('[EngineActivationLedgerCheckpoint] ledger preexistente sem checkpoint; exige ancoragem administrativa verificada.');
                }
                this.write({ schemaVersion: '1.0.0', sequence: 0, headHash: ZERO_HASH, updatedAt: new Date().toISOString() });
                return;
            }
            if (current.sequence > latestSequence) {
                throw new Error('[EngineActivationLedgerCheckpoint] rollback detectado: ledger está atrás do checkpoint confiável.');
            }
            const anchoredHash = current.sequence === 0 ? ZERO_HASH : events[current.sequence - 1]?.eventHash;
            if (anchoredHash !== current.headHash) {
                throw new Error('[EngineActivationLedgerCheckpoint] fork/rollback detectado: prefixo do ledger diverge do checkpoint.');
            }
            if (latestSequence > current.sequence) {
                this.write({ schemaVersion: '1.0.0', sequence: latestSequence, headHash: latestHash, updatedAt: new Date().toISOString() });
            }
        });
    }

    private withLock<T>(operation: () => T): T {
        const absolute = path.resolve(this.checkpointFilePath);
        fs.mkdirSync(path.dirname(absolute), { recursive: true, mode: 0o700 });
        const lockPath = `${absolute}.lock`;
        let lockFd: number | undefined;
        try {
            lockFd = fs.openSync(lockPath, 'wx', 0o600);
            return operation();
        } catch (error) {
            if (error instanceof Error && error.message.startsWith('[EngineActivationLedgerCheckpoint]')) throw error;
            throw new Error(`[EngineActivationLedgerCheckpoint] checkpoint ocupado ou lock residual: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            if (lockFd !== undefined) {
                fs.closeSync(lockFd);
                try { fs.unlinkSync(lockPath); } catch { /* lock residual bloqueia a próxima operação */ }
            }
        }
    }

    private write(checkpoint: EngineActivationLedgerCheckpoint): void {
        validateCheckpoint(checkpoint);
        const absolute = path.resolve(this.checkpointFilePath);
        try {
            const existing = fs.lstatSync(absolute);
            if (existing.isSymbolicLink() || !existing.isFile()) throw new Error('[EngineActivationLedgerCheckpoint] caminho existente deve ser arquivo regular, não link simbólico.');
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        const temporary = `${absolute}.${randomUUID()}.tmp`;
        let fd: number | undefined;
        try {
            fd = fs.openSync(temporary, 'wx', 0o600);
            fs.writeFileSync(fd, `${JSON.stringify(checkpoint)}\n`, 'utf8');
            fs.fsyncSync(fd);
            fs.closeSync(fd);
            fd = undefined;
            fs.renameSync(temporary, absolute);
        } finally {
            if (fd !== undefined) fs.closeSync(fd);
            if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
        }
    }
}
