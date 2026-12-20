// ============================================
// CAMINHO: src/ai/services/OfflineTrainingExecutor.ts
// DATA: 30/11/2026
// MOTIVO: CP-20F generaliza a persistência CP-19C para qualquer modalidade e conecta os consumidores controlados.
// RESPONSABILIDADE: Executar pipeline offline, persistir evidência e publicar somente com aprovação CP-6/CP-11 vigente.
// INTEGRAÇÕES: TrainingAdapterRegistry, WeightPublisher, WeightRegistry, HumanPromotionAuthorizationLedger, GlobalExperimentRegistry e EnginePeriodCandidateArtifactStore.
// CONTRATOS: publishApprovedModels permanece false por padrão; opt-in exige ledger e autorização individual por chave.
// DEPENDÊNCIAS FUTURAS: Assinatura digital CP-6 e armazenamento WORM.
// RESTRIÇÕES: Não inicia campanhas confirmatórias sem gates, não abre holdout para tuning e não ativa engines.
// ============================================
// IMPLEMENTA:
// - Prepara jobs, congela a família estatística e executa o TrainingPipeline.
// - Reutiliza os pesos candidatos treinados antes dos segmentos de calibração e holdout.
// - Divide a validação em calibração e holdout posterior, sem reutilizar concursos.
// - Persiste perfis, métricas, hash do dataset e fingerprint dos pesos por execução.
// - Marca o gate probabilístico somente quando Brier e Log Loss superam o baseline OOS.
// - Mantém publicação de pesos independente e opt-in; não publica perfis automaticamente.
// - Usa o mesmo dia civil local adotado pelo PeriodContext e pelo dataset.
// - Persiste candidatos por loteria × dimensão × motor × período, sem restrição artificial à Mega-Sena.
// ============================================


// PACOTE: CP30.2-A
// DATA: 11/12/2026
// MOTIVO: Excluir contextos sem histórico elegível da família estatística e permitir execução de cobertura sem jobs quando todos os contextos estão indisponíveis por histórico.
// IMPLEMENTA: Congelamento apenas de jobs preparados; indisponibilidade temporal não cria hipótese, baseline, candidato ou publicação.

import fs from 'node:fs';
import path from 'node:path';
import { CsvLoader } from '../../services/CsvLoader';
import { PeriodContext } from '../../services/PeriodContext';
import { normalizePeriod, PERIOD_KEYS } from '../config/periods';
import { TrainingDatasetLoader } from './TrainingDatasetFactory';
import { TrainingAdapterRegistry, TRAINING_LOTTERY_IDS } from './TrainingAdapterRegistry';
import { FrozenHypothesisDefinition, FrozenHypothesisFamilyManifest, HypothesisFamilyStore } from './HypothesisFamilyStore';
import { TrainingPipeline, TrainingPipelineReport } from './TrainingPipeline';
import { WeightPublisher } from './WeightPublisher';
import { HumanPromotionAuthorization } from './HumanPromotionAuthorization';
import { HumanPromotionAuthorizationLedger } from './HumanPromotionAuthorizationLedger';
import { WeightRegistry, WeightPublicationResult } from './WeightRegistry';
import { GlobalExperimentRegistry } from './GlobalExperimentRegistry';
import { PredictiveProbabilityCalibrationRunner, PredictiveProbabilityCalibrationRunnerReport } from './PredictiveProbabilityCalibrationRunner';
import { EngineProbabilityCalibrationRunner, EngineProbabilityCalibrationRunnerReport } from './EngineProbabilityCalibrationRunner';
import { ProbabilityCalibrationMetrics, ProbabilityCalibrationProfile } from './ProbabilityCalibrationProfile';
import { PredictiveScoringWeights } from './PredictiveScoring';
import { TrainingDraw } from './TrainingDatasetFactory';
import { createHash } from 'node:crypto';
import { HypergeometricBaselineConfig } from './HypergeometricBaseline';
import { EnginePeriodCandidateArtifactStore, EnginePeriodCandidatePersistResult } from './EnginePeriodCandidateArtifactStore';

export type OfflinePublicationStatus = 'published' | 'eligible-not-published' | 'not-eligible' | 'publication-failed';

export interface OfflinePublicationRecord {
    key: string;
    status: OfflinePublicationStatus;
    modelVersion?: string;
    filePath?: string;
    reason?: string;
}

export type OfflineProbabilityCalibrationStatus = 'validated' | 'not-improved' | 'insufficient-data' | 'failed';

export interface OfflineProbabilityCalibrationRecord {
    key: string;
    status: OfflineProbabilityCalibrationStatus;
    passedHoldoutGate: boolean;
    datasetHash: string;
    weightsFingerprint: string;
    trainingDraws: number;
    campaignEvaluationDraws?: number;
    calibrationDraws: number;
    holdoutDraws: number;
    profile?: ProbabilityCalibrationProfile;
    metrics?: ProbabilityCalibrationMetrics;
    reason?: string;
}

export interface OfflineProbabilityCalibrationOptions {
    /** Fração da reserva posterior à avaliação da campanha destinada ao ajuste do perfil; o restante é holdout final. */
    calibrationFraction?: number;
    minObservations?: number;
    minPositiveEvents?: number;
    minNegativeEvents?: number;
    reliabilityBinCount?: number;
    minCalibrationDraws?: number;
    minHoldoutDraws?: number;
}

export interface OfflineTrainingRunReport {
    schemaVersion: '1.0.0';
    runId: string;
    status: 'completed' | 'completed-with-errors' | 'blocked-no-jobs' | 'blocked-no-baseline';
    startedAt: string;
    completedAt: string;
    referenceDate: string;
    familyId: string | null;
    familyHash: string | null;
    familyFilePath: string | null;
    runDirectory: string;
    requested: {
        lotteries: string[];
        periods: string[];
        engines: string[];
    };
    coverage: ReturnType<TrainingAdapterRegistry['preparar']>['coverage'];
    coverageSummary: ReturnType<TrainingAdapterRegistry['preparar']>['coverageSummary'];
    skipped: ReturnType<TrainingAdapterRegistry['preparar']>['skipped'];
    pipeline: TrainingPipelineReport<unknown> | null;
    publications: OfflinePublicationRecord[];
    probabilityCalibrationConfig: Required<OfflineProbabilityCalibrationOptions>;
    probabilityCalibrationPolicies: Record<string, Required<OfflineProbabilityCalibrationOptions>>;
    probabilityCalibrations: OfflineProbabilityCalibrationRecord[];
    probabilityCalibrationFilePath: string | null;
    candidateArtifactPersistence?: { enabled: true; dimension: 'main'; persistedContexts: number; results: EnginePeriodCandidatePersistResult[] } | null;
    globalExperiment: {
        experimentId: string;
        ledgerPath: string;
        repeatedLineageKeys: string[];
        automaticPromotionAllowed: boolean;
        globalMultiplicity: {
            protocol: string;
            globalAlphaTarget: number;
            campaignIndex: number;
            campaignAlpha: number;
            familySize: number;
        };
        globalDecisionSummary: {
            hypotheses: number;
            globallySignificant: number;
        } | null;
    } | null;
}

export interface OfflineTrainingExecutorOptions {
    /** Registro configurado com adaptadores nativos e seus parâmetros de treinamento. */
    registry: TrainingAdapterRegistry;
    referenceDate: Date;
    /** Referências civis individuais derivadas do último concurso de cada CSV. */
    referenceDates?: Readonly<Record<string, Date>>;
    lotteries?: readonly string[];
    periods?: readonly (string | number)[];
    engines?: readonly string[];
    loader?: TrainingDatasetLoader;
    artifactRoot?: string;
    familyStore?: HypothesisFamilyStore;
    weightRegistry?: WeightRegistry;
    /** Falso por padrão: primeiro executar em modo diagnóstico; publicar exige opt-in explícito. */
    publishApprovedModels?: boolean;
    /** Autorizações humanas CP-6 por chave loteria|período|engine; nenhuma publicação ocorre sem entrada aprovada. */
    promotionAuthorizations?: Readonly<Record<string, HumanPromotionAuthorization>>;
    /** Ledger CP-11 obrigatório quando publishApprovedModels=true; decisões ausentes/revogadas bloqueiam a publicação. */
    promotionAuthorizationLedger?: HumanPromotionAuthorizationLedger;
    /** Calibração probabilística OOS automática para adaptadores que declaram suporte. */
    probabilityCalibration?: OfflineProbabilityCalibrationOptions;
    /** Política probabilística aprovada por chave exata loteria|período|motor; sem fallback entre perfis. */
    probabilityCalibrationByKey?: Readonly<Record<string, OfflineProbabilityCalibrationOptions>>;
    /** Fingerprints esperados pelo preflight CP-10, por loteria|período. */
    expectedDatasetFingerprints?: Readonly<Record<string, string>>;
    /** Exige que toda combinação solicitada tenha adaptador/job preparado antes de congelar família. */
    requireCompleteCoverage?: boolean;
    /** Ledger append-only global; obrigatório para qualquer tentativa de publicação. */
    experimentRegistry?: GlobalExperimentRegistry;
    /** Identificador pré-registrado único para esta execução experimental. */
    experimentId?: string;
    /** SHA-256 do código/algoritmo efetivamente utilizado. */
    algorithmFingerprint?: string;
    /** SHA-256 das configurações/perfis aplicados. */
    configurationFingerprint?: string;
    /** Texto pré-registrado com hipótese, métricas e decisão antes de observar resultados. */
    preRegistration?: string;
    /** Persistência independente por lottery × dimension × engine × period; opt-in explícito. */
    candidateArtifactStore?: EnginePeriodCandidateArtifactStore;
    candidateArtifactMetadata?: { algorithmFingerprint: string; configurationFingerprint: string; profileFingerprintByKey: Readonly<Record<string, string>> };
    now?: () => Date;
}

function resolveProbabilityCalibrationOptions(
    options?: OfflineProbabilityCalibrationOptions
): Required<OfflineProbabilityCalibrationOptions> {
    const resolved = {
        calibrationFraction: options?.calibrationFraction ?? 0.5,
        minObservations: options?.minObservations ?? 100,
        minPositiveEvents: options?.minPositiveEvents ?? 10,
        minNegativeEvents: options?.minNegativeEvents ?? 10,
        reliabilityBinCount: options?.reliabilityBinCount ?? 10,
        minCalibrationDraws: options?.minCalibrationDraws ?? 1,
        minHoldoutDraws: options?.minHoldoutDraws ?? 1
    };
    if (!Number.isFinite(resolved.calibrationFraction) || resolved.calibrationFraction < 0.1 || resolved.calibrationFraction > 0.9) {
        throw new Error('[OfflineTrainingExecutor] probabilityCalibration.calibrationFraction deve estar entre 0.1 e 0.9.');
    }
    for (const [name, value] of Object.entries({
        minObservations: resolved.minObservations,
        minPositiveEvents: resolved.minPositiveEvents,
        minNegativeEvents: resolved.minNegativeEvents
    })) {
        if (!Number.isInteger(value) || value < 1) {
            throw new Error(`[OfflineTrainingExecutor] probabilityCalibration.${name} deve ser inteiro positivo.`);
        }
    }
    if (!Number.isInteger(resolved.reliabilityBinCount) || resolved.reliabilityBinCount < 2 || resolved.reliabilityBinCount > 100) {
        throw new Error('[OfflineTrainingExecutor] probabilityCalibration.reliabilityBinCount deve estar entre 2 e 100.');
    }
    for (const [name, value] of Object.entries({ minCalibrationDraws: resolved.minCalibrationDraws, minHoldoutDraws: resolved.minHoldoutDraws })) {
        if (!Number.isInteger(value) || value < 1) throw new Error(`[OfflineTrainingExecutor] probabilityCalibration.${name} deve ser inteiro positivo.`);
    }
    return resolved;
}

function toDateOnly(value: Date): string {
    // Usa o mesmo dia civil local adotado pelo PeriodContext e pelo dataset.
    // Evita divergência entre YYYY-MM-DD UTC e a data local em fusos negativos.
    return PeriodContext.formatDate(PeriodContext.normalizeReferenceDate(value));
}

function compactTimestamp(value: string): string {
    return value.replace(/[^0-9]/g, '');
}

function atomicWriteJson(filePath: string, value: unknown): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    let descriptor: number | undefined;
    try {
        descriptor = fs.openSync(temporaryPath, 'wx', 0o600);
        fs.writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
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

function canonicalizeRequest(options: OfflineTrainingExecutorOptions) {
    const lotteries = [...new Set((options.lotteries ?? TRAINING_LOTTERY_IDS)
        .map(value => CsvLoader.normalizeLotteryType(value)))].sort();
    const periods = [...new Set((options.periods ?? PERIOD_KEYS)
        .map(value => normalizePeriod(value)))].sort();
    const engines = [...new Set((options.engines ?? options.registry.getRegisteredEngines())
        .map(value => value.trim().toLowerCase()))].sort();

    if (lotteries.length === 0 || periods.length === 0 || engines.length === 0) {
        throw new Error('[OfflineTrainingExecutor] Loterias, períodos e motores precisam conter ao menos um item.');
    }
    if (engines.some(engine => !engine)) {
        throw new Error('[OfflineTrainingExecutor] Motor vazio no escopo solicitado.');
    }

    return { lotteries, periods, engines };
}

function buildHypothesisDefinitions(
    jobs: ReturnType<TrainingAdapterRegistry['preparar']>['jobs'],
    _requested: { lotteries: string[]; periods: string[]; engines: string[] }
): FrozenHypothesisDefinition[] {
    // A família estatística contém somente jobs efetivamente preparados.
    // Contextos indisponíveis por histórico não possuem job e nunca viram hipótese.
    const sources = new Map<string, { datasetHash: string; chanceBaseline?: HypergeometricBaselineConfig }>();
    for (const job of jobs) {
        const datasetHash = job.context.dataset?.datasetHash;
        const lotPeriodKey = `${job.context.lottery}|${job.context.period}`;
        if (!datasetHash || !/^[a-f0-9]{64}$/i.test(datasetHash)) {
            throw new Error(`[OfflineTrainingExecutor] Job ${lotPeriodKey}|${job.context.engine} não possui hash válido do dataset.`);
        }
        const baseline = job.callbacks.chanceBaseline;
        const existing = sources.get(lotPeriodKey);
        if (existing && existing.datasetHash.toLowerCase() !== datasetHash.toLowerCase()) {
            throw new Error(`[OfflineTrainingExecutor] Engines da mesma loteria/período divergem no dataset: ${lotPeriodKey}.`);
        }
        if (existing?.chanceBaseline && baseline &&
            JSON.stringify({ ...existing.chanceBaseline, exactCalculationMaxDraws: existing.chanceBaseline.exactCalculationMaxDraws ?? 300 }) !==
            JSON.stringify({ ...baseline, exactCalculationMaxDraws: baseline.exactCalculationMaxDraws ?? 300 })) {
            throw new Error(`[OfflineTrainingExecutor] Engines da mesma loteria/período divergem no baseline congelável: ${lotPeriodKey}.`);
        }
        if (!existing) sources.set(lotPeriodKey, { datasetHash, ...(baseline ? { chanceBaseline: { ...baseline } } : {}) });
        else if (!existing.chanceBaseline && baseline) existing.chanceBaseline = { ...baseline };
    }

    const definitions: FrozenHypothesisDefinition[] = [];
    for (const job of jobs) {
        const source = sources.get(`${job.context.lottery}|${job.context.period}`);
        // Sem baseline independente, não existe hipótese estatística congelável.
        if (!source?.chanceBaseline) continue;
        definitions.push({
            key: `${job.context.lottery}|${job.context.period}|${job.context.engine}`,
            lottery: job.context.lottery,
            period: job.context.period,
            engine: job.context.engine,
            datasetHash: source.datasetHash,
            chanceBaseline: { ...source.chanceBaseline }
        });
    }
    return definitions.sort((a, b) => a.key.localeCompare(b.key));
}

function summarizePipelineResults(pipeline: TrainingPipelineReport<unknown> | null) {
    if (!pipeline) return [];
    return pipeline.results.map(result => ({
        key: result.key,
        status: result.status,
        error: result.error,
        context: result.context,
        report: result.report ? {
            evaluationProtocol: result.report.evaluationProtocol,
            trainingDraws: result.report.trainingDraws,
            validationDraws: result.report.validationDraws,
            candidateWeights: result.report.candidateWeights,
            candidate: result.report.candidate,
            baseline: result.report.baseline,
            chanceBaseline: result.report.chanceBaseline,
            confirmatoryOosEvidence: result.report.confirmatoryOosEvidence,
            confirmatoryOosEvidenceStatus: result.report.confirmatoryOosEvidenceStatus,
            trainingWindow: result.report.trainingWindow,
            validationWindow: result.report.validationWindow,
            absoluteGain: result.report.absoluteGain,
            relativeGainPercent: result.report.relativeGainPercent,
            passed: result.report.passed,
            reasons: result.report.reasons,
            stabilityWindows: result.report.stabilityWindows,
            minimumStabilityDrawsPerWindow: result.report.minimumStabilityDrawsPerWindow,
            stabilityReasons: result.report.stabilityReasons
        } : undefined,
        promotionAssessment: result.promotionAssessment
    }));
}

function fingerprintWeights(value: unknown): string {
    const canonicalize = (input: unknown): unknown => {
        if (Array.isArray(input)) return input.map(canonicalize);
        if (input && typeof input === 'object') {
            return Object.fromEntries(Object.entries(input as Record<string, unknown>)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([key, item]) => [key, canonicalize(item)]));
        }
        return input;
    };
    return createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex');
}

function buildProbabilityCalibrations(
    options: OfflineTrainingExecutorOptions,
    preparedJobs: ReturnType<TrainingAdapterRegistry['preparar']>['jobs'],
    pipeline: TrainingPipelineReport<unknown>,
    calibrationOptions: Required<OfflineProbabilityCalibrationOptions>,
    now: () => Date
): OfflineProbabilityCalibrationRecord[] {
    const jobsByKey = new Map(preparedJobs.map(job => [
        `${job.context.lottery}|${job.context.period}|${job.context.engine}`,
        job
    ]));
    const records: OfflineProbabilityCalibrationRecord[] = [];

    for (const result of pipeline.results) {
        const job = jobsByKey.get(result.key);
        if (!job) continue;
        const profilePolicy = options.probabilityCalibrationByKey?.[result.key];
        const effectiveCalibrationOptions = profilePolicy
            ? resolveProbabilityCalibrationOptions(profilePolicy)
            : calibrationOptions;
        let calibrationConfig: ReturnType<TrainingAdapterRegistry['getProbabilityCalibrationConfig']>;
        let engineCalibrationConfig: ReturnType<TrainingAdapterRegistry['getEngineProbabilityCalibrationConfig']>;
        try {
            calibrationConfig = options.registry.getProbabilityCalibrationConfig(
                job.context.engine,
                job.context
            );
            engineCalibrationConfig = options.registry.getEngineProbabilityCalibrationConfig(
                job.context.engine,
                job.context
            );
        } catch (error) {
            records.push({
                key: result.key,
                status: 'failed',
                passedHoldoutGate: false,
                datasetHash: job.context.dataset?.datasetHash ?? '',
                weightsFingerprint: '',
                trainingDraws: 0,
                calibrationDraws: 0,
                holdoutDraws: 0,
                reason: error instanceof Error ? error.message : String(error)
            });
            continue;
        }
        if (!calibrationConfig && !engineCalibrationConfig) continue;

        const candidateWeights = result.report?.candidateWeights as unknown; 
        const weightsFingerprint = candidateWeights ? fingerprintWeights(candidateWeights) : '';
        const baseRecord = {
            key: result.key,
            datasetHash: job.context.dataset?.datasetHash ?? '',
            weightsFingerprint,
            passedHoldoutGate: false,
            trainingDraws: 0,
            campaignEvaluationDraws: 0,
            calibrationDraws: 0,
            holdoutDraws: 0
        };

        if (result.status !== 'completed' || !candidateWeights) {
            records.push({
                ...baseRecord,
                status: 'failed',
                reason: result.error ?? 'Treinamento não produziu pesos candidatos utilizáveis.'
            });
            continue;
        }

        try {
            const trainingCount = Math.floor(job.draws.length * job.config.trainingFraction);
            const modelTrainingDraws = job.draws.slice(0, trainingCount) as readonly TrainingDraw[];
            const campaignEvaluationCount = job.config.campaignEvaluationDraws;
            const campaignEvaluationDraws = campaignEvaluationCount === undefined
                ? []
                : job.draws.slice(trainingCount, trainingCount + campaignEvaluationCount) as readonly TrainingDraw[];
            const reserveStart = trainingCount + (campaignEvaluationCount ?? 0);
            const calibrationReserveDraws = job.draws.slice(reserveStart) as readonly TrainingDraw[];
            const legacyValidationDraws = campaignEvaluationCount === undefined
                ? job.draws.slice(trainingCount) as readonly TrainingDraw[]
                : calibrationReserveDraws;
            const calibrationCount = Math.floor(legacyValidationDraws.length * effectiveCalibrationOptions.calibrationFraction);
            const calibrationDraws = legacyValidationDraws.slice(0, calibrationCount);
            const holdoutDraws = legacyValidationDraws.slice(calibrationCount);
            if (modelTrainingDraws.length !== result.report!.trainingDraws ||
                (campaignEvaluationCount !== undefined && campaignEvaluationDraws.length !== result.report!.validationDraws)) {
                throw new Error('[OfflineTrainingExecutor] A divisão de treino/avaliação diverge do relatório da campanha.');
            }
            // A avaliação da campanha entra no histórico observável da calibração, mas nunca no holdout final.
            const calibrationHistory = campaignEvaluationCount === undefined
                ? modelTrainingDraws
                : [...modelTrainingDraws, ...campaignEvaluationDraws];
            if (calibrationDraws.length < effectiveCalibrationOptions.minCalibrationDraws ||
                holdoutDraws.length < effectiveCalibrationOptions.minHoldoutDraws) {
                records.push({
                    ...baseRecord,
                    status: 'insufficient-data',
                    trainingDraws: modelTrainingDraws.length,
                    campaignEvaluationDraws: campaignEvaluationDraws.length,
                    calibrationDraws: calibrationDraws.length,
                    holdoutDraws: holdoutDraws.length,
                    reason: `Segmentos insuficientes: calibração ${calibrationDraws.length}/${effectiveCalibrationOptions.minCalibrationDraws}; holdout ${holdoutDraws.length}/${effectiveCalibrationOptions.minHoldoutDraws}.`
                });
                continue;
            }

            const commonOptions = {
                context: job.context,
                trainingDraws: calibrationHistory,
                calibrationDraws,
                holdoutDraws,
                createdAt: now().toISOString(),
                minObservations: effectiveCalibrationOptions.minObservations,
                minPositiveEvents: effectiveCalibrationOptions.minPositiveEvents,
                minNegativeEvents: effectiveCalibrationOptions.minNegativeEvents,
                reliabilityBinCount: effectiveCalibrationOptions.reliabilityBinCount
            };
            const report: PredictiveProbabilityCalibrationRunnerReport | EngineProbabilityCalibrationRunnerReport =
                engineCalibrationConfig
                    ? EngineProbabilityCalibrationRunner.executar({
                        ...commonOptions,
                        weights: candidateWeights,
                        entityIds: engineCalibrationConfig.entityIds,
                        scoreHistory: engineCalibrationConfig.scoreHistory,
                        occurred: engineCalibrationConfig.occurred,
                        dimension: engineCalibrationConfig.dimension,
                        minTrainingDraws: engineCalibrationConfig.minTrainingDraws
                    })
                    : PredictiveProbabilityCalibrationRunner.executar({
                        ...commonOptions,
                        weights: candidateWeights as PredictiveScoringWeights,
                        config: calibrationConfig!
                    });

            const brierImproved = report.metrics.brierScore < report.metrics.baselineBrierScore;
            const logLossImproved = report.metrics.logLoss < report.metrics.baselineLogLoss;
            const validated = brierImproved && logLossImproved;
            records.push({
                ...baseRecord,
                status: validated ? 'validated' : 'not-improved',
                passedHoldoutGate: validated,
                trainingDraws: modelTrainingDraws.length,
                campaignEvaluationDraws: campaignEvaluationDraws.length,
                calibrationDraws: report.calibrationDraws,
                holdoutDraws: report.holdoutDraws,
                profile: report.profile,
                metrics: report.metrics,
                reason: validated
                    ? undefined
                    : 'O perfil não superou simultaneamente o baseline de taxa-base em Brier Score e Log Loss no holdout.'
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const insufficient = /insuficiente|vazio|mínimo exigido/i.test(message);
            records.push({
                ...baseRecord,
                status: insufficient ? 'insufficient-data' : 'failed',
                reason: message
            });
        }
    }
    return records;
}

export class OfflineTrainingExecutor {
    static executar(options: OfflineTrainingExecutorOptions): OfflineTrainingRunReport {
        if (!options || !(options.registry instanceof TrainingAdapterRegistry)) {
            throw new Error('[OfflineTrainingExecutor] Informe uma instância válida de TrainingAdapterRegistry.');
        }
        if (!(options.referenceDate instanceof Date) || Number.isNaN(options.referenceDate.getTime())) {
            throw new Error('[OfflineTrainingExecutor] referenceDate inválida.');
        }
        const probabilityCalibrationConfig = resolveProbabilityCalibrationOptions(options.probabilityCalibration);

        if (options.publishApprovedModels === true && !options.experimentRegistry) {
            throw new Error('[OfflineTrainingExecutor] Publicação exige GlobalExperimentRegistry para registrar tentativas entre campanhas.');
        }
        if (options.experimentRegistry && (!options.experimentId || !options.algorithmFingerprint || !options.configurationFingerprint || !options.preRegistration)) {
            throw new Error('[OfflineTrainingExecutor] Com experimentRegistry, informe experimentId, algorithmFingerprint, configurationFingerprint e preRegistration.');
        }

        const clock = options.now ?? (() => new Date());
        const started = clock();
        if (Number.isNaN(started.getTime())) throw new Error('[OfflineTrainingExecutor] O relógio retornou uma data inválida.');
        const startedAt = started.toISOString();
        const referenceDate = toDateOnly(options.referenceDate);
        const requested = canonicalizeRequest(options);
        const artifactRoot = path.resolve(options.artifactRoot ?? path.join(process.cwd(), 'artifacts', 'training-runs'));
        const runId = `run-${compactTimestamp(startedAt)}-${referenceDate.replace(/-/g, '')}`;
        const runDirectory = path.join(artifactRoot, runId);
        if (fs.existsSync(path.join(runDirectory, 'run-manifest.json'))) {
            throw new Error(`[OfflineTrainingExecutor] A execução ${runId} já possui manifesto. Escolha outro instante de execução.`);
        }

        const prepared = options.registry.preparar({
            lotteries: requested.lotteries,
            periods: requested.periods,
            engines: requested.engines,
            referenceDate: options.referenceDate,
            referenceDates: options.referenceDates,
            loader: options.loader
        });

        if (options.requireCompleteCoverage === true) {
            const uncovered = prepared.coverage.filter(item => !['prepared', 'insufficient-history', 'insufficient-data'].includes(item.status));
            if (uncovered.length > 0 || prepared.coverage.length !== requested.lotteries.length * requested.periods.length * requested.engines.length) {
                throw new Error(`[OfflineTrainingExecutor] Campanha controlada bloqueada: cobertura incompleta (${uncovered.length} combinações não preparadas).`);
            }
        }
        if (options.expectedDatasetFingerprints) {
            for (const lottery of requested.lotteries) for (const period of requested.periods) {
                const key = `${lottery}|${period}`;
                const expected = options.expectedDatasetFingerprints[key];
                const periodCoverage = prepared.coverage.filter(item => item.lottery === lottery && item.period === normalizePeriod(period));
                const periodUnavailable = periodCoverage.some(item => item.status === 'insufficient-history' || item.status === 'insufficient-data') &&
                    !prepared.jobs.some(job => job.context.lottery === lottery && job.context.period === normalizePeriod(period));
                if (periodUnavailable) {
                    if (expected !== undefined) throw new Error(`[OfflineTrainingExecutor] Fingerprint não pode ser exigido para período indisponível ${key}.`);
                    continue;
                }
                if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/i.test(expected)) {
                    throw new Error(`[OfflineTrainingExecutor] Fingerprint esperado ausente/inválido para ${key}.`);
                }
                const actualHashes = new Set(prepared.jobs
                    .filter(job => job.context.lottery === lottery && job.context.period === normalizePeriod(period))
                    .map(job => job.context.dataset?.datasetHash?.toLowerCase()));
                if (actualHashes.size !== 1 || !actualHashes.has(expected.toLowerCase())) {
                    throw new Error(`[OfflineTrainingExecutor] Dataset mudou após o preflight ou diverge do fingerprint esperado para ${key}.`);
                }
            }
        }

        if (options.probabilityCalibrationByKey) {
            const expectedPolicyKeys = new Set(prepared.jobs.map(job => `${job.context.lottery}|${job.context.period}|${job.context.engine}`));
            for (const key of expectedPolicyKeys) {
                if (!options.probabilityCalibrationByKey[key]) {
                    throw new Error(`[OfflineTrainingExecutor] Política probabilística específica ausente para ${key}.`);
                }
            }
            for (const key of Object.keys(options.probabilityCalibrationByKey)) {
                if (!expectedPolicyKeys.has(key)) throw new Error(`[OfflineTrainingExecutor] Política probabilística fora do escopo: ${key}.`);
            }
        }
        const probabilityCalibrationPolicies = Object.fromEntries(
            Object.entries(options.probabilityCalibrationByKey ?? {}).map(([key, policy]) => [key, resolveProbabilityCalibrationOptions(policy)])
        );
        let pipelineJobs = prepared.jobs;
        if (options.requireCompleteCoverage === true) {
            pipelineJobs = prepared.jobs.map(job => {
                const key = `${job.context.lottery}|${job.context.period}|${job.context.engine}`;
                const evaluationDraws = job.config.campaignEvaluationDraws;
                if (!Number.isInteger(evaluationDraws) || Number(evaluationDraws) < job.config.minValidationDraws) {
                    throw new Error(`[OfflineTrainingExecutor] campaignEvaluationDraws ausente/insuficiente para ${key}; o holdout final não será exposto à avaliação da campanha.`);
                }
                const trainingDraws = Math.floor(job.draws.length * job.config.trainingFraction);
                const calibrationReserveDraws = job.draws.length - trainingDraws - Number(evaluationDraws);
                const policy = probabilityCalibrationPolicies[key];
                if (!policy || calibrationReserveDraws < 0) {
                    throw new Error(`[OfflineTrainingExecutor] Reserva de calibração/holdout inválida ou política ausente para ${key}.`);
                }
                const calibrationDraws = Math.floor(calibrationReserveDraws * policy.calibrationFraction);
                const holdoutDraws = calibrationReserveDraws - calibrationDraws;
                if (calibrationDraws < policy.minCalibrationDraws || holdoutDraws < policy.minHoldoutDraws) {
                    throw new Error(`[OfflineTrainingExecutor] Segmentos independentes insuficientes para ${key}: calibração ${calibrationDraws}/${policy.minCalibrationDraws}; holdout ${holdoutDraws}/${policy.minHoldoutDraws}.`);
                }
                const pipelineEnd = trainingDraws + Number(evaluationDraws);
                return {
                    ...job,
                    draws: job.draws.slice(0, pipelineEnd),
                    config: { ...job.config, trainingDrawsOverride: trainingDraws }
                };
            });
        }

        const definitions = buildHypothesisDefinitions(prepared.jobs, requested);
        const baseReport: Omit<OfflineTrainingRunReport, 'completedAt' | 'pipeline' | 'publications' | 'familyId' | 'familyHash' | 'familyFilePath' | 'status' | 'globalExperiment' | 'probabilityCalibrations' | 'probabilityCalibrationFilePath'> = {
            schemaVersion: '1.0.0',
            runId,
            startedAt,
            referenceDate,
            runDirectory,
            requested,
            probabilityCalibrationConfig,
            probabilityCalibrationPolicies,
            coverage: prepared.coverage,
            coverageSummary: prepared.coverageSummary,
            skipped: prepared.skipped
        };

        if (prepared.jobs.length === 0) {
            const unavailableOnly = prepared.coverage.length === requested.lotteries.length * requested.periods.length * requested.engines.length &&
                prepared.coverage.length > 0 &&
                prepared.coverage.every(item => item.status === 'insufficient-history' || item.status === 'insufficient-data');
            const emptyRunStatus: OfflineTrainingRunReport['status'] = unavailableOnly ? 'completed' : 'blocked-no-jobs';
            const report: OfflineTrainingRunReport = {
                ...baseReport,
                status: emptyRunStatus,
                completedAt: clock().toISOString(),
                familyId: null,
                familyHash: null,
                familyFilePath: null,
                pipeline: null,
                publications: [],
                probabilityCalibrations: [],
                probabilityCalibrationFilePath: null,
                globalExperiment: null
            };
            fs.mkdirSync(runDirectory, { recursive: true });
            atomicWriteJson(path.join(runDirectory, 'run-manifest.json'), {
                ...baseReport,
                status: emptyRunStatus,
                preparedJobKeys: [],
                coverageOnly: unavailableOnly,
                frozenBeforeTraining: true
            });
            atomicWriteJson(path.join(runDirectory, 'run-report.json'), report);
            return report;
        }

        if (definitions.length === 0) {
            const report: OfflineTrainingRunReport = {
                ...baseReport,
                status: 'blocked-no-baseline',
                completedAt: clock().toISOString(),
                familyId: null,
                familyHash: null,
                familyFilePath: null,
                pipeline: null,
                publications: [],
                probabilityCalibrations: [],
                probabilityCalibrationFilePath: null,
                globalExperiment: null
            };
            fs.mkdirSync(runDirectory, { recursive: true });
            atomicWriteJson(path.join(runDirectory, 'run-manifest.json'), {
                ...baseReport,
                status: 'blocked-no-baseline',
                preparedJobKeys: prepared.jobs.map(job => `${job.context.lottery}|${job.context.period}|${job.context.engine}`),
                frozenBeforeTraining: false,
                blockingReason: 'Nenhum job preparado declarou um baseline matemático do acaso.'
            });
            atomicWriteJson(path.join(runDirectory, 'run-report.json'), report);
            return report;
        }

        const familyStore = options.familyStore ?? new HypothesisFamilyStore(path.join(artifactRoot, 'families'));
        const frozen = familyStore.freeze({
            frozenAt: clock().toISOString(),
            referenceDate,
            scope: requested,
            hypotheses: definitions
        });

        // A tentativa global é registrada após congelar a família local e antes de qualquer treinamento.
        let globalExperiment: OfflineTrainingRunReport['globalExperiment'] = null;
        let repeatedLineageKeys = new Set<string>();
        if (options.experimentRegistry) {
            const registration = options.experimentRegistry.registerBeforeTraining({
                experimentId: options.experimentId!,
                runId,
                registeredAt: clock().toISOString(),
                hypothesisFamily: frozen.manifest,
                algorithmFingerprint: options.algorithmFingerprint!,
                configurationFingerprint: options.configurationFingerprint!,
                preRegistration: options.preRegistration!
            });
            repeatedLineageKeys = new Set(registration.repeatedLineageKeys);
            globalExperiment = {
                experimentId: registration.experimentId,
                ledgerPath: registration.ledgerPath,
                repeatedLineageKeys: [...registration.repeatedLineageKeys],
                automaticPromotionAllowed: registration.automaticPromotionAllowed,
                globalMultiplicity: { ...registration.globalMultiplicity },
                globalDecisionSummary: null
            };
        }

        // O manifesto do plano e das famílias local/global é gravado antes de qualquer treinamento.
        fs.mkdirSync(runDirectory, { recursive: true });
        const familyFilePath = path.resolve(frozen.filePath);
        atomicWriteJson(path.join(runDirectory, 'run-manifest.json'), {
            ...baseReport,
            status: 'frozen',
            familyId: frozen.manifest.familyId,
            familyHash: frozen.manifest.familyHash,
            familyFilePath,
            frozenHypothesisFamily: frozen.manifest,
            preparedJobKeys: prepared.jobs.map(job => `${job.context.lottery}|${job.context.period}|${job.context.engine}`),
            frozenBeforeTraining: true,
            publishApprovedModels: options.publishApprovedModels === true,
            globalExperiment
        });

        const pipeline = TrainingPipeline.executar(pipelineJobs, clock, frozen.manifest);
        let candidateArtifactPersistence: OfflineTrainingRunReport['candidateArtifactPersistence'] = null;
        if (options.candidateArtifactStore) {
            const metadata = options.candidateArtifactMetadata;
            if (!metadata) throw new Error('[OfflineTrainingExecutor] candidateArtifactMetadata é obrigatório quando a persistência independente está habilitada.');
            const expectedKeys = pipeline.results.map(result => `${result.context.lottery}|${result.context.period}|${result.context.engine}`).sort();
            const suppliedKeys = Object.keys(metadata.profileFingerprintByKey ?? {}).sort();
            if (expectedKeys.length !== suppliedKeys.length || expectedKeys.some((key, index) => key !== suppliedKeys[index])) {
                throw new Error('[OfflineTrainingExecutor] Profile fingerprints devem cobrir exatamente os jobs executados, sem faltas ou extras.');
            }
            for (const [field, value] of Object.entries({ algorithmFingerprint: metadata.algorithmFingerprint, configurationFingerprint: metadata.configurationFingerprint })) {
                if (typeof value !== 'string' || !/^[a-f0-9]{64}$/i.test(value)) throw new Error(`[OfflineTrainingExecutor] ${field} inválido para persistência de candidatos.`);
            }
            for (const [key, value] of Object.entries(metadata.profileFingerprintByKey)) {
                if (!/^[a-f0-9]{64}$/i.test(value)) throw new Error(`[OfflineTrainingExecutor] Profile fingerprint inválido para ${key}.`);
            }
            const persisted = options.candidateArtifactStore.persistPipeline(pipeline, {
                dimension: 'main', runId, referenceDate,
                algorithmFingerprint: metadata.algorithmFingerprint, configurationFingerprint: metadata.configurationFingerprint,
                profileFingerprintByKey: metadata.profileFingerprintByKey, attemptedAt: clock().toISOString()
            });
            candidateArtifactPersistence = { enabled: true, dimension: 'main', persistedContexts: persisted.length, results: persisted };
        }
        const probabilityCalibrations = buildProbabilityCalibrations(options, prepared.jobs, pipeline as TrainingPipelineReport<unknown>, probabilityCalibrationConfig, clock);
        const probabilityCalibrationFilePath = probabilityCalibrations.length > 0
            ? path.join(runDirectory, 'probability-calibrations.json')
            : null;
        if (probabilityCalibrationFilePath) {
            atomicWriteJson(probabilityCalibrationFilePath, {
                schemaVersion: '1.0.0',
                runId,
                referenceDate,
                generatedAt: clock().toISOString(),
                profiles: probabilityCalibrations
            });
        }
        if (options.experimentRegistry && options.experimentId) {
            const pipelineByKey = new Map(pipeline.results.map(result => [result.key, result]));
            const completion = options.experimentRegistry.completeAttempt({
                experimentId: options.experimentId,
                runId,
                completedAt: clock().toISOString(),
                results: definitions.map(definition => {
                    const result = pipelineByKey.get(definition.key);
                    return {
                        key: definition.key,
                        status: !result ? 'skipped' : result.status === 'completed' ? 'completed' : result.status === 'failed' ? 'failed' : 'skipped',
                        pValueRaw: result?.promotionAssessment?.pValueRaw ?? null,
                        pValueAdjusted: result?.promotionAssessment?.pValueAdjusted ?? null,
                        liftPerDraw: result?.promotionAssessment?.liftPerDraw ?? null
                    };
                })
            });
            if (globalExperiment) {
                globalExperiment.globalDecisionSummary = {
                    hypotheses: completion.decisions.length,
                    globallySignificant: completion.globallySignificantCount
                };
            }
        }
        const publications: OfflinePublicationRecord[] = [];
        const weightRegistry = options.weightRegistry ?? new WeightRegistry();

        for (const result of pipeline.results) {
            if (repeatedLineageKeys.has(result.key)) {
                publications.push({
                    key: result.key,
                    status: 'not-eligible',
                    reason: 'A mesma linhagem loteria/período/motor já foi experimentada em campanha anterior. Promoção automática bloqueada até existir protocolo sequencial ou correção entre campanhas previamente aprovado.'
                });
                continue;
            }
            if (result.status !== 'completed' || !result.report || !result.promotionAssessment || !result.report.passed) {
                publications.push({
                    key: result.key,
                    status: 'not-eligible',
                    reason: result.error ?? result.promotionAssessment?.reasons.join(' ') ?? result.report?.reasons.join(' ') ?? 'Job sem evidência de promoção.'
                });
                continue;
            }
            // Decisões do ledger legado de alpha-spending permanecem apenas no relatório histórico;
            // a confirmação é recalculada pelo manifesto Holm CP-6 vinculado à autorização humana.
            if (options.publishApprovedModels !== true) {
                publications.push({
                    key: result.key,
                    status: 'eligible-not-published',
                    reason: 'Modo diagnóstico: publicação desabilitada explicitamente.'
                });
                continue;
            }
            let promotionAuthorization = options.promotionAuthorizations?.[result.key];
            try {
                if (!promotionAuthorization && options.promotionAuthorizationLedger) {
                    promotionAuthorization = options.promotionAuthorizationLedger.exigirAprovacaoPorChave(result.key);
                }
                if (!promotionAuthorization) {
                    throw new Error('Autorização humana CP-6 ausente ou não registrada no ledger CP-11 para esta chave; publicação bloqueada.');
                }
                const publication: WeightPublicationResult = WeightPublisher.publicar({
                    job: result,
                    trainedAt: clock().toISOString(),
                    stabilityWindows: result.report.stabilityWindows,
                    promotionAuthorization,
                    promotionAuthorizationLedger: options.promotionAuthorizationLedger
                }, weightRegistry);
                publications.push({
                    key: result.key,
                    status: 'published',
                    modelVersion: publication.entry.modelVersion,
                    filePath: publication.filePath
                });
            } catch (error) {
                publications.push({
                    key: result.key,
                    status: 'publication-failed',
                    reason: error instanceof Error ? error.message : String(error)
                });
            }
        }

        const completedAt = clock().toISOString();
        const publicationFailures = publications.filter(item => item.status === 'publication-failed').length;
        const calibrationFailures = probabilityCalibrations.filter(item => item.status === 'failed').length;
        const status = pipeline.failedJobs > 0 || publicationFailures > 0 || calibrationFailures > 0
            ? 'completed-with-errors'
            : 'completed';
        const report: OfflineTrainingRunReport = {
            ...baseReport,
            status,
            completedAt,
            familyId: frozen.manifest.familyId,
            familyHash: frozen.manifest.familyHash,
            familyFilePath,
            pipeline,
            candidateArtifactPersistence,
            publications,
            probabilityCalibrations,
            probabilityCalibrationFilePath,
            globalExperiment
        };

        atomicWriteJson(path.join(runDirectory, 'run-report.json'), {
            ...report,
            candidateArtifactPersistence,
            pipeline: {
                startedAt: pipeline.startedAt,
                completedAt: pipeline.completedAt,
                totalJobs: pipeline.totalJobs,
                completedJobs: pipeline.completedJobs,
                failedJobs: pipeline.failedJobs,
                candidatesPassed: pipeline.candidatesPassed,
                candidatesRejected: pipeline.candidatesRejected,
                statisticalFamilySize: pipeline.statisticalFamilySize,
                hypothesisFamilyId: pipeline.hypothesisFamilyId,
                hypothesisFamilyHash: pipeline.hypothesisFamilyHash,
                unavailableHypotheses: pipeline.unavailableHypotheses,
                confirmatoryHolmEvidence: pipeline.confirmatoryHolmEvidence,
                results: summarizePipelineResults(pipeline)
            }
        });
        return report;
    }
}

export default OfflineTrainingExecutor;
