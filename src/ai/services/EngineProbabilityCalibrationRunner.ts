// ============================================
// CAMINHO: src/ai/services/EngineProbabilityCalibrationRunner.ts
// DATA: 12/11/2026
// MOTIVO: Generalizar a calibração probabilística OOS para motores com scorers próprios, sem reutilizar o AdaptiveBrain/Predictive.
// PACOTE: 017-G
// ============================================
// IMPLEMENTA:
// - Recebe pesos já treinados e um scorer específico do motor.
// - Produz scores para todo o domínio de entidades usando somente histórico anterior ao alvo.
// - Mantém pesos congelados durante calibração e holdout.
// - Constrói perfil isotônico no segmento de calibração e mede somente no holdout posterior.
// - Valida ordem temporal, domínio completo, scores [0,1] e ausência de concursos repetidos.
// - Não acessa CSV, banco, API, publicação, runtime ou aleatoriedade.
// ============================================

import { CsvLoader } from '../../services/CsvLoader';
import { normalizePeriod } from '../config/periods';
import { TrainingDraw } from './TrainingDatasetFactory';
import { TrainingContext } from './TrainingCampaign';
import {
    ProbabilityCalibrationMetrics,
    ProbabilityCalibrationObservation,
    ProbabilityCalibrationProfile,
    ProbabilityCalibrationProfileService
} from './ProbabilityCalibrationProfile';

export interface EngineProbabilityScore {
    entityId: string;
    score: number;
}

export interface EngineProbabilityCalibrationRunnerInput<TWeights> {
    context: TrainingContext;
    /** Pesos finais treinados antes dos segmentos de calibração e holdout. */
    weights: TWeights;
    trainingDraws: readonly TrainingDraw[];
    calibrationDraws: readonly TrainingDraw[];
    holdoutDraws: readonly TrainingDraw[];
    /** Domínio completo e estável de entidades previsto pelo motor. */
    entityIds: readonly string[];
    /** Scorer próprio do motor; recebe somente histórico passado e pesos congelados. */
    scoreHistory: (
        history: readonly TrainingDraw[],
        weights: TWeights,
        context: TrainingContext
    ) => readonly EngineProbabilityScore[];
    /** Define se a entidade ocorreu no alvo após o scorer já ter produzido os scores. */
    occurred: (target: TrainingDraw, entityId: string) => boolean;
    createdAt: string;
    dimension?: string;
    minTrainingDraws?: number;
    minObservations?: number;
    minPositiveEvents?: number;
    minNegativeEvents?: number;
    reliabilityBinCount?: number;
}

export interface EngineProbabilityCalibrationRunnerReport {
    lottery: string;
    period: string;
    engine: string;
    dimension: string;
    trainingDraws: number;
    calibrationDraws: number;
    holdoutDraws: number;
    calibrationObservations: number;
    holdoutObservations: number;
    profile: ProbabilityCalibrationProfile;
    metrics: ProbabilityCalibrationMetrics;
}

function compareDraws(a: TrainingDraw, b: TrainingDraw): number {
    return a.timestamp - b.timestamp || a.contest - b.contest || (a.drawNumber ?? 1) - (b.drawNumber ?? 1);
}

function validateDraw(draw: TrainingDraw, label: string): void {
    if (!draw || !Number.isInteger(draw.contest) || draw.contest < 1 ||
        typeof draw.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(draw.date) ||
        !Number.isFinite(Date.parse(`${draw.date}T12:00:00.000Z`)) ||
        !Number.isFinite(draw.timestamp) || !Array.isArray(draw.numbers) || draw.numbers.length === 0) {
        throw new Error(`[EngineProbabilityCalibrationRunner] Concurso inválido em ${label}.`);
    }
    if (draw.drawNumber !== undefined && draw.drawNumber !== 1 && draw.drawNumber !== 2) {
        throw new Error(`[EngineProbabilityCalibrationRunner] drawNumber inválido em ${label}.`);
    }
}

function validateSegments(
    training: readonly TrainingDraw[],
    calibration: readonly TrainingDraw[],
    holdout: readonly TrainingDraw[]
): void {
    const segments = [
        ['training', training],
        ['calibration', calibration],
        ['holdout', holdout]
    ] as const;
    const seen = new Set<string>();
    let previous: TrainingDraw | null = null;

    for (const [label, draws] of segments) {
        if (!Array.isArray(draws) || draws.length === 0) {
            throw new Error(`[EngineProbabilityCalibrationRunner] Segmento ${label} vazio.`);
        }
        for (let index = 0; index < draws.length; index += 1) {
            const draw = draws[index];
            validateDraw(draw, `${label}[${index}]`);
            // Dupla Sena possui dois sorteios por concurso e exige unidade agrupada própria.
            // Este runner genérico aceita somente um registro por concurso-alvo.
            const key = `${draw.contest}|${draw.date}`;
            if (seen.has(key)) {
                throw new Error(`[EngineProbabilityCalibrationRunner] Concurso repetido ou múltiplos sorteios não agrupados: ${key}.`);
            }
            seen.add(key);
            if (previous && compareDraws(draw, previous) <= 0) {
                throw new Error(`[EngineProbabilityCalibrationRunner] Ordem cronológica inválida em ${label}[${index}].`);
            }
            previous = draw;
        }
    }
}

function normalizeEntityIds(entityIds: readonly string[]): string[] {
    if (!Array.isArray(entityIds) || entityIds.length === 0) {
        throw new Error('[EngineProbabilityCalibrationRunner] entityIds deve conter o domínio completo.');
    }
    const normalized = entityIds.map(value => {
        if (typeof value !== 'string' || !value.trim()) {
            throw new Error('[EngineProbabilityCalibrationRunner] Identificador de entidade inválido.');
        }
        return value.trim();
    });
    if (new Set(normalized).size !== normalized.length) {
        throw new Error('[EngineProbabilityCalibrationRunner] entityIds contém duplicidades.');
    }
    return normalized;
}

function collectObservations<TWeights>(input: {
    initialHistory: readonly TrainingDraw[];
    targets: readonly TrainingDraw[];
    weights: TWeights;
    context: TrainingContext;
    entityIds: readonly string[];
    scoreHistory: EngineProbabilityCalibrationRunnerInput<TWeights>['scoreHistory'];
    occurred: EngineProbabilityCalibrationRunnerInput<TWeights>['occurred'];
    label: string;
}): ProbabilityCalibrationObservation[] {
    const history = [...input.initialHistory];
    const expected = new Set(input.entityIds);
    const observations: ProbabilityCalibrationObservation[] = [];

    for (let offset = 0; offset < input.targets.length; offset += 1) {
        const target = input.targets[offset];
        const historySnapshot = history.map(draw => ({ ...draw, numbers: [...draw.numbers] }));
        const scores = input.scoreHistory(historySnapshot, input.weights, input.context);
        if (!Array.isArray(scores) || scores.length !== expected.size) {
            throw new Error(`[EngineProbabilityCalibrationRunner] Domínio de scores incompleto em ${input.label}, alvo ${target.contest}.`);
        }

        const byEntity = new Map<string, number>();
        for (const item of scores) {
            if (!item || typeof item.entityId !== 'string' || !expected.has(item.entityId) ||
                !Number.isFinite(item.score) || item.score < 0 || item.score > 1 || byEntity.has(item.entityId)) {
                throw new Error(`[EngineProbabilityCalibrationRunner] Score inválido, duplicado ou fora do domínio em ${input.label}, alvo ${target.contest}.`);
            }
            byEntity.set(item.entityId, item.score);
        }
        if (byEntity.size !== expected.size) {
            throw new Error(`[EngineProbabilityCalibrationRunner] Entidade ausente no domínio em ${input.label}, alvo ${target.contest}.`);
        }

        const targetDrawIndex = history.length + 1;
        for (const entityId of input.entityIds) {
            const score = byEntity.get(entityId);
            if (score === undefined) {
                throw new Error(`[EngineProbabilityCalibrationRunner] Score ausente para ${entityId}.`);
            }
            observations.push({
                score,
                occurred: input.occurred(target, entityId),
                entityId,
                targetDrawIndex,
                historyDrawCount: targetDrawIndex - 1
            });
        }

        // O alvo só entra no histórico depois que todos os scores foram calculados.
        history.push({ ...target, numbers: [...target.numbers] });
    }
    return observations;
}

export class EngineProbabilityCalibrationRunner {
    static executar<TWeights>(input: EngineProbabilityCalibrationRunnerInput<TWeights>): EngineProbabilityCalibrationRunnerReport {
        if (!input || !input.context || input.weights === undefined || input.weights === null ||
            typeof input.scoreHistory !== 'function' || typeof input.occurred !== 'function') {
            throw new Error('[EngineProbabilityCalibrationRunner] Contexto, pesos e callbacks são obrigatórios.');
        }
        const lottery = CsvLoader.normalizeLotteryType(input.context.lottery);
        const period = normalizePeriod(input.context.period);
        const engine = typeof input.context.engine === 'string' ? input.context.engine.trim().toLowerCase() : '';
        if (!engine) throw new Error('[EngineProbabilityCalibrationRunner] Motor inválido.');
        const entityIds = normalizeEntityIds(input.entityIds);
        const minTrainingDraws = input.minTrainingDraws ?? 1;
        if (!Number.isInteger(minTrainingDraws) || minTrainingDraws < 1 || input.trainingDraws.length < minTrainingDraws) {
            throw new Error(`[EngineProbabilityCalibrationRunner] Treino insuficiente: ${input.trainingDraws.length}; mínimo ${minTrainingDraws}.`);
        }
        validateSegments(input.trainingDraws, input.calibrationDraws, input.holdoutDraws);

        const context: TrainingContext = { ...input.context, lottery, period, engine };
        const calibrationObservations = collectObservations({
            initialHistory: input.trainingDraws,
            targets: input.calibrationDraws,
            weights: input.weights,
            context,
            entityIds,
            scoreHistory: input.scoreHistory,
            occurred: input.occurred,
            label: 'calibration'
        });
        const profile = ProbabilityCalibrationProfileService.criar({
            lottery,
            period,
            dimension: input.dimension ?? 'global',
            createdAt: input.createdAt,
            observations: calibrationObservations,
            minObservations: input.minObservations,
            minPositiveEvents: input.minPositiveEvents,
            minNegativeEvents: input.minNegativeEvents
        });

        const holdoutObservations = collectObservations({
            initialHistory: [...input.trainingDraws, ...input.calibrationDraws],
            targets: input.holdoutDraws,
            weights: input.weights,
            context,
            entityIds,
            scoreHistory: input.scoreHistory,
            occurred: input.occurred,
            label: 'holdout'
        });
        const metrics = ProbabilityCalibrationProfileService.avaliar(profile, {
            lottery,
            period,
            dimension: input.dimension ?? 'global',
            observations: holdoutObservations,
            reliabilityBinCount: input.reliabilityBinCount
        });

        return {
            lottery,
            period,
            engine,
            dimension: input.dimension ?? 'global',
            trainingDraws: input.trainingDraws.length,
            calibrationDraws: input.calibrationDraws.length,
            holdoutDraws: input.holdoutDraws.length,
            calibrationObservations: calibrationObservations.length,
            holdoutObservations: holdoutObservations.length,
            profile,
            metrics
        };
    }
}

export default EngineProbabilityCalibrationRunner;
