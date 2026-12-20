// ============================================
// CAMINHO: src/ai/services/StabilityWindowEvaluator.ts
// DATA: 10/11/2026
// CP-6R.2: CP-6R.2 exporta o particionamento canônico para permitir que o gate integrado reavalie cada janela a partir dos mesmos concursos OOS.
// MOTIVO: Avaliar o mesmo modelo candidato em três janelas cronológicas independentes, sem vazamento temporal.
// ============================================
// IMPLEMENTA:
// - Particionamento cronológico do holdout em três janelas por data, sem dividir registros da mesma data.
// - Expansão do histórico observável com resultados anteriores já conhecidos, mantendo os pesos congelados.
// - Reavaliação dos scores por janela contra o baseline hipergeométrico da modalidade.
// - Hash individual dos dados e hash comum do modelo candidato.
// - Verificação de que os scores das janelas reproduzem exatamente a avaliação integral do holdout.
// - Bloqueio de promoção quando faltam datas ou amostras mínimas por janela.
// ============================================

import { fingerprintDataset } from './DatasetFingerprint';
import {
    HypergeometricBaseline,
    HypergeometricBaselineConfig,
    HypergeometricBaselineResult
} from './HypergeometricBaseline';
import type { StabilityWindowEvidence } from './StatisticalApprovalGate';
import type { EvaluationResult, TrainingContext } from './TrainingCampaign';

export interface StabilityWindowEvaluatorInput<TDraw, TWeights> {
    validationDraws: readonly TDraw[];
    trainingDraws: readonly TDraw[];
    candidateWeights: TWeights;
    context: TrainingContext;
    expectedEvaluation: EvaluationResult;
    chanceBaseline: HypergeometricBaselineConfig;
    minimumDrawsPerWindow?: number;
    evaluate(
        validationDraws: readonly TDraw[],
        weights: TWeights,
        context: TrainingContext,
        trainingDraws: readonly TDraw[]
    ): EvaluationResult;
}

export interface StabilityWindowEvaluatorResult {
    windows: StabilityWindowEvidence[];
    windowBaselines: HypergeometricBaselineResult[];
    minimumDrawsPerWindow: number;
    eligibleForStability: boolean;
    reasons: string[];
}

interface DatedGroup<TDraw> {
    date: string;
    draws: TDraw[];
}

function extractDate(draw: unknown, index: number): string {
    if (!draw || typeof draw !== 'object') {
        throw new Error(`[StabilityWindowEvaluator] Registro ${index} não possui data; não é possível validar janelas cronológicas.`);
    }
    const record = draw as { date?: unknown; timestamp?: unknown };
    let date: string | null = null;
    if (typeof record.date === 'string') {
        const match = record.date.match(/^(\d{4}-\d{2}-\d{2})(?:$|T)/);
        if (match) date = match[1];
    } else if (typeof record.timestamp === 'number' && Number.isFinite(record.timestamp)) {
        date = new Date(record.timestamp).toISOString().slice(0, 10);
    }
    if (!date) {
        throw new Error(`[StabilityWindowEvaluator] Data inválida ou ausente no registro ${index}.`);
    }
    const timestamp = Date.parse(`${date}T00:00:00.000Z`);
    if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) {
        throw new Error(`[StabilityWindowEvaluator] Data impossível no registro ${index}: ${date}.`);
    }
    return date;
}

function groupByDate<TDraw>(draws: readonly TDraw[]): DatedGroup<TDraw>[] {
    const groups: DatedGroup<TDraw>[] = [];
    let previousDate = '';
    draws.forEach((draw, index) => {
        const date = extractDate(draw, index);
        if (previousDate && date < previousDate) {
            throw new Error('[StabilityWindowEvaluator] O holdout precisa estar em ordem cronológica crescente.');
        }
        previousDate = date;
        const last = groups[groups.length - 1];
        if (last?.date === date) last.draws.push(draw);
        else groups.push({ date, draws: [draw] });
    });
    return groups;
}

function partitionThreeWindows<TDraw>(draws: readonly TDraw[]): Array<{ startDate: string; endDate: string; draws: TDraw[] }> {
    const groups = groupByDate(draws);
    if (groups.length < 3) return [];
    const firstBoundary = Math.floor(groups.length / 3);
    const secondBoundary = Math.floor((groups.length * 2) / 3);
    const slices = [groups.slice(0, firstBoundary), groups.slice(firstBoundary, secondBoundary), groups.slice(secondBoundary)];
    return slices.map((slice, index) => {
        if (slice.length === 0) {
            throw new Error(`[StabilityWindowEvaluator] A janela ${index + 1} ficou vazia.`);
        }
        return {
            startDate: slice[0].date,
            endDate: slice[slice.length - 1].date,
            draws: slice.flatMap(group => group.draws)
        };
    });
}

/** Exporta o particionamento canônico para que os gates possam revalidar as mesmas janelas. */
export function partitionThreeStabilityWindows<TDraw>(
    draws: readonly TDraw[]
): Array<{ startDate: string; endDate: string; draws: TDraw[] }> {
    return partitionThreeWindows(draws);
}

function validateEvaluation(result: EvaluationResult, expectedDraws: number, label: string): void {
    if (!result || !Number.isInteger(result.evaluatedDraws) || result.evaluatedDraws !== expectedDraws) {
        throw new Error(`[StabilityWindowEvaluator] ${label}: quantidade de avaliações não corresponde à janela.`);
    }
    if (!Array.isArray(result.scores) || result.scores.length !== expectedDraws ||
        result.scores.some(score => !Number.isFinite(score))) {
        throw new Error(`[StabilityWindowEvaluator] ${label}: scores ausentes, não finitos ou incompletos.`);
    }
    const mean = result.scores.reduce((sum, score) => sum + score, 0) / result.scores.length;
    if (!Number.isFinite(result.meanHits) || Math.abs(mean - result.meanHits) > 1e-10) {
        throw new Error(`[StabilityWindowEvaluator] ${label}: média não corresponde aos scores.`);
    }
}

export class StabilityWindowEvaluator {
    static avaliar<TDraw, TWeights>(input: StabilityWindowEvaluatorInput<TDraw, TWeights>): StabilityWindowEvaluatorResult {
        if (!input || !Array.isArray(input.validationDraws) || !Array.isArray(input.trainingDraws)) {
            throw new Error('[StabilityWindowEvaluator] Treino e validação devem ser listas.');
        }
        if (typeof input.evaluate !== 'function') {
            throw new Error('[StabilityWindowEvaluator] Callback evaluate é obrigatório.');
        }
        const minimumDrawsPerWindow = input.minimumDrawsPerWindow ?? 10;
        if (!Number.isInteger(minimumDrawsPerWindow) || minimumDrawsPerWindow < 1) {
            throw new Error('[StabilityWindowEvaluator] minimumDrawsPerWindow deve ser inteiro positivo.');
        }
        validateEvaluation(input.expectedEvaluation, input.validationDraws.length, 'holdout integral');

        const reasons: string[] = [];
        let partitions: Array<{ startDate: string; endDate: string; draws: TDraw[] }>;
        try {
            partitions = partitionThreeWindows(input.validationDraws);
        } catch (error) {
            return {
                windows: [],
                windowBaselines: [],
                minimumDrawsPerWindow,
                eligibleForStability: false,
                reasons: [error instanceof Error ? error.message : String(error)]
            };
        }
        if (partitions.length !== 3) {
            return {
                windows: [],
                windowBaselines: [],
                minimumDrawsPerWindow,
                eligibleForStability: false,
                reasons: ['O holdout não possui pelo menos três datas distintas para formar janelas cronológicas.']
            };
        }

        const modelHash = fingerprintDataset({
            lottery: input.context.lottery,
            period: input.context.period,
            engine: input.context.engine,
            ...(input.context.drawNumber === undefined ? {} : { drawNumber: input.context.drawNumber }),
            ...(input.context.column === undefined ? {} : { column: input.context.column }),
            weights: input.candidateWeights
        });
        const windows: StabilityWindowEvidence[] = [];
        const windowBaselines: HypergeometricBaselineResult[] = [];
        const precedingValidation: TDraw[] = [];
        const concatenatedScores: number[] = [];

        partitions.forEach((partition, index) => {
            const label = `janela ${index + 1}`;
            if (partition.draws.length < minimumDrawsPerWindow) {
                reasons.push(`${label}: ${partition.draws.length} concursos; mínimo operacional exigido ${minimumDrawsPerWindow}.`);
            }

            // Os pesos permanecem congelados. Somente resultados que já ocorreram entram
            // no histórico disponível para as previsões da janela seguinte.
            const availableHistory = [...input.trainingDraws, ...precedingValidation];
            const evaluation = input.evaluate(
                partition.draws,
                input.candidateWeights,
                input.context,
                availableHistory
            );
            validateEvaluation(evaluation, partition.draws.length, label);
            concatenatedScores.push(...evaluation.scores);

            const baseline = HypergeometricBaseline.avaliar(evaluation.scores, input.chanceBaseline);
            windowBaselines.push(baseline);
            windows.push({
                startDate: partition.startDate,
                endDate: partition.endDate,
                datasetHash: fingerprintDataset(partition.draws),
                modelHash,
                evaluatedDraws: baseline.evaluatedDraws,
                meanHits: baseline.observedMeanHits,
                expectedMeanHits: baseline.expectedMeanHits,
                liftPerDraw: baseline.liftPerDraw,
                scoreHistogram: { ...baseline.scoreHistogram }
            });
            precedingValidation.push(...partition.draws);
        });

        if (concatenatedScores.length !== input.expectedEvaluation.scores.length ||
            concatenatedScores.some((score, index) => Math.abs(score - input.expectedEvaluation.scores[index]) > 1e-12)) {
            throw new Error(
                '[StabilityWindowEvaluator] A avaliação por janelas diverge do holdout integral; ' +
                'o adaptador pode não estar respeitando a previsão cronológica ou estar usando estado não reproduzível.'
            );
        }

        const totalWindowDraws = windows.reduce((sum, window) => sum + window.evaluatedDraws, 0);
        if (totalWindowDraws !== input.validationDraws.length) {
            throw new Error('[StabilityWindowEvaluator] As janelas não particionam integralmente o holdout.');
        }

        return {
            windows,
            windowBaselines,
            minimumDrawsPerWindow,
            eligibleForStability: reasons.length === 0,
            reasons
        };
    }
}

export default StabilityWindowEvaluator;
