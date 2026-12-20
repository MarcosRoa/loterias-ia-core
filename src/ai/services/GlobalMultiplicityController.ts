// ============================================
// CAMINHO: src/ai/services/GlobalMultiplicityController.ts
// DATA: 10/11/2026
// MOTIVO: Controlar falsos positivos entre campanhas independentes por gasto de alfa e correção Holm dentro de cada campanha.
// ============================================
// IMPLEMENTA:
// - Alocação decrescente de alfa global por campanha, com soma limitada ao alfa global declarado.
// - Correção step-down de Holm para todas as hipóteses pré-registradas na campanha.
// - Inclusão conservadora de hipóteses sem p-value como p=1, sem reduzir o tamanho da família.
// - Decisão auditável por hipótese, incluindo sequência, alfa disponível e p-value ajustado.
// - Protocolo FWER global; não confundir com FDR global nem com evidência causal/preditiva.
// ============================================

export const GLOBAL_MULTIPLICITY_PROTOCOL = 'holm-campaign-alpha-spending-v1' as const;
export const DEFAULT_GLOBAL_ALPHA = 0.05;

export interface GlobalCampaignAllocation {
    protocol: typeof GLOBAL_MULTIPLICITY_PROTOCOL;
    globalAlphaTarget: number;
    campaignIndex: number;
    campaignAlpha: number;
    familySize: number;
}

export interface GlobalPValueInput {
    key: string;
    status: 'completed' | 'failed' | 'skipped';
    pValueRaw: number | null;
}

export interface GlobalHypothesisDecision {
    key: string;
    status: 'completed' | 'failed' | 'skipped';
    pValueRaw: number | null;
    pValueForCorrection: number;
    /** P-value ajustado por Holm dentro da campanha, antes do alpha-spending. */
    campaignAdjustedPValue: number;
    /** P-value ajustado para a escala global: min(1, campaignAdjustedPValue / spendingWeight). */
    globalAdjustedPValue: number;
    globalAlphaTarget: number;
    spendingWeight: number;
    campaignAlpha: number;
    campaignIndex: number;
    familySize: number;
    globallySignificant: boolean;
    correction: typeof GLOBAL_MULTIPLICITY_PROTOCOL;
}

function validateAlpha(alpha: number, field: string): void {
    if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
        throw new Error(`[GlobalMultiplicityController] ${field} deve estar entre 0 e 1.`);
    }
}

function validatePValue(value: number | null, key: string): void {
    if (value !== null && (!Number.isFinite(value) || value < 0 || value > 1)) {
        throw new Error(`[GlobalMultiplicityController] p-value inválido em ${key}.`);
    }
}

/**
 * O gasto 6/(pi² * t²) soma 1 para t=1..infinito.
 * Assim, a soma dos alfas de todas as campanhas não excede globalAlphaTarget.
 * Campanhas falhas/abandonadas também consomem sua parcela, por segurança.
 */
export class GlobalMultiplicityController {
    static allocateCampaignAlpha(
        campaignIndex: number,
        globalAlphaTarget = DEFAULT_GLOBAL_ALPHA,
        familySize = 1
    ): GlobalCampaignAllocation {
        validateAlpha(globalAlphaTarget, 'globalAlphaTarget');
        if (!Number.isInteger(campaignIndex) || campaignIndex < 1) {
            throw new Error('[GlobalMultiplicityController] campaignIndex deve ser inteiro positivo.');
        }
        if (!Number.isInteger(familySize) || familySize < 1) {
            throw new Error('[GlobalMultiplicityController] familySize deve ser inteiro positivo.');
        }
        const spendingWeight = 6 / (Math.PI * Math.PI * campaignIndex * campaignIndex);
        const campaignAlpha = globalAlphaTarget * spendingWeight;
        if (!(campaignAlpha > 0 && campaignAlpha < globalAlphaTarget)) {
            throw new Error('[GlobalMultiplicityController] Alocação de alfa inválida.');
        }
        return {
            protocol: GLOBAL_MULTIPLICITY_PROTOCOL,
            globalAlphaTarget,
            campaignIndex,
            campaignAlpha,
            familySize
        };
    }

    /**
     * Holm controla FWER dentro da família, sob dependência arbitrária entre hipóteses.
     * A composição com o gasto de alfa por campanha controla FWER global por união:
     * soma_t alpha_t <= globalAlphaTarget.
     * Hipóteses failed/skipped/null continuam no denominador e recebem p=1.
     */
    static adjustHolm(
        inputs: readonly GlobalPValueInput[],
        allocation: GlobalCampaignAllocation
    ): GlobalHypothesisDecision[] {
        if (!Array.isArray(inputs) || inputs.length !== allocation.familySize || inputs.length === 0) {
            throw new Error('[GlobalMultiplicityController] A família precisa conter exatamente familySize hipóteses.');
        }
        if (allocation.protocol !== GLOBAL_MULTIPLICITY_PROTOCOL) {
            throw new Error('[GlobalMultiplicityController] Protocolo global incompatível.');
        }
        validateAlpha(allocation.globalAlphaTarget, 'globalAlphaTarget');
        validateAlpha(allocation.campaignAlpha, 'campaignAlpha');
        if (!Number.isInteger(allocation.campaignIndex) || allocation.campaignIndex < 1) {
            throw new Error('[GlobalMultiplicityController] campaignIndex inválido.');
        }
        const expectedAllocation = GlobalMultiplicityController.allocateCampaignAlpha(
            allocation.campaignIndex, allocation.globalAlphaTarget, allocation.familySize
        );
        if (Math.abs(expectedAllocation.campaignAlpha - allocation.campaignAlpha) > 1e-12) {
            throw new Error('[GlobalMultiplicityController] campaignAlpha não corresponde ao protocolo de gasto global.');
        }

        const seen = new Set<string>();
        const normalized = inputs.map(input => {
            if (!input || typeof input.key !== 'string' || !input.key.trim() || seen.has(input.key)) {
                throw new Error('[GlobalMultiplicityController] Chave de hipótese ausente ou duplicada.');
            }
            if (!['completed', 'failed', 'skipped'].includes(input.status)) {
                throw new Error(`[GlobalMultiplicityController] Status inválido em ${input.key}.`);
            }
            validatePValue(input.pValueRaw, input.key);
            seen.add(input.key);
            return {
                ...input,
                pValueForCorrection: input.status === 'completed' && input.pValueRaw !== null
                    ? input.pValueRaw
                    : 1
            };
        });

        const ordered = [...normalized].sort((a, b) =>
            a.pValueForCorrection - b.pValueForCorrection || a.key.localeCompare(b.key)
        );
        let runningMaximum = 0;
        const adjustedByKey = new Map<string, number>();
        ordered.forEach((item, index) => {
            const rankMultiplier = allocation.familySize - index;
            const rawAdjusted = Math.min(1, rankMultiplier * item.pValueForCorrection);
            runningMaximum = Math.max(runningMaximum, rawAdjusted);
            adjustedByKey.set(item.key, runningMaximum);
        });

        const spendingWeight = allocation.campaignAlpha / allocation.globalAlphaTarget;
        return normalized.map(item => {
            const campaignAdjustedPValue = adjustedByKey.get(item.key)!;
            const globalAdjustedPValue = Math.min(1, campaignAdjustedPValue / spendingWeight);
            return {
                key: item.key,
                status: item.status,
                pValueRaw: item.pValueRaw,
                pValueForCorrection: item.pValueForCorrection,
                campaignAdjustedPValue,
                globalAdjustedPValue,
                globalAlphaTarget: allocation.globalAlphaTarget,
                spendingWeight,
                campaignAlpha: allocation.campaignAlpha,
                campaignIndex: allocation.campaignIndex,
                familySize: allocation.familySize,
                globallySignificant: item.status === 'completed' && globalAdjustedPValue <= allocation.globalAlphaTarget,
                correction: GLOBAL_MULTIPLICITY_PROTOCOL
            };
        }).sort((a, b) => a.key.localeCompare(b.key));
    }
}
