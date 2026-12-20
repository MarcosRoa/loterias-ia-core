// ============================================
// CAMINHO: src/ai/services/HumanPromotionAuthorization.ts
// DATA: 15/11/2026
// CP-6R.2: CP-6R.2 eleva a autorização nova para schema 1.2.0 e preserva verificação por hash, somente leitura, de autorizações históricas 1.0/1.1.
// MOTIVO: CP-6B permite publicação somente quando a decisão humana aprovada é vinculada ao pacote de pesos; preserva compatibilidade CP-6A.
// ============================================
// IMPLEMENTA:
// - Vincula decisão humana à chave loteria × período × engine e ao hash CP-5.
// - Revalida Holm global e relevância prática (limite inferior do Bootstrap > delta).
// - Distingue elegibilidade técnica de aprovação humana; decisão humana não altera evidência.
// - Gera registro versionado e hash verificável, sem publicar pesos ou ativar engines.
// - Mantém estados pending/approved/rejected/inconclusive sem transformar ausência em aprovação.

import { fingerprintDataset } from './DatasetFingerprint';
import { IntegratedStabilityDecision, StabilityDecisionRecord } from './IntegratedStabilityDecision';
import { assessPracticalEffect } from './PracticalEffectDeltaProtocol';

export type HumanPromotionStatus = 'pending' | 'approved' | 'rejected' | 'inconclusive';

export interface HumanPromotionDecisionInput {
    decisionId: string;
    version: string;
    stabilityDecision: StabilityDecisionRecord;
    human: {
        outcome: 'approve' | 'reject' | 'pending';
        reviewerId: string | null;
        decidedAt: string | null;
        rationale: string | null;
    };
}

export interface HumanPromotionAuthorization extends HumanPromotionDecisionInput {
    schemaVersion: '1.0.0' | '1.1.0' | '1.2.0';
    status: HumanPromotionStatus;
    technicalChecks: {
        confirmatoryHolmPassed: boolean;
        practicalEffectPassed: boolean;
        stabilityEligible: boolean;
    };
    reasons: string[];
    authorizationHash: string;
    publicationAllowed: boolean;
    engineActivationAllowed: false;
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T/;

export class HumanPromotionAuthorizationProtocol {
    static assess(input: HumanPromotionDecisionInput): HumanPromotionAuthorization {
        if (!input || !input.decisionId?.trim() || !input.version?.trim()) {
            throw new Error('[HumanPromotionAuthorization] decisionId e version são obrigatórios.');
        }
        IntegratedStabilityDecision.verify(input.stabilityDecision);
        const evidence = input.stabilityDecision;
        const reasons: string[] = [];

        const confirmatoryHolmPassed = evidence.multiplicity.method === 'holm-bonferroni' &&
            evidence.multiplicity.familyComplete === true &&
            evidence.multiplicity.familyId !== null &&
            evidence.multiplicity.adjustedPValue !== null &&
            evidence.alpha !== null &&
            Number.isFinite(evidence.multiplicity.adjustedPValue) &&
            Number.isFinite(evidence.alpha) &&
            evidence.multiplicity.adjustedPValue <= evidence.alpha;
        if (!confirmatoryHolmPassed) reasons.push('A hipótese não passou pelo Holm-Bonferroni global confirmatório.');

        let practicalEffectPassed = false;
        if (evidence.practicalEffect.frozen && evidence.practicalEffect.ratified &&
            evidence.practicalEffect.delta !== null && evidence.bootstrap.interval !== null) {
            practicalEffectPassed = assessPracticalEffect({
                delta: evidence.practicalEffect.delta,
                observedEffect: evidence.bootstrap.observedMeanDifference ?? Number.NaN,
                confidenceLower: evidence.bootstrap.interval.lower,
                confidenceUpper: evidence.bootstrap.interval.upper
            }).practicallyRelevant;
        }
        if (!practicalEffectPassed) reasons.push('O intervalo Bootstrap não demonstra efeito acima do delta prático ratificado.');

        const modelHashes = new Set(evidence.windows.map(window => window.modelHash));
        const modelIdentityConsistent = modelHashes.size <= 1;
        if (!modelIdentityConsistent) reasons.push('As janelas de estabilidade pertencem a versões diferentes do modelo.');

        const stabilityEligible = evidence.status === 'eligible-for-human-review' && modelIdentityConsistent;
        if (evidence.status !== 'eligible-for-human-review') reasons.push('O envelope CP-5 não está elegível para revisão humana.');

        const human = input.human;
        if (!human || !['approve', 'reject', 'pending'].includes(human.outcome)) {
            throw new Error('[HumanPromotionAuthorization] Resultado humano inválido.');
        }
        if (human.outcome === 'approve') {
            if (!human.reviewerId?.trim() || !human.rationale?.trim() || !human.decidedAt ||
                !ISO_TIMESTAMP.test(human.decidedAt) || !Number.isFinite(Date.parse(human.decidedAt))) {
                throw new Error('[HumanPromotionAuthorization] Aprovação humana exige revisor, justificativa e timestamp ISO.');
            }
        } else if (human.outcome === 'reject') {
            if (!human.reviewerId?.trim() || !human.rationale?.trim() || !human.decidedAt ||
                !ISO_TIMESTAMP.test(human.decidedAt) || !Number.isFinite(Date.parse(human.decidedAt))) {
                throw new Error('[HumanPromotionAuthorization] Rejeição humana exige revisor, justificativa e timestamp ISO.');
            }
        }

        let status: HumanPromotionStatus = 'pending';
        if (human.outcome === 'reject') status = 'rejected';
        else if (human.outcome === 'approve') status = reasons.length === 0 ? 'approved' : 'inconclusive';
        else if (evidence.status === 'inconclusive' || evidence.status === 'rejected') status = 'inconclusive';

        const payload = {
            ...JSON.parse(JSON.stringify(input)),
            schemaVersion: '1.2.0' as const,
            status,
            technicalChecks: { confirmatoryHolmPassed, practicalEffectPassed, stabilityEligible },
            reasons,
            publicationAllowed: status === 'approved',
            engineActivationAllowed: false as const
        };
        return { ...payload, authorizationHash: fingerprintDataset(payload) };
    }

    static verify(value: unknown): asserts value is HumanPromotionAuthorization {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error('[HumanPromotionAuthorization] Registro de autorização inválido.');
        }
        const record = value as HumanPromotionAuthorization & { stabilityDecision: any };
        const legacy = record.schemaVersion === '1.0.0' || record.schemaVersion === '1.1.0';
        if ((!legacy && record.schemaVersion !== '1.2.0') ||
            (record.schemaVersion === '1.0.0' && record.publicationAllowed !== false) ||
            (record.schemaVersion === '1.1.0' && record.publicationAllowed !== (record.status === 'approved')) ||
            (record.schemaVersion === '1.2.0' && record.publicationAllowed !== (record.status === 'approved')) ||
            record.engineActivationAllowed !== false) {
            throw new Error('[HumanPromotionAuthorization] Versão ou flags de segurança inválidas.');
        }
        if (legacy) {
            // Compatibilidade de leitura: versões antigas são verificadas por hash, mas não
            // podem ser reavaliadas nem usadas para novas publicações após o CP-6R.2.
            const stability = record.stabilityDecision;
            if (!stability || stability.schemaVersion !== '1.0.0') {
                throw new Error('[HumanPromotionAuthorization] Envelope histórico de estabilidade inválido.');
            }
            const { decisionHash, ...stabilityPayload } = stability;
            if (fingerprintDataset(stabilityPayload) !== decisionHash) {
                throw new Error('[HumanPromotionAuthorization] Hash do envelope histórico adulterado.');
            }
        } else {
            IntegratedStabilityDecision.verify(record.stabilityDecision);
        }
        const { authorizationHash, ...payload } = record;
        if (fingerprintDataset(payload) !== authorizationHash) {
            throw new Error('[HumanPromotionAuthorization] Hash da decisão humana adulterado.');
        }
        if (!legacy) {
            const rebuilt = this.assess({
                decisionId: record.decisionId,
                version: record.version,
                stabilityDecision: record.stabilityDecision,
                human: record.human
            });
            if (rebuilt.status !== record.status || fingerprintDataset(rebuilt.technicalChecks) !== fingerprintDataset(record.technicalChecks) ||
                fingerprintDataset(rebuilt.reasons) !== fingerprintDataset(record.reasons)) {
                throw new Error('[HumanPromotionAuthorization] Decisão não corresponde às evidências revalidadas.');
            }
        }
    }
}
