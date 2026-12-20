// ============================================
// CAMINHO: src/ai/services/ProbabilityCalibrationAdapter.ts
// DATA: 12/11/2026
// MOTIVO: Reproduzir a distribuição adaptativa da ProbabilityEngine usando pesos fornecidos pelo fold OOS.
// PACOTE: 017-I-C/H
// ============================================

import { ProbabilityAnalyzer } from '../analysis/ProbabilityAnalyzer';
import { TrainingDraw } from './TrainingDatasetFactory';
import { TrainingContext } from './TrainingCampaign';
import { EngineProbabilityScore } from './EngineProbabilityCalibrationRunner';
import { AdaptiveEngineCalibrationConfig, AdaptiveEngineCalibrationWeights, AdaptiveEngineCalibrationOptions, BaseAdaptiveEngineCalibrationAdapter, calculateAdaptiveBrainScores } from './AdaptiveEngineCalibrationSupport';

export class ProbabilityCalibrationAdapter extends BaseAdaptiveEngineCalibrationAdapter {
    readonly engine = 'probability';
    constructor(options: AdaptiveEngineCalibrationOptions) { super(options); }

    protected scoreHistory(history: readonly TrainingDraw[], weights: AdaptiveEngineCalibrationWeights, _context: TrainingContext, config: AdaptiveEngineCalibrationConfig, _seed: number): EngineProbabilityScore[] {
        if (history.length < (config.minTreino ?? 300)) throw new Error('[ProbabilityCalibrationAdapter] Histórico insuficiente.');
        const data = history.map(draw => [...draw.numbers]);
        // Reproduz EngineLearningBridge.prepararProbabilistica, sem consultar AdaptiveWeights global.
        const adaptiveScores = calculateAdaptiveBrainScores(history, weights.adaptiveWeights, config);
        const probability = new ProbabilityAnalyzer(data);
        const values = adaptiveScores.map(item => {
            const baseProbability = probability.getProbabilidade(item.numero);
            if (!Number.isFinite(baseProbability) || baseProbability < 0 || !Number.isFinite(item.score) || item.score < 0) {
                throw new Error(`[ProbabilityCalibrationAdapter] Evidência inválida para o número ${item.numero}.`);
            }
            return { numero: item.numero, baseProbability, adaptiveScore: item.score };
        });
        const adaptiveSum = values.reduce((sum, item) => sum + item.adaptiveScore, 0);
        if (!Number.isFinite(adaptiveSum) || adaptiveSum <= 0) throw new Error('[ProbabilityCalibrationAdapter] Soma dos scores adaptativos inválida.');
        const adaptiveMean = adaptiveSum / values.length;
        if (!Number.isFinite(adaptiveMean) || adaptiveMean <= 0) throw new Error('[ProbabilityCalibrationAdapter] Média adaptativa inválida.');
        const calibrated = values.map(item => ({ entityId: String(item.numero), value: item.baseProbability * (item.adaptiveScore / adaptiveMean) }));
        const total = calibrated.reduce((sum, item) => sum + item.value, 0);
        if (!Number.isFinite(total) || total <= 0) throw new Error('[ProbabilityCalibrationAdapter] Distribuição adaptativa não possui massa positiva.');
        const result = calibrated.map(item => ({ entityId: item.entityId, score: item.value / total }));
        const finalSum = result.reduce((sum, item) => sum + item.score, 0);
        if (Math.abs(finalSum - 1) > 1e-9) throw new Error(`[ProbabilityCalibrationAdapter] Distribuição não normalizada: ${finalSum}.`);
        return result;
    }
}
