// ============================================
// CAMINHO: src/ai/services/LearningCurveRegistry.ts
// DATA: 10/11/2026
// MOTIVO: Persistir o pré-registro, a execução e os relatórios das curvas de aprendizado exploratórias.
// ============================================
// IMPLEMENTA:
// - Pré-registro obrigatório antes de executar callbacks de treinamento/avaliação.
// - Ledger NDJSON com encadeamento SHA-256, gravação exclusiva e validação semântica.
// - Persistência atômica dos relatórios e verificação do hash do artefato.
// - Detecção e rastreamento do reuso do mesmo bloco exploratório por perfil.
// - Registro de execuções concluídas, falhas e pré-registros interrompidos.
// - Bloqueio explícito de elegibilidade para promoção e confirmação estatística.
// ============================================

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fingerprintDataset } from './DatasetFingerprint';
import {
    LearningCurveEvaluator,
    LearningCurveInput,
    LearningCurvePlanManifest,
    LearningCurveReport,
    verifyLearningCurvePlanManifest
} from './LearningCurveEvaluator';

interface RegistrationPayload {
    analysisId: string;
    registeredAt: string;
    plan: LearningCurvePlanManifest;
    reusedValidationDataset: boolean;
    previousAnalysisIdsUsingValidation: string[];
}

interface CompletionPayload {
    analysisId: string;
    completedAt: string;
    reportFile: string;
    reportHash: string;
    evidenceClass: 'exploratory-only';
    promotionEligible: false;
    pointsCount: number;
}

interface FailurePayload {
    analysisId: string;
    failedAt: string;
    errorCode: string;
}

interface LedgerEvent<TPayload> {
    sequence: number;
    type: 'registered' | 'completed' | 'failed';
    recordedAt: string;
    previousEventHash: string | null;
    payload: TPayload;
    eventHash: string;
}

type AnyLedgerEvent = LedgerEvent<RegistrationPayload> | LedgerEvent<CompletionPayload> | LedgerEvent<FailurePayload>;

export interface LearningCurveRegistrationResult {
    analysisId: string;
    planHash: string;
    registeredAt: string;
    ledgerSequence: number;
    ledgerEventHash: string;
    reusedValidationDataset: boolean;
    previousAnalysisIdsUsingValidation: string[];
    promotionEligible: false;
    ledgerPath: string;
}

export interface LearningCurveCompletionResult {
    analysisId: string;
    completedAt: string;
    reportHash: string;
    reportPath: string;
    ledgerSequence: number;
    ledgerEventHash: string;
    promotionEligible: false;
}

export interface LearningCurveFailureResult {
    analysisId: string;
    failedAt: string;
    errorCode: string;
    ledgerSequence: number;
    ledgerEventHash: string;
}

export interface LearningCurveAttempt {
    registration: RegistrationPayload;
    completion: CompletionPayload | null;
    failure: FailurePayload | null;
    pending: boolean;
}

export interface LearningCurveExecutionResult {
    registration: LearningCurveRegistrationResult;
    report: LearningCurveReport;
    completion: LearningCurveCompletionResult;
}

export interface LearningCurveRegistryIntegrity {
    valid: true;
    events: number;
    attempts: number;
    completed: number;
    failed: number;
    pending: number;
    reusedValidationPlans: number;
}

const HASH_PATTERN = /^[a-f0-9]{64}$/i;
const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,127}$/;

function assertTimestamp(value: string, field: string): void {
    if (typeof value !== 'string' || !value.includes('T') || Number.isNaN(Date.parse(value)) ||
        new Date(value).toISOString() !== value) {
        throw new Error(`[LearningCurveRegistry] ${field} deve ser timestamp ISO-8601 canônico.`);
    }
}

function eventHash(event: Omit<AnyLedgerEvent, 'eventHash'>): string {
    return fingerprintDataset(event);
}

function assertReportMatchesPlan(report: LearningCurveReport, plan: LearningCurvePlanManifest): void {
    if (!report || report.schemaVersion !== '1.0.0' || report.analysisId !== plan.analysisId ||
        report.profileKey !== plan.profileKey || report.createdAt !== plan.createdAt ||
        report.planHash !== plan.planHash || report.preRegistration !== plan.preRegistration ||
        report.algorithmFingerprint !== plan.algorithmFingerprint ||
        report.configurationFingerprint !== plan.configurationFingerprint ||
        fingerprintDataset(report.context) !== fingerprintDataset(plan.context) ||
        fingerprintDataset(report.chanceBaseline) !== fingerprintDataset(plan.chanceBaseline) ||
        report.evidenceClass !== 'exploratory-only' || report.promotionEligible !== false ||
        report.evaluationProtocol !== 'expanding-window' ||
        report.developmentDatasetHash !== plan.developmentDatasetHash ||
        report.exploratoryValidationDatasetHash !== plan.exploratoryValidationDatasetHash ||
        JSON.stringify(report.trainingSizes) !== JSON.stringify(plan.trainingSizes) ||
        !Array.isArray(report.points) || report.points.length !== plan.trainingSizes.length ||
        report.points.some((point, index) => point.trainingUnits !== plan.trainingSizes[index] ||
            point.validationDatasetHash !== plan.exploratoryValidationDatasetHash ||
            point.validationUnits !== plan.exploratoryValidationUnits ||
            point.validationRecords !== plan.exploratoryValidationRecords ||
            point.validationStartDate !== plan.exploratoryValidationStartDate ||
            point.validationEndDate !== plan.exploratoryValidationEndDate ||
            point.evaluatedDraws !== plan.exploratoryValidationRecords ||
            !HASH_PATTERN.test(point.trainingDatasetHash) || !HASH_PATTERN.test(point.modelHash) ||
            !Number.isFinite(point.meanHits) || !Number.isFinite(point.descriptiveLiftPerDraw))) {
        throw new Error('[LearningCurveRegistry] O relatório não corresponde ao plano pré-registrado ou não está marcado como exploratório.');
    }
    const expectedReportHash = fingerprintDataset(report);
    if (!HASH_PATTERN.test(expectedReportHash)) {
        throw new Error('[LearningCurveRegistry] Não foi possível calcular o fingerprint do relatório.');
    }
}

export class LearningCurveRegistry {
    private readonly ledgerPath: string;
    private readonly reportsDirectory: string;

    constructor(rootDirectory = path.join(process.cwd(), 'artifacts', 'learning-curves')) {
        this.ledgerPath = path.join(rootDirectory, 'learning-curve-ledger.ndjson');
        this.reportsDirectory = path.join(rootDirectory, 'reports');
    }

    getLedgerPath(): string {
        return this.ledgerPath;
    }

    getReportsDirectory(): string {
        return this.reportsDirectory;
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
                throw new Error(`[LearningCurveRegistry] Linha ${index + 1} do ledger não contém JSON válido.`);
            }
            if (!parsed || parsed.sequence !== index + 1 ||
                !['registered', 'completed', 'failed'].includes(parsed.type) ||
                parsed.previousEventHash !== previousHash || !HASH_PATTERN.test(parsed.eventHash)) {
                throw new Error(`[LearningCurveRegistry] Encadeamento inválido no evento ${index + 1}.`);
            }
            const { eventHash: suppliedHash, ...unsigned } = parsed;
            const calculatedHash = eventHash(unsigned as Omit<AnyLedgerEvent, 'eventHash'>);
            if (calculatedHash !== suppliedHash) {
                throw new Error(`[LearningCurveRegistry] Hash do evento ${index + 1} não confere.`);
            }
            assertTimestamp(parsed.recordedAt, `recordedAt(evento ${index + 1})`);
            previousHash = suppliedHash;
            events.push(parsed);
        }
        this.validateLedgerSemantics(events);
        return events;
    }

    private validateLedgerSemantics(events: readonly AnyLedgerEvent[]): void {
        const registrations = new Map<string, RegistrationPayload>();
        const terminal = new Set<string>();
        for (const event of events) {
            if (event.type === 'registered') {
                const payload = event.payload as RegistrationPayload;
                if (!payload || typeof payload.analysisId !== 'string' || !ID_PATTERN.test(payload.analysisId) ||
                    registrations.has(payload.analysisId) || payload.registeredAt !== event.recordedAt ||
                    !verifyLearningCurvePlanManifest(payload.plan) || payload.plan.analysisId !== payload.analysisId ||
                    payload.plan.createdAt !== payload.registeredAt ||
                    typeof payload.reusedValidationDataset !== 'boolean' ||
                    !Array.isArray(payload.previousAnalysisIdsUsingValidation) ||
                    new Set(payload.previousAnalysisIdsUsingValidation).size !== payload.previousAnalysisIdsUsingValidation.length) {
                    throw new Error(`[LearningCurveRegistry] Pré-registro semanticamente inválido no evento ${event.sequence}.`);
                }
                const previous = [...registrations.values()].filter(item =>
                    item.plan.profileKey === payload.plan.profileKey &&
                    item.plan.exploratoryValidationDatasetHash === payload.plan.exploratoryValidationDatasetHash
                ).map(item => item.analysisId);
                if (payload.reusedValidationDataset !== (previous.length > 0) ||
                    JSON.stringify(payload.previousAnalysisIdsUsingValidation) !== JSON.stringify(previous)) {
                    throw new Error(`[LearningCurveRegistry] Sinalização de reuso do bloco exploratório inconsistente no evento ${event.sequence}.`);
                }
                registrations.set(payload.analysisId, payload);
                continue;
            }

            const payload = event.payload as CompletionPayload | FailurePayload;
            const registration = registrations.get(payload?.analysisId);
            if (!registration || terminal.has(payload.analysisId)) {
                throw new Error(`[LearningCurveRegistry] Evento terminal sem pré-registro válido no evento ${event.sequence}.`);
            }
            if (event.type === 'completed') {
                const completed = payload as CompletionPayload;
                if (completed.completedAt !== event.recordedAt || completed.reportFile !== `${completed.analysisId}.json` ||
                    !HASH_PATTERN.test(completed.reportHash) || completed.evidenceClass !== 'exploratory-only' ||
                    completed.promotionEligible !== false || !Number.isInteger(completed.pointsCount) ||
                    completed.pointsCount !== registration.plan.trainingSizes.length) {
                    throw new Error(`[LearningCurveRegistry] Conclusão inválida no evento ${event.sequence}.`);
                }
            } else {
                const failed = payload as FailurePayload;
                if (failed.failedAt !== event.recordedAt || typeof failed.errorCode !== 'string' ||
                    !/^[A-Za-z0-9_.:-]{1,64}$/.test(failed.errorCode)) {
                    throw new Error(`[LearningCurveRegistry] Falha registrada inválida no evento ${event.sequence}.`);
                }
            }
            terminal.add(payload.analysisId);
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
                throw new Error('[LearningCurveRegistry] Outra operação está gravando o ledger; tente novamente após a conclusão.');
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
        type: AnyLedgerEvent['type'],
        recordedAt: string,
        payload: TPayload
    ): { sequence: number; eventHash: string } {
        assertTimestamp(recordedAt, 'recordedAt');
        const previousEventHash = events.length ? events[events.length - 1].eventHash : null;
        const unsigned = { sequence: events.length + 1, type, recordedAt, previousEventHash, payload };
        const next = { ...unsigned, eventHash: eventHash(unsigned as Omit<AnyLedgerEvent, 'eventHash'>) };
        const descriptor = fs.openSync(this.ledgerPath, 'a', 0o600);
        try {
            fs.writeSync(descriptor, `${JSON.stringify(next)}\n`, undefined, 'utf8');
            fs.fsyncSync(descriptor);
        } finally {
            fs.closeSync(descriptor);
        }
        return { sequence: next.sequence, eventHash: next.eventHash };
    }

    registrarAntesDaAvaliacao<TDraw, TWeights>(input: LearningCurveInput<TDraw, TWeights>): LearningCurveRegistrationResult {
        const plan = LearningCurveEvaluator.prepararPlano(input);
        return this.registrarPlano(plan);
    }

    registrarPlano(plan: LearningCurvePlanManifest): LearningCurveRegistrationResult {
        if (!verifyLearningCurvePlanManifest(plan)) {
            throw new Error('[LearningCurveRegistry] Plano inválido ou hash de plano inconsistente.');
        }
        return this.withExclusiveLock(events => {
            if (events.some(event => event.type === 'registered' && event.payload.analysisId === plan.analysisId)) {
                throw new Error(`[LearningCurveRegistry] analysisId já pré-registrado: ${plan.analysisId}.`);
            }
            const previousAnalysisIdsUsingValidation = events
                .filter(event => event.type === 'registered')
                .map(event => (event.payload as RegistrationPayload))
                .filter(item => item.plan.profileKey === plan.profileKey &&
                    item.plan.exploratoryValidationDatasetHash === plan.exploratoryValidationDatasetHash)
                .map(item => item.analysisId);
            const reusedValidationDataset = previousAnalysisIdsUsingValidation.length > 0;
            const payload: RegistrationPayload = {
                analysisId: plan.analysisId,
                registeredAt: plan.createdAt,
                plan,
                reusedValidationDataset,
                previousAnalysisIdsUsingValidation
            };
            const appended = this.appendUnlocked(events, 'registered', plan.createdAt, payload);
            return {
                analysisId: plan.analysisId,
                planHash: plan.planHash,
                registeredAt: plan.createdAt,
                ledgerSequence: appended.sequence,
                ledgerEventHash: appended.eventHash,
                reusedValidationDataset,
                previousAnalysisIdsUsingValidation,
                promotionEligible: false,
                ledgerPath: this.ledgerPath
            };
        });
    }

    concluirAvaliacao(
        analysisId: string,
        report: LearningCurveReport,
        completedAt = new Date().toISOString()
    ): LearningCurveCompletionResult {
        assertTimestamp(completedAt, 'completedAt');
        if (!ID_PATTERN.test(analysisId)) throw new Error('[LearningCurveRegistry] analysisId inválido.');
        return this.withExclusiveLock(events => {
            const registrationEvent = events.find(event => event.type === 'registered' &&
                (event.payload as RegistrationPayload).analysisId === analysisId) as LedgerEvent<RegistrationPayload> | undefined;
            if (!registrationEvent) throw new Error(`[LearningCurveRegistry] Pré-registro não encontrado: ${analysisId}.`);
            if (events.some(event => event.type !== 'registered' && event.payload.analysisId === analysisId)) {
                throw new Error(`[LearningCurveRegistry] A análise ${analysisId} já possui evento terminal.`);
            }
            const plan = registrationEvent.payload.plan;
            assertReportMatchesPlan(report, plan);
            const reportHash = fingerprintDataset(report);
            const reportFile = `${analysisId}.json`;
            fs.mkdirSync(this.reportsDirectory, { recursive: true });
            const reportPath = path.join(this.reportsDirectory, reportFile);
            const serialized = `${JSON.stringify(report, null, 2)}\n`;
            if (fs.existsSync(reportPath)) {
                const existing = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as LearningCurveReport;
                if (fingerprintDataset(existing) !== reportHash) {
                    throw new Error(`[LearningCurveRegistry] Já existe um artefato diferente para ${analysisId}.`);
                }
            } else {
                const temporaryPath = `${reportPath}.${process.pid}.${Date.now()}.tmp`;
                const descriptor = fs.openSync(temporaryPath, 'wx', 0o600);
                try {
                    fs.writeFileSync(descriptor, serialized, 'utf8');
                    fs.fsyncSync(descriptor);
                } finally {
                    fs.closeSync(descriptor);
                }
                fs.renameSync(temporaryPath, reportPath);
            }
            const payload: CompletionPayload = {
                analysisId,
                completedAt,
                reportFile,
                reportHash,
                evidenceClass: 'exploratory-only',
                promotionEligible: false,
                pointsCount: report.points.length
            };
            const appended = this.appendUnlocked(events, 'completed', completedAt, payload);
            return {
                analysisId,
                completedAt,
                reportHash,
                reportPath,
                ledgerSequence: appended.sequence,
                ledgerEventHash: appended.eventHash,
                promotionEligible: false
            };
        });
    }

    registrarFalha(analysisId: string, errorCode: string, failedAt = new Date().toISOString()): LearningCurveFailureResult {
        assertTimestamp(failedAt, 'failedAt');
        if (!ID_PATTERN.test(analysisId) || !/^[A-Za-z0-9_.:-]{1,64}$/.test(errorCode)) {
            throw new Error('[LearningCurveRegistry] analysisId ou errorCode inválido.');
        }
        return this.withExclusiveLock(events => {
            const hasRegistration = events.some(event => event.type === 'registered' &&
                (event.payload as RegistrationPayload).analysisId === analysisId);
            if (!hasRegistration) throw new Error(`[LearningCurveRegistry] Pré-registro não encontrado: ${analysisId}.`);
            if (events.some(event => event.type !== 'registered' && event.payload.analysisId === analysisId)) {
                throw new Error(`[LearningCurveRegistry] A análise ${analysisId} já possui evento terminal.`);
            }
            const payload: FailurePayload = { analysisId, failedAt, errorCode };
            const appended = this.appendUnlocked(events, 'failed', failedAt, payload);
            return { analysisId, failedAt, errorCode, ledgerSequence: appended.sequence, ledgerEventHash: appended.eventHash };
        });
    }

    executar<TDraw, TWeights>(input: LearningCurveInput<TDraw, TWeights>): LearningCurveExecutionResult {
        const registration = this.registrarAntesDaAvaliacao(input);
        try {
            const report = LearningCurveEvaluator.avaliar(input);
            const completion = this.concluirAvaliacao(input.analysisId, report);
            return { registration, report, completion };
        } catch (error) {
            const code = error instanceof Error && /^[A-Za-z0-9_.:-]{1,64}$/.test(error.name)
                ? error.name : 'EvaluationError';
            try { this.registrarFalha(input.analysisId, code); } catch { /* preserva o erro original */ }
            throw error;
        }
    }

    listAttempts(): LearningCurveAttempt[] {
        const events = this.readEvents();
        const registrations = events.filter(event => event.type === 'registered') as Array<LedgerEvent<RegistrationPayload>>;
        const completions = events.filter(event => event.type === 'completed') as Array<LedgerEvent<CompletionPayload>>;
        const failures = events.filter(event => event.type === 'failed') as Array<LedgerEvent<FailurePayload>>;
        return registrations.map(event => {
            const completion = completions.find(item => item.payload.analysisId === event.payload.analysisId)?.payload ?? null;
            const failure = failures.find(item => item.payload.analysisId === event.payload.analysisId)?.payload ?? null;
            return { registration: event.payload, completion, failure, pending: !completion && !failure };
        });
    }

    readReport(analysisId: string): LearningCurveReport {
        const attempt = this.listAttempts().find(item => item.registration.analysisId === analysisId);
        if (!attempt?.completion) throw new Error(`[LearningCurveRegistry] Relatório concluído não encontrado: ${analysisId}.`);
        const reportPath = path.join(this.reportsDirectory, attempt.completion.reportFile);
        if (!fs.existsSync(reportPath)) throw new Error(`[LearningCurveRegistry] Artefato ausente para ${analysisId}.`);
        const report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as LearningCurveReport;
        if (fingerprintDataset(report) !== attempt.completion.reportHash) {
            throw new Error(`[LearningCurveRegistry] Hash do relatório não confere para ${analysisId}.`);
        }
        assertReportMatchesPlan(report, attempt.registration.plan);
        return report;
    }

    verifyIntegrity(): LearningCurveRegistryIntegrity {
        const events = this.readEvents();
        const attempts = this.listAttempts();
        for (const attempt of attempts) {
            if (attempt.completion) this.readReport(attempt.registration.analysisId);
        }
        return {
            valid: true,
            events: events.length,
            attempts: attempts.length,
            completed: attempts.filter(item => Boolean(item.completion)).length,
            failed: attempts.filter(item => Boolean(item.failure)).length,
            pending: attempts.filter(item => item.pending).length,
            reusedValidationPlans: attempts.filter(item => item.registration.reusedValidationDataset).length
        };
    }
}

export default LearningCurveRegistry;
