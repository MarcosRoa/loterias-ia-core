// ============================================
// CAMINHO: src/ai/services/ExploratoryLearningCurveRunner.ts
// DATA: 11/11/2026
// MOTIVO: Corrigir compatibilidade com AdaptiveLearningConfig, declarando concursosMinimos na configuração padrão das curvas exploratórias.
// ============================================
// IMPLEMENTA:
// - Preparação de curvas para Mega-Sena, Quina e Lotofácil nos seis períodos canônicos.
// - Divisão cronológica por concurso em desenvolvimento, validação exploratória e cauda histórica reservada.
// - Geração reproduzível de tamanhos crescentes de treinamento.
// - Fingerprints dos fontes do algoritmo, da configuração e dos datasets reais.
// - Pré-registro obrigatório no LearningCurveRegistry antes dos callbacks.
// - Execução inelegível para promoção, aprovação ou publicação de pesos.
// - Define explicitamente concursosMinimos para respeitar o piso de concursos independentes do AdaptiveLearning.
// - Resumo auditável dos perfis preparados, executados, ignorados ou com falha.
// ============================================

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { CsvLoader } from '../../services/CsvLoader';
import { PERIOD_KEYS, PeriodKey, normalizePeriod } from '../config/periods';
import { TrainingDatasetFactory, TrainingDatasetLoader, TrainingDraw } from './TrainingDatasetFactory';
import { PredictiveCalibrationAdapter } from './PredictiveCalibrationAdapter';
import { TrainingProfileRegistry } from './TrainingProfileRegistry';
import { LearningCurveEvaluator, LearningCurveInput, LearningCurvePlanManifest, LearningCurveReport } from './LearningCurveEvaluator';
import { LearningCurveRegistry, LearningCurveExecutionResult } from './LearningCurveRegistry';
import { TrainingContext } from './TrainingCampaign';
import { fingerprintDataset } from './DatasetFingerprint';
import { AdaptiveCalibrationConfig } from './AdaptiveCalibration';
import { AdaptiveLearningConfig } from './AdaptiveLearning';

export const EXPLORATORY_CURVE_PROTOCOL_VERSION = '1.0.0' as const;
export const EXPLORATORY_CURVE_SPLIT = Object.freeze({
    developmentFraction: 0.60,
    exploratoryValidationFraction: 0.20,
    historicalReserveFraction: 0.20
});
export const EXPLORATORY_TRAINING_SIZE_FRACTIONS = Object.freeze([0.20, 0.40, 0.60, 0.80, 1.00]);
/** FrequencyAnalyzer.getEstabilidade precisa de quatro concursos para formar duas metades. */
export const EXPLORATORY_MIN_TRAINING_UNITS = 5;

const SUPPORTED_LOTTERIES = ['megasena', 'quina', 'lotofacil'] as const;
type SupportedLottery = typeof SUPPORTED_LOTTERIES[number];

/** Estes valores reproduzem explicitamente os defaults atuais de AdaptiveLearning; não são hiperparâmetros aprovados. */
export const CURRENT_ADAPTIVE_LEARNING_DEFAULTS: Readonly<AdaptiveLearningConfig> = Object.freeze({
    pesoMinimo: 0.25,
    pesoMaximo: 4.0,
    alteracaoMaxima: 0.15,
    amostrasMinimas: 100,
    concursosMinimos: 30,
    sensibilidade: 0.50,
    suavizacao: 0.20
});

export interface ExploratoryCurveSplit<TDraw> {
    developmentDraws: TDraw[];
    exploratoryValidationDraws: TDraw[];
    historicalReserveDraws: TDraw[];
    developmentUnits: number;
    exploratoryValidationUnits: number;
    historicalReserveUnits: number;
    developmentStartDate: string;
    developmentEndDate: string;
    exploratoryValidationStartDate: string;
    exploratoryValidationEndDate: string;
    historicalReserveStartDate: string;
    historicalReserveEndDate: string;
    developmentDatasetHash: string;
    exploratoryValidationDatasetHash: string;
    historicalReserveDatasetHash: string;
    warning: string;
}

export interface ExploratoryCurveProfileRequest {
    lottery: string;
    period: string | number;
}

export interface ExploratoryCurveRunnerOptions {
    projectRoot?: string;
    outputRoot?: string;
    referenceDate?: Date;
    loader?: TrainingDatasetLoader;
    profiles?: TrainingProfileRegistry;
    registry?: LearningCurveRegistry;
    now?: () => Date;
}

export interface ExploratoryCurvePlanResult {
    lottery: SupportedLottery;
    period: PeriodKey;
    profileKey: string;
    analysisId: string;
    status: 'planned';
    plan: LearningCurvePlanManifest;
    split: Omit<ExploratoryCurveSplit<TrainingDraw>, 'developmentDraws' | 'exploratoryValidationDraws' | 'historicalReserveDraws'>;
}

export interface ExploratoryCurveRunResult {
    lottery: SupportedLottery;
    period: PeriodKey;
    profileKey: string;
    analysisId: string;
    status: 'planned' | 'completed' | 'failed' | 'skipped';
    reason?: string;
    reportHash?: string;
    reportPath?: string;
    points?: LearningCurveReport['points'];
    split?: ExploratoryCurvePlanResult['split'];
    registration?: LearningCurveExecutionResult['registration'];
}

export interface ExploratoryCurveBatchReport {
    schemaVersion: '1.0.0';
    runId: string;
    createdAt: string;
    mode: 'plan-only' | 'executed';
    evidenceClass: 'exploratory-only';
    promotionEligible: false;
    supportedLotteries: readonly SupportedLottery[];
    splitProtocol: typeof EXPLORATORY_CURVE_SPLIT;
    trainingSizeFractions: readonly number[];
    results: ExploratoryCurveRunResult[];
    summaryPath: string | null;
    warnings: string[];
}

interface AtomicDrawUnit {
    key: string;
    date: string;
    rows: TrainingDraw[];
}

function isoDate(value: string, label: string): string {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new Error(`[ExploratoryLearningCurveRunner] ${label} inválida: ${value}.`);
    }
    const parsed = Date.parse(`${value}T00:00:00.000Z`);
    if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value) {
        throw new Error(`[ExploratoryLearningCurveRunner] ${label} inválida: ${value}.`);
    }
    return value;
}

function groupDraws(draws: readonly TrainingDraw[]): AtomicDrawUnit[] {
    if (!Array.isArray(draws) || draws.length < 10) {
        throw new Error('[ExploratoryLearningCurveRunner] São necessários ao menos 10 concursos para a divisão exploratória 60/20/20.');
    }
    const units: AtomicDrawUnit[] = [];
    const seen = new Set<string>();
    let previousDate = '';
    for (const draw of draws) {
        const date = isoDate(draw.date, 'data do concurso');
        const key = `${draw.contest}|${date}`;
        if (date < previousDate) {
            throw new Error('[ExploratoryLearningCurveRunner] Os concursos precisam estar em ordem cronológica crescente.');
        }
        previousDate = date;
        const last = units[units.length - 1];
        if (last?.key === key) {
            last.rows.push(draw);
            continue;
        }
        if (seen.has(key)) {
            throw new Error(`[ExploratoryLearningCurveRunner] Concurso ${key} aparece em blocos não contíguos.`);
        }
        seen.add(key);
        units.push({ key, date, rows: [draw] });
    }
    return units;
}

function flatten(units: readonly AtomicDrawUnit[]): TrainingDraw[] {
    return units.flatMap(unit => unit.rows);
}

export function buildExploratoryCurveSplit(draws: readonly TrainingDraw[]): ExploratoryCurveSplit<TrainingDraw> {
    const units = groupDraws(draws);
    // A fronteira entre os três segmentos deve ocorrer entre datas, nunca entre
    // concursos da mesma data (a Quina pode ter mais de um concurso no dia).
    const dateGroups: Array<{ date: string; units: AtomicDrawUnit[] }> = [];
    for (const unit of units) {
        const last = dateGroups[dateGroups.length - 1];
        if (last?.date === unit.date) last.units.push(unit);
        else dateGroups.push({ date: unit.date, units: [unit] });
    }
    const reserveDateCount = Math.max(1, Math.floor(dateGroups.length * EXPLORATORY_CURVE_SPLIT.historicalReserveFraction));
    const validationDateCount = Math.max(1, Math.floor(dateGroups.length * EXPLORATORY_CURVE_SPLIT.exploratoryValidationFraction));
    const developmentDateCount = dateGroups.length - reserveDateCount - validationDateCount;
    const developmentUnits = dateGroups.slice(0, developmentDateCount).flatMap(group => group.units);
    const validationUnits = dateGroups.slice(developmentDateCount, developmentDateCount + validationDateCount).flatMap(group => group.units);
    const reserveUnits = dateGroups.slice(developmentDateCount + validationDateCount).flatMap(group => group.units);
    const developmentDraws = flatten(developmentUnits);
    const exploratoryValidationDraws = flatten(validationUnits);
    const historicalReserveDraws = flatten(reserveUnits);
    if (reserveUnits.length < 1 || validationUnits.length < 1 || developmentUnits.length < 5) {
        throw new Error(`[ExploratoryLearningCurveRunner] Divisão insuficiente: desenvolvimento=${developmentUnits.length}, validação=${validationUnits.length}, reserva=${reserveUnits.length}.`);
    }

    const developmentDatasetHash = fingerprintDataset(developmentDraws);
    const exploratoryValidationDatasetHash = fingerprintDataset(exploratoryValidationDraws);
    const historicalReserveDatasetHash = fingerprintDataset(historicalReserveDraws);

    if (new Set([developmentDatasetHash, exploratoryValidationDatasetHash, historicalReserveDatasetHash]).size !== 3) {
        throw new Error('[ExploratoryLearningCurveRunner] Os três segmentos não possuem fingerprints distintos.');
    }

    return {
        developmentDraws,
        exploratoryValidationDraws,
        historicalReserveDraws,
        developmentUnits: developmentUnits.length,
        exploratoryValidationUnits: validationUnits.length,
        historicalReserveUnits: reserveUnits.length,
        developmentStartDate: developmentUnits[0].date,
        developmentEndDate: developmentUnits[developmentUnits.length - 1].date,
        exploratoryValidationStartDate: validationUnits[0].date,
        exploratoryValidationEndDate: validationUnits[validationUnits.length - 1].date,
        historicalReserveStartDate: reserveUnits[0].date,
        historicalReserveEndDate: reserveUnits[reserveUnits.length - 1].date,
        developmentDatasetHash,
        exploratoryValidationDatasetHash,
        historicalReserveDatasetHash,
        warning: 'A cauda histórica foi excluída desta execução, mas não é um holdout virgem: o histórico já foi disponibilizado em auditorias e análises anteriores. Confirmação independente exige concursos futuros posteriores ao pré-registro.'
    };
}

export function buildExploratoryTrainingSizes(developmentUnits: number): number[] {
    if (!Number.isInteger(developmentUnits) || developmentUnits < EXPLORATORY_MIN_TRAINING_UNITS) {
        throw new Error('[ExploratoryLearningCurveRunner] developmentUnits deve ser inteiro e >= 5.');
    }
    return [...new Set(EXPLORATORY_TRAINING_SIZE_FRACTIONS
        .map(fraction => Math.max(EXPLORATORY_MIN_TRAINING_UNITS, Math.floor(developmentUnits * fraction))))]
        .sort((a, b) => a - b);
}

function sourceFingerprint(projectRoot: string): string {
    const sourceFiles = [
        'src/ai/services/PredictiveCalibrationAdapter.ts',
        'src/ai/services/AdaptiveCalibration.ts',
        'src/ai/services/AdaptiveLearning.ts',
        'src/ai/services/AdaptiveLearningState.ts',
        'src/ai/services/AdaptiveBrain.ts',
        'src/ai/services/FeatureEngineering.ts',
        'src/ai/services/FactorEvaluation.ts',
        'src/ai/services/StatisticsContext.ts',
        'src/ai/analysis/FrequencyAnalyzer.ts',
        'src/ai/analysis/DelayAnalyzer.ts',
        'src/ai/analysis/DispersionAnalyzer.ts',
        'src/ai/analysis/PatternAnalyzer.ts',
        'src/ai/analysis/ProbabilityAnalyzer.ts',
        'src/ai/services/PredictiveScoring.ts',
        'src/ai/services/WalkForwardTrainer.ts',
        'src/ai/services/DatasetFingerprint.ts',
        'src/ai/services/TrainingDatasetFactory.ts',
        'src/services/CsvLoader.ts',
        'src/services/PeriodContext.ts',
        'src/statistics/parsers/ParserFactory.ts',
        'src/statistics/parsers/MegaSenaParser.ts',
        'src/statistics/parsers/QuinaParser.ts',
        'src/statistics/parsers/LotofacilParser.ts',
        'src/ai/services/LearningCurveEvaluator.ts',
        'src/ai/services/ExploratoryLearningCurveRunner.ts'
    ];
    const sourceManifest = sourceFiles.map(relativePath => {
        const absolutePath = path.join(projectRoot, relativePath);
        if (!fs.existsSync(absolutePath)) {
            throw new Error(`[ExploratoryLearningCurveRunner] Fonte do algoritmo ausente: ${relativePath}.`);
        }
        const content = fs.readFileSync(absolutePath);
        return { path: relativePath, sha256: createHash('sha256').update(content).digest('hex') };
    });
    return fingerprintDataset(sourceManifest);
}

function resolveCalibrationConfig(context: TrainingContext): Omit<AdaptiveCalibrationConfig, 'loteria'> {
    const lottery = CsvLoader.normalizeLotteryType(context.lottery);
    const domain: Readonly<Record<SupportedLottery, { maxNumero: number; quantidadeNumeros: number }>> = {
        megasena: { maxNumero: 60, quantidadeNumeros: 6 },
        quina: { maxNumero: 80, quantidadeNumeros: 5 },
        lotofacil: { maxNumero: 25, quantidadeNumeros: 15 }
    };
    if (!(SUPPORTED_LOTTERIES as readonly string[]).includes(lottery)) {
        throw new Error(`[ExploratoryLearningCurveRunner] Loteria não suportada na curva preditiva: ${lottery}.`);
    }
    const rules = domain[lottery as SupportedLottery];
    return {
        maxNumero: rules.maxNumero,
        incluirZero: false,
        quantidadeNumeros: rules.quantidadeNumeros,
        // FrequencyAnalyzer.getEstabilidade exige uma janela estrutural de ao menos 4 concursos.
        // O 4 é piso técnico do código atual, não suficiência estatística nem parâmetro aprovado.
        minTreino: 4,
        passo: 1,
        // Valores explícitos copiados dos defaults atuais de AdaptiveLearning.
        // A curva mede esse algoritmo existente; não os declara ótimos.
        adaptiveLearning: { ...CURRENT_ADAPTIVE_LEARNING_DEFAULTS }
    };
}

function buildTimestampId(date: Date, lottery: string, period: string, dataHash: string): string {
    const stamp = date.toISOString().replace(/[^0-9TZ]/g, '-');
    return `curve-${lottery}-${period}-${stamp}-${dataHash.slice(0, 8)}`;
}

function writeJsonAtomic(filePath: string, value: unknown): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    const descriptor = fs.openSync(temporaryPath, 'wx', 0o600);
    try {
        fs.writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
        fs.fsyncSync(descriptor);
    } finally {
        fs.closeSync(descriptor);
    }
    fs.renameSync(temporaryPath, filePath);
}

export class ExploratoryLearningCurveRunner {
    private readonly projectRoot: string;
    private readonly outputRoot: string;
    private readonly profiles: TrainingProfileRegistry;
    private readonly registry: LearningCurveRegistry;
    private readonly now: () => Date;
    private readonly adapter: PredictiveCalibrationAdapter;
    private readonly algorithmFingerprint: string;
    private readonly referenceDate?: Date;

    constructor(options: ExploratoryCurveRunnerOptions = {}) {
        this.projectRoot = options.projectRoot ?? process.cwd();
        this.outputRoot = options.outputRoot ?? path.join(this.projectRoot, 'artifacts', 'learning-curves');
        this.profiles = options.profiles ?? TrainingProfileRegistry.createDraftCatalog();
        this.registry = options.registry ?? new LearningCurveRegistry(this.outputRoot);
        this.now = options.now ?? (() => new Date());
        this.referenceDate = options.referenceDate;
        if (this.referenceDate && (!(this.referenceDate instanceof Date) || Number.isNaN(this.referenceDate.getTime()))) {
            throw new Error('[ExploratoryLearningCurveRunner] referenceDate inválida.');
        }
        this.algorithmFingerprint = sourceFingerprint(this.projectRoot);
        this.adapter = new PredictiveCalibrationAdapter({
            getCalibrationConfig: context => resolveCalibrationConfig(context),
            getCampaignConfig: () => {
                throw new Error('[ExploratoryLearningCurveRunner] Curvas exploratórias não utilizam configuração de campanha nem aprovam perfis.');
            },
            getChanceBaselineConfig: context => this.profiles.getChanceBaselineConfig(context)
        });
        this.loader = options.loader;
    }

    private readonly loader?: TrainingDatasetLoader;

    private buildInput(lotteryValue: string, periodValue: string | number): {
        input: LearningCurveInput<TrainingDraw, ReturnType<PredictiveCalibrationAdapter['getBaseline']>>;
        plan: LearningCurvePlanManifest;
        split: ExploratoryCurveSplit<TrainingDraw>;
        lottery: SupportedLottery;
        period: PeriodKey;
    } {
        const lottery = CsvLoader.normalizeLotteryType(lotteryValue);
        if (!(SUPPORTED_LOTTERIES as readonly string[]).includes(lottery)) {
            throw new Error(`[ExploratoryLearningCurveRunner] Modalidade não coberta pelo adaptador preditivo: ${lottery}.`);
        }
        const period = normalizePeriod(periodValue);
        const profile = this.profiles.get(lottery, period);
        if (profile.status !== 'draft') {
            throw new Error(`[ExploratoryLearningCurveRunner] O runner exploratório espera perfil draft; recebido ${profile.status} em ${profile.profileId}.`);
        }
        const now = this.now();
        if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
            throw new Error('[ExploratoryLearningCurveRunner] Relógio inválido.');
        }
        const createdAt = now.toISOString();
        const dataset = TrainingDatasetFactory.criar(lottery, period, this.referenceDate, this.loader);
        const split = buildExploratoryCurveSplit(dataset.draws);
        const trainingSizes = buildExploratoryTrainingSizes(split.developmentUnits);
        const context: TrainingContext = {
            lottery,
            period,
            engine: 'predictive',
            dataset: {
                period: dataset.period,
                referenceDate: dataset.referenceDate,
                startDate: dataset.startDate,
                endDate: dataset.endDate,
                sourceDraws: dataset.sourceDraws,
                selectedDraws: dataset.selectedDraws,
                firstDate: dataset.firstDate,
                lastDate: dataset.lastDate,
                datasetHash: dataset.datasetHash
            }
        };
        const calibrationConfig = resolveCalibrationConfig(context);
        const configuration = {
            protocolVersion: EXPLORATORY_CURVE_PROTOCOL_VERSION,
            split: EXPLORATORY_CURVE_SPLIT,
            trainingSizeFractions: EXPLORATORY_TRAINING_SIZE_FRACTIONS,
            trainingSizes,
            calibrationConfig,
            profileStatus: profile.status,
            profileVersion: profile.profileVersion,
            historicalReserveDatasetHash: split.historicalReserveDatasetHash,
            historicalReserveStartDate: split.historicalReserveStartDate,
            historicalReserveEndDate: split.historicalReserveEndDate,
            reserveInterpretation: 'historical-reserve-not-virgin-confirmatory'
        };
        const configurationFingerprint = fingerprintDataset(configuration);
        const analysisId = buildTimestampId(now, lottery, period, dataset.datasetHash);
        const profileKey = `predictive|${lottery}|${period}`;
        const preRegistration = [
            'CURVA EXPLORATORIA PRÉ-REGISTRADA; NÃO ELEGÍVEL PARA APROVAÇÃO OU PUBLICAÇÃO.',
            `Perfil=${profileKey}; analysisId=${analysisId}; datasetHash=${dataset.datasetHash}.`,
            'Divisão cronológica por unidade de concurso: 60% desenvolvimento, 20% validação exploratória comum e 20% cauda histórica excluída desta execução.',
            `Tamanhos crescentes (unidades de concurso)=${trainingSizes.join(',')}; sufixos aninhados do bloco de desenvolvimento.`,
            `Calibração exploratória fixa: minTreino=4 (piso estrutural do FrequencyAnalyzer, não mínimo estatístico), passo=1, AdaptiveLearning defaults=${fingerprintDataset(CURRENT_ADAPTIVE_LEARNING_DEFAULTS)}.`,
            `Cauda excluída: ${split.historicalReserveStartDate}..${split.historicalReserveEndDate}; hash=${split.historicalReserveDatasetHash}.`,
            'A cauda histórica não é holdout virgem; auditorias anteriores já examinaram este histórico. Confirmação independente exige concursos futuros posteriores ao pré-registro.',
            'Os resultados podem orientar desenho de parâmetros, mas não aprovam pesos, não comprovam vantagem e não podem ser publicados.'
        ].join(' ');
        const input: LearningCurveInput<TrainingDraw, ReturnType<PredictiveCalibrationAdapter['getBaseline']>> = {
            analysisId,
            profileKey,
            createdAt,
            preRegistration,
            algorithmFingerprint: this.algorithmFingerprint,
            configurationFingerprint,
            context,
            developmentDraws: split.developmentDraws,
            exploratoryValidationDraws: split.exploratoryValidationDraws,
            trainingSizes,
            chanceBaseline: this.profiles.getChanceBaselineConfig(context),
            getDate: draw => draw.date,
            getUnitKey: draw => `${draw.contest}|${draw.date}`,
            callbacks: {
                evaluationProtocol: 'expanding-window',
                train: (draws, currentContext) => this.adapter.train(draws, currentContext),
                evaluate: (validation, weights, currentContext, training) =>
                    this.adapter.evaluate(validation, weights, currentContext, training),
                validateWeights: (weights, currentContext) => this.adapter.validateWeights(weights, currentContext)
            }
        };
        const plan = LearningCurveEvaluator.prepararPlano(input);
        return { input, plan, split, lottery: lottery as SupportedLottery, period };
    }

    planProfile(lottery: string, period: string | number): ExploratoryCurvePlanResult {
        const built = this.buildInput(lottery, period);
        const { split, plan } = built;
        return {
            lottery: built.lottery,
            period: built.period,
            profileKey: plan.profileKey,
            analysisId: plan.analysisId,
            status: 'planned',
            plan,
            split: {
                developmentUnits: split.developmentUnits,
                exploratoryValidationUnits: split.exploratoryValidationUnits,
                historicalReserveUnits: split.historicalReserveUnits,
                developmentStartDate: split.developmentStartDate,
                developmentEndDate: split.developmentEndDate,
                exploratoryValidationStartDate: split.exploratoryValidationStartDate,
                exploratoryValidationEndDate: split.exploratoryValidationEndDate,
                historicalReserveStartDate: split.historicalReserveStartDate,
                historicalReserveEndDate: split.historicalReserveEndDate,
                developmentDatasetHash: split.developmentDatasetHash,
                exploratoryValidationDatasetHash: split.exploratoryValidationDatasetHash,
                historicalReserveDatasetHash: split.historicalReserveDatasetHash,
                warning: split.warning
            }
        };
    }

    runProfile(lotteryValue: string, periodValue: string | number): ExploratoryCurveRunResult {
        let lottery: SupportedLottery;
        let period: PeriodKey;
        try {
            const canonicalLottery = CsvLoader.normalizeLotteryType(lotteryValue);
            if (!(SUPPORTED_LOTTERIES as readonly string[]).includes(canonicalLottery)) {
                throw new Error(`[ExploratoryLearningCurveRunner] Modalidade não coberta pelo adaptador preditivo: ${canonicalLottery}.`);
            }
            lottery = canonicalLottery as SupportedLottery;
            period = normalizePeriod(periodValue);
            const built = this.buildInput(lottery, period);
            const execution = this.registry.executar(built.input);
            return {
                lottery: built.lottery,
                period: built.period,
                profileKey: execution.report.profileKey,
                analysisId: execution.report.analysisId,
                status: 'completed',
                reportHash: execution.completion.reportHash,
                reportPath: execution.completion.reportPath,
                points: execution.report.points,
                split: this.planProfileSummary(built.split),
                registration: execution.registration
            };
        } catch (error) {
            let canonicalLottery = String(lotteryValue);
            try { canonicalLottery = CsvLoader.normalizeLotteryType(lotteryValue); } catch { /* mantém entrada original */ }
            let canonicalPeriod: PeriodKey = 'all';
            try { canonicalPeriod = normalizePeriod(periodValue); } catch { /* mantém um identificador seguro */ }
            return {
                lottery: canonicalLottery as SupportedLottery,
                period: canonicalPeriod,
                profileKey: `predictive|${canonicalLottery}|${canonicalPeriod}`,
                analysisId: `curve-failed-${this.now().getTime()}-${fingerprintDataset({ lottery: canonicalLottery, period: canonicalPeriod }).slice(0, 8)}`,
                status: 'failed',
                reason: error instanceof Error ? error.message : String(error)
            };
        }
    }

    runBatch(requests: readonly ExploratoryCurveProfileRequest[], execute: boolean): ExploratoryCurveBatchReport {
        if (!Array.isArray(requests) || requests.length === 0) {
            throw new Error('[ExploratoryLearningCurveRunner] Informe ao menos um perfil.');
        }
        const now = this.now();
        const runId = `curve-batch-${now.toISOString().replace(/[^0-9TZ]/g, '-')}`;
        const seen = new Set<string>();
        const results: ExploratoryCurveRunResult[] = [];
        const warnings: string[] = [
            'Todas as curvas deste pacote são exploratórias e inelegíveis para promoção.',
            'A cauda histórica excluída desta execução não é confirmatória virgem; a confirmação independente exige dados de concursos futuros.'
        ];

        for (const request of requests) {
            const lottery = CsvLoader.normalizeLotteryType(request.lottery);
            const period = normalizePeriod(request.period);
            const key = `${lottery}|${period}`;
            if (seen.has(key)) {
                results.push({ lottery: lottery as SupportedLottery, period, profileKey: `predictive|${key}`,
                    analysisId: runId, status: 'skipped', reason: 'Perfil duplicado na solicitação.' });
                continue;
            }
            seen.add(key);
            if (execute) {
                const result = this.runProfile(lottery, period);
                results.push(result);
            } else {
                try {
                    const result = this.planProfile(lottery, period);
                    results.push({ lottery: result.lottery, period: result.period, profileKey: result.profileKey,
                        analysisId: result.analysisId, status: 'planned', split: result.split });
                } catch (error) {
                    results.push({ lottery: lottery as SupportedLottery, period, profileKey: `predictive|${key}`,
                        analysisId: runId, status: 'skipped', reason: error instanceof Error ? error.message : String(error) });
                }
            }
        }

        const summaryPath = path.join(this.outputRoot, 'runs', `${runId}.json`);
        const report: ExploratoryCurveBatchReport = {
            schemaVersion: '1.0.0',
            runId,
            createdAt: now.toISOString(),
            mode: execute ? 'executed' : 'plan-only',
            evidenceClass: 'exploratory-only',
            promotionEligible: false,
            supportedLotteries: SUPPORTED_LOTTERIES,
            splitProtocol: EXPLORATORY_CURVE_SPLIT,
            trainingSizeFractions: EXPLORATORY_TRAINING_SIZE_FRACTIONS,
            results,
            summaryPath: execute ? summaryPath : null,
            warnings
        };
        if (execute) writeJsonAtomic(summaryPath, report);
        return report;
    }

    private planProfileSummary(split: ExploratoryCurveSplit<TrainingDraw>): ExploratoryCurvePlanResult['split'] {
        return {
            developmentUnits: split.developmentUnits,
            exploratoryValidationUnits: split.exploratoryValidationUnits,
            historicalReserveUnits: split.historicalReserveUnits,
            developmentStartDate: split.developmentStartDate,
            developmentEndDate: split.developmentEndDate,
            exploratoryValidationStartDate: split.exploratoryValidationStartDate,
            exploratoryValidationEndDate: split.exploratoryValidationEndDate,
            historicalReserveStartDate: split.historicalReserveStartDate,
            historicalReserveEndDate: split.historicalReserveEndDate,
            developmentDatasetHash: split.developmentDatasetHash,
            exploratoryValidationDatasetHash: split.exploratoryValidationDatasetHash,
            historicalReserveDatasetHash: split.historicalReserveDatasetHash,
            warning: split.warning
        };
    }
}

export { SUPPORTED_LOTTERIES as EXPLORATORY_CURVE_SUPPORTED_LOTTERIES };
