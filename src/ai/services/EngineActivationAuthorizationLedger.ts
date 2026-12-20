// ============================================
// CAMINHO: src/ai/services/EngineActivationAuthorizationLedger.ts
// DATA: 18/11/2026
// MOTIVO: Persistir decisões de ativação assinadas Ed25519 em ledger append-only, encadeado por hash.
// RESPONSABILIDADE: Validar cadeia, impedir IDs/targets duplicados, registrar eventos sem sobrescrita e resolver autorização exata.
// INTEGRAÇÕES: EngineActivationAuthorization, EngineActivationSignatureService, DatasetFingerprint; consumido pelo RuntimeArtifactProvider.
// CONTRATOS: JSONL versionado; cada evento exige assinatura Ed25519 verificável além da cadeia SHA-256; qualquer quebra bloqueia leitura.
// DEPENDÊNCIAS FUTURAS: WORM, custódia HSM e lock multi-host dependem de infraestrutura separada.
// RESTRIÇÕES: Assinatura prova controle da chave cadastrada, não identidade civil nem custódia exclusiva; sem WORM/lock multi-host; não ativa engines sozinho.
// ============================================

import fs from 'node:fs';
import path from 'node:path';
import { acquireLedgerFileLock, AcquiredLedgerFileLock } from './LedgerFileLock';
import {
    EngineActivationAuthorization,
    EngineActivationAuthorizationProtocol,
    EngineActivationRevocation,
    EngineActivationRevocationInput,
    EngineActivationTarget
} from './EngineActivationAuthorization';
import { fingerprintDataset } from './DatasetFingerprint';
import { EngineActivationSignatureService } from './EngineActivationSignature';
import { EngineActivationLedgerCheckpointStore } from './EngineActivationLedgerCheckpoint';

interface LedgerBase {
    schemaVersion: '1.0.0';
    sequence: number;
    previousHash: string;
    eventHash: string;
}

export interface EngineActivationAuthorizationLedgerEvent extends LedgerBase {
    eventType: 'authorization';
    authorization: EngineActivationAuthorization;
}

export interface EngineActivationRevocationLedgerEvent extends LedgerBase {
    eventType: 'revocation';
    revocation: EngineActivationRevocation;
}

export type EngineActivationLedgerEvent =
    | EngineActivationAuthorizationLedgerEvent
    | EngineActivationRevocationLedgerEvent;

const ZERO_HASH = '0'.repeat(64);

function lstatIfPresent(filePath: string): fs.Stats | null {
    try { return fs.lstatSync(filePath); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hashEvent(value: Omit<EngineActivationLedgerEvent, 'eventHash'>): string {
    return fingerprintDataset(value);
}

export class EngineActivationAuthorizationLedger {
    constructor(
        private readonly ledgerFilePath: string,
        private readonly signatures?: EngineActivationSignatureService,
        private readonly checkpointStore?: EngineActivationLedgerCheckpointStore
    ) {
        if (typeof ledgerFilePath !== 'string' || !ledgerFilePath.trim()) {
            throw new Error('[EngineActivationAuthorizationLedger] ledgerFilePath é obrigatório.');
        }
    }

    registrarAutorizacao(authorization: EngineActivationAuthorization): EngineActivationAuthorizationLedgerEvent {
        EngineActivationAuthorizationProtocol.verify(authorization);
        if (!this.signatures) throw new Error('[EngineActivationAuthorizationLedger] serviço de assinatura/verificação é obrigatório.');
        const signedAuthorization = this.signatures.assinarAutorizacao(authorization);
        const events = this.lerEventos();
        if (events.some(event => event.eventType === 'authorization' &&
            (event.authorization.authorizationId === authorization.authorizationId ||
             event.authorization.targetHash === authorization.targetHash))) {
            throw new Error('[EngineActivationAuthorizationLedger] authorizationId ou targetHash já registrado; não sobrescrever nem substituir decisão.');
        }
        return this.append({ eventType: 'authorization', authorization: signedAuthorization }) as EngineActivationAuthorizationLedgerEvent;
    }

    registrarRevogacao(
        authorizationId: string,
        input: EngineActivationRevocationInput
    ): EngineActivationRevocationLedgerEvent {
        if (!this.signatures) throw new Error('[EngineActivationAuthorizationLedger] serviço de assinatura/verificação é obrigatório.');
        const events = this.lerEventos();
        const authorizationEvents = events.filter((event): event is EngineActivationAuthorizationLedgerEvent =>
            event.eventType === 'authorization' && event.authorization.authorizationId === authorizationId);
        if (authorizationEvents.length !== 1) {
            throw new Error('[EngineActivationAuthorizationLedger] autorização inexistente ou ambígua para revogação.');
        }
        const authorization = authorizationEvents[0].authorization;
        const revocation = this.signatures.assinarRevogacao(EngineActivationAuthorizationProtocol.revoke(authorization, input));
        if (events.some(event => event.eventType === 'revocation' && event.revocation.revocationId === revocation.revocationId)) {
            throw new Error('[EngineActivationAuthorizationLedger] revocationId já registrado.');
        }
        if (events.some(event => event.eventType === 'revocation' && event.revocation.authorizationId === authorizationId)) {
            throw new Error('[EngineActivationAuthorizationLedger] autorização já possui revogação registrada.');
        }
        return this.append({ eventType: 'revocation', revocation }) as EngineActivationRevocationLedgerEvent;
    }

    exigirAutorizacao(target: EngineActivationTarget, now: string): EngineActivationAuthorization {
        const events = this.lerEventos();
        const targetHash = fingerprintDataset(target);
        const matches = events.filter((event): event is EngineActivationAuthorizationLedgerEvent =>
            event.eventType === 'authorization' && event.authorization.targetHash === targetHash);
        if (matches.length !== 1) {
            throw new Error('[EngineActivationAuthorizationLedger] deve existir exatamente uma autorização para a identidade exata do bundle.');
        }
        const authorization = matches[0].authorization;
        const revocations = events.filter((event): event is EngineActivationRevocationLedgerEvent =>
            event.eventType === 'revocation' && event.revocation.authorizationId === authorization.authorizationId);
        if (revocations.length > 1) {
            throw new Error('[EngineActivationAuthorizationLedger] múltiplas revogações para a mesma autorização; ledger inconsistente.');
        }
        EngineActivationAuthorizationProtocol.assertUsable(
            authorization,
            target,
            now,
            revocations[0]?.revocation
        );
        return authorization;
    }

    listarEventos(): readonly EngineActivationLedgerEvent[] {
        return this.lerEventos().map(event => JSON.parse(JSON.stringify(event)) as EngineActivationLedgerEvent);
    }

    private append(input: { eventType: 'authorization'; authorization: EngineActivationAuthorization } |
        { eventType: 'revocation'; revocation: EngineActivationRevocation }): EngineActivationLedgerEvent {
        const directory = path.dirname(path.resolve(this.ledgerFilePath));
        fs.mkdirSync(directory, { recursive: true });
        const absolutePath = path.resolve(this.ledgerFilePath);
        const lockPath = `${absolutePath}.lock`;
        let lock: AcquiredLedgerFileLock | undefined;
        let ledgerFd: number | undefined;
        try {
            lock = acquireLedgerFileLock(lockPath, { retryIntervalMs: 25, timeoutMs: 5_000 });
            const existingLedger = lstatIfPresent(absolutePath);
            if (existingLedger && (!existingLedger.isFile() || existingLedger.isSymbolicLink())) {
                throw new Error('[EngineActivationAuthorizationLedger] caminho do ledger deve ser arquivo regular, não link simbólico.');
            }
            const events = this.lerEventos();
            if (input.eventType === 'authorization' && events.some(event => event.eventType === 'authorization' &&
                (event.authorization.authorizationId === input.authorization.authorizationId ||
                 event.authorization.targetHash === input.authorization.targetHash))) {
                throw new Error('[EngineActivationAuthorizationLedger] authorizationId ou targetHash já registrado durante append; sem sobrescrita.');
            }
            if (input.eventType === 'revocation' && events.some(event => event.eventType === 'revocation' &&
                (event.revocation.revocationId === input.revocation.revocationId ||
                 event.revocation.authorizationId === input.revocation.authorizationId))) {
                throw new Error('[EngineActivationAuthorizationLedger] revocationId ou autorização já revogada durante append.');
            }
            const previousHash = events.length ? events[events.length - 1].eventHash : ZERO_HASH;
            const base = {
                schemaVersion: '1.0.0' as const,
                sequence: events.length + 1,
                previousHash,
                ...input
            };
            const event = { ...base, eventHash: hashEvent(base) } as EngineActivationLedgerEvent;
            ledgerFd = fs.openSync(absolutePath, 'a', 0o600);
            fs.writeSync(ledgerFd, `${JSON.stringify(event)}\n`, undefined, 'utf8');
            fs.fsyncSync(ledgerFd);
            this.checkpointStore?.validarEAvancar([...events, event]);
            return event;
        } finally {
            if (ledgerFd !== undefined) fs.closeSync(ledgerFd);
            lock?.release();
        }
    }

    private lerEventos(): EngineActivationLedgerEvent[] {
        const absolutePath = path.resolve(this.ledgerFilePath);
        const stat = lstatIfPresent(absolutePath);
        if (!stat) {
            this.checkpointStore?.validarEAvancar([]);
            return [];
        }
        if (!this.signatures) throw new Error('[EngineActivationAuthorizationLedger] serviço de assinatura/verificação é obrigatório para ler ledger existente.');
        if (!stat.isFile() || stat.isSymbolicLink()) {
            throw new Error('[EngineActivationAuthorizationLedger] ledger deve ser arquivo regular, não link simbólico.');
        }
        const content = fs.readFileSync(absolutePath, 'utf8');
        if (!content) {
            this.checkpointStore?.validarEAvancar([]);
            return [];
        }
        if (!content.endsWith('\n')) {
            throw new Error('[EngineActivationAuthorizationLedger] última linha incompleta; ledger corrompido.');
        }
        const lines = content.split('\n').slice(0, -1);
        const events: EngineActivationLedgerEvent[] = [];
        let previousHash = ZERO_HASH;
        for (let index = 0; index < lines.length; index++) {
            let raw: unknown;
            try { raw = JSON.parse(lines[index]); }
            catch { throw new Error(`[EngineActivationAuthorizationLedger] JSON inválido na linha ${index + 1}.`); }
            if (!isRecord(raw) || raw.schemaVersion !== '1.0.0' || raw.sequence !== index + 1 ||
                raw.previousHash !== previousHash || typeof raw.eventHash !== 'string') {
                throw new Error(`[EngineActivationAuthorizationLedger] sequência/cadeia inválida na linha ${index + 1}.`);
            }
            const { eventHash, ...payload } = raw;
            if (hashEvent(payload as Omit<EngineActivationLedgerEvent, 'eventHash'>) !== eventHash) {
                throw new Error(`[EngineActivationAuthorizationLedger] hash inválido na linha ${index + 1}.`);
            }
            if (raw.eventType === 'authorization') {
                EngineActivationAuthorizationProtocol.verify(raw.authorization);
                this.signatures!.verificarAutorizacao(raw.authorization as EngineActivationAuthorization);
                events.push(raw as unknown as EngineActivationAuthorizationLedgerEvent);
            } else if (raw.eventType === 'revocation') {
                const authorizationEvent = events.find((event): event is EngineActivationAuthorizationLedgerEvent =>
                    event.eventType === 'authorization' && event.authorization.authorizationId ===
                    (raw.revocation as Record<string, unknown>)?.authorizationId);
                if (!authorizationEvent) throw new Error(`[EngineActivationAuthorizationLedger] revogação órfã na linha ${index + 1}.`);
                EngineActivationAuthorizationProtocol.verifyRevocation(raw.revocation, authorizationEvent.authorization);
                this.signatures!.verificarRevogacao(raw.revocation as EngineActivationRevocation);
                events.push(raw as unknown as EngineActivationRevocationLedgerEvent);
            } else {
                throw new Error(`[EngineActivationAuthorizationLedger] tipo de evento desconhecido na linha ${index + 1}.`);
            }
            previousHash = eventHash;
        }
        this.checkpointStore?.validarEAvancar(events);
        return events;
    }
}

export default EngineActivationAuthorizationLedger;
