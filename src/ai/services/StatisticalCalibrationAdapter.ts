// ============================================
// CAMINHO: src/ai/services/StatisticalCalibrationAdapter.ts
// DATA: 12/11/2026
// MOTIVO: Implementar scorer OOS do Statistical com recalibração adaptativa e penalidade de dispersão reais.
// PACOTE: 017-I-C/H
// ============================================

import { FrequencyAnalyzer } from '../analysis/FrequencyAnalyzer';
import { DelayAnalyzer } from '../analysis/DelayAnalyzer';
import { DispersionAnalyzer } from '../analysis/DispersionAnalyzer';
import { TrainingDraw } from './TrainingDatasetFactory';
import { TrainingContext } from './TrainingCampaign';
import { EngineProbabilityScore } from './EngineProbabilityCalibrationRunner';
import { AdaptiveEngineCalibrationConfig, AdaptiveEngineCalibrationWeights, AdaptiveEngineCalibrationOptions, BaseAdaptiveEngineCalibrationAdapter } from './AdaptiveEngineCalibrationSupport';

export class StatisticalCalibrationAdapter extends BaseAdaptiveEngineCalibrationAdapter {
    readonly engine = 'statistical';
    constructor(options: AdaptiveEngineCalibrationOptions) { super(options); }

    protected scoreHistory(history: readonly TrainingDraw[], weights: AdaptiveEngineCalibrationWeights, _context: TrainingContext, config: AdaptiveEngineCalibrationConfig, _seed: number): EngineProbabilityScore[] {
        if (history.length < (config.minTreino ?? 300)) throw new Error('[StatisticalCalibrationAdapter] Histórico insuficiente.');
        if (typeof config.temDispersao !== 'boolean') throw new Error('[StatisticalCalibrationAdapter] temDispersao precisa ser informado para reproduzir o EngineConfig de produção.');
        const data = history.map(draw => [...draw.numbers]);
        const frequency = new FrequencyAnalyzer(data);
        const delay = new DelayAnalyzer(data);
        const dispersion = new DispersionAnalyzer(data, config.dispersao ?? 15);
        const learned = weights.adaptiveWeights;
        const delayFactor = (learned.atraso + learned.atrasoRelativo + learned.regularidadeAtraso) / 3;
        const rawFrequency = 0.6 * learned.frequencia;
        const rawDelay = 0.4 * delayFactor;
        const sum = rawFrequency + rawDelay;
        if (!Number.isFinite(sum) || sum <= 0) throw new Error('[StatisticalCalibrationAdapter] Pesos adaptativos efetivos inválidos.');
        const frequencyWeight = rawFrequency / sum;
        const delayWeight = rawDelay / sum;
        const min = config.incluirZero ? 0 : 1;
        const scores: EngineProbabilityScore[] = [];
        for (let number = min; number <= config.maxNumero; number += 1) {
            let score = (frequency.getFrequenciaNormalizada(number) / 100) * frequencyWeight +
                (delay.getAtrasoNormalizado(number) / 100) * delayWeight;
            if (config.temDispersao) score = dispersion.aplicarPenalidade(number, score);
            scores.push({ entityId: String(number), score: Math.max(0, Math.min(1, score)) });
        }
        return scores;
    }
}
