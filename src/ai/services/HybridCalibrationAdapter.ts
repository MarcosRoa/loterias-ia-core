// ============================================
// CAMINHO: src/ai/services/HybridCalibrationAdapter.ts
// DATA: 12/11/2026
// MOTIVO: Reproduzir os quatro fatores adaptativos, padrões e penalidade de dispersão do Hybrid em OOS.
// PACOTE: 017-I-C/H
// ============================================

import { FrequencyAnalyzer } from '../analysis/FrequencyAnalyzer';
import { DelayAnalyzer } from '../analysis/DelayAnalyzer';
import { DispersionAnalyzer } from '../analysis/DispersionAnalyzer';
import { ProbabilityAnalyzer } from '../analysis/ProbabilityAnalyzer';
import { PatternAnalyzer } from '../analysis/PatternAnalyzer';
import { TrainingDraw } from './TrainingDatasetFactory';
import { TrainingContext } from './TrainingCampaign';
import { EngineProbabilityScore } from './EngineProbabilityCalibrationRunner';
import { AdaptiveEngineCalibrationConfig, AdaptiveEngineCalibrationWeights, AdaptiveEngineCalibrationOptions, BaseAdaptiveEngineCalibrationAdapter } from './AdaptiveEngineCalibrationSupport';

export class HybridCalibrationAdapter extends BaseAdaptiveEngineCalibrationAdapter {
    readonly engine = 'hybrid';
    constructor(options: AdaptiveEngineCalibrationOptions) { super(options); }

    protected scoreHistory(history: readonly TrainingDraw[], weights: AdaptiveEngineCalibrationWeights, _context: TrainingContext, config: AdaptiveEngineCalibrationConfig, _seed: number): EngineProbabilityScore[] {
        if (history.length < (config.minTreino ?? 300)) throw new Error('[HybridCalibrationAdapter] Histórico insuficiente.');
        if (typeof config.temDispersao !== 'boolean') throw new Error('[HybridCalibrationAdapter] temDispersao precisa ser informado para reproduzir o EngineConfig de produção.');
        const data = history.map(draw => [...draw.numbers]);
        const frequency = new FrequencyAnalyzer(data);
        const delay = new DelayAnalyzer(data);
        const dispersion = new DispersionAnalyzer(data, config.dispersao ?? 15);
        const probability = new ProbabilityAnalyzer(data);
        const patterns = new PatternAnalyzer(data);
        const learned = weights.adaptiveWeights;
        const delayFactor = (learned.atraso + learned.atrasoRelativo + learned.regularidadeAtraso) / 3;
        const probabilityFactor = (learned.probabilidade + learned.taxaRecente + learned.intensidadeRecente + learned.persistenciaRecente + learned.distanciaRecente) / 5;
        const raw = {
            frequencia: 0.35 * learned.frequencia,
            atraso: 0.25 * delayFactor,
            probabilidade: 0.30 * probabilityFactor,
            padrao: 0.10 * learned.suportePadrao
        };
        const sum = Object.values(raw).reduce((total, value) => total + value, 0);
        if (!Number.isFinite(sum) || sum <= 0) throw new Error('[HybridCalibrationAdapter] Pesos adaptativos efetivos inválidos.');
        const effective = { frequencia: raw.frequencia / sum, atraso: raw.atraso / sum, probabilidade: raw.probabilidade / sum, padrao: raw.padrao / sum };
        const patternNumbers = new Set<number>();
        for (const pattern of patterns.getMelhoresPadroes(5)) {
            for (const number of patterns.gerarNumerosPorPadrao(pattern, 3, config.maxNumero)) patternNumbers.add(number);
        }
        const min = config.incluirZero ? 0 : 1;
        const scores: EngineProbabilityScore[] = [];
        for (let number = min; number <= config.maxNumero; number += 1) {
            const frequencyScore = frequency.getFrequenciaNormalizada(number) / 100;
            const delayScore = delay.getAtrasoNormalizado(number) / 100;
            const probabilityScore = probability.getProbabilidade(number) * 2;
            const patternScore = patternNumbers.has(number) ? 0.8 : 0.2;
            let score = frequencyScore * effective.frequencia + delayScore * effective.atraso + probabilityScore * effective.probabilidade + patternScore * effective.padrao;
            if (config.temDispersao) score = dispersion.aplicarPenalidade(number, score);
            scores.push({ entityId: String(number), score: Math.max(0, Math.min(1, score)) });
        }
        return scores;
    }
}
