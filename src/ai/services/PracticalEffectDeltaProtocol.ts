// ============================================
// CAMINHO: src/ai/services/PracticalEffectDeltaProtocol.ts
// DATA: 15/11/2026
// CP-6R.2: CP-6R.2 separa congelamento e ratificação humana do delta e vincula a decisão à configuração exata do baseline hipergeométrico.
// MOTIVO: Formalizar a avaliação do efeito mínimo prático (delta) sem inventar um limiar nem usar holdout para tuning.
// ============================================
// IMPLEMENTA:
// - Registro versionado de uma decisão humana de delta por métrica/unidade e perfil.
// - Exigência de justificativa, origem de desenvolvimento, hash e congelamento anterior ao holdout.
// - Avaliação de relevância prática separada da significância estatística.
// - Bloqueio explícito enquanto delta ou comparador confirmatório não estiverem aprovados.
// - Não estima delta a partir do comparador diagnóstico de pesos neutros.

import { fingerprintDataset } from './DatasetFingerprint';
import { HYPERGEOMETRIC_NULL_COMPARATOR_ID, HYPERGEOMETRIC_NULL_COMPARATOR_VERSION, hypergeometricComparatorFingerprint } from './ConfirmatoryOosEvidence';
import { HypergeometricBaselineConfig } from './HypergeometricBaseline';

export interface PracticalDeltaDecisionInput {
    decisionId: string;
    version: string;
    lottery: string;
    period: string;
    engine: string;
    /** Obrigatório para Dupla Sena; o delta não pode ser compartilhado entre sorteios. */
    drawNumber?: 1 | 2;
    /** Coluna posicional obrigatória para Super Sete. */
    column?: 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6' | 'C7';
    metric: 'mean-hits-per-game';
    unit: 'hits-per-game';
    delta: number;
    rationale: string;
    developmentDatasetHash: string;
    developmentEvidenceRole: 'development-only';
    comparatorId: string;
    comparatorVersion: string;
    comparatorFingerprint: string;
    comparatorRole: 'confirmatory';
    baselineConfig: HypergeometricBaselineConfig;
    frozenAt: string;
    holdoutOpenedAt: string | null;
    approvedBy: string;
}

export interface FrozenPracticalDeltaDecision extends PracticalDeltaDecisionInput {
    schemaVersion: '1.0.0';
    decisionHash: string;
    status: 'frozen-pending-human-ratification';
}

export type RatifiedPracticalDeltaDecision = Omit<FrozenPracticalDeltaDecision, 'status'> & {
    status: 'ratified';
    ratification: { ratifiedBy: string; ratifiedAt: string; rationale: string };
    ratificationHash: string;
};

export interface PracticalEffectAssessment {
    delta: number;
    observedEffect: number;
    confidenceLower: number;
    confidenceUpper: number;
    practicallyRelevant: boolean;
    statisticallyPositive: boolean;
    decision: 'practically-relevant' | 'not-practically-relevant' | 'inconclusive';
}

const HASH = /^[a-f0-9]{64}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T/;

function assertHash(value: string, field: string): void {
    if (typeof value !== 'string' || !HASH.test(value)) throw new Error(`[PracticalEffectDeltaProtocol] ${field} deve ser SHA-256 hexadecimal.`);
}

export function freezePracticalDeltaDecision(input: PracticalDeltaDecisionInput): FrozenPracticalDeltaDecision {
    if (!input || typeof input !== 'object') throw new Error('[PracticalEffectDeltaProtocol] Decisão ausente.');
    for (const [field, value] of Object.entries({ decisionId: input.decisionId, version: input.version, lottery: input.lottery, period: input.period, engine: input.engine, rationale: input.rationale, comparatorId: input.comparatorId, comparatorVersion: input.comparatorVersion, approvedBy: input.approvedBy })) {
        if (typeof value !== 'string' || !value.trim()) throw new Error(`[PracticalEffectDeltaProtocol] ${field} obrigatório.`);
    }
    if (input.lottery === 'supersete' && !/^C[1-7]$/.test(input.column ?? '')) throw new Error('[PracticalEffectDeltaProtocol] Super Sete exige coluna C1..C7.');
    if (input.lottery !== 'supersete' && input.column !== undefined) throw new Error('[PracticalEffectDeltaProtocol] column só pode ser usado para Super Sete.');
    if (input.lottery === 'duplasena' && input.drawNumber !== 1 && input.drawNumber !== 2) throw new Error('[PracticalEffectDeltaProtocol] Dupla Sena exige drawNumber 1 ou 2.');
    if (input.lottery !== 'duplasena' && input.drawNumber !== undefined) throw new Error('[PracticalEffectDeltaProtocol] drawNumber só pode ser usado para Dupla Sena.');
    if (input.metric !== 'mean-hits-per-game' || input.unit !== 'hits-per-game') throw new Error('[PracticalEffectDeltaProtocol] Métrica/unidade incompatível com o endpoint primário aprovado.');
    if (!Number.isFinite(input.delta) || input.delta <= 0) throw new Error('[PracticalEffectDeltaProtocol] delta deve ser positivo e finito.');
    assertHash(input.developmentDatasetHash, 'developmentDatasetHash');
    assertHash(input.comparatorFingerprint, 'comparatorFingerprint');
    if (input.developmentEvidenceRole !== 'development-only') throw new Error('[PracticalEffectDeltaProtocol] Somente evidência de desenvolvimento pode fundamentar delta.');
    if (input.comparatorRole !== 'confirmatory') throw new Error('[PracticalEffectDeltaProtocol] Comparador diagnóstico não pode fundamentar delta confirmatório.');
    if (input.comparatorId !== HYPERGEOMETRIC_NULL_COMPARATOR_ID || input.comparatorVersion !== HYPERGEOMETRIC_NULL_COMPARATOR_VERSION ||
        input.comparatorFingerprint !== hypergeometricComparatorFingerprint(input.baselineConfig)) {
        throw new Error('[PracticalEffectDeltaProtocol] Delta deve estar vinculado ao comparador hipergeométrico e à configuração exata do baseline.');
    }
    if (!ISO.test(input.frozenAt) || !Number.isFinite(Date.parse(input.frozenAt))) throw new Error('[PracticalEffectDeltaProtocol] frozenAt deve ser timestamp ISO válido.');
    if (input.holdoutOpenedAt !== null) throw new Error('[PracticalEffectDeltaProtocol] Delta deve ser congelado antes da abertura do holdout.');
    const payload = { ...input, schemaVersion: '1.0.0' as const, status: 'frozen-pending-human-ratification' as const };
    return { ...payload, decisionHash: fingerprintDataset(payload) };
}

export function verifyFrozenPracticalDeltaDecision(value: unknown): asserts value is FrozenPracticalDeltaDecision {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('[PracticalEffectDeltaProtocol] Registro de delta inválido.');
    const record = value as FrozenPracticalDeltaDecision;
    const { decisionHash, ...input } = record;
    const rebuilt = freezePracticalDeltaDecision(input);
    if (record.schemaVersion !== '1.0.0' || record.status !== 'frozen-pending-human-ratification' || rebuilt.decisionHash !== decisionHash) {
        throw new Error('[PracticalEffectDeltaProtocol] Hash, versão ou status do registro de delta inválido.');
    }
}

export function ratifyPracticalDeltaDecision(
    frozen: FrozenPracticalDeltaDecision,
    ratification: { ratifiedBy: string; ratifiedAt: string; rationale: string }
): RatifiedPracticalDeltaDecision {
    verifyFrozenPracticalDeltaDecision(frozen);
    if (!ratification || typeof ratification !== 'object') throw new Error('[PracticalEffectDeltaProtocol] Ratificação humana obrigatória.');
    for (const [field, value] of Object.entries(ratification)) {
        if (typeof value !== 'string' || !value.trim()) {
            throw new Error(`[PracticalEffectDeltaProtocol] ${field} obrigatório para ratificação humana.`);
        }
    }
    if (!ISO.test(ratification.ratifiedAt) || !Number.isFinite(Date.parse(ratification.ratifiedAt)) ||
        Date.parse(ratification.ratifiedAt) < Date.parse(frozen.frozenAt)) {
        throw new Error('[PracticalEffectDeltaProtocol] ratifiedAt deve ser ISO válido e posterior ao congelamento.');
    }
    if (frozen.holdoutOpenedAt !== null) {
        throw new Error('[PracticalEffectDeltaProtocol] Não é possível ratificar delta após a abertura do holdout.');
    }
    const payload = {
        ...JSON.parse(JSON.stringify(frozen)),
        status: 'ratified' as const,
        ratification: { ...ratification }
    };
    return { ...payload, ratificationHash: fingerprintDataset(payload) };
}

export function verifyRatifiedPracticalDeltaDecision(value: unknown): asserts value is RatifiedPracticalDeltaDecision {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('[PracticalEffectDeltaProtocol] Ratificação de delta inválida.');
    }
    const record = value as RatifiedPracticalDeltaDecision;
    const {
        schemaVersion: _schemaVersion,
        status: _status,
        decisionHash,
        ratification,
        ratificationHash,
        ...baseInput
    } = record;
    const frozen: FrozenPracticalDeltaDecision = {
        ...baseInput,
        schemaVersion: '1.0.0',
        status: 'frozen-pending-human-ratification',
        decisionHash
    };
    verifyFrozenPracticalDeltaDecision(frozen);
    if (record.status !== 'ratified' || !ratification) {
        throw new Error('[PracticalEffectDeltaProtocol] Decisão de delta não está ratificada.');
    }
    const rebuilt = ratifyPracticalDeltaDecision(frozen, ratification);
    if (rebuilt.ratificationHash !== ratificationHash) {
        throw new Error('[PracticalEffectDeltaProtocol] Hash da ratificação humana adulterado.');
    }
}

/** A relevância prática exige que todo o intervalo de incerteza supere delta. */
export function assessPracticalEffect(input: {
    delta: number;
    observedEffect: number;
    confidenceLower: number;
    confidenceUpper: number;
}): PracticalEffectAssessment {
    const values = [input?.delta, input?.observedEffect, input?.confidenceLower, input?.confidenceUpper];
    if (values.some(value => !Number.isFinite(value)) || input.delta <= 0 || input.confidenceLower > input.confidenceUpper) {
        throw new Error('[PracticalEffectDeltaProtocol] Estimativas ou intervalo inválidos.');
    }
    const statisticallyPositive = input.confidenceLower > 0;
    const practicallyRelevant = input.confidenceLower > input.delta;
    return {
        delta: input.delta, observedEffect: input.observedEffect,
        confidenceLower: input.confidenceLower, confidenceUpper: input.confidenceUpper,
        practicallyRelevant, statisticallyPositive,
        decision: practicallyRelevant ? 'practically-relevant' : input.confidenceUpper <= input.delta ? 'not-practically-relevant' : 'inconclusive'
    };
}
