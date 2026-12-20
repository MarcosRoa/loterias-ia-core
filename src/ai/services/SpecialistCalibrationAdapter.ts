// CP-13 — CONTINUIDADE DA INTEGRAÇÃO DAS DEZ LOTERIAS
// CAMINHO: src/ai/services/SpecialistCalibrationAdapter.ts
// DATA: 18/11/2026
// MOTIVO: Corrigir o domínio zero-inclusivo da Lotomania e o tamanho real do pool ao selecionar jogos.
// RESPONSABILIDADE: Reproduzir a seleção do SpecialistEngine para 0..99 sem limitar poolSize a maxNumero quando zero é permitido.
// INTEGRAÇÕES: AdaptiveEngineCalibrationSupport; GameEvaluator; WeightedSelectionStrategy.
// CONTRATOS: poolSize deve corresponder ao vetor normalizado; GameEvaluator recebe minNumero=0 quando incluirZero.
// DEPENDÊNCIAS FUTURAS: Regressão ponta a ponta do Specialist com CSVs reais e geração em todos os períodos.
// RESTRIÇÕES: Não altera pesos do Specialist nem cria suporte para Dupla Sena/Super Sete.
// ============================================================
// ============================================
// CAMINHO: src/ai/services/SpecialistCalibrationAdapter.ts
// DATA: 12/11/2026
// MOTIVO: Reproduzir o scoring adaptativo e a seleção multi-candidato do Specialist em avaliação OOS.
// PACOTE: 017-I-C/H
// ============================================

import { CsvLoader } from '../../services/CsvLoader';
import { FrequencyAnalyzer } from '../analysis/FrequencyAnalyzer';
import { DelayAnalyzer } from '../analysis/DelayAnalyzer';
import { DispersionAnalyzer } from '../analysis/DispersionAnalyzer';
import { PatternAnalyzer } from '../analysis/PatternAnalyzer';
import { GameEvaluator } from '../evaluation/GameEvaluator';
import { TrainingDraw } from './TrainingDatasetFactory';
import { TrainingContext } from './TrainingCampaign';
import { EngineProbabilityScore } from './EngineProbabilityCalibrationRunner';
import { AdaptiveEngineCalibrationConfig, AdaptiveEngineCalibrationWeights, AdaptiveEngineCalibrationOptions, BaseAdaptiveEngineCalibrationAdapter, validateAdaptiveScoreDomain } from './AdaptiveEngineCalibrationSupport';
import { ScoreNormalizer } from './ScoreNormalizer';
import { CandidatePool } from './CandidatePool';
import { WeightedSelectionStrategy } from '../strategies/WeightedSelectionStrategy';

export class SpecialistCalibrationAdapter extends BaseAdaptiveEngineCalibrationAdapter {
    readonly engine = 'specialist';
    constructor(options: AdaptiveEngineCalibrationOptions) { super(options); }

    protected scoreHistory(history: readonly TrainingDraw[], weights: AdaptiveEngineCalibrationWeights, _context: TrainingContext, config: AdaptiveEngineCalibrationConfig, _seed: number): EngineProbabilityScore[] {
        if (history.length < (config.minTreino ?? 300)) throw new Error('[SpecialistCalibrationAdapter] Histórico insuficiente.');
        const data = history.map(draw => [...draw.numbers]);
        const frequency = new FrequencyAnalyzer(data);
        const delay = new DelayAnalyzer(data);
        const dispersion = new DispersionAnalyzer(data, config.dispersao ?? 15);
        const patterns = new PatternAnalyzer(data);
        const learned = weights.adaptiveWeights;
        const delayFactor = (learned.atraso + learned.atrasoRelativo + learned.regularidadeAtraso) / 3;
        const raw = {
            frequencia: 0.4 * learned.frequencia,
            atraso: 0.3 * delayFactor,
            padrao: 0.3 * learned.suportePadrao
        };
        const sum = raw.frequencia + raw.atraso + raw.padrao;
        if (!Number.isFinite(sum) || sum <= 0) throw new Error('[SpecialistCalibrationAdapter] Pesos adaptativos efetivos inválidos.');
        const effective = { frequencia: raw.frequencia / sum, atraso: raw.atraso / sum, padrao: raw.padrao / sum };
        const patternNumbers = new Set<number>();
        // SpecialistEngine: três melhores padrões e três números por padrão.
        for (const pattern of patterns.getMelhoresPadroes(3)) {
            for (const number of patterns.gerarNumerosPorPadrao(pattern, config.numbersPerPattern ?? 3, config.maxNumero)) patternNumbers.add(number);
        }
        const min = config.incluirZero ? 0 : 1;
        const scores: EngineProbabilityScore[] = [];
        for (let number = min; number <= config.maxNumero; number += 1) {
            const frequencyScore = frequency.getFrequenciaNormalizada(number) / 100;
            const delayScore = delay.getAtrasoNormalizado(number) / 100;
            const patternScore = patternNumbers.has(number) ? 0.9 : 0.1;
            const combined = frequencyScore * effective.frequencia + delayScore * effective.atraso + patternScore * effective.padrao;
            // A engine aplica DispersionAnalyzer.aplicarPenalidade diretamente; o setter dispersionPenaltyFactor não é consumido pelo scorer atual.
            const score = dispersion.aplicarPenalidade(number, combined);
            scores.push({ entityId: String(number), score: Math.max(0, Math.min(1, score)) });
        }
        return scores;
    }

    protected selectPrediction(scores: readonly { numero: number; score: number }[], context: TrainingContext, config: AdaptiveEngineCalibrationConfig, seedBase: number): number[] {
        const lottery = CsvLoader.normalizeLotteryType(context.lottery);
        const count = config.quantidadeNumeros;
        const multiplier = config.multiplicadorCandidatos ?? 5;
        const totalCandidates = count * multiplier;
        const rawScores = scores.map(item => ({ ...item }));
        // SpecialistEngine chama CandidatePool, mas seu método selecionarNumerosSemDiversificacao normaliza o vetor completo.
        const pool = new CandidatePool().criarPool(rawScores, lottery);
        if (!Array.isArray(pool) || pool.length === 0) throw new Error('[SpecialistCalibrationAdapter] CandidatePool vazio.');
        const normalized = new ScoreNormalizer().normalizar(rawScores);
        const selector = new WeightedSelectionStrategy();
        const evaluator = new GameEvaluator(config.maxNumero, count, config.incluirZero ? 0 : 1);
        const candidates: Array<{ numbers: number[]; score: number }> = [];
        const seeds = this.generateSeeds(totalCandidates, seedBase);
        for (const seed of seeds) {
            const numbers = selector.selecionar(normalized, count, { seed, poolSize: normalized.length });
            candidates.push({ numbers, score: evaluator.avaliarJogo(numbers).score || 0 });
        }
        candidates.sort((a, b) => b.score - a.score);
        const selected = candidates.slice(0, 1);
        if (selected.length !== 1) throw new Error('[SpecialistCalibrationAdapter] Não foi possível selecionar o melhor candidato.');
        // O diversificador da produção não altera o primeiro jogo porque a lista de jogos selecionados ainda está vazia.
        validateAdaptiveScoreDomain(scores, config, this.engine);
        return selected[0].numbers;
    }

    private generateSeeds(quantity: number, seedBase: number): number[] {
        let state = seedBase >>> 0;
        const random = () => {
            state = (state + 0x6D2B79F5) >>> 0;
            let z = state;
            z = Math.imul(z ^ (z >>> 15), z | 1);
            z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
            return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
        };
        const seeds: number[] = [];
        for (let index = 0; index < quantity; index += 1) seeds.push(Math.floor(random() * 1_000_000) + index * 1000);
        return seeds;
    }
}
