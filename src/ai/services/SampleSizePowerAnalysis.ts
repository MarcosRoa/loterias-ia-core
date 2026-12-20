// ============================================
// CAMINHO: src/ai/services/SampleSizePowerAnalysis.ts
// DATA: 10/11/2026
// MOTIVO: Estimar a quantidade de concursos de validação necessária para detectar um lift absoluto previamente declarado contra o baseline hipergeométrico.
// ============================================
// IMPLEMENTA:
// - Cálculo da esperança e variância de acertos por aposta mínima sob o acaso.
// - Planejamento unilateral usando aproximação normal e variância nula.
// - Correção conservadora de planejamento para o primeiro posto Benjamini-Yekutieli.
// - Estimativa do menor lift detectável para uma amostra disponível.
// - Declaração explícita das hipóteses e limitações; não aprova perfis nem pesos.
// ============================================

import type { HypergeometricBaselineConfig } from './HypergeometricBaseline';

export type PowerPlanningCorrection = 'benjamini-yekutieli-rank-1';

export interface SampleSizePowerInput {
    baseline: HypergeometricBaselineConfig;
    /** Lift absoluto de acertos por concurso que se deseja detectar. */
    minimumAbsoluteLift: number;
    /** Q-alvo de FDR Benjamini–Yekutieli (ex.: 0.05), antes do fator BY. */
    targetFdr: number;
    /** Quantidade de hipóteses pré-registradas na família inteira. */
    familySize: number;
    /** Poder estatístico desejado, normalmente 0.80 ou 0.90. */
    desiredPower: number;
    correction?: PowerPlanningCorrection;
}

export interface SampleSizePowerResult {
    method: 'normal-approximation-null-variance';
    correction: PowerPlanningCorrection;
    targetFdr: number;
    familySize: number;
    harmonicFactor: number;
    planningAlphaForFirstByRank: number;
    desiredPower: number;
    expectedMeanHitsUnderNull: number;
    variancePerDrawUnderNull: number;
    standardDeviationPerDrawUnderNull: number;
    minimumAbsoluteLift: number;
    criticalZ: number;
    powerZ: number;
    requiredEvaluationDraws: number;
    assumptions: string[];
}

export interface MinimumDetectableLiftInput {
    baseline: HypergeometricBaselineConfig;
    availableEvaluationDraws: number;
    targetFdr: number;
    familySize: number;
    desiredPower: number;
}

export interface MinimumDetectableLiftResult {
    method: 'normal-approximation-null-variance';
    availableEvaluationDraws: number;
    planningAlphaForFirstByRank: number;
    desiredPower: number;
    minimumDetectableAbsoluteLift: number;
    maximumAttainableAbsoluteLift: number;
    detectableEffectAttainable: boolean;
    expectedMeanHitsUnderNull: number;
    variancePerDrawUnderNull: number;
    assumptions: string[];
}

function validateBaseline(config: HypergeometricBaselineConfig): void {
    if (!config || !Number.isInteger(config.populationSize) || config.populationSize < 2 ||
        !Number.isInteger(config.drawnNumbers) || config.drawnNumbers < 1 || config.drawnNumbers > config.populationSize ||
        !Number.isInteger(config.selectedNumbers) || config.selectedNumbers < 1 || config.selectedNumbers > config.populationSize) {
        throw new Error('[SampleSizePowerAnalysis] Baseline hipergeométrico inválido.');
    }
}

function validateFamily(targetFdr: number, familySize: number, desiredPower: number): void {
    if (!Number.isFinite(targetFdr) || targetFdr <= 0 || targetFdr >= 1) {
        throw new Error('[SampleSizePowerAnalysis] targetFdr deve estar entre 0 e 1.');
    }
    if (!Number.isInteger(familySize) || familySize < 1) {
        throw new Error('[SampleSizePowerAnalysis] familySize deve ser inteiro positivo.');
    }
    if (!Number.isFinite(desiredPower) || desiredPower <= 0.5 || desiredPower >= 1) {
        throw new Error('[SampleSizePowerAnalysis] desiredPower deve estar entre 0.5 e 1.');
    }
}

function harmonicNumber(value: number): number {
    let sum = 0;
    for (let index = 1; index <= value; index += 1) sum += 1 / index;
    return sum;
}

/** Quantil normal padrão pela aproximação racional de Peter J. Acklam. */
function normalQuantile(probability: number): number {
    if (!Number.isFinite(probability) || probability <= 0 || probability >= 1) {
        throw new Error('[SampleSizePowerAnalysis] Probabilidade fora do intervalo aberto (0, 1).');
    }
    const a = [
        -3.969683028665376e+1, 2.209460984245205e+2, -2.759285104469687e+2,
        1.383577518672690e+2, -3.066479806614716e+1, 2.506628277459239
    ];
    const b = [
        -5.447609879822406e+1, 1.615858368580409e+2, -1.556989798598866e+2,
        6.680131188771972e+1, -1.328068155288572e+1
    ];
    const c = [
        -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
        -2.549732539343734, 4.374664141464968, 2.938163982698783
    ];
    const d = [
        7.784695709041462e-3, 3.224671290700398e-1,
        2.445134137142996, 3.754408661907416
    ];
    const low = 0.02425;
    const high = 1 - low;
    if (probability < low) {
        const q = Math.sqrt(-2 * Math.log(probability));
        return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
            ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    if (probability > high) {
        const q = Math.sqrt(-2 * Math.log(1 - probability));
        return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
            ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    const q = probability - 0.5;
    const r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
        (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

function baselineMoments(config: HypergeometricBaselineConfig): { mean: number; variance: number; maximumHits: number } {
    validateBaseline(config);
    const p = config.drawnNumbers / config.populationSize;
    const mean = config.selectedNumbers * p;
    const variance = config.selectedNumbers * p * (1 - p) *
        ((config.populationSize - config.selectedNumbers) / (config.populationSize - 1));
    const maximumHits = Math.min(config.selectedNumbers, config.drawnNumbers);
    return { mean, variance, maximumHits };
}

function planningAlpha(targetFdr: number, familySize: number): { harmonic: number; alpha: number } {
    const harmonic = harmonicNumber(familySize);
    // Primeiro posto BY: alpha / (m * H_m). É o limite conservador
    // para planejar a detecção de uma hipótese isolada dentro da família.
    return { harmonic, alpha: targetFdr / (familySize * harmonic) };
}

function sharedAssumptions(): string[] {
    return [
        'Uma aposta mínima por concurso; concursos, e não quantidade de bilhetes, são a unidade de observação.',
        'A seleção é fixada antes do sorteio-alvo e usa somente concursos anteriores.',
        'Sob a hipótese nula, os sorteios são uniformes e independentes; o número de acertos por aposta segue a distribuição hipergeométrica.',
        'Teste unilateral de superioridade; aproximação normal para a média com variância calculada sob a hipótese nula.',
        'Planejamento usa o primeiro posto Benjamini-Yekutieli da família declarada; outros postos podem ter limites menos estritos.',
        'É uma aproximação de planejamento, não um teste exato de poder sob uma distribuição alternativa especificada.',
        'Não define amostra mínima de treinamento, hiperparâmetros, efeito mínimo relevante ou aprovação de perfil.',
        'Não se aplica automaticamente a múltiplos bilhetes por concurso, carteiras, Lotomania, Dupla Sena, Super Sete ou Loteca.'
    ];
}

export class SampleSizePowerAnalysis {
    static requiredEvaluationDraws(input: SampleSizePowerInput): SampleSizePowerResult {
        validateBaseline(input.baseline);
        validateFamily(input.targetFdr, input.familySize, input.desiredPower);
        if (!Number.isFinite(input.minimumAbsoluteLift) || input.minimumAbsoluteLift <= 0) {
            throw new Error('[SampleSizePowerAnalysis] minimumAbsoluteLift deve ser positivo e finito.');
        }
        const { mean, variance, maximumHits } = baselineMoments(input.baseline);
        if (input.minimumAbsoluteLift >= maximumHits - mean) {
            throw new Error('[SampleSizePowerAnalysis] Lift solicitado atinge ou ultrapassa o teto matemático de acertos sob esta unidade de aposta.');
        }
        if (variance <= 0) throw new Error('[SampleSizePowerAnalysis] Variância nula: não existe planejamento de poder aplicável.');
        const correction = input.correction ?? 'benjamini-yekutieli-rank-1';
        if (correction !== 'benjamini-yekutieli-rank-1') {
            throw new Error(`[SampleSizePowerAnalysis] Correção de planejamento não suportada: ${String(correction)}.`);
        }
        const { harmonic, alpha } = planningAlpha(input.targetFdr, input.familySize);
        const criticalZ = normalQuantile(1 - alpha);
        const powerZ = normalQuantile(input.desiredPower);
        const requiredEvaluationDraws = Math.ceil(
            Math.pow(criticalZ + powerZ, 2) * variance / Math.pow(input.minimumAbsoluteLift, 2)
        );
        return {
            method: 'normal-approximation-null-variance',
            correction,
            targetFdr: input.targetFdr,
            familySize: input.familySize,
            harmonicFactor: harmonic,
            planningAlphaForFirstByRank: alpha,
            desiredPower: input.desiredPower,
            expectedMeanHitsUnderNull: mean,
            variancePerDrawUnderNull: variance,
            standardDeviationPerDrawUnderNull: Math.sqrt(variance),
            minimumAbsoluteLift: input.minimumAbsoluteLift,
            criticalZ,
            powerZ,
            requiredEvaluationDraws,
            assumptions: sharedAssumptions()
        };
    }

    static minimumDetectableLift(input: MinimumDetectableLiftInput): MinimumDetectableLiftResult {
        validateBaseline(input.baseline);
        validateFamily(input.targetFdr, input.familySize, input.desiredPower);
        if (!Number.isInteger(input.availableEvaluationDraws) || input.availableEvaluationDraws < 1) {
            throw new Error('[SampleSizePowerAnalysis] availableEvaluationDraws deve ser inteiro positivo.');
        }
        const { mean, variance, maximumHits } = baselineMoments(input.baseline);
        if (variance <= 0) throw new Error('[SampleSizePowerAnalysis] Variância nula: MDE não aplicável.');
        const { alpha } = planningAlpha(input.targetFdr, input.familySize);
        const criticalZ = normalQuantile(1 - alpha);
        const powerZ = normalQuantile(input.desiredPower);
        const lift = (criticalZ + powerZ) * Math.sqrt(variance / input.availableEvaluationDraws);
        return {
            method: 'normal-approximation-null-variance',
            availableEvaluationDraws: input.availableEvaluationDraws,
            planningAlphaForFirstByRank: alpha,
            desiredPower: input.desiredPower,
            minimumDetectableAbsoluteLift: lift,
            maximumAttainableAbsoluteLift: maximumHits - mean,
            detectableEffectAttainable: lift < maximumHits - mean,
            expectedMeanHitsUnderNull: mean,
            variancePerDrawUnderNull: variance,
            assumptions: sharedAssumptions()
        };
    }
}
