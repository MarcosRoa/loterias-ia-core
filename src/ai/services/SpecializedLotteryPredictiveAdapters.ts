// CAMINHO: src/ai/services/SpecializedLotteryPredictiveAdapters.ts
// DATA: 18/11/2026
// MOTIVO: Conectar os protocolos especializados da Dupla Sena e Super Sete ao AdaptiveCalibration e aos scorers reais existentes.
// RESPONSABILIDADE: Construir callbacks de treino/previsão reproduzíveis para o walk-forward especializado, sem converter os domínios em dezenas genéricas.
// INTEGRAÇÕES: AdaptiveCalibration; AdaptiveBrain; SuperSeteLearning; SpecializedLotteryWalkForward; SpecializedLotteryContracts.
// CONTRATOS: Dupla Sena treina com os dois resultados completos de concursos anteriores e prevê os dois sorteios do alvo com o mesmo histórico; Super Sete treina sete calibradores independentes, um por coluna.
// DEPENDÊNCIAS FUTURAS: Registro de adaptadores por engine e integração de Loteca dependem de modelo esportivo explicitamente definido e validado.
// RESTRIÇÕES: Não registra suporte no TrainingAdapterRegistry; não inventa parâmetros; não cria baseline confirmatório, perfil ou aprovação; não executa campanhas, holdout, publicação ou ativação.

import { createHash } from 'node:crypto';
import { AdaptiveCalibration, AdaptiveCalibrationConfig } from './AdaptiveCalibration';
import { AdaptiveBrain } from './AdaptiveBrain';
import { PredictiveScoringWeights, validarPredictiveScoringWeights } from './PredictiveScoring';
import { SuperSeteLearning } from './SuperSeteLearning';
import { analyzeDuplaSena, DuplaSenaAnalyticsReport } from './DuplaSenaAnalytics';
import { DuplaSenaContest } from './SpecializedLotteryContracts';
import {
    DuplaSenaWalkForwardOptions,
    SuperSeteWalkForwardOptions
} from './SpecializedLotteryWalkForward';

export interface SpecializedAdaptiveConfig {
    minTrainingUnits: number;
    minTreino: number;
    passo: number;
    adaptiveLearning: NonNullable<AdaptiveCalibrationConfig['adaptiveLearning']>;
    topPatternsCount?: number;
    numbersPerPattern?: number;
    recentWindow?: number;
}

export interface DuplaSenaPredictiveModel {
    firstDrawWeights: PredictiveScoringWeights;
    secondDrawWeights: PredictiveScoringWeights;
    analytics: DuplaSenaAnalyticsReport;
    trainedContestCount: number;
    trainedDrawCount: number;
}

export interface SuperSetePredictiveModel {
    weightsByColumn: PredictiveScoringWeights[];
    trainedContestCount: number;
}

function validateAdaptiveOptions(config: SpecializedAdaptiveConfig, label: string): void {
    if (!config || !Number.isInteger(config.minTrainingUnits) || config.minTrainingUnits < 1 ||
        !Number.isInteger(config.minTreino) || config.minTreino < 4 ||
        !Number.isInteger(config.passo) || config.passo < 1) {
        throw new Error(`[${label}] minTrainingUnits, minTreino e passo devem ser inteiros positivos explícitos.`);
    }
    const adaptive = config.adaptiveLearning;
    const keys: Array<keyof NonNullable<AdaptiveCalibrationConfig['adaptiveLearning']>> = [
        'pesoMinimo', 'pesoMaximo', 'alteracaoMaxima', 'amostrasMinimas',
        'concursosMinimos', 'sensibilidade', 'suavizacao'
    ];
    if (!adaptive || keys.some(key => typeof adaptive[key] !== 'number' || !Number.isFinite(adaptive[key]))) {
        throw new Error(`[${label}] Os sete parâmetros de adaptiveLearning são obrigatórios.`);
    }
    if (config.minTrainingUnits <= config.minTreino) {
        throw new Error(`[${label}] minTrainingUnits deve ser maior que minTreino porque cada sorteio é calibrado com sua própria série histórica.`);
    }
}

function fingerprint(value: unknown): string {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function topNumbers(history: readonly number[][], weights: PredictiveScoringWeights, maxNumero: number, quantity: number): number[] {
    if (history.length === 0) throw new Error('[SpecializedLotteryPredictiveAdapters] Histórico vazio para previsão.');
    validarPredictiveScoringWeights(weights);
    const brain = new AdaptiveBrain(history.map(row => [...row]), {
        maxNumero,
        incluirZero: false
    }, weights);
    const scores = brain.calcularScores();
    if (!Array.isArray(scores) || scores.length !== maxNumero) {
        throw new Error(`[SpecializedLotteryPredictiveAdapters] Domínio de score inválido: esperado ${maxNumero}, recebido ${scores?.length ?? 0}.`);
    }
    return scores
        .sort((a, b) => b.score - a.score || a.numero - b.numero)
        .slice(0, quantity)
        .map(item => item.numero);
}

/** Adapter de diagnóstico para o motor Predictive; não altera o registro genérico de campanhas. */
export function createDuplaSenaPredictiveWalkForwardOptions(
    config: SpecializedAdaptiveConfig
): DuplaSenaWalkForwardOptions<DuplaSenaPredictiveModel> {
    validateAdaptiveOptions(config, 'DuplaSenaPredictiveAdapter');
    return {
        minTrainingContests: config.minTrainingUnits,
        fit: history => {
            const firstDraws = history.map(contest => [...contest.first.numbers]);
            const secondDraws = history.map(contest => [...contest.second.numbers]);
            const calibrate = (draws: number[][]): PredictiveScoringWeights => {
                const calibration = new AdaptiveCalibration({
                    loteria: 'duplasena', maxNumero: 50, incluirZero: false,
                    quantidadeNumeros: 6, minTreino: config.minTreino, passo: config.passo,
                    topPatternsCount: config.topPatternsCount,
                    numbersPerPattern: config.numbersPerPattern,
                    recentWindow: config.recentWindow,
                    adaptiveLearning: { ...config.adaptiveLearning }
                });
                const result = calibration.executar(draws);
                validarPredictiveScoringWeights(result.pesosFinais);
                return { ...result.pesosFinais };
            };
            const analytics = analyzeDuplaSena(history.flatMap(contest => [contest.first, contest.second]));
            return {
                firstDrawWeights: calibrate(firstDraws),
                secondDrawWeights: calibrate(secondDraws),
                analytics,
                trainedContestCount: history.length,
                trainedDrawCount: firstDraws.length + secondDraws.length
            };
        },
        predict: (history, model, _target, _drawNumber, _context) => {
            if (model.trainedContestCount !== history.length || model.trainedDrawCount !== history.length * 2) {
                throw new Error('[DuplaSenaPredictiveAdapter] Identidade do modelo diverge do histórico recebido.');
            }
            const selectedWeights = _drawNumber === 1 ? model.firstDrawWeights : model.secondDrawWeights;
            return topNumbers(
                history.map(contest => [...(_drawNumber === 1 ? contest.first.numbers : contest.second.numbers)]),
                selectedWeights, 50, 6
            );
        },
        fingerprintModel: model => fingerprint(model)
    };
}

/** Adapter de diagnóstico para Super Sete: um AdaptiveCalibration independente por coluna. */
export function createSuperSetePredictiveWalkForwardOptions(
    config: SpecializedAdaptiveConfig
): SuperSeteWalkForwardOptions<SuperSetePredictiveModel> {
    validateAdaptiveOptions(config, 'SuperSetePredictiveAdapter');
    return {
        minTrainingContests: config.minTrainingUnits,
        fit: positionalHistory => {
            const weightsByColumn: PredictiveScoringWeights[] = [];
            for (let column = 0; column < 7; column += 1) {
                const columnHistory = positionalHistory.map(row => {
                    if (!Array.isArray(row) || row.length !== 7 || !Number.isInteger(row[column]) || row[column] < 0 || row[column] > 9) {
                        throw new Error(`[SuperSetePredictiveAdapter] Histórico inválido na coluna ${column + 1}.`);
                    }
                    return [row[column]];
                });
                const calibration = new AdaptiveCalibration({
                    // O identificador específico evita acionar a regra global de 7 posições
                    // quando o calibrador recebe apenas a série univariada desta coluna.
                    loteria: `supersete-coluna-${column + 1}`,
                    maxNumero: 9, incluirZero: true, quantidadeNumeros: 1,
                    minTreino: config.minTreino, passo: config.passo,
                    topPatternsCount: config.topPatternsCount,
                    numbersPerPattern: config.numbersPerPattern,
                    recentWindow: config.recentWindow,
                    adaptiveLearning: { ...config.adaptiveLearning }
                });
                const result = calibration.executar(columnHistory);
                validarPredictiveScoringWeights(result.pesosFinais);
                weightsByColumn.push({ ...result.pesosFinais });
            }
            if (weightsByColumn.length !== 7) throw new Error('[SuperSetePredictiveAdapter] São obrigatórios sete conjuntos de pesos.');
            return { weightsByColumn, trainedContestCount: positionalHistory.length };
        },
        predict: (history, model, _target, _context) => {
            if (model.trainedContestCount !== history.length || model.weightsByColumn.length !== 7) {
                throw new Error('[SuperSetePredictiveAdapter] Identidade do modelo diverge do histórico ou das sete colunas.');
            }
            const learner = new SuperSeteLearning({ maxNumero: 9, incluirZero: true });
            const result = learner.calcularScores(history.map(row => [...row]), model.weightsByColumn);
            return result.scoresPorPosicao.map((scores, column) => {
                const ranked = [...scores].sort((a, b) => b.score - a.score || a.numero - b.numero);
                if (ranked.length !== 10 || !Number.isInteger(ranked[0]?.numero)) {
                    throw new Error(`[SuperSetePredictiveAdapter] Ranking inválido na coluna ${column + 1}.`);
                }
                return ranked[0].numero;
            });
        },
        fingerprintModel: model => fingerprint(model)
    };
}

