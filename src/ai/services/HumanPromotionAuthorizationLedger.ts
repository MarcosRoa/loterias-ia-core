// ============================================
// CAMINHO: src/ai/services/HumanPromotionAuthorizationLedger.ts
// DATA: 18/11/2026
// MOTIVO: CP-11 introduz persistência auditável das decisões humanas individuais de promoção antes da publicação de pesos.
// RESPONSABILIDADE: Registrar decisões CP-6, encadear eventos por SHA-256, impedir duplicidade, validar integridade e bloquear decisões revogadas.
// INTEGRAÇÕES: HumanPromotionAuthorizationProtocol, DatasetFingerprint, WeightRegistry, WeightPublisher e OfflineTrainingExecutor.
// CONTRATOS: Ledger JSONL append-only; uma aprovação só é utilizável quando a autorização exata está registrada, íntegra e não revogada.
// DEPENDÊNCIAS FUTURAS: Assinatura Ed25519 própria para decisões CP-6, WORM, checkpoint anti-rollback e lock multi-host permanecem extensões futuras.
// RESTRIÇÕES: Não cria decisões humanas, não aprova perfis, não publica pesos e não ativa engines; hash-chain local não autentica identidade civil nem resiste a administrador que controle ledger e filesystem.
// ============================================

import fs from 'node:fs';
import path from 'node:path';
import { acquireLedgerFileLock, AcquiredLedgerFileLock } from './LedgerFileLock';
import { HumanPromotionAuthorization, HumanPromotionAuthorizationProtocol } from './HumanPromotionAuthorization';
import { fingerprintDataset } from './DatasetFingerprint';

interface LedgerBase {
    schemaVersion: '1.0.0';
    sequence: number;
    previousHash: string;
    eventHash: string;
}

export interface HumanPromotionDecisionEvent extends LedgerBase {
    eventType: 'decision';
    authorization: HumanPromotionAuthorization;
}

export interface HumanPromotionRevocation {
    schemaVersion: '1.0.0';
    revocationId: string;
    decisionId: string;
    authorizationHash: string;
    reviewerId: string;
    revokedAt: string;
    rationale: string;
    revocationHash: string;
}

export interface HumanPromotionRevocationEvent extends LedgerBase {
    eventType: 'revocation';
    revocation: HumanPromotionRevocation;
}

export type HumanPromotionAuthorizationLedgerEvent = HumanPromotionDecisionEvent | HumanPromotionRevocationEvent;

const ZERO_HASH = '0'.repeat(64);
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T/;

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function lstatIfPresent(filePath: string): fs.Stats | null {
    try { return fs.lstatSync(filePath); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    }
}

function hashEvent(value: Omit<HumanPromotionAuthorizationLedgerEvent, 'eventHash'>): string {
    return fingerprintDataset(value);
}

function verifyRevocation(value: unknown): asserts value is HumanPromotionRevocation {
    if (!isRecord(value) || value.schemaVersion !== '1.0.0' ||
        typeof value.revocationId !== 'string' || !value.revocationId.trim() ||
        typeof value.decisionId !== 'string' || !value.decisionId.trim() ||
        typeof value.authorizationHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.authorizationHash) ||
        typeof value.reviewerId !== 'string' || !value.reviewerId.trim() ||
        typeof value.rationale !== 'string' || !value.rationale.trim() ||
        typeof value.revokedAt !== 'string' || !ISO_TIMESTAMP.test(value.revokedAt) ||
        !Number.isFinite(Date.parse(value.revokedAt)) || new Date(value.revokedAt).toISOString() !== value.revokedAt ||
        typeof value.revocationHash !== 'string') {
        throw new Error('[HumanPromotionAuthorizationLedger] Revogação inválida.');
    }
    const { revocationHash, ...payload } = value;
    if (fingerprintDataset(payload) !== revocationHash) {
        throw new Error('[HumanPromotionAuthorizationLedger] Hash da revogação inválido.');
    }
}

export class HumanPromotionAuthorizationLedger {
    private readonly lockRetryIntervalMs: number;
    private readonly lockTimeoutMs: number;
    constructor(private readonly ledgerFilePath: string, options: { lockRetryIntervalMs?: number; lockTimeoutMs?: number } = {}) {
        if (typeof ledgerFilePath !== 'string' || !ledgerFilePath.trim()) {
            throw new Error('[HumanPromotionAuthorizationLedger] ledgerFilePath é obrigatório.');
        }
        this.lockRetryIntervalMs = options.lockRetryIntervalMs ?? 25;
        this.lockTimeoutMs = options.lockTimeoutMs ?? 5_000;
        if (!Number.isSafeInteger(this.lockRetryIntervalMs) || this.lockRetryIntervalMs < 1 ||
            !Number.isSafeInteger(this.lockTimeoutMs) || this.lockTimeoutMs < 0) {
            throw new Error('[HumanPromotionAuthorizationLedger] Configuração de espera do lock inválida.');
        }
    }


    registrarDecisao(authorization: HumanPromotionAuthorization): HumanPromotionDecisionEvent {
        HumanPromotionAuthorizationProtocol.verify(authorization);
        if (authorization.schemaVersion !== '1.2.0') {
            throw new Error('[HumanPromotionAuthorizationLedger] Novas decisões exigem schema 1.2.0; autorizações históricas são somente leitura.');
        }
        return this.append({ eventType: 'decision', authorization }) as HumanPromotionDecisionEvent;
    }

    registrarRevogacao(decisionId: string, input: {
        revocationId: string; reviewerId: string; revokedAt: string; rationale: string;
    }): HumanPromotionRevocationEvent {
        if (!decisionId?.trim() || !input?.revocationId?.trim() || !input.reviewerId?.trim() ||
            !input.rationale?.trim() || !ISO_TIMESTAMP.test(input.revokedAt) ||
            !Number.isFinite(Date.parse(input.revokedAt)) || new Date(input.revokedAt).toISOString() !== input.revokedAt) {
            throw new Error('[HumanPromotionAuthorizationLedger] Revogação exige IDs, revisor, justificativa e timestamp ISO canônico.');
        }
        const decisions = this.lerEventos().filter((event): event is HumanPromotionDecisionEvent =>
            event.eventType === 'decision' && event.authorization.decisionId === decisionId);
        if (decisions.length !== 1) {
            throw new Error('[HumanPromotionAuthorizationLedger] Decisão inexistente ou ambígua para revogação.');
        }
        const authorization = decisions[0].authorization;
        if (authorization.status !== 'approved' || authorization.publicationAllowed !== true) {
            throw new Error('[HumanPromotionAuthorizationLedger] Somente aprovação vigente pode ser revogada.');
        }
        const payload = {
            schemaVersion: '1.0.0' as const,
            revocationId: input.revocationId,
            decisionId,
            authorizationHash: authorization.authorizationHash,
            reviewerId: input.reviewerId,
            revokedAt: input.revokedAt,
            rationale: input.rationale
        };
        const revocation: HumanPromotionRevocation = { ...payload, revocationHash: fingerprintDataset(payload) };
        return this.append({ eventType: 'revocation', revocation }) as HumanPromotionRevocationEvent;
    }

    exigirAprovacaoPorChave(key: string): HumanPromotionAuthorization {
        if (typeof key !== 'string' || ![3, 4, 5].includes(key.split('|').length) || key.split('|').some(part => !part.trim()) ||
            (key.split('|').length === 5 && (key.split('|')[0] !== 'supersete' || key.split('|')[1] !== 'all' || !['1m', '3m', '6m'].includes(key.split('|')[4])))) {
            throw new Error('[HumanPromotionAuthorizationLedger] Chave loteria|período|motor[|sorteio-ou-coluna[|filtro-mensal]] inválida.');
        }
        const events = this.lerEventos();
        const revoked = new Set(events.filter((event): event is HumanPromotionRevocationEvent => event.eventType === 'revocation')
            .map(event => event.revocation.decisionId));
        const matches = events.filter((event): event is HumanPromotionDecisionEvent =>
            event.eventType === 'decision' && event.authorization.status === 'approved' &&
            event.authorization.publicationAllowed === true && !revoked.has(event.authorization.decisionId) &&
            (event.authorization.stabilityDecision.lottery === 'duplasena'
                ? `${event.authorization.stabilityDecision.lottery}|${event.authorization.stabilityDecision.period}|${event.authorization.stabilityDecision.engine}|${event.authorization.stabilityDecision.drawNumber}`
                : event.authorization.stabilityDecision.lottery === 'supersete'
                    ? `${event.authorization.stabilityDecision.lottery}|${event.authorization.stabilityDecision.period}|${event.authorization.stabilityDecision.engine}|${event.authorization.stabilityDecision.column}${event.authorization.stabilityDecision.monthlyFilter ? `|${event.authorization.stabilityDecision.monthlyFilter}` : ''}`
                    : `${event.authorization.stabilityDecision.lottery}|${event.authorization.stabilityDecision.period}|${event.authorization.stabilityDecision.engine}`) === key);
        if (matches.length !== 1) {
            throw new Error(`[HumanPromotionAuthorizationLedger] Deve existir exatamente uma aprovação CP-11 vigente para ${key}; encontradas ${matches.length}.`);
        }
        return this.exigirAprovacao(matches[0].authorization);
    }

    exigirAprovacao(authorization: HumanPromotionAuthorization): HumanPromotionAuthorization {
        HumanPromotionAuthorizationProtocol.verify(authorization);
        if (authorization.schemaVersion !== '1.2.0' || authorization.status !== 'approved' || authorization.publicationAllowed !== true) {
            throw new Error('[HumanPromotionAuthorizationLedger] A autorização não é uma aprovação CP-11 utilizável.');
        }
        const events = this.lerEventos();
        const matches = events.filter((event): event is HumanPromotionDecisionEvent =>
            event.eventType === 'decision' && event.authorization.decisionId === authorization.decisionId &&
            event.authorization.authorizationHash === authorization.authorizationHash);
        if (matches.length !== 1) {
            throw new Error('[HumanPromotionAuthorizationLedger] Deve existir exatamente uma decisão registrada para a autorização exata.');
        }
        if (events.some((event): event is HumanPromotionRevocationEvent =>
            event.eventType === 'revocation' && event.revocation.decisionId === authorization.decisionId &&
            event.revocation.authorizationHash === authorization.authorizationHash)) {
            throw new Error('[HumanPromotionAuthorizationLedger] A aprovação humana foi revogada; publicação bloqueada.');
        }
        return JSON.parse(JSON.stringify(matches[0].authorization)) as HumanPromotionAuthorization;
    }

    listarEventos(): readonly HumanPromotionAuthorizationLedgerEvent[] {
        return this.lerEventos().map(event => JSON.parse(JSON.stringify(event)) as HumanPromotionAuthorizationLedgerEvent);
    }

    private lerEventos(): HumanPromotionAuthorizationLedgerEvent[] {
        const absolutePath = path.resolve(this.ledgerFilePath);
        const stat = lstatIfPresent(absolutePath);
        if (!stat) return [];
        if (!stat.isFile() || stat.isSymbolicLink()) {
            throw new Error('[HumanPromotionAuthorizationLedger] Ledger deve ser arquivo regular, sem link simbólico.');
        }
        const content = fs.readFileSync(absolutePath, 'utf8');
        if (!content.endsWith('\n')) throw new Error('[HumanPromotionAuthorizationLedger] Ledger truncado: última linha incompleta.');
        const lines = content.split('\n').slice(0, -1);
        const events: HumanPromotionAuthorizationLedgerEvent[] = [];
        let previousHash = ZERO_HASH;
        for (let index = 0; index < lines.length; index++) {
            let parsed: unknown;
            try { parsed = JSON.parse(lines[index]); }
            catch { throw new Error(`[HumanPromotionAuthorizationLedger] JSON inválido na linha ${index + 1}.`); }
            if (!isRecord(parsed) || parsed.schemaVersion !== '1.0.0' || parsed.sequence !== index + 1 ||
                parsed.previousHash !== previousHash || typeof parsed.eventHash !== 'string' ||
                !/^[a-f0-9]{64}$/.test(parsed.eventHash)) {
                throw new Error(`[HumanPromotionAuthorizationLedger] Cadeia inválida na linha ${index + 1}.`);
            }
            const { eventHash, ...base } = parsed;
            if (hashEvent(base as Omit<HumanPromotionAuthorizationLedgerEvent, 'eventHash'>) !== eventHash) {
                throw new Error(`[HumanPromotionAuthorizationLedger] Hash inválido na linha ${index + 1}.`);
            }
            if (parsed.eventType === 'decision') {
                HumanPromotionAuthorizationProtocol.verify(parsed.authorization);
                if ((parsed.authorization as HumanPromotionAuthorization).schemaVersion !== '1.2.0') {
                    throw new Error('[HumanPromotionAuthorizationLedger] Decisão histórica não pode ser inserida como evento novo.');
                }
            } else if (parsed.eventType === 'revocation') {
                verifyRevocation(parsed.revocation);
            } else {
                throw new Error(`[HumanPromotionAuthorizationLedger] Tipo de evento desconhecido na linha ${index + 1}.`);
            }
            events.push(parsed as unknown as HumanPromotionAuthorizationLedgerEvent);
            previousHash = eventHash as string;
        }
        const decisionIds = new Set<string>();
        const authorizationHashes = new Set<string>();
        const revocationIds = new Set<string>();
        const revokedDecisions = new Set<string>();
        const decisionById = new Map<string, HumanPromotionDecisionEvent>();
        for (const event of events) {
            if (event.eventType === 'decision') {
                if (decisionIds.has(event.authorization.decisionId) || authorizationHashes.has(event.authorization.authorizationHash)) {
                    throw new Error('[HumanPromotionAuthorizationLedger] decisionId ou authorizationHash duplicado.');
                }
                decisionIds.add(event.authorization.decisionId);
                authorizationHashes.add(event.authorization.authorizationHash);
                decisionById.set(event.authorization.decisionId, event);
            } else {
                if (!decisionIds.has(event.revocation.decisionId) || revocationIds.has(event.revocation.revocationId) ||
                    revokedDecisions.has(event.revocation.decisionId)) {
                    throw new Error('[HumanPromotionAuthorizationLedger] Revogação órfã ou duplicada.');
                }
                const target = decisionById.get(event.revocation.decisionId);
                if (!target || target.authorization.authorizationHash !== event.revocation.authorizationHash) {
                    throw new Error('[HumanPromotionAuthorizationLedger] Revogação não corresponde ao hash da decisão.');
                }
                revocationIds.add(event.revocation.revocationId);
                revokedDecisions.add(event.revocation.decisionId);
            }
        }
        return events;
    }

    private append(input: { eventType: 'decision'; authorization: HumanPromotionAuthorization } |
        { eventType: 'revocation'; revocation: HumanPromotionRevocation }): HumanPromotionAuthorizationLedgerEvent {
        const absolutePath = path.resolve(this.ledgerFilePath);
        fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
        const lockPath = `${absolutePath}.lock`;
        let lock: AcquiredLedgerFileLock | undefined;
        let ledgerFd: number | undefined;
        try {
            lock = acquireLedgerFileLock(lockPath, { retryIntervalMs: this.lockRetryIntervalMs, timeoutMs: this.lockTimeoutMs });
            const existing = this.lerEventos();
            if (input.eventType === 'decision' && existing.some(event => event.eventType === 'decision' &&
                (event.authorization.decisionId === input.authorization.decisionId ||
                 event.authorization.authorizationHash === input.authorization.authorizationHash))) {
                throw new Error('[HumanPromotionAuthorizationLedger] decisionId/autorização já registrada; sem sobrescrita.');
            }
            if (input.eventType === 'revocation' && existing.some(event => event.eventType === 'revocation' &&
                (event.revocation.revocationId === input.revocation.revocationId || event.revocation.decisionId === input.revocation.decisionId))) {
                throw new Error('[HumanPromotionAuthorizationLedger] revogação já registrada para esta decisão.');
            }
            if (input.eventType === 'revocation' && !existing.some(event => event.eventType === 'decision' &&
                event.authorization.decisionId === input.revocation.decisionId &&
                event.authorization.authorizationHash === input.revocation.authorizationHash)) {
                throw new Error('[HumanPromotionAuthorizationLedger] Revogação não corresponde a uma decisão registrada.');
            }
            const previousHash = existing.length ? existing[existing.length - 1].eventHash : ZERO_HASH;
            const base = { schemaVersion: '1.0.0' as const, sequence: existing.length + 1, previousHash, ...input };
            const event = { ...base, eventHash: hashEvent(base) } as HumanPromotionAuthorizationLedgerEvent;
            ledgerFd = fs.openSync(absolutePath, 'a', 0o600);
            fs.writeSync(ledgerFd, `${JSON.stringify(event)}\n`, undefined, 'utf8');
            fs.fsyncSync(ledgerFd);
            if (process.platform !== 'win32') {
                const directoryFd = fs.openSync(path.dirname(absolutePath), 'r');
                try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
            }
            return event;
        } catch (error) {
            throw error;
        } finally {
            if (ledgerFd !== undefined) fs.closeSync(ledgerFd);
            lock?.release();
        }
    }
}
