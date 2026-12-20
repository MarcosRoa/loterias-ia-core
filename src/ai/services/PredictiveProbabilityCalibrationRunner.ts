// ============================================================
// CAMINHO: src/ai/services/PredictiveProbabilityCalibrationRunner.ts
// DATA: 11/11/2026
// MOTIVO: Gerar e avaliar perfis probabilísticos com scores reais do AdaptiveBrain em segmentos cronológicos independentes.
// ============================================================
// IMPLEMENTA:
// - Recebe pesos já treinados exclusivamente no segmento de treinamento.
// - Produz scores OOS por entidade em calibração e holdout, mantendo pesos congelados.
// - Atualiza somente o histórico observável após cada concurso, sem expor o alvo à previsão.
// - Constrói perfil isotônico no segmento de calibração e mede desempenho em holdout posterior.
// - Mantém identidade por modalidade, período e dimensão; não implementa Super Sete neste runner.
// - Não acessa CSV, banco, API, publicação de pesos ou aleatoriedade.
// ============================================================

import { CsvLoader } from '../../services/CsvLoader';
import { normalizePeriod } from '../config/periods';
import { AdaptiveBrain } from './AdaptiveBrain';
import { AdaptiveCalibrationConfig } from './AdaptiveCalibration';
import { TrainingDraw } from './TrainingDatasetFactory';
import { TrainingContext } from './TrainingCampaign';
import { PredictiveScoring, PredictiveScoringWeights } from './PredictiveScoring';
import {
    ProbabilityCalibrationMetrics,
    ProbabilityCalibrationObservation,
    ProbabilityCalibrationProfile,
    ProbabilityCalibrationProfileService
} from './ProbabilityCalibrationProfile';

export interface PredictiveProbabilityCalibrationRunnerInput {
    context: TrainingContext;
    /** Pesos finais treinados antes dos segmentos de calibração e holdout. */
    weights: PredictiveScoringWeights;
    trainingDraws: readonly TrainingDraw[];
    calibrationDraws: readonly TrainingDraw[];
    holdoutDraws: readonly TrainingDraw[];
    config: Omit<AdaptiveCalibrationConfig, 'loteria'>;
    createdAt: string;
    dimension?: string;
    minObservations?: number;
    minPositiveEvents?: number;
    minNegativeEvents?: number;
    reliabilityBinCount?: number;
}

export interface PredictiveProbabilityCalibrationRunnerReport {
    lottery: string;
    period: string;
    dimension: string;
    trainingDraws: number;
    calibrationDraws: number;
    holdoutDraws: number;
    calibrationObservations: number;
    holdoutObservations: number;
    profile: ProbabilityCalibrationProfile;
    metrics: ProbabilityCalibrationMetrics;
}

const SUPPORTED_LOTTERIES = new Set(['megasena', 'quina', 'lotofacil']);
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function compareDraws(a: TrainingDraw, b: TrainingDraw): number {
    return a.timestamp - b.timestamp || a.contest - b.contest;
}

function validateSegment(
    draws: readonly TrainingDraw[],
    label: string,
    config: Omit<AdaptiveCalibrationConfig, 'loteria'>,
    seen: Set<string>,
    previous: TrainingDraw | null
): TrainingDraw | null {
    if (!Array.isArray(draws) || draws.length === 0) {
        throw new Error(`[PredictiveProbabilityCalibrationRunner] Segmento ${label} vazio.`);
    }

    let prior = previous;
    for (let index = 0; index < draws.length; index += 1) {
        const draw = draws[index];
        if (!draw || !Number.isInteger(draw.contest) || draw.contest < 1 ||
            typeof draw.date !== 'string' || !DATE_PATTERN.test(draw.date) ||
            !Number.isFinite(Date.parse(`${draw.date}T12:00:00.000Z`)) ||
            !Number.isFinite(draw.timestamp) || !Array.isArray(draw.numbers) || draw.numbers.length === 0) {
            throw new Error(`[PredictiveProbabilityCalibrationRunner] Concurso inválido em ${label}[${index}].`);
        }
        const key = `${draw.contest}|${draw.date}`;
        if (seen.has(key)) {
            throw new Error(`[PredictiveProbabilityCalibrationRunner] Concurso repetido entre segmentos: ${key}.`);
        }
        seen.add(key);

        if (prior && compareDraws(draw, prior) <= 0) {
            throw new Error(`[PredictiveProbabilityCalibrationRunner] Ordem cronológica inválida em ${label}[${index}].`);
        }

        const numbers = new Set<number>();
        for (const number of draw.numbers) {
            if (!Number.isInteger(number) || number < (config.incluirZero ? 0 : 1) || number > config.maxNumero) {
                throw new Error(`[PredictiveProbabilityCalibrationRunner] Número fora do domínio em ${label}[${index}]: ${number}.`);
            }
            if (numbers.has(number)) {
                throw new Error(`[PredictiveProbabilityCalibrationRunner] Número duplicado em ${label}[${index}]: ${number}.`);
            }
            numbers.add(number);
        }
        prior = draw;
    }
    return prior;
}

function asHistory(draws: readonly TrainingDraw[]): number[][] {
    return draws.map(draw => [...draw.numbers]);
}

function collectOutOfSampleObservations(
    initialHistory: readonly TrainingDraw[],
    targets: readonly TrainingDraw[],
    weights: PredictiveScoringWeights,
    config: Omit<AdaptiveCalibrationConfig, 'loteria'>
): ProbabilityCalibrationObservation[] {
    const history = [...initialHistory];
    const observations: ProbabilityCalibrationObservation[] = [];
    const minNumber = config.incluirZero ? 0 : 1;
    const expectedEntities = config.maxNumero - minNumber + 1;

    for (let targetOffset = 0; targetOffset < targets.length; targetOffset += 1) {
        const target = targets[targetOffset];
        if (history.length < config.minTreino) {
            throw new Error(
                `[PredictiveProbabilityCalibrationRunner] Histórico insuficiente antes do alvo ${target.contest}: ${history.length}; mínimo ${config.minTreino}.`
            );
        }

        const brain = new AdaptiveBrain(
            asHistory(history),
            {
                maxNumero: config.maxNumero,
                incluirZero: config.incluirZero,
                topPatternsCount: config.topPatternsCount ?? 10,
                numbersPerPattern: config.numbersPerPattern ?? 5,
                recentWindow: config.recentWindow ?? 20
            },
            weights
        );
        const scores = brain.calcularScores();
        if (scores.length !== expectedEntities) {
            throw new Error(
                `[PredictiveProbabilityCalibrationRunner] Quantidade de scores inválida no alvo ${target.contest}: ${scores.length}; esperado ${expectedEntities}.`
            );
        }

        const scoreByEntity = new Map<number, number>();
        for (const item of scores) {
            if (!Number.isInteger(item.numero) || item.numero < minNumber || item.numero > config.maxNumero ||
                !Number.isFinite(item.score) || item.score < 0 || item.score > 1 || scoreByEntity.has(item.numero)) {
                throw new Error(`[PredictiveProbabilityCalibrationRunner] Score inválido ou duplicado no alvo ${target.contest}.`);
            }
            scoreByEntity.set(item.numero, item.score);
        }

        const targetDrawIndex = history.length + 1;
        for (let entity = minNumber; entity <= config.maxNumero; entity += 1) {
            const score = scoreByEntity.get(entity);
            if (score === undefined) {
                throw new Error(`[PredictiveProbabilityCalibrationRunner] Score ausente para entidade ${entity} no alvo ${target.contest}.`);
            }
            observations.push({
                score,
                occurred: target.numbers.includes(entity),
                entityId: String(entity),
                targetDrawIndex,
                historyDrawCount: targetDrawIndex - 1
            });
        }

        // O alvo só passa a integrar o histórico depois de todos os seus scores serem produzidos.
        history.push(target);
    }
    return observations;
}

export class PredictiveProbabilityCalibrationRunner {
    static executar(input: PredictiveProbabilityCalibrationRunnerInput): PredictiveProbabilityCalibrationRunnerReport {
        if (!input || !input.context || !input.config) {
            throw new Error('[PredictiveProbabilityCalibrationRunner] Entrada, contexto e configuração são obrigatórios.');
        }
        const lottery = CsvLoader.normalizeLotteryType(input.context.lottery);
        if (!SUPPORTED_LOTTERIES.has(lottery)) {
            throw new Error(
                `[PredictiveProbabilityCalibrationRunner] Modalidade não suportada: ${lottery}. Super Sete exige runner posicional próprio.`
            );
        }
        const period = normalizePeriod(input.context.period);
        if (!Number.isInteger(input.config.maxNumero) || input.config.maxNumero < 1 ||
            typeof input.config.incluirZero !== 'boolean' ||
            !Number.isInteger(input.config.minTreino) || input.config.minTreino < 1) {
            throw new Error('[PredictiveProbabilityCalibrationRunner] Configuração numérica inválida.');
        }
        if (input.trainingDraws.length < input.config.minTreino) {
            throw new Error(
                `[PredictiveProbabilityCalibrationRunner] Treino insuficiente: ${input.trainingDraws.length}; mínimo ${input.config.minTreino}.`
            );
        }
        if (!Array.isArray(input.calibrationDraws) || input.calibrationDraws.length === 0 ||
            !Array.isArray(input.holdoutDraws) || input.holdoutDraws.length === 0) {
            throw new Error('[PredictiveProbabilityCalibrationRunner] Calibração e holdout devem conter concursos.');
        }

        // Confere pesos completos e finitos antes de iniciar o processamento dos segmentos.
        const scoring = new PredictiveScoring();
        scoring.setWeights(input.weights);
        const frozenWeights = scoring.getWeights();

        const seen = new Set<string>();
        let previous: TrainingDraw | null = null;
        previous = validateSegment(input.trainingDraws, 'training', input.config, seen, previous);
        previous = validateSegment(input.calibrationDraws, 'calibration', input.config, seen, previous);
        validateSegment(input.holdoutDraws, 'holdout', input.config, seen, previous);

        const calibrationObservations = collectOutOfSampleObservations(
            input.trainingDraws,
            input.calibrationDraws,
            frozenWeights,
            input.config
        );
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

        // Holdout posterior: começa após todos os concursos usados para ajustar o perfil.
        const holdoutInitialHistory = [...input.trainingDraws, ...input.calibrationDraws];
        const holdoutObservations = collectOutOfSampleObservations(
            holdoutInitialHistory,
            input.holdoutDraws,
            frozenWeights,
            input.config
        );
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
