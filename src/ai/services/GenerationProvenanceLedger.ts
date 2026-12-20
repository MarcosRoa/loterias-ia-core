/** CP31-PROD-03-INTEGRADO | Reconciliação exige concordância da âncora externa antes de escrever. */
/** CP31-PROD-02-FIX1 | Checkpoint obrigatório no volume e recuperação de intenção durável. */
/** CP31-PROD-02 | Escrita integral e liberação garantida; ledger persistente configurável. */
/** CAMINHO: src/ai/services/GenerationProvenanceLedger.ts | PACOTE: CP30.3-B-REV1-FIX1 | FINALIDADE: fsync da cauda isolada em descritor gravável. */
/** CAMINHO: src/ai/services/GenerationProvenanceLedger.ts | PACOTE: CP30.3-B-REV1 | FINALIDADE: integração empírica descritiva no fluxo nativo. */
/**
 * CAMINHO: src/ai/services/GenerationProvenanceLedger.ts
 * DATA: 2026-12-06
 * PACOTE: CP-26 — persistência histórica append-only da proveniência de geração.
 * CONTRATO: JSONL versionado, cadeia SHA-256, lock exclusivo de processo/host e fsync.
 * LIMITES: integridade por hash não equivale a assinatura digital, WORM ou proteção contra administrador do host.
 */
import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { acquireLedgerFileLock, AcquiredLedgerFileLock } from './LedgerFileLock';
import { fingerprintDataset } from './DatasetFingerprint';
import { operationalLedgerPath } from './OperationalPaths';
import { checkpointLocation, assertCommitted, beginCheckpoint, finishCheckpoint, readCheckpoint, head, atomicBytes, enrollCheckpoint, stateIdentity } from './GenerationLedgerCheckpoint';
import { assertExternalHead } from './ExternalGenerationAnchor';
import type { GenerationProvenance } from './GenerationProvenance';

const ZERO_HASH = '0'.repeat(64);

export interface GenerationProvenanceLedgerEvent {
    schemaVersion: '1.0.0';
    sequence: number;
    previousHash: string;
    recordedAt: string;
    eventType: 'generation';
    provenance: GenerationProvenance;
    eventHash: string;
}

function lstatIfPresent(filePath: string): fs.Stats | null {
    try { return fs.lstatSync(filePath); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertHash(value: unknown, label: string): asserts value is string {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/i.test(value)) {
        throw new Error(`[GenerationProvenanceLedger] ${label} inválido; esperado SHA-256 hexadecimal.`);
    }
}

function verifyProvenance(provenance: GenerationProvenance): void {
    if (!isRecord(provenance) || provenance.schemaVersion !== '1.0.0' ||
        typeof provenance.generationId !== 'string' || !provenance.generationId.trim() ||
        typeof provenance.lottery !== 'string' || typeof provenance.period !== 'string' ||
        typeof provenance.engine !== 'string' || !Number.isSafeInteger(provenance.seed) ||
        provenance.seed < 0 || provenance.seed > 0xffffffff ||
        !Number.isSafeInteger(provenance.dataset?.rows) || provenance.dataset.rows < 1 ||
        !Number.isSafeInteger(provenance.requestedGames) || provenance.requestedGames < 1 ||
        !Number.isSafeInteger(provenance.generatedGames) || provenance.generatedGames < 0 ||
        !Array.isArray(provenance.runtimeWeights) ||
        !['captured', 'not-observed'].includes(provenance.weightResolution)) {
        throw new Error('[GenerationProvenanceLedger] envelope de proveniência inválido.');
    }
    assertHash(provenance.dataset.sha256, 'dataset.sha256');
    assertHash(provenance.gamesSha256, 'gamesSha256');
    assertHash(provenance.provenanceSha256, 'provenanceSha256');
    for (const weight of provenance.runtimeWeights) {
        if (!isRecord(weight) || typeof weight.lottery !== 'string' ||
            typeof weight.dimension !== 'string' || typeof weight.period !== 'string' ||
            typeof weight.engine !== 'string' || !['approved', 'provisional'].includes(weight.status) ||
            !['meta-weight-registry', 'weight-registry', 'global-provisional-catalog', 'supersete-positional-registry'].includes(weight.source)) {
            throw new Error('[GenerationProvenanceLedger] resolução de peso inválida no envelope.');
        }
        assertHash(weight.weightsFingerprint, 'weightsFingerprint');
        if (weight.trainingDatasetHash !== undefined) assertHash(weight.trainingDatasetHash, 'trainingDatasetHash');
    }
    if(provenance.empiricalReferences!==undefined){
        if(!Array.isArray(provenance.empiricalReferences)||!provenance.empiricalReferences.length)throw new Error('[GenerationProvenanceLedger] Referência empírica inválida.');
        for(const ref of provenance.empiricalReferences){
            if(!isRecord(ref)||ref.lottery!==provenance.lottery||ref.period!==provenance.period||ref.engine!==provenance.engine||typeof ref.dimension!=='string'||ref.status!=='descriptive_baseline_only'||ref.method!=='bounded-relative-frequency-v1'||ref.strength!==.15)throw new Error('[GenerationProvenanceLedger] Referência empírica inválida.');
            for(const hash of [ref.artifactSha256,ref.sourceSha256,ref.referenceSha256,ref.inputScoresSha256,ref.outputScoresSha256])assertHash(hash,'empiricalReference');
        }
    }
    const { provenanceSha256, ...payload } = provenance;
    if (fingerprintDataset(payload) !== provenanceSha256) {
        throw new Error('[GenerationProvenanceLedger] hash interno do envelope não confere.');
    }
}

function hashEvent(value: Omit<GenerationProvenanceLedgerEvent, 'eventHash'>): string {
    return fingerprintDataset(value);
}

export interface GenerationProvenanceLedgerOptions {
    /** Intervalo entre tentativas de adquirir o lock exclusivo. */
    lockRetryIntervalMs?: number;
    /** Tempo máximo aguardando outro gravador. Zero preserva comportamento fail-fast. */
    lockTimeoutMs?: number;
}


export class GenerationProvenanceLedger {
    private readonly lockRetryIntervalMs: number;
    private readonly lockTimeoutMs: number;

    constructor(
        private readonly ledgerFilePath: string,
        options: GenerationProvenanceLedgerOptions = {}
    ) {
        if (typeof ledgerFilePath !== 'string' || !ledgerFilePath.trim()) {
            throw new Error('[GenerationProvenanceLedger] ledgerFilePath é obrigatório.');
        }
        this.lockRetryIntervalMs = options.lockRetryIntervalMs ?? 25;
        this.lockTimeoutMs = options.lockTimeoutMs ?? 5_000;
        if (!Number.isSafeInteger(this.lockRetryIntervalMs) || this.lockRetryIntervalMs < 1 ||
            !Number.isSafeInteger(this.lockTimeoutMs) || this.lockTimeoutMs < 0) {
            throw new Error('[GenerationProvenanceLedger] Configuração de espera do lock inválida.');
        }
    }


    registrar(provenance: GenerationProvenance): GenerationProvenanceLedgerEvent {
        verifyProvenance(provenance);
        const absolutePath = path.resolve(this.ledgerFilePath);
        const directory = path.dirname(absolutePath);
        fs.mkdirSync(directory, { recursive: true });
        const lockPath = `${absolutePath}.lock`;
        let lock: AcquiredLedgerFileLock | undefined;
        let ledgerFd: number | undefined;
        try {
            lock = acquireLedgerFileLock(lockPath, { retryIntervalMs: this.lockRetryIntervalMs, timeoutMs: this.lockTimeoutMs });
            const stat = lstatIfPresent(absolutePath);
            if (stat && (!stat.isFile() || stat.isSymbolicLink())) {
                throw new Error('[GenerationProvenanceLedger] caminho deve ser arquivo regular, não link simbólico.');
            }
            const events = this.lerEventosInterno();
            const state = checkpointLocation(absolutePath);
            if(state&&!stat)throw Error('[GenerationLedgerCheckpoint] Ledger ausente; restauração obrigatória.');
            const anchor = state ? assertCommitted(state, events) : undefined;
            const generationIds = new Set(events.map(event => event.provenance.generationId));
            if (generationIds.has(provenance.generationId)) {
                throw new Error(`[GenerationProvenanceLedger] generationId duplicado: ${provenance.generationId}.`);
            }
            const base = {
                schemaVersion: '1.0.0' as const,
                sequence: events.length + 1,
                previousHash: events.length ? events[events.length - 1].eventHash : ZERO_HASH,
                recordedAt: new Date().toISOString(),
                eventType: 'generation' as const,
                provenance: JSON.parse(JSON.stringify(provenance)) as GenerationProvenance
            };
            const event: GenerationProvenanceLedgerEvent = { ...base, eventHash: hashEvent(base) };
            if (state && anchor) beginCheckpoint(state, anchor, event);
            const wasNew = !stat;
            ledgerFd = fs.openSync(absolutePath, 'a', 0o600);
            fs.writeFileSync(ledgerFd, `${JSON.stringify(event)}\n`, 'utf8');
            fs.fsyncSync(ledgerFd);
            // fsync de diretório não é suportado de forma uniforme no Windows.
            // O arquivo é sempre fsyncado; em POSIX também sincronizamos a entrada recém-criada.
            if (wasNew && process.platform !== 'win32') {
                let directoryFd: number | undefined;
                try { directoryFd = fs.openSync(directory, 'r'); fs.fsyncSync(directoryFd); }
                finally { if (directoryFd !== undefined) fs.closeSync(directoryFd); }
            }
            if (state && anchor) finishCheckpoint(state, anchor, event);
            return event;
        } finally {
            try { if (ledgerFd !== undefined) fs.closeSync(ledgerFd); } finally { lock?.release(); }
        }
    }

    /**
     * CP-28-L: repara somente o delimitador final ausente quando a última linha
     * é um evento JSON completo, válido e encadeado. Nunca descarta bytes nem
     * recupera JSON inválido. Não se aplica ao ledger de decisões CP-11.
     */
    recuperarDelimitadorFinal(): {
        recovered: boolean;
        backupPath: string | null;
        eventCount: number;
        beforeSha256: string | null;
        afterSha256: string | null;
        quarantinedTailPath: string | null;
        quarantinedTailSha256: string | null;
    } {
        const absolutePath = path.resolve(this.ledgerFilePath);
        const directory = path.dirname(absolutePath);
        fs.mkdirSync(directory, { recursive: true });
        const lock = acquireLedgerFileLock(`${absolutePath}.lock`, {
            retryIntervalMs: this.lockRetryIntervalMs, timeoutMs: this.lockTimeoutMs
        });
        try {
            if (checkpointLocation(absolutePath)) throw new Error('[GenerationLedgerCheckpoint] Volume protegido: use reconciliação da intenção, nunca descarte cauda.');
            const stat = lstatIfPresent(absolutePath);
            if (!stat) return { recovered: false, backupPath: null, eventCount: 0, beforeSha256: null, afterSha256: null, quarantinedTailPath: null, quarantinedTailSha256: null };
            if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('[GenerationProvenanceLedger] ledger deve ser arquivo regular, não link simbólico.');
            const original = fs.readFileSync(absolutePath, 'utf8');
            if (!original || original.endsWith('\n')) {
                return { recovered: false, backupPath: null, eventCount: this.lerEventosInterno(original).length, beforeSha256: null, afterSha256: null, quarantinedTailPath: null, quarantinedTailSha256: null };
            }

            let verified: GenerationProvenanceLedgerEvent[];
            let repairedContent: string;
            let quarantinedTail: string | null = null;
            let operation: 'append-missing-final-newline' | 'quarantine-incomplete-final-record';
            try {
                // Primeiro, preserva o caso em que o evento está completo e falta apenas LF.
                repairedContent = `${original}\n`;
                verified = this.lerEventosInterno(repairedContent);
                operation = 'append-missing-final-newline';
            } catch (completeTailError) {
                // Se a última linha não é sequer JSON completo, preserva-a em quarentena
                // e continua somente a partir do prefixo integralmente validado.
                // JSON parseável com hash/cadeia inválida NÃO é descartado nem contornado.
                const lastNewline = original.lastIndexOf('\n');
                const verifiedPrefix = lastNewline >= 0 ? original.slice(0, lastNewline + 1) : '';
                const tail = original.slice(lastNewline + 1);
                if (!tail.trim()) throw completeTailError;
                try {
                    JSON.parse(tail);
                    throw completeTailError;
                } catch (tailParseError) {
                    if (tailParseError === completeTailError) throw completeTailError;
                    // JSON inválido apenas na cauda: o prefixo precisa validar por inteiro.
                    verified = this.lerEventosInterno(verifiedPrefix);
                    repairedContent = verifiedPrefix;
                    quarantinedTail = tail;
                    operation = 'quarantine-incomplete-final-record';
                }
            }

            const beforeSha256 = createHash('sha256').update(original, 'utf8').digest('hex');
            const backupPath = `${absolutePath}.cp30-9a-backup-${Date.now()}-${randomUUID()}`;
            fs.copyFileSync(absolutePath, backupPath, fs.constants.COPYFILE_EXCL);
            const backupFd = fs.openSync(backupPath, 'r+');
            try { fs.fsyncSync(backupFd); } finally { fs.closeSync(backupFd); }

            let quarantinedTailPath: string | null = null;
            let quarantinedTailSha256: string | null = null;
            if (quarantinedTail !== null) {
                quarantinedTailPath = `${backupPath}.incomplete-tail`;
                // Windows exige acesso de escrita para FlushFileBuffers (fsync).
                // Criação exclusiva e sincronização no mesmo descritor, antes de alterar o ledger.
                const tailFd = fs.openSync(quarantinedTailPath, 'wx', 0o600);
                try {
                    fs.writeFileSync(tailFd, quarantinedTail, 'utf8');
                    fs.fsyncSync(tailFd);
                } finally { fs.closeSync(tailFd); }
                quarantinedTailSha256 = createHash('sha256').update(quarantinedTail, 'utf8').digest('hex');
            }

            const syncDirectory = (): void => {
                if (process.platform !== 'win32') {
                    const directoryFd = fs.openSync(directory, 'r');
                    try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
                }
            };
            const replaceLedger = (content:string):void => {
                const temporary=path.join(directory,`.generation-recovery-${randomUUID()}.tmp`);
                try { const fd=fs.openSync(temporary,'wx',0o600);try{fs.writeFileSync(fd,content,'utf8');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temporary,absolutePath);syncDirectory(); }
                finally{fs.rmSync(temporary,{force:true});}
            };
            const rollbackLedger = (): void => { replaceLedger(original); };
            syncDirectory();
            try { replaceLedger(repairedContent); }
            catch (error) {
                if(fs.readFileSync(absolutePath,'utf8')!==original)rollbackLedger();
                throw new Error(`[GenerationProvenanceLedger] falha ao recuperar cauda; ledger revertido. ${error instanceof Error ? error.message : String(error)}`);
            }

            const repaired = fs.readFileSync(absolutePath, 'utf8');
            const afterSha256 = createHash('sha256').update(repaired, 'utf8').digest('hex');
            const recoveryId = randomUUID();
            const auditPayload = {
                schemaVersion: '1.0.0', recoveryId, operation,
                ledgerPath: absolutePath, backupPath, beforeSha256, afterSha256,
                verifiedEventCount: verified.length,
                quarantinedTailPath,
                quarantinedTailSha256,
                quarantinedTailBytes: quarantinedTail === null ? 0 : Buffer.byteLength(quarantinedTail, 'utf8'),
                recoveredAt: new Date().toISOString()
            };
            const auditEvent = { ...auditPayload, eventHash: fingerprintDataset(auditPayload) };
            const auditDirectory = `${absolutePath}.recovery-audit`;
            const auditPath = path.join(auditDirectory, `${recoveryId}.json`);
            try {
                fs.mkdirSync(auditDirectory, { recursive: true });
                const auditFd = fs.openSync(auditPath, 'wx', 0o600);
                try { fs.writeFileSync(auditFd, `${JSON.stringify(auditEvent, null, 2)}\n`, 'utf8'); fs.fsyncSync(auditFd); }
                finally { fs.closeSync(auditFd); }
                syncDirectory();
            } catch (error) {
                rollbackLedger();
                throw new Error(`[GenerationProvenanceLedger] auditoria de recuperação falhou; ledger revertido. ${error instanceof Error ? error.message : String(error)}`);
            }
            return { recovered: true, backupPath, eventCount: verified.length, beforeSha256, afterSha256, quarantinedTailPath, quarantinedTailSha256 };
        } finally { lock.release(); }
    }

    /** Leitura consistente sob lock para volume protegido. */
    listar(): readonly GenerationProvenanceLedgerEvent[] {
        const state=checkpointLocation(this.ledgerFilePath);
        if(!state)return this.lerEventosInterno();
        const lock=acquireLedgerFileLock(path.resolve(this.ledgerFilePath)+'.lock',{retryIntervalMs:this.lockRetryIntervalMs,timeoutMs:this.lockTimeoutMs});
        try {if(!lstatIfPresent(path.resolve(this.ledgerFilePath)))throw Error('[GenerationLedgerCheckpoint] Ledger ausente.');const events=this.lerEventosInterno();assertCommitted(state,events);return events;}finally{lock.release();}
    }

    buscar(generationId: string): GenerationProvenanceLedgerEvent | null {
        if(typeof generationId!=='string'||!generationId.trim())throw new Error('[GenerationProvenanceLedger] generationId é obrigatório para consulta.');
        return this.listar().find(item=>item.provenance.generationId===generationId)??null;
    }

    /** Adesão administrativa única para volume anterior: exige hash externo do ledger completo. */
    enrollExistingCheckpoint(expectedSha256:string):void {
        const state=checkpointLocation(this.ledgerFilePath);if(!state)throw Error('Volume operacional obrigatório.');
        const lock=acquireLedgerFileLock(path.resolve(this.ledgerFilePath)+'.lock');
        try{const raw=fs.readFileSync(this.ledgerFilePath);if(!/^[a-f0-9]{64}$/.test(expectedSha256)||createHash('sha256').update(raw).digest('hex')!==expectedSha256)throw Error('SHA do backup autorizado divergente.');
            const events=this.lerEventosInterno();const marker=JSON.parse(fs.readFileSync(path.join(state,'state.json'),'utf8'));let end=0;
            if(events.length<marker.importedEvents)throw Error('Ledger regrediu abaixo do prefixo migrado.');
            for(let i=0;i<marker.importedEvents;i++){end=raw.indexOf(10,end)+1;if(end===0)throw Error('Prefixo migrado incompleto.');}
            if(createHash('sha256').update(raw.subarray(0,end)).digest('hex')!==marker.importedLedgerSha256)throw Error('Prefixo migrado divergente.');
            enrollCheckpoint(state,stateIdentity(state),events);
        }finally{lock.release();}
    }

    /** Reconcilia exclusivamente a intenção previamente persistida; sem descartar eventos confirmados. */
    reconcileCheckpoint():{sequence:number;headHash:string;recovered:boolean} {
        const absolute=path.resolve(this.ledgerFilePath),state=checkpointLocation(absolute);if(!state)throw Error('Volume operacional obrigatório.');
        const lock=acquireLedgerFileLock(absolute+'.lock');
        try{
            const a=readCheckpoint(state);if(!a.pending){const events=this.lerEventosInterno();assertCommitted(state,events);return {...head(events),recovered:false};}
            const stat=lstatIfPresent(absolute);if(!stat?.isFile()||stat.isSymbolicLink())throw Error('Ledger ausente ou inválido.');
            const raw=fs.readFileSync(absolute);let end=0;
            for(let i=0;i<a.committed.sequence;i++){end=raw.indexOf(10,end)+1;if(end===0)throw Error('Ledger regrediu abaixo do checkpoint.');}
            const prefix=raw.subarray(0,end),tail=raw.subarray(end),events=this.lerEventosInterno(prefix.toString('utf8'));
            if(head(events).headHash!==a.committed.headHash||events.length!==a.committed.sequence)throw Error('Prefixo confirmado divergente.');
            const target=Buffer.from(JSON.stringify(a.pending)+'\n');
            if(tail.length>target.length||!target.subarray(0,tail.length).equals(tail))throw Error('Cauda diverge da intenção durável; recuperação recusada.');
            const complete=Buffer.concat([prefix,target]);const verified=this.lerEventosInterno(complete.toString('utf8'));
            if(verified.at(-1)?.eventHash!==a.pending.eventHash)throw Error('Intenção inválida.');
            assertExternalHead(a.stateId,a.committed,{sequence:a.pending.sequence,headHash:a.pending.eventHash});
            // Evidência anterior preservada antes de qualquer substituição, inclusive cauda parcial.
            if(!raw.equals(complete)){const backup=absolute+'.checkpoint-recovery-'+randomUUID();atomicBytes(backup,raw,true);atomicBytes(absolute,complete);}
            const fd=fs.openSync(absolute,'r+');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
            finishCheckpoint(state,a,a.pending);return {...head(verified),recovered:true};
        }finally{lock.release();}
    }

    private lerEventosInterno(contentOverride?: string): GenerationProvenanceLedgerEvent[] {
        const absolutePath = path.resolve(this.ledgerFilePath);
        const stat = lstatIfPresent(absolutePath);
        if (!stat) return [];
        if (!stat.isFile() || stat.isSymbolicLink()) {
            throw new Error('[GenerationProvenanceLedger] ledger deve ser arquivo regular, não link simbólico.');
        }
        const content = contentOverride ?? fs.readFileSync(absolutePath, 'utf8');
        if (!content) return [];
        if (!content.endsWith('\n')) throw new Error('[GenerationProvenanceLedger] última linha incompleta; ledger corrompido.');
        const lines = content.split('\n').slice(0, -1);
        const events: GenerationProvenanceLedgerEvent[] = [];
        const generationIds = new Set<string>();
        let previousHash = ZERO_HASH;
        for (let index = 0; index < lines.length; index++) {
            let raw: unknown;
            try { raw = JSON.parse(lines[index]); }
            catch { throw new Error(`[GenerationProvenanceLedger] JSON inválido na linha ${index + 1}.`); }
            if (!isRecord(raw) || raw.schemaVersion !== '1.0.0' || raw.sequence !== index + 1 ||
                raw.previousHash !== previousHash || raw.eventType !== 'generation' ||
                typeof raw.recordedAt !== 'string' || typeof raw.eventHash !== 'string') {
                throw new Error(`[GenerationProvenanceLedger] sequência/cadeia inválida na linha ${index + 1}.`);
            }
            verifyProvenance(raw.provenance as GenerationProvenance);
            const { eventHash, ...payload } = raw;
            if (hashEvent(payload as Omit<GenerationProvenanceLedgerEvent, 'eventHash'>) !== eventHash) {
                throw new Error(`[GenerationProvenanceLedger] hash de evento inválido na linha ${index + 1}.`);
            }
            const generationId = (raw.provenance as GenerationProvenance).generationId;
            if (generationIds.has(generationId)) {
                throw new Error(`[GenerationProvenanceLedger] generationId duplicado na linha ${index + 1}.`);
            }
            generationIds.add(generationId);
            events.push(raw as unknown as GenerationProvenanceLedgerEvent);
            previousHash = eventHash;
        }
        return events;
    }
}

export function getDefaultGenerationProvenanceLedgerPath(): string {
    return operationalLedgerPath();
}

export function persistGenerationProvenance(provenance: GenerationProvenance): GenerationProvenanceLedgerEvent {
    return new GenerationProvenanceLedger(getDefaultGenerationProvenanceLedgerPath()).registrar(provenance);
}
