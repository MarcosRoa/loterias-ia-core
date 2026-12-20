// ============================================
// CAMINHO: src/ai/services/PeriodEngineWeightAdapter.ts
// DATA: 11/11/2026
// MOTIVO: Normalizar o período antes da resolução exata de pesos dos motores com esquemas próprios.
// PACOTE: 017 — Roteamento de conhecimento por período.
// ============================================
import { EngineRuntimeWeightResolver } from './EngineRuntimeWeightResolver';
import { normalizePeriod } from '../config/periods';

export type EngineWeightMap = Record<string, number>;

/**
 * Valida o contrato específico de pesos de cada motor.
 * Estes pesos representam proporções do score e devem somar 1.
 */
export function validateEngineWeights(
    engine: string,
    weights: EngineWeightMap,
    requiredFactors: readonly string[],
    tolerance = 0.001
): void {
    if (!weights || typeof weights !== 'object' || Array.isArray(weights)) {
        throw new Error(`[PeriodEngineWeightAdapter] Pesos inválidos para o motor "${engine}".`);
    }

    const actual = Object.keys(weights).sort();
    const expected = [...requiredFactors].sort();
    if (actual.length !== expected.length || actual.some((key, i) => key !== expected[i])) {
        throw new Error(
            `[PeriodEngineWeightAdapter] Esquema incompatível para "${engine}". ` +
            `Esperado: ${expected.join(', ')}; recebido: ${actual.join(', ') || '(vazio)'}.`
        );
    }

    for (const factor of requiredFactors) {
        const value = weights[factor];
        if (!Number.isFinite(value) || value < 0 || value > 1) {
            throw new Error(`[PeriodEngineWeightAdapter] Peso inválido em "${factor}" para "${engine}".`);
        }
    }

    const sum = Object.values(weights).reduce((total, value) => total + value, 0);
    if (Math.abs(sum - 1) > tolerance) {
        throw new Error(
            `[PeriodEngineWeightAdapter] Os pesos de "${engine}" somam ${sum.toFixed(4)}; esperado 1.0000.`
        );
    }
}

/**
 * Carrega pesos por loteria/período/motor somente quando a flag é explicitamente ativada.
 * Com a flag ativa, qualquer ausência ou incompatibilidade é erro explícito (sem fallback).
 */
export function applyPeriodEngineWeights(
    config: { lotteryType: string; period?: string | number; drawNumber?: 1 | 2; dimension?: string },
    engine: string,
    requiredFactors: readonly string[],
    setWeights: (weights: EngineWeightMap) => void,
    registry = new EngineRuntimeWeightResolver()
): boolean {
    const period = normalizePeriod(config.period ?? 'all');

    // CP-17F: os três motores com schema próprio também declaram explicitamente
    // que seu scorer principal da +Milionária consome a dimensão numérica.
    const dimension = config.dimension ?? (
        config.lotteryType.trim().toLowerCase() === 'milionaria' ? 'numbers' : undefined
    );
    const resolved = registry.resolve(config.lotteryType, period, engine, config.drawNumber, dimension);
    const engineWeights = resolved.engineWeights ?? resolved.weights;
    validateEngineWeights(engine, engineWeights, requiredFactors);
    setWeights({ ...engineWeights });
    return true;
}
