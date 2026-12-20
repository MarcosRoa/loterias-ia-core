// ============================================
// CAMINHO: src/ai/services/EngineRuntimeContext.ts
// DATA: 11/11/2026
// MOTIVO: Garantir que o período selecionado chegue a todos os motores de geração.
// ============================================
// IMPLEMENTA:
// - Normaliza o filtro temporal uma única vez na fronteira do runtime.
// - Anexa a chave canônica ao EngineConfig antes da criação do motor.
// - Rejeita configuração sem identificação de loteria ou período inválido.
// ============================================

import { normalizePeriod, PeriodKey } from '../config/periods';

export type RuntimeLotteryConfig = {
    lotteryType: string;
    [key: string]: unknown;
};

export type PeriodBoundEngineConfig<T extends RuntimeLotteryConfig> = T & {
    period: PeriodKey;
};

/**
 * Anexa o filtro canônico à configuração enviada à EngineFactory.
 * Não escolhe outro período e não consulta pesos: apenas preserva o
 * contexto que o usuário selecionou para ser consumido pelo motor.
 */
export function withEnginePeriod<T extends RuntimeLotteryConfig>(
    config: T,
    periodValue: unknown,
    monthlyFilterValue?: unknown
): PeriodBoundEngineConfig<T> {
    if (!config || typeof config.lotteryType !== 'string' || !config.lotteryType.trim()) {
        throw new Error('[EngineRuntimeContext] lotteryType ausente ou inválido.');
    }

    const period = normalizePeriod(periodValue);
    if (monthlyFilterValue !== undefined && monthlyFilterValue !== null && monthlyFilterValue !== '') {
        throw new Error('[EngineRuntimeContext] Filtros mensais foram desativados. Use somente 1y, 3y, 5y, 7y, 9y ou all.');
    }
    return { ...config, period };
}
