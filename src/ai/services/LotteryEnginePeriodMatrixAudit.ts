// ============================================
// CAMINHO: src/ai/services/LotteryEnginePeriodMatrixAudit.ts
// PACOTE: CP-19A — auditoria estrutural da matriz loteria × motor × período.
// RESPONSABILIDADE: comprovar a resolução exata dos contextos sem executar treinamento,
// exigir pesos distintos ou confundir vetores provisórios com identidades de aprendizagem.
// REUTILIZAÇÃO: serviço compartilhado pelas dez loterias; não cria registry por modalidade.
// RESTRIÇÕES: não treina, não aprova, não publica, não ativa motores e não exige CSV atualizado.
// ============================================

import { EngineFactory } from '../factory/EngineFactory';
import { PERIOD_KEYS, PeriodKey, normalizePeriod } from '../config/periods';
import { TrainingDatasetFactory, TrainingDatasetReport } from './TrainingDatasetFactory';
import { TrainingDatasetLoader } from './TrainingDatasetFactory';
import {
    EngineRuntimeWeightResolver,
    RuntimeResolvedWeightConfiguration
} from './EngineRuntimeWeightResolver';
import { fingerprintDataset } from './DatasetFingerprint';
import { CsvLoader } from '../../services/CsvLoader';
import { UnsupportedWeightDomainError } from './GlobalProvisionalWeightCatalog';

export interface LotteryEnginePeriodMatrixContext {
    dimension: string;
    drawNumber?: 1 | 2;
}

export interface LotteryEnginePeriodMatrixAuditOptions {
    lottery: string;
    referenceDate?: Date;
    loader?: TrainingDatasetLoader;
    /** Injeção para testes; produção usa TrainingDatasetFactory.criar. */
    loadDataset?: (
        lottery: string,
        period: PeriodKey,
        referenceDate?: Date,
        loader?: TrainingDatasetLoader
    ) => TrainingDatasetReport;
    resolver?: Pick<EngineRuntimeWeightResolver, 'resolve'>;
    engines?: readonly string[];
    periods?: readonly PeriodKey[];
    /** Dimensões independentes; Dupla Sena exige drawNumber explícito em cada contexto. */
    contexts?: readonly LotteryEnginePeriodMatrixContext[];
}

export interface LotteryEnginePeriodMatrixAuditRow {
    key: string;
    lottery: string;
    dimension: string;
    engine: string;
    period: PeriodKey;
    drawNumber?: 1 | 2;
    datasetHash: string;
    selectedDraws: number;
    firstDate: string | null;
    lastDate: string | null;
    weightStatus: 'approved' | 'provisional';
    weightSource: 'meta-weight-registry' | 'weight-registry' | 'global-provisional-catalog' | 'supersete-positional-registry' | 'timemania-independent-registry' | 'milionaria-trevo-registry';
    /** Vetor usado pelo caminho genérico do runtime. */
    runtimeWeightFingerprint: string;
    runtimeWeightFactorCount: number;
    /** Vetor nativo do motor; pode ter schema próprio. */
    engineWeightFingerprint: string;
    engineWeightFactorCount: number;
}

export interface LotteryEnginePeriodMatrixAuditUnavailable {
    key: string; lottery: string; dimension: string; engine: string; period: PeriodKey;
    status: 'insufficient-history' | 'insufficient-data';
    historyFirstDate: string | null; requestedStartDate: string | null; minimumAvailableDate: string | null;
}

export interface LotteryEnginePeriodMatrixAuditUnsupported {
    key: string; lottery: string; dimension: string; engine: string; period: PeriodKey;
    code: 'UNSUPPORTED_WEIGHT_DOMAIN'; reason: string;
}

export interface LotteryEnginePeriodMatrixAuditFailure {
    key: string;
    stage: 'dataset' | 'weight-resolution' | 'identity-validation';
    message: string;
}

export interface LotteryEnginePeriodMatrixAuditReport {
    schemaVersion: '1.0.0';
    generatedAt: string;
    lottery: string;
    referenceDate: string;
    dimensions: string[];
    engines: string[];
    periods: PeriodKey[];
    expectedContexts: number;
    resolvedContexts: number;
    eligibleContexts: number;
    insufficientHistoryContexts: number;
    insufficientDataContexts: number;
    unsupportedDomainContexts: number;
    failedContexts: number;
    approvedContexts: number;
    provisionalContexts: number;
    structuralMatrixComplete: boolean;
    trainingExecuted: false;
    weightsPublished: false;
    activationPerformed: false;
    /** Grupos repetidos são apenas diagnóstico; não invalidam identidades independentes. */
    repeatedRuntimeProvisionalVectorGroups: Array<{
        fingerprint: string;
        contexts: string[];
    }>;
    repeatedEngineProvisionalVectorGroups: Array<{
        fingerprint: string;
        contexts: string[];
    }>;
    rows: LotteryEnginePeriodMatrixAuditRow[];
    unavailable: LotteryEnginePeriodMatrixAuditUnavailable[];
    unsupported: LotteryEnginePeriodMatrixAuditUnsupported[];
    failures: LotteryEnginePeriodMatrixAuditFailure[];
}

function normalizeEngine(value: string): string {
    if (typeof value !== 'string' || !value.trim()) {
        throw new Error('[LotteryEnginePeriodMatrixAudit] Motor inválido.');
    }
    return value.trim().toLowerCase();
}

function assertResolvedIdentity(
    expected: { lottery: string; dimension: string; engine: string; period: PeriodKey },
    actual: RuntimeResolvedWeightConfiguration
): void {
    if (
        actual.lottery !== expected.lottery ||
        actual.dimension !== expected.dimension ||
        actual.engine !== expected.engine ||
        actual.period !== expected.period
    ) {
        throw new Error(
            `[LotteryEnginePeriodMatrixAudit] Resolução incompatível. ` +
            `Esperado ${expected.lottery}|${expected.dimension}|${expected.engine}|${expected.period}; ` +
            `recebido ${actual.lottery}|${actual.dimension}|${actual.engine}|${actual.period}.`
        );
    }
    if (actual.status !== 'approved' && actual.status !== 'provisional') {
        throw new Error('[LotteryEnginePeriodMatrixAudit] Estado de pesos desconhecido.');
    }
    const validateVector = (value: unknown, label: string): void => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error(`[LotteryEnginePeriodMatrixAudit] Vetor ${label} ausente ou inválido.`);
        }
        const entries = Object.entries(value);
        if (entries.length === 0 || entries.some(([factor, weight]) =>
            !factor || typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0
        )) {
            throw new Error(`[LotteryEnginePeriodMatrixAudit] Vetor ${label} vazio ou contém valores inválidos.`);
        }
    };
    validateVector(actual.weights, 'de runtime');
    validateVector(actual.engineWeights ?? actual.weights, 'nativo do motor');
}

export class LotteryEnginePeriodMatrixAudit {
    static run(options: LotteryEnginePeriodMatrixAuditOptions): LotteryEnginePeriodMatrixAuditReport {
        if (!options || typeof options.lottery !== 'string' || !options.lottery.trim()) {
            throw new Error('[LotteryEnginePeriodMatrixAudit] Informe a loteria.');
        }
        const lottery = CsvLoader.normalizeLotteryType(options.lottery);
        const referenceDate = options.referenceDate ?? new Date();
        if (!(referenceDate instanceof Date) || Number.isNaN(referenceDate.getTime())) {
            throw new Error('[LotteryEnginePeriodMatrixAudit] referenceDate inválida.');
        }

        const engines = [...new Set((options.engines ?? EngineFactory.listarEngines(true).map(item => item.id))
            .map(normalizeEngine))].sort();
        const periods = [...new Set((options.periods ?? PERIOD_KEYS).map(value => normalizePeriod(value)))];
        const contexts = options.contexts ?? (lottery === 'duplasena'
            ? [{ dimension: 'draw-1', drawNumber: 1 as const }, { dimension: 'draw-2', drawNumber: 2 as const }]
            : [{ dimension: 'main' }]);
        if (engines.length === 0 || periods.length === 0 || contexts.length === 0) {
            throw new Error('[LotteryEnginePeriodMatrixAudit] A matriz precisa conter motores e períodos.');
        }
        for (const engine of engines) {
            if (!EngineFactory.engineExiste(engine)) {
                throw new Error(`[LotteryEnginePeriodMatrixAudit] Motor "${engine}" não existe na EngineFactory.`);
            }
        }

        for (const context of contexts) {
            if (!context || typeof context.dimension !== 'string' || !/^[a-z0-9-]+$/i.test(context.dimension)) {
                throw new Error('[LotteryEnginePeriodMatrixAudit] Dimensão inválida.');
            }
            if (lottery === 'duplasena' && context.drawNumber !== 1 && context.drawNumber !== 2) {
                throw new Error('[LotteryEnginePeriodMatrixAudit] Cada contexto da Dupla Sena exige drawNumber 1 ou 2.');
            }
            if (lottery !== 'duplasena' && context.drawNumber !== undefined) {
                throw new Error('[LotteryEnginePeriodMatrixAudit] drawNumber só pode ser usado na Dupla Sena.');
            }
        }
        const contextKeys = contexts.map(context => `${context.dimension}|${context.drawNumber ?? ''}`);
        if (new Set(contextKeys).size !== contextKeys.length) {
            throw new Error('[LotteryEnginePeriodMatrixAudit] Contextos dimensionais duplicados.');
        }

        const resolver = options.resolver ?? new EngineRuntimeWeightResolver();
        const loadDataset = options.loadDataset ?? (
            (lotteryId, period, date, loader) =>
                TrainingDatasetFactory.criar(lotteryId, period, date, loader ?? CsvLoader)
        );

        const rows: LotteryEnginePeriodMatrixAuditRow[] = [];
        const failures: LotteryEnginePeriodMatrixAuditFailure[] = [];
        const unavailable: LotteryEnginePeriodMatrixAuditUnavailable[] = [];
        const unsupported: LotteryEnginePeriodMatrixAuditUnsupported[] = [];
        const datasets = new Map<PeriodKey, TrainingDatasetReport>();

        // Carrega uma vez por período. O mesmo recorte é a fonte histórica para os motores,
        // mas cada motor mantém identidade, parâmetros, treinamento e pesos independentes.
        for (const period of periods) {
            const datasetKey = `${lottery}|${period}`;
            try {
                const report = loadDataset(lottery, period, referenceDate, options.loader);
                if (report.lottery !== lottery || report.period !== period || !report.datasetHash ||
                    !Array.isArray(report.draws) || report.selectedDraws !== report.draws.length) {
                    throw new Error('[LotteryEnginePeriodMatrixAudit] Dataset retornado não corresponde ao contexto solicitado.');
                }
                datasets.set(period, report);
            } catch (error) {
                failures.push({
                    key: datasetKey,
                    stage: 'dataset',
                    message: error instanceof Error ? error.message : String(error)
                });
            }
        }

        for (const period of periods) {
            const dataset = datasets.get(period);
            if (!dataset) continue;
            if (dataset.eligibility && dataset.eligibility !== 'eligible') {
                for (const context of contexts) for (const engine of engines) {
                    const key = `${lottery}|${context.dimension}|${engine}|${period}${context.drawNumber === undefined ? '' : `|draw-${context.drawNumber}`}`;
                    unavailable.push({
                        key, lottery, dimension: context.dimension, engine, period,
                        status: dataset.eligibility,
                        historyFirstDate: dataset.historyFirstDate ?? null,
                        requestedStartDate: dataset.startDate,
                        minimumAvailableDate: dataset.minimumAvailableDate ?? null
                    });
                }
                continue;
            }
            for (const context of contexts) {
              for (const engine of engines) {
                const { dimension, drawNumber } = context;
                const key = `${lottery}|${dimension}|${engine}|${period}${drawNumber === undefined ? '' : `|draw-${drawNumber}`}`;
                try {
                    const resolved = resolver.resolve(lottery, period, engine, drawNumber, dimension);
                    assertResolvedIdentity({ lottery, dimension, engine, period }, resolved);
                    rows.push({
                        key,
                        lottery,
                        dimension,
                        engine,
                        period,
                        ...(drawNumber === undefined ? {} : { drawNumber }),
                        datasetHash: dataset.datasetHash,
                        selectedDraws: dataset.selectedDraws,
                        firstDate: dataset.firstDate,
                        lastDate: dataset.lastDate,
                        weightStatus: resolved.status,
                        weightSource: resolved.source,
                        runtimeWeightFingerprint: fingerprintDataset(resolved.weights),
                        runtimeWeightFactorCount: Object.keys(resolved.weights).length,
                        engineWeightFingerprint: fingerprintDataset(resolved.engineWeights ?? resolved.weights),
                        engineWeightFactorCount: Object.keys(resolved.engineWeights ?? resolved.weights).length
                    });
                } catch (error) {
                    if (error instanceof UnsupportedWeightDomainError) {
                        unsupported.push({
                            key, lottery, dimension, engine, period,
                            code: 'UNSUPPORTED_WEIGHT_DOMAIN',
                            reason: error.message
                        });
                    } else {
                        failures.push({
                            key,
                            stage: 'weight-resolution',
                            message: error instanceof Error ? error.message : String(error)
                        });
                    }
                }
              }
            }
        }

        const expectedContexts = engines.length * periods.length * contexts.length;
        const eligibleContexts = periods.reduce((count, period) => {
            const dataset = datasets.get(period);
            return count + (dataset && (!dataset.eligibility || dataset.eligibility === 'eligible') ? engines.length * contexts.length : 0);
        }, 0);
        const allKeys = [...rows.map(row => row.key), ...unavailable.map(row => row.key), ...unsupported.map(row => row.key)];
        const uniqueKeys = new Set(allKeys);
        if (uniqueKeys.size !== allKeys.length) {
            failures.push({
                key: `${lottery}|${contexts.map(item => item.dimension).join(',')}`,
                stage: 'identity-validation',
                message: 'A matriz produziu chaves de contexto duplicadas.'
            });
        }

        const repeatedRuntimeVectors = new Map<string, string[]>();
        const repeatedEngineVectors = new Map<string, string[]>();
        for (const row of rows.filter(item => item.weightStatus === 'provisional')) {
            const runtimeContexts = repeatedRuntimeVectors.get(row.runtimeWeightFingerprint) ?? [];
            runtimeContexts.push(row.key);
            repeatedRuntimeVectors.set(row.runtimeWeightFingerprint, runtimeContexts);
            const engineContexts = repeatedEngineVectors.get(row.engineWeightFingerprint) ?? [];
            engineContexts.push(row.key);
            repeatedEngineVectors.set(row.engineWeightFingerprint, engineContexts);
        }

        return {
            schemaVersion: '1.0.0',
            generatedAt: new Date().toISOString(),
            lottery,
            referenceDate: referenceDate.toISOString(),
            dimensions: [...new Set(contexts.map(item => item.dimension))],
            engines,
            periods,
            expectedContexts,
            resolvedContexts: rows.length,
            eligibleContexts,
            insufficientHistoryContexts: unavailable.filter(item => item.status === 'insufficient-history').length,
            insufficientDataContexts: unavailable.filter(item => item.status === 'insufficient-data').length,
            unsupportedDomainContexts: unsupported.length,
            failedContexts: failures.length,
            approvedContexts: rows.filter(row => row.weightStatus === 'approved').length,
            provisionalContexts: rows.filter(row => row.weightStatus === 'provisional').length,
            // Cobertura estrutural completa não equivale a prontidão operacional:
            // domínios explicitamente não suportados são contabilizados, nunca mascarados.
            structuralMatrixComplete: rows.length + unavailable.length + unsupported.length === expectedContexts && failures.length === 0 && uniqueKeys.size === expectedContexts,
            trainingExecuted: false,
            weightsPublished: false,
            activationPerformed: false,
            repeatedRuntimeProvisionalVectorGroups: [...repeatedRuntimeVectors.entries()]
                .filter(([, contexts]) => contexts.length > 1)
                .map(([fingerprint, contexts]) => ({ fingerprint, contexts: contexts.sort() }))
                .sort((a, b) => a.fingerprint.localeCompare(b.fingerprint)),
            repeatedEngineProvisionalVectorGroups: [...repeatedEngineVectors.entries()]
                .filter(([, contexts]) => contexts.length > 1)
                .map(([fingerprint, contexts]) => ({ fingerprint, contexts: contexts.sort() }))
                .sort((a, b) => a.fingerprint.localeCompare(b.fingerprint)),
            rows: rows.sort((a, b) => a.key.localeCompare(b.key)),
            unavailable: unavailable.sort((a, b) => a.key.localeCompare(b.key)),
            unsupported: unsupported.sort((a, b) => a.key.localeCompare(b.key)),
            failures
        };
    }
}
