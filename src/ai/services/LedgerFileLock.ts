/** CP31-PROD-02 | Recuperação serializada e falhas explícitas durante liberação. */
/** CP31-PROD-01-FIX1: espera limitada para falhas transitórias na aquisição exclusiva, sem relaxar integridade. */
/** CP-28-L: lock local de ledger com propriedade verificável e fail-closed. */
import fs from 'node:fs';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

interface LedgerLockOwner {
    schemaVersion: '1.0.0';
    token: string;
    pid: number;
    hostname: string;
    acquiredAt: string;
    processStartedAt: string;
}

export interface LedgerFileLockOptions {
    retryIntervalMs?: number;
    timeoutMs?: number;
}

export interface AcquiredLedgerFileLock {
    readonly fd: number;
    readonly token: string;
    release(): void;
}

function sameFile(a: fs.Stats, b: fs.Stats): boolean {
    return a.dev === b.dev && a.ino === b.ino;
}

function readOwner(lockPath: string): LedgerLockOwner | null {
    try {
        const stat = fs.lstatSync(lockPath);
        if (!stat.isFile() || stat.isSymbolicLink()) return null;
        const raw: unknown = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
        const value = raw as Record<string, unknown>;
        if (value.schemaVersion !== '1.0.0' || typeof value.token !== 'string' || !value.token ||
            !Number.isSafeInteger(value.pid) || (value.pid as number) <= 0 ||
            typeof value.hostname !== 'string' || !value.hostname ||
            typeof value.acquiredAt !== 'string' || typeof value.processStartedAt !== 'string') return null;
        return value as unknown as LedgerLockOwner;
    } catch { return null; }
}

/** Só classifica como morto quando o host é local e o SO responde ESRCH. PID existente,
 * EPERM, host remoto, metadado incompleto ou ambíguo nunca autorizam remoção. */
function ownerIsDefinitelyDead(owner: LedgerLockOwner): boolean {
    if (owner.hostname !== os.hostname()) return false;
    try {
        process.kill(owner.pid, 0);
        return false; // inclui PID reutilizado: presença significa ambiguidade, nunca remover.
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'ESRCH';
    }
}

function quarantineDeadOwnerUnderGuard(lockPath: string): boolean {
    let before: fs.Stats;
    try { before = fs.lstatSync(lockPath); } catch { return false; }
    if (!before.isFile() || before.isSymbolicLink()) return false;
    const owner = readOwner(lockPath);
    if (!owner || !ownerIsDefinitelyDead(owner)) return false;
    let current: fs.Stats;
    try { current = fs.lstatSync(lockPath); } catch { return false; }
    if (!sameFile(before, current)) return false;
    const quarantinePath = `${lockPath}.stale-${owner.token}`;
    try { fs.lstatSync(quarantinePath); return false; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    try {
        fs.renameSync(lockPath, quarantinePath);
        const moved = fs.lstatSync(quarantinePath);
        const movedOwner = readOwner(quarantinePath);
        if (!sameFile(before, moved) || movedOwner?.token !== owner.token) {
            // Não apagar artefato cujo inode não corresponda ao lock inspecionado.
            throw new Error(`[LedgerFileLock] Identidade divergente após quarentena; inspeção administrativa necessária: ${quarantinePath}`);
        }
        return true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'EEXIST') return false;
        throw error;
    }
}

/** Serializa a recuperação de um lock abandonado entre processos concorrentes. */
function quarantineDeadOwner(lockPath:string):boolean {
    const guard=lockPath+'.recovery';let fd:number;
    try{fd=fs.openSync(guard,'wx',0o600);}catch(e){if(['EEXIST','EPERM','EACCES','EBUSY'].includes((e as NodeJS.ErrnoException).code??''))return false;throw e;}
    try{return quarantineDeadOwnerUnderGuard(lockPath);}finally{try{fs.closeSync(fd);}finally{fs.unlinkSync(guard);}}
}

export function acquireLedgerFileLock(lockPath: string, options: LedgerFileLockOptions = {}): AcquiredLedgerFileLock {
    const retryIntervalMs = options.retryIntervalMs ?? 25;
    const timeoutMs = options.timeoutMs ?? 5_000;
    if (!Number.isSafeInteger(retryIntervalMs) || retryIntervalMs < 1 ||
        !Number.isSafeInteger(timeoutMs) || timeoutMs < 0) throw new Error('[LedgerFileLock] configuração de espera inválida.');
    const startedAt = Date.now();
    while (true) {
        let fd: number | undefined;
        try {
            fd = fs.openSync(lockPath, 'wx', 0o600);
            const token = randomUUID();
            const now = Date.now();
            const owner: LedgerLockOwner = {
                schemaVersion: '1.0.0', token, pid: process.pid, hostname: os.hostname(),
                acquiredAt: new Date(now).toISOString(),
                processStartedAt: new Date(now - process.uptime() * 1_000).toISOString()
            };
            fs.writeFileSync(fd, JSON.stringify(owner), 'utf8');
            fs.fsyncSync(fd);
            const ownedStat = fs.fstatSync(fd);
            let released = false;
            return {
                fd, token,
                release(): void {
                    if (released) return;
                    released = true;
                    let pathStat: fs.Stats | null = null;
                    try {
                        try { pathStat = fs.lstatSync(lockPath); } catch(e) { if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e; }
                        if (pathStat && sameFile(ownedStat, pathStat)) {
                            const currentOwner = readOwner(lockPath);
                            if(!currentOwner)throw new Error('[LedgerFileLock] Não foi possível verificar a propriedade do lock para liberar.');
                            if (currentOwner.token === token) fs.unlinkSync(lockPath);
                        }
                    } finally { fs.closeSync(fd!); }
                }
            };
        } catch (error) {
            if (fd !== undefined) {
                try { fs.closeSync(fd); } catch { /* preserva erro original */ }
            }
            // Nunca repetir falhas de escrita/fsync/fstat após obter o descritor.
            if (fd !== undefined) throw error;
            const code = (error as NodeJS.ErrnoException).code;
            // Windows/volumes compartilhados podem devolver EPERM durante uma aquisição exclusiva.
            // Apenas EEXIST autoriza inspecionar um possível lock abandonado.
            if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw error;
            if (code === 'EEXIST') quarantineDeadOwner(lockPath);
            const elapsed = Date.now() - startedAt;
            if (elapsed >= timeoutMs) {
                const failure = new Error(`[LedgerFileLock] Tempo esgotado aguardando lock: ${lockPath} (${code})`) as NodeJS.ErrnoException & { cause?: unknown };
                failure.code = code;
                failure.cause = error;
                throw failure;
            }
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(retryIntervalMs, timeoutMs - elapsed));
        }
    }
}
