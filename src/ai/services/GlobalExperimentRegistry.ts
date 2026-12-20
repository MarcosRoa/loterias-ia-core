// ============================================
// CAMINHO: src/ai/services/GlobalExperimentRegistry.ts
// DATA: 10/11/2026
// MOTIVO: Registrar campanhas globalmente e aplicar controle FWER entre execuções pré-registradas.
// ============================================
// IMPLEMENTA:
// - Registro prévio da família de hipóteses antes do treinamento.
// - Ledger NDJSON append-only com encadeamento SHA-256 e lock exclusivo.
// - Gasto de alfa por campanha e correção Holm dentro de cada família.
// - Detecção de repetição da linhagem loteria/período/motor.
// - Registro dos p-values brutos, decisões globais e resultados por hipótese.
// - Inclusão conservadora de hipóteses failed/skipped como p=1.
// - Compatibilidade de leitura com eventos legados sem metadados de multiplicidade.
// ============================================

import fs from 'node:fs';
import path from 'node:path';
import { fingerprintDataset } from './DatasetFingerprint';
import { FrozenHypothesisFamilyManifest, verifyFrozenHypothesisFamily } from './HypothesisFamilyStore';
import {
    DEFAULT_GLOBAL_ALPHA,
    GlobalCampaignAllocation,
    GlobalHypothesisDecision,
    GlobalMultiplicityController,
    GlobalPValueInput
} from './GlobalMultiplicityController';

export interface GlobalExperimentRegistrationInput {
    experimentId: string;
    runId: string;
    registeredAt: string;
    hypothesisFamily: FrozenHypothesisFamilyManifest;
    algorithmFingerprint: string;
    configurationFingerprint: string;
    preRegistration: string;
}

export interface GlobalExperimentResultInput {
    key: string;
    status: 'completed' | 'failed' | 'skipped';
    pValueRaw: number | null;
    pValueAdjusted: number | null;
    liftPerDraw: number | null;
}

interface StoredGlobalExperimentResult extends GlobalExperimentResultInput {
    campaignAdjustedPValue: number;
    globalAdjustedPValue: number;
    globallySignificant: boolean;
}

interface RegistrationPayload {
    experimentId: string;
    runId: string;
    registeredAt: string;
    familyId: string;
    familyHash: string;
    referenceDate: string;
    hypothesisKeys: string[];
    lineageKeys: string[];
    algorithmFingerprint: string;
    configurationFingerprint: string;
    preRegistration: string;
    /** Ausente somente em eventos legados anteriores ao Pacote 009. */
    globalMultiplicity?: GlobalCampaignAllocation;
}

interface CompletionPayload {
    experimentId: string;
    runId: string;
    completedAt: string;
    results: StoredGlobalExperimentResult[];
    globalDecisions?: GlobalHypothesisDecision[];
}

interface LedgerEvent<TPayload> {
    sequence: number;
    type: 'registered' | 'completed';
    recordedAt: string;
    previousEventHash: string | null;
    payload: TPayload;
    eventHash: string;
}

type AnyLedgerEvent = LedgerEvent<RegistrationPayload> | LedgerEvent<CompletionPayload>;

export interface GlobalExperimentRegistrationResult {
    experimentId: string;
    runId: string;
    repeatedLineageKeys: string[];
    automaticPromotionAllowed: boolean;
    reason: string | null;
    globalMultiplicity: GlobalCampaignAllocation;
    ledgerPath: string;
}

export interface GlobalExperimentCompletionResult {
    experimentId: string;
    runId: string;
    globalMultiplicity: GlobalCampaignAllocation;
    decisions: GlobalHypothesisDecision[];
    globallySignificantCount: number;
}

export interface GlobalExperimentAttempt {
    registration: RegistrationPayload;
    completion: CompletionPayload | null;
    repeatedLineageKeys: string[];
    automaticPromotionAllowed: boolean;
}

const HASH_PATTERN = /^[a-f0-9]{64}$/i;

function assertTimestamp(value: string, field: string): void {
    if (typeof value !== 'string' || !value.includes('T') || Number.isNaN(Date.parse(value)) ||
        new Date(value).toISOString() !== value) {
        throw new Error(`[GlobalExperimentRegistry] ${field} deve ser timestamp ISO-8601 canônico.`);
    }
}

function assertFingerprint(value: string, field: string): void {
    if (typeof value !== 'string' || !HASH_PATTERN.test(value)) {
        throw new Error(`[GlobalExperimentRegistry] ${field} deve ser SHA-256 hexadecimal.`);
    }
}

function eventHash(event: Omit<AnyLedgerEvent, 'eventHash'>): string {
    return fingerprintDataset(event);
}

function validatePValue(value: number | null, field: string): void {
    if (value !== null && (!Number.isFinite(value) || value < 0 || value > 1)) {
        throw new Error(`[GlobalExperimentRegistry] ${field} deve estar entre 0 e 1 ou ser null.`);
    }
}

export class GlobalExperimentRegistry {
    private readonly ledgerPath: string;

    constructor(
        rootDirectory = path.join(process.cwd(), 'artifacts', 'experiments'),
        private readonly globalAlphaTarget = DEFAULT_GLOBAL_ALPHA
    ) {
        if (!Number.isFinite(globalAlphaTarget) || globalAlphaTarget <= 0 || globalAlphaTarget >= 1) {
            throw new Error('[GlobalExperimentRegistry] globalAlphaTarget deve estar entre 0 e 1.');
        }
        this.ledgerPath = path.join(rootDirectory, 'global-experiment-ledger.ndjson');
    }

    getPath(): string {
        return this.ledgerPath;
    }

    private readEvents(): AnyLedgerEvent[] {
        if (!fs.existsSync(this.ledgerPath)) return [];
        const raw = fs.readFileSync(this.ledgerPath, 'utf8');
        if (!raw.trim()) return [];
        const lines = raw.split(/\r?\n/).filter(Boolean);
        const events: AnyLedgerEvent[] = [];
        let previousHash: string | null = null;

        for (let index = 0; index < lines.length; index += 1) {
            let parsed: AnyLedgerEvent;
            try {
                parsed = JSON.parse(lines[index]) as AnyLedgerEvent;
            } catch {
                throw new Error(`[GlobalExperimentRegistry] Linha ${index + 1} do ledger não contém JSON válido.`);
            }
            if (!parsed || parsed.sequence !== index + 1 ||
                (parsed.type !== 'registered' && parsed.type !== 'completed') ||
                parsed.previousEventHash !== previousHash || !HASH_PATTERN.test(parsed.eventHash)) {
                throw new Error(`[GlobalExperimentRegistry] Encadeamento inválido no evento ${index + 1}.`);
            }
            const { eventHash: suppliedHash, ...unsigned } = parsed;
            const calculated = eventHash(unsigned as Omit<AnyLedgerEvent, 'eventHash'>);
            if (calculated !== suppliedHash) {
                throw new Error(`[GlobalExperimentRegistry] Hash do evento ${index + 1} não confere.`);
            }
            assertTimestamp(parsed.recordedAt, `recordedAt(evento ${index + 1})`);
            previousHash = suppliedHash;
            events.push(parsed);
        }
        this.validateLedgerSemantics(events);
        return events;
    }

    /** Recalcula alocações e decisões para detectar ledgers com hashes refeitos, mas sem coerência estatística. */
    private validateLedgerSemantics(events: readonly AnyLedgerEvent[]): void {
        const registrations = new Map<string, { payload: RegistrationPayload; sequence: number }>();
        const completed = new Set<string>();
        let registrationOrdinal = 0;
        let globalAlphaTarget: number | null = null;

        for (const event of events) {
            if (event.type === 'registered') {
                registrationOrdinal += 1;
                const payload = event.payload as RegistrationPayload;
                if (!payload || typeof payload.experimentId !== 'string' || !payload.experimentId ||
                    typeof payload.runId !== 'string' || !payload.runId ||
                    registrations.has(payload.experimentId) ||
                    [...registrations.values()].some(item => item.payload.runId === payload.runId) ||
                    !Array.isArray(payload.hypothesisKeys) || payload.hypothesisKeys.length === 0 ||
                    new Set(payload.hypothesisKeys).size !== payload.hypothesisKeys.length ||
                    payload.hypothesisKeys.some(key => typeof key !== 'string' || !key.trim()) ||
                    [...payload.hypothesisKeys].sort().some((key, index) => key !== payload.hypothesisKeys[index]) ||
                    !Array.isArray(payload.lineageKeys) || new Set(payload.lineageKeys).size !== payload.lineageKeys.length ||
                    payload.lineageKeys.some(key => typeof key !== 'string' || !key.trim()) ||
                    JSON.stringify([...new Set(payload.hypothesisKeys)]) !== JSON.stringify(payload.lineageKeys)) {
                    throw new Error(`[GlobalExperimentRegistry] Registro semanticamente inválido no evento ${event.sequence}.`);
                }
                assertTimestamp(payload.registeredAt, `registeredAt(${payload.experimentId})`);
                if (payload.registeredAt !== event.recordedAt) {
                    throw new Error(`[GlobalExperimentRegistry] recordedAt diverge de registeredAt em ${payload.experimentId}.`);
                }
                assertFingerprint(payload.familyHash, `familyHash(${payload.experimentId})`);
                assertFingerprint(payload.algorithmFingerprint, `algorithmFingerprint(${payload.experimentId})`);
                assertFingerprint(payload.configurationFingerprint, `configurationFingerprint(${payload.experimentId})`);
                if (payload.globalMultiplicity) {
                    const allocation = payload.globalMultiplicity;
                    if (globalAlphaTarget !== null && Math.abs(globalAlphaTarget - allocation.globalAlphaTarget) > 1e-12) {
                        throw new Error('[GlobalExperimentRegistry] O ledger contém políticas globais de alfa conflitantes.');
                    }
                    globalAlphaTarget = allocation.globalAlphaTarget;
                    const expected = GlobalMultiplicityController.allocateCampaignAlpha(
                        registrationOrdinal, allocation.globalAlphaTarget, payload.hypothesisKeys.length
                    );
                    if (allocation.protocol !== expected.protocol || allocation.campaignIndex !== expected.campaignIndex ||
                        allocation.familySize !== expected.familySize ||
                        typeof allocation.globalAlphaTarget !== 'number' || !Number.isFinite(allocation.globalAlphaTarget) ||
                        typeof allocation.campaignAlpha !== 'number' || !Number.isFinite(allocation.campaignAlpha) ||
                        Math.abs(allocation.globalAlphaTarget - expected.globalAlphaTarget) > 1e-12 ||
                        Math.abs(allocation.campaignAlpha - expected.campaignAlpha) > 1e-12) {
                        throw new Error(`[GlobalExperimentRegistry] Alocação de multiplicidade inconsistente em ${payload.experimentId}.`);
                    }
                }
                registrations.set(payload.experimentId, { payload, sequence: event.sequence });
                continue;
            }

            const payload = event.payload as CompletionPayload;
            const registration = registrations.get(payload?.experimentId);
            if (!registration || registration.sequence >= event.sequence ||
                registration.payload.runId !== payload.runId || completed.has(payload.experimentId) ||
                !Array.isArray(payload.results)) {
                throw new Error(`[GlobalExperimentRegistry] Conclusão sem registro correspondente ou duplicada no evento ${event.sequence}.`);
            }
            assertTimestamp(payload.completedAt, `completedAt(${payload.experimentId})`);
            if (payload.completedAt !== event.recordedAt) {
                throw new Error(`[GlobalExperimentRegistry] recordedAt diverge de completedAt em ${payload.experimentId}.`);
            }
            const expectedKeys = registration.payload.hypothesisKeys;
            const actualKeys = payload.results.map(item => item?.key).sort();
            if (actualKeys.length !== expectedKeys.length || actualKeys.some((key, index) => key !== expectedKeys[index]) ||
                new Set(actualKeys).size !== actualKeys.length) {
                throw new Error(`[GlobalExperimentRegistry] Resultados da conclusão não correspondem à família de ${payload.experimentId}.`);
            }
            for (const result of payload.results) {
                if (!result || !['completed', 'failed', 'skipped'].includes(result.status)) {
                    throw new Error(`[GlobalExperimentRegistry] Status de resultado inválido em ${payload.experimentId}.`);
                }
                validatePValue(result.pValueRaw, `pValueRaw(${result.key})`);
                validatePValue(result.pValueAdjusted, `pValueAdjusted(${result.key})`);
                if (result.liftPerDraw !== null && !Number.isFinite(result.liftPerDraw)) {
                    throw new Error(`[GlobalExperimentRegistry] liftPerDraw inválido em ${result.key}.`);
                }
            }

            const allocation = registration.payload.globalMultiplicity;
            if (allocation) {
                if (!Array.isArray(payload.globalDecisions)) {
                    throw new Error(`[GlobalExperimentRegistry] Decisões globais ausentes em ${payload.experimentId}.`);
                }
                const expectedDecisions = GlobalMultiplicityController.adjustHolm(payload.results.map(result => ({
                    key: result.key, status: result.status, pValueRaw: result.pValueRaw
                })), allocation);
                if (fingerprintDataset(payload.globalDecisions) !== fingerprintDataset(expectedDecisions)) {
                    throw new Error(`[GlobalExperimentRegistry] Decisões globais não podem ser reproduzidas em ${payload.experimentId}.`);
                }
                const decisions = new Map(expectedDecisions.map(decision => [decision.key, decision]));
                for (const result of payload.results as StoredGlobalExperimentResult[]) {
                    const decision = decisions.get(result.key)!;
                    if (typeof result.campaignAdjustedPValue !== 'number' ||
                        Math.abs(result.campaignAdjustedPValue - decision.campaignAdjustedPValue) > 1e-12 ||
                        typeof result.globalAdjustedPValue !== 'number' ||
                        Math.abs(result.globalAdjustedPValue - decision.globalAdjustedPValue) > 1e-12 ||
                        result.globallySignificant !== decision.globallySignificant) {
                        throw new Error(`[GlobalExperimentRegistry] Resultado armazenado diverge da decisão recalculada em ${result.key}.`);
                    }
                }
            } else if (payload.globalDecisions !== undefined || payload.results.some(result =>
                Object.prototype.hasOwnProperty.call(result, 'campaignAdjustedPValue') ||
                Object.prototype.hasOwnProperty.call(result, 'globalAdjustedPValue') ||
                Object.prototype.hasOwnProperty.call(result, 'globallySignificant'))) {
                throw new Error(`[GlobalExperimentRegistry] Evento legado contém campos globais sem alocação em ${payload.experimentId}.`);
            }
            completed.add(payload.experimentId);
        }
    }

    private withExclusiveLock<T>(operation: (events: AnyLedgerEvent[]) => T): T {
        fs.mkdirSync(path.dirname(this.ledgerPath), { recursive: true });
        const lockPath = `${this.ledgerPath}.lock`;
        let lockDescriptor: number;
        try {
            lockDescriptor = fs.openSync(lockPath, 'wx', 0o600);
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'EEXIST') {
                throw new Error('[GlobalExperimentRegistry] Outra operação está gravando o ledger; aguarde a conclusão e tente novamente.');
            }
            throw error;
        }
        try {
            return operation(this.readEvents());
        } finally {
            fs.closeSync(lockDescriptor);
            try { fs.unlinkSync(lockPath); } catch { /* limpeza best effort */ }
        }
    }

    private appendUnlocked<TPayload>(
        events: readonly AnyLedgerEvent[],
        type: 'registered' | 'completed',
        recordedAt: string,
        payload: TPayload
    ): void {
        assertTimestamp(recordedAt, 'recordedAt');
        const previousEventHash = events.length ? events[events.length - 1].eventHash : null;
        const unsigned = {
            sequence: events.length + 1,
            type,
            recordedAt,
            previousEventHash,
            payload
        };
        const next = { ...unsigned, eventHash: eventHash(unsigned as Omit<AnyLedgerEvent, 'eventHash'>) };
        const descriptor = fs.openSync(this.ledgerPath, 'a', 0o600);
        try {
            fs.writeSync(descriptor, `${JSON.stringify(next)}\n`, undefined, 'utf8');
            fs.fsyncSync(descriptor);
        } finally {
            fs.closeSync(descriptor);
        }
    }

    registerBeforeTraining(input: GlobalExperimentRegistrationInput): GlobalExperimentRegistrationResult {
        if (!input || typeof input !== 'object') throw new Error('[GlobalExperimentRegistry] Pré-registro ausente.');
        const experimentId = String(input.experimentId ?? '').trim();
        const runId = String(input.runId ?? '').trim();
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,127}$/.test(experimentId)) {
            throw new Error('[GlobalExperimentRegistry] experimentId deve ser identificador estável de 3 a 128 caracteres.');
        }
        if (!runId) throw new Error('[GlobalExperimentRegistry] runId é obrigatório.');
        assertTimestamp(input.registeredAt, 'registeredAt');
        verifyFrozenHypothesisFamily(input.hypothesisFamily);
        assertFingerprint(input.algorithmFingerprint, 'algorithmFingerprint');
        assertFingerprint(input.configurationFingerprint, 'configurationFingerprint');
        if (typeof input.preRegistration !== 'string' || input.preRegistration.trim().length < 20) {
            throw new Error('[GlobalExperimentRegistry] preRegistration precisa descrever a hipótese e o plano antes do treinamento (mínimo 20 caracteres).');
        }

        return this.withExclusiveLock(events => {
            const registrations = events.filter(event => event.type === 'registered') as Array<LedgerEvent<RegistrationPayload>>;
            if (registrations.some(event => event.payload.experimentId === experimentId || event.payload.runId === runId)) {
                throw new Error(`[GlobalExperimentRegistry] experimentId ou runId já registrado: ${experimentId}/${runId}.`);
            }

            const hypothesisKeys = input.hypothesisFamily.hypotheses.map(item => item.key).sort();
            const lineageKeys = [...new Set(hypothesisKeys)];
            const previousLineages = new Set(registrations.flatMap(event => event.payload.lineageKeys));
            const repeatedLineageKeys = lineageKeys.filter(key => previousLineages.has(key));
            const existingAlphaTargets = registrations
                .map(event => event.payload.globalMultiplicity?.globalAlphaTarget)
                .filter((value): value is number => typeof value === 'number');
            if (existingAlphaTargets.some(value => Math.abs(value - this.globalAlphaTarget) > 1e-12)) {
                throw new Error('[GlobalExperimentRegistry] O ledger já utiliza outro globalAlphaTarget; não altere a política no meio da sequência.');
            }
            const globalMultiplicity = GlobalMultiplicityController.allocateCampaignAlpha(
                registrations.length + 1,
                this.globalAlphaTarget,
                hypothesisKeys.length
            );
            const payload: RegistrationPayload = {
                experimentId,
                runId,
                registeredAt: input.registeredAt,
                familyId: input.hypothesisFamily.familyId,
                familyHash: input.hypothesisFamily.familyHash,
                referenceDate: input.hypothesisFamily.referenceDate,
                hypothesisKeys,
                lineageKeys,
                algorithmFingerprint: input.algorithmFingerprint.toLowerCase(),
                configurationFingerprint: input.configurationFingerprint.toLowerCase(),
                preRegistration: input.preRegistration.trim(),
                globalMultiplicity
            };
            this.appendUnlocked(events, 'registered', input.registeredAt, payload);

            return {
                experimentId,
                runId,
                repeatedLineageKeys,
                automaticPromotionAllowed: repeatedLineageKeys.length === 0,
                reason: repeatedLineageKeys.length
                    ? `Nova tentativa em linhagem já testada (${repeatedLineageKeys.join(', ')}); promoção automática permanece bloqueada.`
                    : null,
                globalMultiplicity,
                ledgerPath: this.ledgerPath
            };
        });
    }

    completeAttempt(input: {
        experimentId: string;
        runId: string;
        completedAt: string;
        results: GlobalExperimentResultInput[];
    }): GlobalExperimentCompletionResult {
        if (!input || typeof input !== 'object') throw new Error('[GlobalExperimentRegistry] Conclusão ausente.');
        assertTimestamp(input.completedAt, 'completedAt');
        return this.withExclusiveLock(events => {
            const registrations = events.filter(event => event.type === 'registered') as Array<LedgerEvent<RegistrationPayload>>;
            const registration = registrations.find(event =>
                event.payload.experimentId === input.experimentId && event.payload.runId === input.runId
            );
            if (!registration) throw new Error('[GlobalExperimentRegistry] Tentativa não foi pré-registrada.');
            if (events.some(event => event.type === 'completed' &&
                (event.payload as CompletionPayload).experimentId === input.experimentId)) {
                throw new Error(`[GlobalExperimentRegistry] Tentativa já concluída: ${input.experimentId}.`);
            }
            if (!Array.isArray(input.results)) throw new Error('[GlobalExperimentRegistry] results deve ser uma lista.');
            const expectedKeys = [...registration.payload.hypothesisKeys].sort();
            const actualKeys = input.results.map(item => item.key).sort();
            if (expectedKeys.length !== actualKeys.length || expectedKeys.some((key, index) => key !== actualKeys[index])) {
                throw new Error('[GlobalExperimentRegistry] Resultados não cobrem exatamente as hipóteses pré-registradas.');
            }

            const seen = new Set<string>();
            const results = input.results.map(item => {
                if (!item || typeof item.key !== 'string' || seen.has(item.key) ||
                    !['completed', 'failed', 'skipped'].includes(item.status)) {
                    throw new Error('[GlobalExperimentRegistry] Resultado inválido ou duplicado.');
                }
                seen.add(item.key);
                validatePValue(item.pValueRaw, `pValueRaw(${item.key})`);
                validatePValue(item.pValueAdjusted, `pValueAdjusted(${item.key})`);
                if (item.liftPerDraw !== null && !Number.isFinite(item.liftPerDraw)) {
                    throw new Error(`[GlobalExperimentRegistry] liftPerDraw inválido em ${item.key}.`);
                }
                return { ...item };
            }).sort((a, b) => a.key.localeCompare(b.key));

            const allocation = registration.payload.globalMultiplicity;
            if (!allocation) {
                throw new Error('[GlobalExperimentRegistry] Tentativa legada sem alocação global de alfa; não pode ser promovida automaticamente.');
            }
            const pValues: GlobalPValueInput[] = results.map(item => ({
                key: item.key,
                status: item.status,
                pValueRaw: item.pValueRaw
            }));
            const globalDecisions = GlobalMultiplicityController.adjustHolm(pValues, allocation);
            const decisionsByKey = new Map(globalDecisions.map(item => [item.key, item]));
            const storedResults: StoredGlobalExperimentResult[] = results.map(item => {
                const decision = decisionsByKey.get(item.key)!;
                return {
                    ...item,
                    campaignAdjustedPValue: decision.campaignAdjustedPValue,
                    globalAdjustedPValue: decision.globalAdjustedPValue,
                    globallySignificant: decision.globallySignificant
                };
            });

            this.appendUnlocked(events, 'completed', input.completedAt, {
                experimentId: input.experimentId,
                runId: input.runId,
                completedAt: input.completedAt,
                results: storedResults,
                globalDecisions
            });

            return {
                experimentId: input.experimentId,
                runId: input.runId,
                globalMultiplicity: allocation,
                decisions: globalDecisions,
                globallySignificantCount: globalDecisions.filter(item => item.globallySignificant).length
            };
        });
    }

    listAttempts(): GlobalExperimentAttempt[] {
        const events = this.readEvents();
        const registrations = events.filter(event => event.type === 'registered') as Array<LedgerEvent<RegistrationPayload>>;
        const completions = events.filter(event => event.type === 'completed') as Array<LedgerEvent<CompletionPayload>>;
        const seenLineages = new Set<string>();
        return registrations.map(event => {
            const repeatedLineageKeys = event.payload.lineageKeys.filter(key => seenLineages.has(key));
            event.payload.lineageKeys.forEach(key => seenLineages.add(key));
            return {
                registration: event.payload,
                completion: completions.find(item => item.payload.experimentId === event.payload.experimentId)?.payload ?? null,
                repeatedLineageKeys,
                automaticPromotionAllowed: repeatedLineageKeys.length === 0
            };
        });
    }

    verifyIntegrity(): { valid: true; events: number; attempts: number; completed: number } {
        const events = this.readEvents();
        return {
            valid: true,
            events: events.length,
            attempts: events.filter(event => event.type === 'registered').length,
            completed: events.filter(event => event.type === 'completed').length
        };
    }
}
