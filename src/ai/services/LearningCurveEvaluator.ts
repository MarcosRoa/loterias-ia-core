// ============================================
// CAMINHO: src/ai/services/LearningCurveEvaluator.ts
// DATA: 10/11/2026
// MOTIVO: Medir de forma exploratória como o desempenho walk-forward varia com tamanhos crescentes de histórico de treinamento.
// ============================================
// IMPLEMENTA:
// - Curva de aprendizado com tamanhos de treino explícitos e pré-definidos pelo plano de desenvolvimento.
// - Mesmo bloco futuro de validação exploratória para comparar tamanhos de treino.
// - Agrupamento de registros por unidade atômica, evitando separar resultados do mesmo concurso.
// - Treinamento e avaliação expanding-window, com pesos candidatos fixos durante o bloco avaliado.
// - Registro de hashes do algoritmo, configuração, dados, datas, tamanho da amostra, baseline e lift descritivo.
// - Saída marcada como exploratória e inelegível para publicação ou confirmação estatística.
// ============================================

import { fingerprintDataset } from './DatasetFingerprint';
import { HypergeometricBaseline, HypergeometricBaselineConfig } from './HypergeometricBaseline';
import type { EvaluationResult, TrainingContext, TrainingEvaluationProtocol } from './TrainingCampaign';

export interface LearningCurveCallbacks<TDraw, TWeights> {
    evaluationProtocol: TrainingEvaluationProtocol;
    train(trainingDraws: readonly TDraw[], context: TrainingContext): TWeights;
    evaluate(
        validationDraws: readonly TDraw[],
        weights: TWeights,
        context: TrainingContext,
        trainingDraws: readonly TDraw[]
    ): EvaluationResult;
    validateWeights(weights: TWeights, context: TrainingContext): void;
}

export interface LearningCurveInput<TDraw, TWeights> {
    analysisId: string;
    profileKey: string;
    createdAt: string;
    /** Plano textual registrado antes de observar os resultados da curva. */
    preRegistration: string;
    /** SHA-256 da revisão exata do algoritmo usada na curva. */
    algorithmFingerprint: string;
    /** SHA-256 das configurações exatas de treino/avaliação usadas na curva. */
    configurationFingerprint: string;
    context: TrainingContext;
    /** Dados de desenvolvimento anteriores ao bloco de validação exploratória. */
    developmentDraws: readonly TDraw[];
    /** Bloco futuro reutilizado para comparar tamanhos; não pode ser o holdout confirmatório final. */
    exploratoryValidationDraws: readonly TDraw[];
    /** Quantidades de unidades atômicas de concurso, em ordem estritamente crescente. */
    trainingSizes: readonly number[];
    chanceBaseline: HypergeometricBaselineConfig;
    getDate(draw: TDraw): string;
    getUnitKey(draw: TDraw): string;
    callbacks: LearningCurveCallbacks<TDraw, TWeights>;
}

export interface LearningCurvePoint {
    trainingUnits: number;
    trainingRecords: number;
    trainingStartDate: string;
    trainingEndDate: string;
    trainingDatasetHash: string;
    validationUnits: number;
    validationRecords: number;
    validationStartDate: string;
    validationEndDate: string;
    validationDatasetHash: string;
    modelHash: string;
    evaluatedDraws: number;
    meanHits: number;
    expectedMeanHitsUnderChance: number;
    descriptiveLiftPerDraw: number;
}

export interface LearningCurveReport {
    schemaVersion: '1.0.0';
    analysisId: string;
    profileKey: string;
    createdAt: string;
    preRegistration: string;
    algorithmFingerprint: string;
    configurationFingerprint: string;
    planHash: string;
    evaluationProtocol: 'expanding-window';
    evidenceClass: 'exploratory-only';
    promotionEligible: false;
    dataUseWarning: string;
    context: TrainingContext;
    chanceBaseline: HypergeometricBaselineConfig;
    trainingSizes: number[];
    points: LearningCurvePoint[];
    developmentDatasetHash: string;
    exploratoryValidationDatasetHash: string;
}

export interface LearningCurvePlanManifest {
    schemaVersion: '1.0.0';
    analysisId: string;
    profileKey: string;
    createdAt: string;
    preRegistration: string;
    algorithmFingerprint: string;
    configurationFingerprint: string;
    planHash: string;
    evaluationProtocol: 'expanding-window';
    evidenceClass: 'exploratory-only';
    promotionEligible: false;
    context: TrainingContext;
    chanceBaseline: HypergeometricBaselineConfig;
    trainingSizes: number[];
    developmentUnits: number;
    developmentRecords: number;
    developmentStartDate: string;
    developmentEndDate: string;
    developmentDatasetHash: string;
    exploratoryValidationUnits: number;
    exploratoryValidationRecords: number;
    exploratoryValidationStartDate: string;
    exploratoryValidationEndDate: string;
    exploratoryValidationDatasetHash: string;
}

interface DrawUnit<TDraw> {
    key: string;
    date: string;
    rows: TDraw[];
}

function assertTimestamp(value: string): void {
    if (typeof value !== 'string' || !value.includes('T') || Number.isNaN(Date.parse(value)) ||
        new Date(value).toISOString() !== value) {
        throw new Error('[LearningCurveEvaluator] createdAt deve ser timestamp ISO-8601 canônico.');
    }
}

function assertDate(value: string, label: string): void {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new Error(`[LearningCurveEvaluator] ${label} deve usar YYYY-MM-DD.`);
    }
    const parsed = Date.parse(`${value}T00:00:00.000Z`);
    if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value) {
        throw new Error(`[LearningCurveEvaluator] ${label} contém data inválida: ${value}.`);
    }
}

function groupUnits<TDraw>(
    draws: readonly TDraw[],
    getDate: (draw: TDraw) => string,
    getUnitKey: (draw: TDraw) => string,
    label: string
): DrawUnit<TDraw>[] {
    if (!Array.isArray(draws) || draws.length === 0) {
        throw new Error(`[LearningCurveEvaluator] ${label} precisa conter registros.`);
    }
    const units: DrawUnit<TDraw>[] = [];
    const seen = new Set<string>();
    let previousDate = '';

    draws.forEach((draw, index) => {
        const date = getDate(draw);
        const key = getUnitKey(draw);
        assertDate(date, `${label}[${index}].date`);
        if (typeof key !== 'string' || !key.trim()) {
            throw new Error(`[LearningCurveEvaluator] Unidade atômica ausente em ${label}[${index}].`);
        }
        if (previousDate && date < previousDate) {
            throw new Error(`[LearningCurveEvaluator] ${label} deve estar em ordem cronológica crescente.`);
        }
        previousDate = date;
        const last = units[units.length - 1];
        if (last?.key === key) {
            if (last.date !== date) {
                throw new Error(`[LearningCurveEvaluator] Unidade ${key} possui mais de uma data.`);
            }
            last.rows.push(draw);
            return;
        }
        if (seen.has(key)) {
            throw new Error(`[LearningCurveEvaluator] Unidade ${key} aparece em blocos não contíguos.`);
        }
        seen.add(key);
        units.push({ key, date, rows: [draw] });
    });
    return units;
}

function flattenUnits<TDraw>(units: readonly DrawUnit<TDraw>[]): TDraw[] {
    return units.flatMap(unit => unit.rows);
}

function validateEvaluation(
    result: EvaluationResult,
    expectedRecords: number,
    baseline: HypergeometricBaselineConfig,
    label: string
): void {
    if (!result || result.evaluatedDraws !== expectedRecords ||
        !Array.isArray(result.scores) || result.scores.length !== expectedRecords ||
        result.scores.some(score => !Number.isFinite(score))) {
        throw new Error(`[LearningCurveEvaluator] ${label}: avaliação incompleta ou não finita.`);
    }
    const mean = result.scores.reduce((sum, score) => sum + score, 0) / result.scores.length;
    if (!Number.isFinite(result.meanHits) || Math.abs(mean - result.meanHits) > 1e-10) {
        throw new Error(`[LearningCurveEvaluator] ${label}: meanHits não corresponde aos scores.`);
    }
    // Valida domínio, histograma e unidade contra as regras do baseline. O p-value
    // calculado internamente não é utilizado para seleção nem promoção nesta curva.
    HypergeometricBaseline.avaliar(result.scores, baseline);
}

function computePlanHash(plan: Omit<LearningCurvePlanManifest, 'planHash' | 'schemaVersion' | 'evidenceClass' | 'promotionEligible'>): string {
    return fingerprintDataset(plan);
}

export function verifyLearningCurvePlanManifest(plan: LearningCurvePlanManifest): boolean {
    if (!plan || plan.schemaVersion !== '1.0.0' || plan.evaluationProtocol !== 'expanding-window' ||
        plan.evidenceClass !== 'exploratory-only' || plan.promotionEligible !== false ||
        !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,127}$/.test(plan.analysisId) ||
        typeof plan.profileKey !== 'string' || !plan.profileKey.trim() ||
        !Array.isArray(plan.trainingSizes) || plan.trainingSizes.length < 2 ||
        !/^[a-f0-9]{64}$/i.test(plan.algorithmFingerprint) ||
        !/^[a-f0-9]{64}$/i.test(plan.configurationFingerprint) ||
        !/^[a-f0-9]{64}$/i.test(plan.developmentDatasetHash) ||
        !/^[a-f0-9]{64}$/i.test(plan.exploratoryValidationDatasetHash)) return false;
    try {
        assertTimestamp(plan.createdAt);
        assertDate(plan.developmentStartDate, 'developmentStartDate');
        assertDate(plan.developmentEndDate, 'developmentEndDate');
        assertDate(plan.exploratoryValidationStartDate, 'exploratoryValidationStartDate');
        assertDate(plan.exploratoryValidationEndDate, 'exploratoryValidationEndDate');
        if (plan.developmentStartDate > plan.developmentEndDate ||
            plan.exploratoryValidationStartDate > plan.exploratoryValidationEndDate ||
            plan.exploratoryValidationStartDate <= plan.developmentEndDate ||
            !Number.isInteger(plan.developmentUnits) || plan.developmentUnits < 2 ||
            !Number.isInteger(plan.developmentRecords) || plan.developmentRecords < plan.developmentUnits ||
            !Number.isInteger(plan.exploratoryValidationUnits) || plan.exploratoryValidationUnits < 1 ||
            !Number.isInteger(plan.exploratoryValidationRecords) || plan.exploratoryValidationRecords < plan.exploratoryValidationUnits ||
            plan.trainingSizes.some((size, index) => !Number.isInteger(size) || size < 1 ||
                (index > 0 && size <= plan.trainingSizes[index - 1])) ||
            plan.trainingSizes[plan.trainingSizes.length - 1] > plan.developmentUnits) return false;
        if (typeof plan.preRegistration !== 'string' || plan.preRegistration.trim().length < 20 ||
            !plan.chanceBaseline || !Number.isInteger(plan.chanceBaseline.populationSize) || plan.chanceBaseline.populationSize < 2 ||
            !Number.isInteger(plan.chanceBaseline.drawnNumbers) || plan.chanceBaseline.drawnNumbers < 1 ||
            plan.chanceBaseline.drawnNumbers > plan.chanceBaseline.populationSize ||
            !Number.isInteger(plan.chanceBaseline.selectedNumbers) || plan.chanceBaseline.selectedNumbers < 1 ||
            plan.chanceBaseline.selectedNumbers > plan.chanceBaseline.populationSize ||
            !plan.context || typeof plan.context !== 'object') return false;
        const { planHash: _planHash, schemaVersion: _schemaVersion, evidenceClass: _evidenceClass,
            promotionEligible: _promotionEligible, ...hashable } = plan;
        return computePlanHash(hashable) === plan.planHash;
    } catch {
        return false;
    }
}

export class LearningCurveEvaluator {
    /**
     * Constrói e valida o manifesto antes da execução dos callbacks.
     * O manifesto deve ser persistido por LearningCurveRegistry antes de avaliar a curva.
     */
    static prepararPlano<TDraw, TWeights>(input: LearningCurveInput<TDraw, TWeights>): LearningCurvePlanManifest {
        if (!input || typeof input !== 'object') {
            throw new Error('[LearningCurveEvaluator] Entrada ausente.');
        }
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,127}$/.test(input.analysisId)) {
            throw new Error('[LearningCurveEvaluator] analysisId deve ter de 3 a 128 caracteres seguros.');
        }
        if (typeof input.profileKey !== 'string' || !input.profileKey.trim()) {
            throw new Error('[LearningCurveEvaluator] profileKey é obrigatório.');
        }
        assertTimestamp(input.createdAt);
        if (input.callbacks?.evaluationProtocol !== 'expanding-window') {
            throw new Error('[LearningCurveEvaluator] A curva exige protocolo expanding-window.');
        }
        if (typeof input.callbacks.train !== 'function' || typeof input.callbacks.evaluate !== 'function' ||
            typeof input.callbacks.validateWeights !== 'function') {
            throw new Error('[LearningCurveEvaluator] Callbacks train, evaluate e validateWeights são obrigatórios.');
        }
        if (typeof input.preRegistration !== 'string' || input.preRegistration.trim().length < 20) {
            throw new Error('[LearningCurveEvaluator] preRegistration deve descrever o plano exploratório antes da avaliação (mínimo 20 caracteres).');
        }
        const hashPattern = /^[a-f0-9]{64}$/i;
        if (!hashPattern.test(input.algorithmFingerprint)) {
            throw new Error('[LearningCurveEvaluator] algorithmFingerprint deve ser SHA-256 hexadecimal.');
        }
        if (!hashPattern.test(input.configurationFingerprint)) {
            throw new Error('[LearningCurveEvaluator] configurationFingerprint deve ser SHA-256 hexadecimal.');
        }
        if (!Array.isArray(input.developmentDraws) || !Array.isArray(input.exploratoryValidationDraws) ||
            typeof input.getDate !== 'function' || typeof input.getUnitKey !== 'function') {
            throw new Error('[LearningCurveEvaluator] Desenvolvimento, validação, getDate e getUnitKey são obrigatórios.');
        }
        if (!Array.isArray(input.trainingSizes) || input.trainingSizes.length < 2) {
            throw new Error('[LearningCurveEvaluator] Informe pelo menos dois tamanhos de treinamento para construir uma curva.');
        }
        const trainingSizes = [...input.trainingSizes];
        for (let index = 0; index < trainingSizes.length; index += 1) {
            const size = trainingSizes[index];
            if (!Number.isInteger(size) || size < 1) {
                throw new Error(`[LearningCurveEvaluator] Tamanho de treinamento inválido: ${String(size)}.`);
            }
            if (index > 0 && size <= trainingSizes[index - 1]) {
                throw new Error('[LearningCurveEvaluator] trainingSizes deve ser estritamente crescente e sem duplicatas.');
            }
        }
        if (!input.chanceBaseline || !Number.isInteger(input.chanceBaseline.populationSize) ||
            input.chanceBaseline.populationSize < 2 || !Number.isInteger(input.chanceBaseline.drawnNumbers) ||
            input.chanceBaseline.drawnNumbers < 1 || input.chanceBaseline.drawnNumbers > input.chanceBaseline.populationSize ||
            !Number.isInteger(input.chanceBaseline.selectedNumbers) || input.chanceBaseline.selectedNumbers < 1 ||
            input.chanceBaseline.selectedNumbers > input.chanceBaseline.populationSize) {
            throw new Error('[LearningCurveEvaluator] Baseline matemático inválido.');
        }

        const developmentUnits = groupUnits(input.developmentDraws, input.getDate, input.getUnitKey, 'developmentDraws');
        const validationUnits = groupUnits(input.exploratoryValidationDraws, input.getDate, input.getUnitKey, 'exploratoryValidationDraws');
        if (trainingSizes[trainingSizes.length - 1] > developmentUnits.length) {
            throw new Error('[LearningCurveEvaluator] O maior treinamento solicitado excede a quantidade de unidades atômicas disponíveis.');
        }
        const developmentStartDate = developmentUnits[0].date;
        const developmentEndDate = developmentUnits[developmentUnits.length - 1].date;
        const exploratoryValidationStartDate = validationUnits[0].date;
        const exploratoryValidationEndDate = validationUnits[validationUnits.length - 1].date;
        if (exploratoryValidationStartDate <= developmentEndDate) {
            throw new Error('[LearningCurveEvaluator] A validação exploratória deve começar depois de todo o desenvolvimento; datas iguais ou sobrepostas são proibidas.');
        }
        const developmentKeys = new Set(developmentUnits.map(unit => unit.key));
        if (validationUnits.some(unit => developmentKeys.has(unit.key))) {
            throw new Error('[LearningCurveEvaluator] Uma unidade aparece no desenvolvimento e na validação.');
        }

        const developmentDatasetHash = fingerprintDataset(input.developmentDraws);
        const exploratoryValidationDatasetHash = fingerprintDataset(flattenUnits(validationUnits));
        const manifestBase = {
            analysisId: input.analysisId,
            profileKey: input.profileKey,
            createdAt: input.createdAt,
            preRegistration: input.preRegistration.trim(),
            algorithmFingerprint: input.algorithmFingerprint.toLowerCase(),
            configurationFingerprint: input.configurationFingerprint.toLowerCase(),
            evaluationProtocol: 'expanding-window' as const,
            context: { ...input.context, dataset: input.context.dataset ? { ...input.context.dataset } : undefined },
            chanceBaseline: { ...input.chanceBaseline },
            trainingSizes,
            developmentUnits: developmentUnits.length,
            developmentRecords: input.developmentDraws.length,
            developmentStartDate,
            developmentEndDate,
            developmentDatasetHash,
            exploratoryValidationUnits: validationUnits.length,
            exploratoryValidationRecords: flattenUnits(validationUnits).length,
            exploratoryValidationStartDate,
            exploratoryValidationEndDate,
            exploratoryValidationDatasetHash
        };
        const planHash = computePlanHash(manifestBase);
        const manifest: LearningCurvePlanManifest = {
            schemaVersion: '1.0.0',
            ...manifestBase,
            planHash,
            evidenceClass: 'exploratory-only',
            promotionEligible: false
        };
        if (!verifyLearningCurvePlanManifest(manifest)) {
            throw new Error('[LearningCurveEvaluator] Manifesto calculado não passou na verificação de integridade.');
        }
        return manifest;
    }

    static avaliar<TDraw, TWeights>(input: LearningCurveInput<TDraw, TWeights>): LearningCurveReport {
        const plan = LearningCurveEvaluator.prepararPlano(input);
        const developmentUnits = groupUnits(input.developmentDraws, input.getDate, input.getUnitKey, 'developmentDraws');
        const validationUnits = groupUnits(input.exploratoryValidationDraws, input.getDate, input.getUnitKey, 'exploratoryValidationDraws');
        const validationRows = flattenUnits(validationUnits);
        const points: LearningCurvePoint[] = [];
        const expectedMeanHitsUnderChance = input.chanceBaseline.selectedNumbers *
            input.chanceBaseline.drawnNumbers / input.chanceBaseline.populationSize;

        for (const trainingUnitsCount of plan.trainingSizes) {
            // Todos os tamanhos terminam no mesmo cutoff de desenvolvimento.
            // O tamanho menor é o sufixo mais recente; tamanhos maiores acrescentam
            // histórico mais antigo sem alterar o bloco futuro comparado.
            const selectedUnits = developmentUnits.slice(-trainingUnitsCount);
            const trainingRows = flattenUnits(selectedUnits);
            const weights = input.callbacks.train(trainingRows, input.context);
            input.callbacks.validateWeights(weights, input.context);
            const evaluation = input.callbacks.evaluate(validationRows, weights, input.context, trainingRows);
            validateEvaluation(evaluation, validationRows.length, input.chanceBaseline, `treino=${trainingUnitsCount}`);
            const meanHits = evaluation.scores.reduce((sum, score) => sum + score, 0) / evaluation.scores.length;
            points.push({
                trainingUnits: trainingUnitsCount,
                trainingRecords: trainingRows.length,
                trainingStartDate: selectedUnits[0].date,
                trainingEndDate: selectedUnits[selectedUnits.length - 1].date,
                trainingDatasetHash: fingerprintDataset(trainingRows),
                validationUnits: validationUnits.length,
                validationRecords: validationRows.length,
                validationStartDate: plan.exploratoryValidationStartDate,
                validationEndDate: plan.exploratoryValidationEndDate,
                validationDatasetHash: plan.exploratoryValidationDatasetHash,
                modelHash: fingerprintDataset({
                    profileKey: input.profileKey, context: input.context, weights,
                    algorithmFingerprint: plan.algorithmFingerprint,
                    configurationFingerprint: plan.configurationFingerprint
                }),
                evaluatedDraws: evaluation.evaluatedDraws,
                meanHits,
                expectedMeanHitsUnderChance,
                descriptiveLiftPerDraw: meanHits - expectedMeanHitsUnderChance
            });
        }

        return {
            schemaVersion: '1.0.0',
            analysisId: plan.analysisId,
            profileKey: plan.profileKey,
            createdAt: plan.createdAt,
            preRegistration: plan.preRegistration,
            algorithmFingerprint: plan.algorithmFingerprint,
            configurationFingerprint: plan.configurationFingerprint,
            planHash: plan.planHash,
            evaluationProtocol: 'expanding-window',
            evidenceClass: 'exploratory-only',
            promotionEligible: false,
            dataUseWarning: 'A validação exploratória foi reutilizada para comparar tamanhos de treino. Seus resultados podem orientar hiperparâmetros, mas não constituem confirmação independente, não fornecem aprovação estatística e não podem ser usados para publicar pesos. Preserve um holdout futuro separado e intocado para confirmação final.',
            context: plan.context,
            chanceBaseline: plan.chanceBaseline,
            trainingSizes: plan.trainingSizes,
            points,
            developmentDatasetHash: plan.developmentDatasetHash,
            exploratoryValidationDatasetHash: plan.exploratoryValidationDatasetHash
        };
    }
}

export default LearningCurveEvaluator;
