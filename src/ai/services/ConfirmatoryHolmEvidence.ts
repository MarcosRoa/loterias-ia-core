// ============================================
// Arquivo: src/ai/services/ConfirmatoryHolmEvidence.ts
// Data: 15/11/2026
// CP-6R.2: CP-6R.2 eleva o envelope para schema 2.1.0 e exige evidência OOS com procedência métrica explícita.
// Motivo da alteração: CP-6R.1 — substituir p-values livres por evidências OOS verificáveis,
// recalcular cada p-value a partir dos scores por concurso e aplicar Holm à família congelada.
//
// Responsabilidade:
// - Validar cobertura exata da família confirmatória pré-registrada.
// - Exigir evidência OOS individual para cada hipótese concluída.
// - Recalcular p-values a partir dos resultados OOS e do baseline congelado.
// - Manter hipóteses failed/skipped na família, com p=1 para a correção.
// - Produzir um único envelope de família, evitando duplicar os dados OOS por hipótese-alvo.
//
// Integrações:
// - Consome ConfirmatoryOosEvidence produzido pela TrainingCampaign.
// - Consome FrozenHypothesisFamilyManifest do HypothesisFamilyStore.
// - Fornece decisões verificáveis para IntegratedStabilityDecision, autorização humana e publicação.
//
// Restrições:
// - Não aceita pValueRaw como fonte de evidência.
// - Não transforma pesos neutros diagnósticos em comparador confirmatório.
// - Hashes comprovam integridade/reprodutibilidade, não assinatura digital ou atestação externa.
// - Não aprova perfis, executa campanhas ou publica pesos.
// ============================================

import { fingerprintDataset } from './DatasetFingerprint';
import {
    adjustHolmGlobal,
    DEFAULT_FAMILY_ALPHA,
    MultiplicityDecision,
    HypothesisExecutionStatus
} from './ConfirmatoryMultiplicityProtocol';
import {
    ConfirmatoryOosEvidence,
    confirmatoryBaselineMatches,
    verifyConfirmatoryOosEvidence
} from './ConfirmatoryOosEvidence';
import {
    FrozenHypothesisFamilyManifest,
    verifyFrozenHypothesisFamily
} from './HypothesisFamilyStore';

export interface ConfirmatoryHolmHypothesisInput {
    key: string;
    status: HypothesisExecutionStatus;
    /** Obrigatória quando status=completed; proibida em failed/skipped. */
    oosEvidence: ConfirmatoryOosEvidence | null;
}

export interface ConfirmatoryHolmEvidenceInput {
    preRegisteredFamily: FrozenHypothesisFamilyManifest;
    alpha: number;
    hypotheses: readonly ConfirmatoryHolmHypothesisInput[];
}

export interface ConfirmatoryHolmEvidence extends ConfirmatoryHolmEvidenceInput {
    familyId: string;
    expectedFamilySize: number;
    schemaVersion: '2.1.0';
    protocol: 'holm-bonferroni-global-020G-v2-oos-provenance-metric-v1';
    decisions: MultiplicityDecision[];
    decisionsHash: string;
    familyHash: string;
}

function canonicalHypotheses(
    manifest: FrozenHypothesisFamilyManifest,
    inputs: readonly ConfirmatoryHolmHypothesisInput[]
): Array<ConfirmatoryHolmHypothesisInput & { pValueRaw: number | null; sourceEvidenceHash: string | null }> {
    if (!Array.isArray(inputs)) {
        throw new Error('[ConfirmatoryHolmEvidence] hypotheses deve ser uma lista.');
    }
    const expected = new Map(manifest.hypotheses.map(item => [item.key, item]));
    const seen = new Set<string>();
    const normalized = inputs.map(item => {
        if (!item || typeof item.key !== 'string' || !item.key.trim() || seen.has(item.key)) {
            throw new Error('[ConfirmatoryHolmEvidence] Chave ausente ou duplicada na família.');
        }
        seen.add(item.key);
        const definition = expected.get(item.key);
        if (!definition) {
            throw new Error(`[ConfirmatoryHolmEvidence] Hipótese fora da família pré-registrada: ${item.key}.`);
        }
        if (!['completed', 'failed', 'skipped'].includes(item.status)) {
            throw new Error(`[ConfirmatoryHolmEvidence] Status inválido em ${item.key}.`);
        }
        if (item.status === 'completed') {
            if (!item.oosEvidence) {
                throw new Error(`[ConfirmatoryHolmEvidence] Hipótese concluída sem evidência OOS: ${item.key}.`);
            }
            verifyConfirmatoryOosEvidence(item.oosEvidence);
            const evidence = item.oosEvidence;
            if (evidence.hypothesisKey !== item.key ||
                evidence.lottery !== definition.lottery ||
                evidence.period !== definition.period ||
                evidence.engine !== definition.engine ||
                evidence.drawNumber !== definition.drawNumber ||
                evidence.column !== definition.column ||
                evidence.fullDatasetHash.toLowerCase() !== definition.datasetHash.toLowerCase() ||
                !confirmatoryBaselineMatches(evidence.baselineConfig, definition.chanceBaseline)) {
                throw new Error(`[ConfirmatoryHolmEvidence] Evidência OOS não corresponde ao manifesto congelado: ${item.key}.`);
            }
            return {
                key: item.key,
                status: item.status,
                oosEvidence: item.oosEvidence,
                pValueRaw: evidence.baselineResult.pValue,
                sourceEvidenceHash: evidence.evidenceHash
            };
        }
        if (item.oosEvidence !== null) {
            throw new Error(`[ConfirmatoryHolmEvidence] Hipótese ${item.key} não pode anexar evidência OOS com status ${item.status}.`);
        }
        return {
            key: item.key,
            status: item.status,
            oosEvidence: null,
            pValueRaw: null,
            sourceEvidenceHash: null
        };
    });

    const expectedKeys = [...expected.keys()].sort();
    const observedKeys = [...seen].sort();
    if (expectedKeys.length !== observedKeys.length || expectedKeys.some((key, index) => key !== observedKeys[index])) {
        throw new Error('[ConfirmatoryHolmEvidence] Resultados não cobrem exatamente a família pré-registrada.');
    }
    return normalized.sort((a, b) => a.key.localeCompare(b.key));
}

function buildEvidence(input: ConfirmatoryHolmEvidenceInput) {
    if (!input || !input.preRegisteredFamily) {
        throw new Error('[ConfirmatoryHolmEvidence] Manifesto pré-registrado obrigatório.');
    }
    verifyFrozenHypothesisFamily(input.preRegisteredFamily);
    const normalized = canonicalHypotheses(input.preRegisteredFamily, input.hypotheses);
    const decisions = adjustHolmGlobal(normalized.map(item => ({
        key: item.key,
        status: item.status,
        pValueRaw: item.pValueRaw
    })), input.preRegisteredFamily.hypotheses.length, input.alpha);
    const payload = {
        schemaVersion: '2.1.0' as const,
        protocol: 'holm-bonferroni-global-020G-v2-oos-provenance-metric-v1' as const,
        familyId: input.preRegisteredFamily.familyId,
        expectedFamilySize: input.preRegisteredFamily.hypotheses.length,
        preRegisteredFamily: input.preRegisteredFamily,
        alpha: input.alpha,
        hypotheses: normalized,
        decisions,
        decisionsHash: fingerprintDataset(decisions)
    };
    return { ...payload, familyHash: fingerprintDataset(payload) };
}

/** Cria um único envelope global; todos os p-values são recalculados da evidência OOS. */
export function createConfirmatoryHolmEvidence(input: ConfirmatoryHolmEvidenceInput): ConfirmatoryHolmEvidence {
    return buildEvidence(input);
}

/** Revalida cada evidência OOS e recalcula toda a família Holm antes de aceitar o envelope. */
export function verifyConfirmatoryHolmEvidence(value: unknown): asserts value is ConfirmatoryHolmEvidence {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('[ConfirmatoryHolmEvidence] Manifesto Holm ausente ou inválido.');
    }
    const record = value as ConfirmatoryHolmEvidence;
    if (record.schemaVersion !== '2.1.0' || record.protocol !== 'holm-bonferroni-global-020G-v2-oos-provenance-metric-v1') {
        throw new Error('[ConfirmatoryHolmEvidence] Protocolo ou versão incompatível.');
    }
    const rebuilt = buildEvidence({
        preRegisteredFamily: record.preRegisteredFamily,
        alpha: record.alpha,
        hypotheses: record.hypotheses
    });
    if (rebuilt.familyHash !== record.familyHash ||
        rebuilt.decisionsHash !== record.decisionsHash ||
        fingerprintDataset(rebuilt.decisions) !== fingerprintDataset(record.decisions) ||
        rebuilt.familyId !== record.familyId ||
        rebuilt.expectedFamilySize !== record.expectedFamilySize) {
        throw new Error('[ConfirmatoryHolmEvidence] Manifesto, evidência OOS ou decisão Holm adulterados.');
    }
}

export function getVerifiedHolmTarget(
    value: ConfirmatoryHolmEvidence,
    targetKey: string
): MultiplicityDecision {
    verifyConfirmatoryHolmEvidence(value);
    if (typeof targetKey !== 'string' || !targetKey.trim()) {
        throw new Error('[ConfirmatoryHolmEvidence] targetKey é obrigatório.');
    }
    const target = value.decisions.find(item => item.key === targetKey);
    if (!target) {
        throw new Error(`[ConfirmatoryHolmEvidence] Hipótese-alvo ausente da família congelada: ${targetKey}.`);
    }
    return target;
}


export function getVerifiedHolmOosEvidence(
    value: ConfirmatoryHolmEvidence,
    targetKey: string
): ConfirmatoryOosEvidence {
    verifyConfirmatoryHolmEvidence(value);
    const hypothesis = value.hypotheses.find(item => item.key === targetKey);
    if (!hypothesis || hypothesis.status !== 'completed' || !hypothesis.oosEvidence) {
        throw new Error(`[ConfirmatoryHolmEvidence] Evidência OOS concluída ausente para a hipótese: ${targetKey}.`);
    }
    verifyConfirmatoryOosEvidence(hypothesis.oosEvidence);
    return hypothesis.oosEvidence;
}

export { DEFAULT_FAMILY_ALPHA };
