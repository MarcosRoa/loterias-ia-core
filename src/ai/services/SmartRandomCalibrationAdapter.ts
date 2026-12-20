// ============================================
// CAMINHO: src/ai/services/SmartRandomCalibrationAdapter.ts
// DATA: 12/11/2026
// MOTIVO: Reproduzir o score do SmartRandom com perturbação determinística por seed, sem remover sua natureza estocástica.
// PACOTE: 017-I-C/H
// ============================================
// NOTA: O score devolvido ao calibrador é o peso bruto do motor dividido pelo maior peso do mesmo alvo.
// Essa transformação preserva o ranking e coloca o sinal em [0,1]; não afirma que o peso bruto seja probabilidade.
// ============================================

import { CsvLoader } from '../../services/CsvLoader';
import { FrequencyAnalyzer } from '../analysis/FrequencyAnalyzer';
import { TrainingDraw } from './TrainingDatasetFactory';
import { TrainingContext } from './TrainingCampaign';
import { EngineProbabilityScore } from './EngineProbabilityCalibrationRunner';
import { AdaptiveEngineCalibrationConfig, AdaptiveEngineCalibrationWeights, AdaptiveEngineCalibrationOptions, BaseAdaptiveEngineCalibrationAdapter, calculateAdaptiveBrainScores, selectBaseEngineNumbers } from './AdaptiveEngineCalibrationSupport';
import { RandomGenerator } from './RandomGenerator';

export class SmartRandomCalibrationAdapter extends BaseAdaptiveEngineCalibrationAdapter {
    readonly engine = 'smartrandom';
    constructor(options: AdaptiveEngineCalibrationOptions) { super(options); }

    protected scoreHistory(history: readonly TrainingDraw[], weights: AdaptiveEngineCalibrationWeights, _context: TrainingContext, config: AdaptiveEngineCalibrationConfig, seed: number): EngineProbabilityScore[] {
        if (history.length < (config.minTreino ?? 300)) throw new Error('[SmartRandomCalibrationAdapter] Histórico insuficiente.');
        const data = history.map(draw => [...draw.numbers]);
        const frequency = new FrequencyAnalyzer(data);
        const adaptiveScores = calculateAdaptiveBrainScores(history, weights.adaptiveWeights, config);
        const adaptiveByNumber = new Map<number, number>();
        for (const item of adaptiveScores) {
            if (adaptiveByNumber.has(item.numero)) throw new Error(`[SmartRandomCalibrationAdapter] Score adaptativo duplicado para ${item.numero}.`);
            adaptiveByNumber.set(item.numero, item.score);
        }
        const random = new RandomGenerator();
        const min = config.incluirZero ? 0 : 1;
        const raw: Array<{ numero: number; score: number }> = [];
        for (let number = min; number <= config.maxNumero; number += 1) {
            const adaptive = adaptiveByNumber.get(number);
            if (adaptive === undefined) throw new Error(`[SmartRandomCalibrationAdapter] Score adaptativo ausente para ${number}.`);
            const count = frequency.getFrequencia(number);
            if (!Number.isFinite(count) || count < 0) throw new Error(`[SmartRandomCalibrationAdapter] Frequência inválida para ${number}.`);
            // Fórmula literal de SmartRandomEngine.gerarNumerosSmartRandom().
            const perturbation = random.next(seed + number + 100);
            const score = count * (0.5 + adaptive) + perturbation * 0.5;
            if (!Number.isFinite(score) || score < 0) throw new Error(`[SmartRandomCalibrationAdapter] Peso inválido para ${number}.`);
            raw.push({ numero: number, score });
        }
        const maxScore = Math.max(...raw.map(item => item.score));
        if (!Number.isFinite(maxScore) || maxScore <= 0) throw new Error('[SmartRandomCalibrationAdapter] Maior peso inválido.');
        return raw.map(item => ({ entityId: String(item.numero), score: item.score / maxScore }));
    }

    protected selectPrediction(scores: readonly { numero: number; score: number }[], context: TrainingContext, config: AdaptiveEngineCalibrationConfig, seedBase: number): number[] {
        // SmartRandomEngine passa seed + i diretamente; para um jogo por alvo, i = 0.
        return selectBaseEngineNumbers(scores, CsvLoader.normalizeLotteryType(context.lottery), config.quantidadeNumeros, seedBase);
    }

    protected calibrationSeed(history: readonly TrainingDraw[], context: TrainingContext): number {
        // Agenda determinística de seeds pré-registrada para os alvos OOS; não consulta o alvo futuro.
        return (this.resolveEvaluationSeed(context) + history.length * 1009) >>> 0;
    }
}
