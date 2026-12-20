// ============================================
// CAMINHO: src/ai/services/ConfirmatoryMultiplicityProtocol.ts
// DATA: 15/11/2026
// MOTIVO: Implementar o protocolo 020-G de multiplicidade: Holm-Bonferroni global confirmatório e Benjamini-Hochberg exploratório.
// ============================================
// IMPLEMENTA:
// - Holm step-down sobre uma família confirmatória congelada, sem alpha-spending entre campanhas.
// - BH (FDR) somente para a família exploratória explicitamente identificada.
// - Hipóteses falhas/ausentes permanecem na família com p=1.
// - Validação de tamanho, identidade, status e p-values; resultado reproduzível e ordenado por chave.
// - Não inicia campanhas, não escolhe baseline, não aprova modelos e não publica pesos.

export const CONFIRMATORY_MULTIPLICITY_PROTOCOL = 'holm-bonferroni-global-020G-v1' as const;
export const EXPLORATORY_MULTIPLICITY_PROTOCOL = 'benjamini-hochberg-exploratory-020G-v1' as const;
export const DEFAULT_FAMILY_ALPHA = 0.05;
export const DEFAULT_EXPLORATORY_FDR = 0.05;

export type HypothesisExecutionStatus = 'completed' | 'failed' | 'skipped';
export type HypothesisFamilyRole = 'confirmatory' | 'exploratory';

export interface MultiplicityHypothesisInput {
    key: string;
    status: HypothesisExecutionStatus;
    pValueRaw: number | null;
}

export interface MultiplicityDecision {
    key: string;
    role: HypothesisFamilyRole;
    status: HypothesisExecutionStatus;
    pValueRaw: number | null;
    pValueForCorrection: number;
    adjustedPValue: number;
    alpha: number;
    significant: boolean;
    protocol: typeof CONFIRMATORY_MULTIPLICITY_PROTOCOL | typeof EXPLORATORY_MULTIPLICITY_PROTOCOL;
    familySize: number;
}

function validateAlpha(value: number, name: string): void {
    if (!Number.isFinite(value) || value <= 0 || value >= 1) {
        throw new Error(`[ConfirmatoryMultiplicityProtocol] ${name} deve estar entre 0 e 1.`);
    }
}

function normalizeFamily(inputs: readonly MultiplicityHypothesisInput[], expectedFamilySize: number): Array<MultiplicityHypothesisInput & { pValueForCorrection: number }> {
    if (!Array.isArray(inputs) || !Number.isSafeInteger(expectedFamilySize) || expectedFamilySize < 1 || inputs.length !== expectedFamilySize) {
        throw new Error('[ConfirmatoryMultiplicityProtocol] A família recebida deve conter exatamente o tamanho pré-registrado.');
    }
    const seen = new Set<string>();
    return inputs.map(item => {
        if (!item || typeof item.key !== 'string' || !item.key.trim() || seen.has(item.key)) {
            throw new Error('[ConfirmatoryMultiplicityProtocol] Chave ausente ou duplicada na família.');
        }
        if (!['completed', 'failed', 'skipped'].includes(item.status)) {
            throw new Error(`[ConfirmatoryMultiplicityProtocol] Status inválido em ${item.key}.`);
        }
        if (item.pValueRaw !== null && (!Number.isFinite(item.pValueRaw) || item.pValueRaw < 0 || item.pValueRaw > 1)) {
            throw new Error(`[ConfirmatoryMultiplicityProtocol] p-value inválido em ${item.key}.`);
        }
        if (item.status === 'completed' && item.pValueRaw === null) {
            throw new Error(`[ConfirmatoryMultiplicityProtocol] Hipótese concluída sem p-value: ${item.key}.`);
        }
        seen.add(item.key);
        return { ...item, pValueForCorrection: item.status === 'completed' ? item.pValueRaw! : 1 };
    });
}

/** Holm-Bonferroni step-down para a família confirmatória global congelada. */
export function adjustHolmGlobal(
    inputs: readonly MultiplicityHypothesisInput[],
    expectedFamilySize: number,
    alpha = DEFAULT_FAMILY_ALPHA
): MultiplicityDecision[] {
    validateAlpha(alpha, 'alpha');
    const family = normalizeFamily(inputs, expectedFamilySize);
    const ordered = [...family].sort((a, b) => a.pValueForCorrection - b.pValueForCorrection || a.key.localeCompare(b.key));
    const adjusted = new Map<string, number>();
    let monotoneMaximum = 0;
    ordered.forEach((item, index) => {
        const candidate = Math.min(1, (expectedFamilySize - index) * item.pValueForCorrection);
        monotoneMaximum = Math.max(monotoneMaximum, candidate);
        adjusted.set(item.key, monotoneMaximum);
    });
    return family.map(item => {
        const adjustedPValue = adjusted.get(item.key)!;
        return {
            key: item.key, role: 'confirmatory' as const, status: item.status,
            pValueRaw: item.pValueRaw, pValueForCorrection: item.pValueForCorrection,
            adjustedPValue, alpha, significant: item.status === 'completed' && adjustedPValue <= alpha,
            protocol: CONFIRMATORY_MULTIPLICITY_PROTOCOL, familySize: expectedFamilySize
        };
    }).sort((a, b) => a.key.localeCompare(b.key));
}

/** Benjamini-Hochberg para análises exploratórias; nunca constitui aprovação confirmatória. */
export function adjustBenjaminiHochbergExploratory(
    inputs: readonly MultiplicityHypothesisInput[],
    expectedFamilySize: number,
    fdr = DEFAULT_EXPLORATORY_FDR
): MultiplicityDecision[] {
    validateAlpha(fdr, 'fdr');
    const family = normalizeFamily(inputs, expectedFamilySize);
    const ordered = [...family].sort((a, b) => a.pValueForCorrection - b.pValueForCorrection || a.key.localeCompare(b.key));
    const adjusted = new Map<string, number>();
    let monotoneMinimum = 1;
    for (let index = ordered.length - 1; index >= 0; index -= 1) {
        const item = ordered[index];
        const candidate = Math.min(1, item.pValueForCorrection * expectedFamilySize / (index + 1));
        monotoneMinimum = Math.min(monotoneMinimum, candidate);
        adjusted.set(item.key, monotoneMinimum);
    }
    return family.map(item => {
        const adjustedPValue = adjusted.get(item.key)!;
        return {
            key: item.key, role: 'exploratory' as const, status: item.status,
            pValueRaw: item.pValueRaw, pValueForCorrection: item.pValueForCorrection,
            adjustedPValue, alpha: fdr, significant: item.status === 'completed' && adjustedPValue <= fdr,
            protocol: EXPLORATORY_MULTIPLICITY_PROTOCOL, familySize: expectedFamilySize
        };
    }).sort((a, b) => a.key.localeCompare(b.key));
}
