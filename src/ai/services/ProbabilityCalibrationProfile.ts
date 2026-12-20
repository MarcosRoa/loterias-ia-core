// ============================================================
// CAMINHO: src/ai/services/ProbabilityCalibrationProfile.ts
// DATA: 11/11/2026
// MOTIVO: Criar perfis probabilísticos calibrados a partir de previsões walk-forward fora da amostra, sem confundir score com probabilidade.
// ============================================================
// IMPLEMENTA:
// - Calibração isotônica por regressão PAV (pool-adjacent-violators).
// - Perfis isolados por modalidade, período e dimensão posicional opcional.
// - Validação de observações cronológicas e rejeição de duplicidades.
// - Métricas Brier, log-loss e erro esperado de calibração em holdout separado.
// - Comparação das métricas com baseline constante da taxa-base observada no treino.
// - Nenhum acesso a CSV, banco, API, engine de geração ou aleatoriedade.
// ============================================================

import { PeriodKey, isPeriodKey } from '../config/periods';

export const PROBABILITY_CALIBRATION_SCHEMA_VERSION = '1.0.0' as const;
export const PROBABILITY_CALIBRATION_METHOD = 'isotonic-pav' as const;

export interface ProbabilityCalibrationObservation {
    /** Score bruto produzido antes de conhecer o resultado-alvo. */
    score: number;
    /** Indica se o evento ocorreu no concurso-alvo. */
    occurred: boolean;
    /** Identificador estável do número, dígito ou classe prevista. */
    entityId: string;
    /** Índice cronológico do concurso-alvo, iniciado em 1. */
    targetDrawIndex: number;
    /** Quantidade de concursos disponíveis antes da previsão do alvo. */
    historyDrawCount: number;
}

export interface ProbabilityCalibrationKnot {
    upperScore: number;
    probability: number;
    observations: number;
    positiveEvents: number;
}

export interface ProbabilityCalibrationProfile {
    schemaVersion: typeof PROBABILITY_CALIBRATION_SCHEMA_VERSION;
    method: typeof PROBABILITY_CALIBRATION_METHOD;
    profileId: string;
    lottery: string;
    period: PeriodKey;
    /** Use column-1 ... column-7 para dimensões posicionais como a Super Sete. */
    dimension: string;
    sourceProtocol: 'walk-forward-oos';
    createdAt: string;
    training: {
        firstTargetDrawIndex: number;
        lastTargetDrawIndex: number;
        observations: number;
        positiveEvents: number;
        negativeEvents: number;
        baseRate: number;
    };
    knots: ProbabilityCalibrationKnot[];
}

export interface ProbabilityCalibrationMetrics {
    observations: number;
    positiveEvents: number;
    observedRate: number;
    brierScore: number;
    logLoss: number;
    expectedCalibrationError: number;
    baselineBrierScore: number;
    baselineLogLoss: number;
    reliabilityBins: Array<{
        lowerProbability: number;
        upperProbability: number;
        observations: number;
        meanPredictedProbability: number;
        observedRate: number;
    }>;
}

export interface BuildProbabilityCalibrationProfileInput {
    lottery: string;
    period: PeriodKey;
    dimension?: string;
    createdAt: string;
    observations: readonly ProbabilityCalibrationObservation[];
    minObservations?: number;
    minPositiveEvents?: number;
    minNegativeEvents?: number;
}

export interface EvaluateProbabilityCalibrationInput {
    lottery: string;
    period: PeriodKey;
    dimension?: string;
    observations: readonly ProbabilityCalibrationObservation[];
    reliabilityBinCount?: number;
}

interface MutableBlock {
    minScore: number;
    maxScore: number;
    count: number;
    positives: number;
}

function assertIsoTimestamp(value: string): void {
    if (typeof value !== 'string' || !value.includes('T') ||
        !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
        throw new Error('[ProbabilityCalibrationProfile] createdAt deve ser timestamp ISO-8601 canônico.');
    }
}

function normalizeIdentity(lottery: string, dimension?: string): { lottery: string; dimension: string } {
    if (typeof lottery !== 'string' || !lottery.trim()) {
        throw new Error('[ProbabilityCalibrationProfile] lottery é obrigatório.');
    }
    const normalizedLottery = lottery.trim().toLowerCase();
    if (dimension !== undefined && (typeof dimension !== 'string' || !dimension.trim())) {
        throw new Error('[ProbabilityCalibrationProfile] dimension deve ser texto não vazio.');
    }
    const normalizedDimension = (dimension ?? 'global').trim().toLowerCase();
    if (!normalizedDimension) {
        throw new Error('[ProbabilityCalibrationProfile] dimension não pode ser vazia.');
    }
    return { lottery: normalizedLottery, dimension: normalizedDimension };
}

function validateObservations(observations: readonly ProbabilityCalibrationObservation[]): void {
    if (!Array.isArray(observations) || observations.length === 0) {
        throw new Error('[ProbabilityCalibrationProfile] Observações vazias.');
    }
    const seen = new Set<string>();
    for (let index = 0; index < observations.length; index += 1) {
        const item = observations[index];
        if (!item || !Number.isFinite(item.score)) {
            throw new Error(`[ProbabilityCalibrationProfile] Score inválido na observação ${index}.`);
        }
        if (typeof item.occurred !== 'boolean') {
            throw new Error(`[ProbabilityCalibrationProfile] occurred inválido na observação ${index}.`);
        }
        if (typeof item.entityId !== 'string' || !item.entityId.trim()) {
            throw new Error(`[ProbabilityCalibrationProfile] entityId inválido na observação ${index}.`);
        }
        if (!Number.isInteger(item.targetDrawIndex) || item.targetDrawIndex < 1 ||
            !Number.isInteger(item.historyDrawCount) || item.historyDrawCount < 1 ||
            item.historyDrawCount !== item.targetDrawIndex - 1) {
            throw new Error(
                `[ProbabilityCalibrationProfile] Observação ${index} não comprova histórico estritamente anterior ao alvo.`
            );
        }
        const key = `${item.targetDrawIndex}|${item.entityId}`;
        if (seen.has(key)) {
            throw new Error(`[ProbabilityCalibrationProfile] Observação duplicada: ${key}.`);
        }
        seen.add(key);
    }
}

function buildIsotonicKnots(observations: readonly ProbabilityCalibrationObservation[]): ProbabilityCalibrationKnot[] {
    const sorted = [...observations].sort((a, b) => a.score - b.score || a.targetDrawIndex - b.targetDrawIndex || a.entityId.localeCompare(b.entityId));
    const grouped: MutableBlock[] = [];

    for (const item of sorted) {
        const last = grouped[grouped.length - 1];
        if (last && last.maxScore === item.score) {
            last.count += 1;
            last.positives += item.occurred ? 1 : 0;
        } else {
            grouped.push({
                minScore: item.score,
                maxScore: item.score,
                count: 1,
                positives: item.occurred ? 1 : 0
            });
        }
    }

    // PAV: as probabilidades estimadas devem ser não decrescentes com o score.
    const pooled: MutableBlock[] = [];
    for (const current of grouped) {
        pooled.push({ ...current });
        while (pooled.length >= 2) {
            const right = pooled[pooled.length - 1];
            const left = pooled[pooled.length - 2];
            const leftRate = left.positives / left.count;
            const rightRate = right.positives / right.count;
            if (leftRate <= rightRate) break;
            pooled.splice(pooled.length - 2, 2, {
                minScore: left.minScore,
                maxScore: right.maxScore,
                count: left.count + right.count,
                positives: left.positives + right.positives
            });
        }
    }

    return pooled.map(block => ({
        upperScore: block.maxScore,
        probability: block.positives / block.count,
        observations: block.count,
        positiveEvents: block.positives
    }));
}

function predictFromKnots(score: number, knots: readonly ProbabilityCalibrationKnot[]): number {
    if (!Number.isFinite(score) || knots.length === 0) {
        throw new Error('[ProbabilityCalibrationProfile] Score inválido ou perfil sem knots.');
    }
    const knot = knots.find(item => score <= item.upperScore) ?? knots[knots.length - 1];
    // Evita log(0) e log(1), preservando o perfil empírico armazenado.
    return Math.min(1 - 1e-12, Math.max(1e-12, knot.probability));
}

function brier(labels: readonly boolean[], probabilities: readonly number[]): number {
    return labels.reduce((sum, label, index) => sum + Math.pow(probabilities[index] - (label ? 1 : 0), 2), 0) / labels.length;
}

function logLoss(labels: readonly boolean[], probabilities: readonly number[]): number {
    return -labels.reduce((sum, label, index) => {
        const p = Math.min(1 - 1e-12, Math.max(1e-12, probabilities[index]));
        return sum + (label ? Math.log(p) : Math.log(1 - p));
    }, 0) / labels.length;
}

export class ProbabilityCalibrationProfileService {
    static criar(input: BuildProbabilityCalibrationProfileInput): ProbabilityCalibrationProfile {
        const identity = normalizeIdentity(input?.lottery, input?.dimension);
        if (!isPeriodKey(input.period)) {
            throw new Error(`[ProbabilityCalibrationProfile] Período inválido: ${String(input.period)}.`);
        }
        assertIsoTimestamp(input.createdAt);
        validateObservations(input.observations);

        const minObservations = input.minObservations ?? 100;
        const minPositiveEvents = input.minPositiveEvents ?? 10;
        const minNegativeEvents = input.minNegativeEvents ?? 10;
        for (const [name, value] of Object.entries({ minObservations, minPositiveEvents, minNegativeEvents })) {
            if (!Number.isInteger(value) || value < 1) {
                throw new Error(`[ProbabilityCalibrationProfile] ${name} deve ser inteiro positivo.`);
            }
        }

        const positiveEvents = input.observations.filter(item => item.occurred).length;
        const negativeEvents = input.observations.length - positiveEvents;
        if (input.observations.length < minObservations || positiveEvents < minPositiveEvents || negativeEvents < minNegativeEvents) {
            throw new Error(
                `[ProbabilityCalibrationProfile] Amostra insuficiente: total=${input.observations.length}, positivos=${positiveEvents}, negativos=${negativeEvents}.`
            );
        }

        const firstTargetDrawIndex = Math.min(...input.observations.map(item => item.targetDrawIndex));
        const lastTargetDrawIndex = Math.max(...input.observations.map(item => item.targetDrawIndex));
        const baseRate = positiveEvents / input.observations.length;
        return {
            schemaVersion: PROBABILITY_CALIBRATION_SCHEMA_VERSION,
            method: PROBABILITY_CALIBRATION_METHOD,
            profileId: `${identity.lottery}:${input.period}:${identity.dimension}:${PROBABILITY_CALIBRATION_METHOD}:v1`,
            lottery: identity.lottery,
            period: input.period,
            dimension: identity.dimension,
            sourceProtocol: 'walk-forward-oos',
            createdAt: input.createdAt,
            training: {
                firstTargetDrawIndex,
                lastTargetDrawIndex,
                observations: input.observations.length,
                positiveEvents,
                negativeEvents,
                baseRate
            },
            knots: buildIsotonicKnots(input.observations)
        };
    }

    static prever(score: number, profile: ProbabilityCalibrationProfile): number {
        this.validarPerfil(profile);
        return predictFromKnots(score, profile.knots);
    }

    static avaliar(
        profile: ProbabilityCalibrationProfile,
        input: EvaluateProbabilityCalibrationInput
    ): ProbabilityCalibrationMetrics {
        this.validarPerfil(profile);
        const identity = normalizeIdentity(input?.lottery, input?.dimension);
        if (identity.lottery !== profile.lottery || identity.dimension !== profile.dimension || input.period !== profile.period) {
            throw new Error('[ProbabilityCalibrationProfile] Perfil incompatível com modalidade, período ou dimensão da avaliação.');
        }
        validateObservations(input.observations);
        if (input.observations.some(item => item.targetDrawIndex <= profile.training.lastTargetDrawIndex)) {
            throw new Error('[ProbabilityCalibrationProfile] A avaliação deve usar concursos posteriores ao último alvo do treinamento.');
        }
        const binCount = input.reliabilityBinCount ?? 10;
        if (!Number.isInteger(binCount) || binCount < 2 || binCount > 100) {
            throw new Error('[ProbabilityCalibrationProfile] reliabilityBinCount deve estar entre 2 e 100.');
        }
        const labels = input.observations.map(item => item.occurred);
        const probabilities = input.observations.map(item => predictFromKnots(item.score, profile.knots));
        const positiveEvents = labels.filter(Boolean).length;
        const observedRate = positiveEvents / labels.length;
        const bins = Array.from({ length: binCount }, (_, index) => ({
            lowerProbability: index / binCount,
            upperProbability: (index + 1) / binCount,
            indexes: [] as number[]
        }));
        probabilities.forEach((probability, index) => {
            const binIndex = Math.min(binCount - 1, Math.floor(probability * binCount));
            bins[binIndex].indexes.push(index);
        });
        const reliabilityBins = bins.filter(bin => bin.indexes.length > 0).map(bin => {
            const indexes = bin.indexes;
            return {
                lowerProbability: bin.lowerProbability,
                upperProbability: bin.upperProbability,
                observations: indexes.length,
                meanPredictedProbability: indexes.reduce((sum, index) => sum + probabilities[index], 0) / indexes.length,
                observedRate: indexes.filter(index => labels[index]).length / indexes.length
            };
        });
        const expectedCalibrationError = reliabilityBins.reduce((sum, bin) =>
            sum + (bin.observations / labels.length) * Math.abs(bin.meanPredictedProbability - bin.observedRate), 0);
        const baselineProbabilities = labels.map(() => profile.training.baseRate);

        return {
            observations: labels.length,
            positiveEvents,
            observedRate,
            brierScore: brier(labels, probabilities),
            logLoss: logLoss(labels, probabilities),
            expectedCalibrationError,
            baselineBrierScore: brier(labels, baselineProbabilities),
            baselineLogLoss: logLoss(labels, baselineProbabilities),
            reliabilityBins
        };
    }

    static validarPerfil(profile: ProbabilityCalibrationProfile): void {
        if (!profile || profile.schemaVersion !== PROBABILITY_CALIBRATION_SCHEMA_VERSION ||
            profile.method !== PROBABILITY_CALIBRATION_METHOD || profile.sourceProtocol !== 'walk-forward-oos') {
            throw new Error('[ProbabilityCalibrationProfile] Perfil inválido ou método não suportado.');
        }
        const identity = normalizeIdentity(profile.lottery, profile.dimension);
        if (identity.lottery !== profile.lottery || identity.dimension !== profile.dimension || !isPeriodKey(profile.period)) {
            throw new Error('[ProbabilityCalibrationProfile] Identidade do perfil inválida.');
        }
        const expectedProfileId = `${profile.lottery}:${profile.period}:${profile.dimension}:${PROBABILITY_CALIBRATION_METHOD}:v1`;
        if (profile.profileId !== expectedProfileId) {
            throw new Error('[ProbabilityCalibrationProfile] profileId não corresponde à identidade do perfil.');
        }
        assertIsoTimestamp(profile.createdAt);
        const training = profile.training;
        if (!training || !Number.isInteger(training.observations) || training.observations < 1 ||
            !Number.isInteger(training.positiveEvents) || training.positiveEvents < 1 ||
            !Number.isInteger(training.negativeEvents) || training.negativeEvents < 1 ||
            training.positiveEvents + training.negativeEvents !== training.observations ||
            !Number.isFinite(training.baseRate) || training.baseRate <= 0 || training.baseRate >= 1 ||
            Math.abs(training.baseRate - training.positiveEvents / training.observations) > 1e-12 ||
            !Number.isInteger(training.firstTargetDrawIndex) || !Number.isInteger(training.lastTargetDrawIndex) ||
            training.firstTargetDrawIndex < 1 || training.lastTargetDrawIndex < training.firstTargetDrawIndex) {
            throw new Error('[ProbabilityCalibrationProfile] Estatísticas de treinamento inválidas.');
        }
        if (!Array.isArray(profile.knots) || profile.knots.length === 0) {
            throw new Error('[ProbabilityCalibrationProfile] Perfil sem knots.');
        }
        let previousUpperScore = -Infinity;
        let previousProbability = -Infinity;
        for (const knot of profile.knots) {
            if (!Number.isFinite(knot.upperScore) || knot.upperScore <= previousUpperScore ||
                !Number.isFinite(knot.probability) || knot.probability < 0 || knot.probability > 1 ||
                !Number.isInteger(knot.observations) || knot.observations < 1 ||
                !Number.isInteger(knot.positiveEvents) || knot.positiveEvents < 0 || knot.positiveEvents > knot.observations ||
                knot.probability !== knot.positiveEvents / knot.observations || knot.probability < previousProbability) {
                throw new Error('[ProbabilityCalibrationProfile] Knot isotônico inválido ou não monotônico.');
            }
            previousUpperScore = knot.upperScore;
            previousProbability = knot.probability;
        }
        const knotObservations = profile.knots.reduce((sum, knot) => sum + knot.observations, 0);
        const knotPositives = profile.knots.reduce((sum, knot) => sum + knot.positiveEvents, 0);
        if (knotObservations !== training.observations || knotPositives !== training.positiveEvents) {
            throw new Error('[ProbabilityCalibrationProfile] Knots não correspondem à amostra declarada.');
        }
    }
}
