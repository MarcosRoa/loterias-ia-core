// ============================================
// CAMINHO: src/ai/services/ConfirmatoryDecisionOrchestrator.ts
// DATA: 18/11/2026
// MOTIVO: CP-14 integra a evidência OOS, Holm global, Bootstrap temporal pareado, delta ratificado, estabilidade e revisão humana em um fluxo reproduzível.
// RESPONSABILIDADE: Produzir decisão técnica individual por loteria|período|motor e encaminhá-la à revisão humana/ledger CP-11 sem executar campanhas ou publicar pesos.
// INTEGRAÇÕES: ConfirmatoryHolmEvidence; ConfirmatoryOosEvidence; PairedBlockBootstrap; PracticalEffectDeltaProtocol; StabilityWindowEvaluator; IntegratedStabilityDecision; HumanPromotionAuthorization; HumanPromotionAuthorizationLedger.
// CONTRATOS: Evidência e parâmetros são explícitos; janelas são derivadas da mesma série OOS; decisão técnica elegível não equivale a aprovação humana.
// RESTRIÇÕES: Não abre holdout, não executa treinamento, não cria perfil, não aprova motor automaticamente, não publica pesos e não ativa engines.
// ============================================

import { fingerprintDataset } from './DatasetFingerprint';
import {
    ConfirmatoryHolmEvidence,
    getVerifiedHolmOosEvidence,
    getVerifiedHolmTarget,
    verifyConfirmatoryHolmEvidence
} from './ConfirmatoryHolmEvidence';
import {
    HYPERGEOMETRIC_NULL_COMPARATOR_ID,
    HYPERGEOMETRIC_NULL_COMPARATOR_VERSION,
    hypergeometricComparatorFingerprint
} from './ConfirmatoryOosEvidence';
import { HypergeometricBaseline } from './HypergeometricBaseline';
import {
    ConfirmatoryPairedBlockBootstrapResult,
    PairedBlockBootstrap,
    PairedBlockBootstrapConfig
} from './PairedBlockBootstrap';
import {
    RatifiedPracticalDeltaDecision,
    verifyRatifiedPracticalDeltaDecision
} from './PracticalEffectDeltaProtocol';
import { IntegratedStabilityDecision, StabilityDecisionRecord } from './IntegratedStabilityDecision';
import { partitionThreeStabilityWindows } from './StabilityWindowEvaluator';
import { StabilityWindowEvidence } from './StatisticalApprovalGate';
import {
    HumanPromotionAuthorization,
    HumanPromotionAuthorizationProtocol,
    HumanPromotionDecisionInput
} from './HumanPromotionAuthorization';
import {
    HumanPromotionAuthorizationLedger,
    HumanPromotionDecisionEvent
} from './HumanPromotionAuthorizationLedger';

export interface ConfirmatoryDecisionRequest {
    familyEvidence: ConfirmatoryHolmEvidence;
    targetKey: string;
    bootstrapConfig: PairedBlockBootstrapConfig;
    /** Null mantém o resultado pendente; nunca é preenchido por default. */
    ratifiedDelta: RatifiedPracticalDeltaDecision | null;
    /** Null mantém o gate de estabilidade pendente. */
    requiredWindows: number | null;
    /** Null mantém o gate de estabilidade pendente. */
    minimumDrawsPerWindow: number | null;
    evidenceVersion: string;
}

export interface ConfirmatoryDecisionReport {
    schemaVersion: '1.0.0';
    request: ConfirmatoryDecisionRequest;
    target: {
        lottery: string; period: string; engine: string; adjustedPValue: number; significant: boolean;
        drawNumber?: 1 | 2; column?: 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6' | 'C7';
    };
    sourceEvidenceHash: string;
    bootstrap: ConfirmatoryPairedBlockBootstrapResult;
    stabilityDecision: StabilityDecisionRecord;
    gates: {
        familyVerified: true;
        targetCompleted: true;
        bootstrapEstimated: boolean;
        deltaRatified: boolean;
        stabilityEligible: boolean;
        humanApprovalRecorded: false;
    };
    status: StabilityDecisionRecord['status'];
    humanReviewRequired: boolean;
    policy: {
        holdoutOpened: false;
        trainingExecuted: false;
        profileApproved: false;
        weightsPublished: false;
        engineActivated: false;
    };
    reportHash: string;
}

function clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

function buildStabilityWindows(
    evidence: ReturnType<typeof getVerifiedHolmOosEvidence>
): StabilityWindowEvidence[] {
    const partitions = partitionThreeStabilityWindows(evidence.validationDraws);
    if (partitions.length !== 3) return [];

    const scoresByIdentity = new Map(evidence.observations.map(item => [
        `${item.contest}|${item.date}|${item.drawNumber ?? 1}`,
        item.candidateHits
    ]));
    const modelHash = fingerprintDataset({
        lottery: evidence.lottery,
        period: evidence.period,
        engine: evidence.engine,
        ...(evidence.drawNumber === undefined ? {} : { drawNumber: evidence.drawNumber }),
        ...(evidence.column === undefined ? {} : { column: evidence.column }),
        weights: evidence.candidateWeights
    });

    return partitions.map((partition, index) => {
        const scores = partition.draws.map(draw => {
            const record = draw as { contest?: number; date?: string; drawNumber?: number };
            const score = scoresByIdentity.get(`${record.contest}|${record.date}|${record.drawNumber ?? 1}`);
            if (score === undefined) {
                throw new Error(`[ConfirmatoryDecisionOrchestrator] Janela ${index + 1} contém concurso sem score OOS correspondente.`);
            }
            return score;
        });
        const baseline = HypergeometricBaseline.avaliar(scores, evidence.baselineConfig);
        return {
            startDate: partition.startDate,
            endDate: partition.endDate,
            datasetHash: fingerprintDataset(partition.draws),
            modelHash,
            evaluatedDraws: baseline.evaluatedDraws,
            meanHits: baseline.observedMeanHits,
            expectedMeanHits: baseline.expectedMeanHits,
            liftPerDraw: baseline.liftPerDraw,
            scoreHistogram: baseline.scoreHistogram
        };
    });
}

function buildReport(request: ConfirmatoryDecisionRequest): ConfirmatoryDecisionReport {
    if (!request || !request.familyEvidence || typeof request.targetKey !== 'string' || !request.targetKey.trim() ||
        typeof request.evidenceVersion !== 'string' || !request.evidenceVersion.trim()) {
        throw new Error('[ConfirmatoryDecisionOrchestrator] Família, targetKey e evidenceVersion são obrigatórios.');
    }
    verifyConfirmatoryHolmEvidence(request.familyEvidence);
    const target = getVerifiedHolmTarget(request.familyEvidence, request.targetKey);
    const oosEvidence = getVerifiedHolmOosEvidence(request.familyEvidence, request.targetKey);
    if (target.key !== request.targetKey || target.status !== 'completed' || !target.significant) {
        // A hipótese não significativa ainda pode gerar relatório técnico, mas nunca elegibilidade humana.
        if (target.status !== 'completed') {
            throw new Error(`[ConfirmatoryDecisionOrchestrator] Hipótese ${request.targetKey} não foi concluída na família congelada.`);
        }
    }
    if (oosEvidence.hypothesisKey !== request.targetKey) {
        throw new Error('[ConfirmatoryDecisionOrchestrator] Evidência OOS não corresponde à chave-alvo.');
    }

    if (request.ratifiedDelta) {
        verifyRatifiedPracticalDeltaDecision(request.ratifiedDelta);
    }
    const bootstrap = PairedBlockBootstrap.estimateConfirmatory(oosEvidence, request.bootstrapConfig);
    const windows = buildStabilityWindows(oosEvidence);
    const comparatorFingerprint = hypergeometricComparatorFingerprint(oosEvidence.baselineConfig);
    const delta = request.ratifiedDelta;

    if (delta && (delta.lottery !== oosEvidence.lottery || delta.period !== oosEvidence.period ||
        delta.engine !== oosEvidence.engine || delta.drawNumber !== oosEvidence.drawNumber ||
        delta.column !== oosEvidence.column || delta.comparatorFingerprint !== comparatorFingerprint ||
        delta.developmentEvidenceRole !== 'development-only' || delta.holdoutOpenedAt !== null)) {
        throw new Error('[ConfirmatoryDecisionOrchestrator] Delta ratificado não corresponde ao alvo/comparador ou não foi congelado pré-holdout.');
    }

    const stabilityDecision = IntegratedStabilityDecision.assess({
        lottery: oosEvidence.lottery,
        period: oosEvidence.period,
        engine: oosEvidence.engine,
        ...(oosEvidence.drawNumber === undefined ? {} : { drawNumber: oosEvidence.drawNumber }),
        ...(oosEvidence.column === undefined ? {} : { column: oosEvidence.column }),
        evidenceVersion: request.evidenceVersion,
        comparator: {
            id: HYPERGEOMETRIC_NULL_COMPARATOR_ID,
            version: HYPERGEOMETRIC_NULL_COMPARATOR_VERSION,
            fingerprint: comparatorFingerprint,
            role: 'confirmatory'
        },
        bootstrap,
        multiplicity: {
            method: 'holm-bonferroni',
            familyId: request.familyEvidence.familyId,
            adjustedPValue: target.adjustedPValue,
            familyComplete: true,
            familyEvidence: request.familyEvidence
        },
        practicalEffect: {
            delta: delta?.delta ?? null,
            decisionHash: delta?.decisionHash ?? null,
            frozen: Boolean(delta),
            ratified: Boolean(delta),
            ratification: delta
        },
        windows,
        requiredWindows: request.requiredWindows,
        minimumDrawsPerWindow: request.minimumDrawsPerWindow,
        alpha: request.familyEvidence.alpha
    });

    const payload = {
        schemaVersion: '1.0.0' as const,
        request: clone(request),
        target: {
            lottery: oosEvidence.lottery,
            period: oosEvidence.period,
            engine: oosEvidence.engine,
            adjustedPValue: target.adjustedPValue,
            significant: target.significant,
            ...(oosEvidence.drawNumber === undefined ? {} : { drawNumber: oosEvidence.drawNumber }),
            ...(oosEvidence.column === undefined ? {} : { column: oosEvidence.column })
        },
        sourceEvidenceHash: oosEvidence.evidenceHash,
        bootstrap,
        stabilityDecision,
        gates: {
            familyVerified: true as const,
            targetCompleted: true as const,
            bootstrapEstimated: bootstrap.status === 'estimated',
            deltaRatified: Boolean(delta),
            stabilityEligible: stabilityDecision.status === 'eligible-for-human-review',
            humanApprovalRecorded: false as const
        },
        status: stabilityDecision.status,
        humanReviewRequired: stabilityDecision.status === 'eligible-for-human-review',
        policy: {
            holdoutOpened: false as const,
            trainingExecuted: false as const,
            profileApproved: false as const,
            weightsPublished: false as const,
            engineActivated: false as const
        }
    };
    return { ...payload, reportHash: fingerprintDataset(payload) };
}

export class ConfirmatoryDecisionOrchestrator {
    /** Calcula o relatório técnico; não registra decisões humanas nem altera ledgers. */
    static evaluate(request: ConfirmatoryDecisionRequest): ConfirmatoryDecisionReport {
        return buildReport(request);
    }

    /** Recalcula a família, Bootstrap, janelas e decisão para verificar o relatório inteiro. */
    static verify(value: unknown): asserts value is ConfirmatoryDecisionReport {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error('[ConfirmatoryDecisionOrchestrator] Relatório inválido.');
        }
        const record = value as ConfirmatoryDecisionReport;
        if (record.schemaVersion !== '1.0.0' || record.policy?.holdoutOpened !== false ||
            record.policy?.trainingExecuted !== false || record.policy?.profileApproved !== false ||
            record.policy?.weightsPublished !== false || record.policy?.engineActivated !== false ||
            record.gates?.humanApprovalRecorded !== false) {
            throw new Error('[ConfirmatoryDecisionOrchestrator] Versão ou política operacional inválida.');
        }
        const rebuilt = buildReport(record.request);
        if (rebuilt.reportHash !== record.reportHash || fingerprintDataset(rebuilt) !== fingerprintDataset(record)) {
            throw new Error('[ConfirmatoryDecisionOrchestrator] Relatório adulterado ou não reproduzível.');
        }
        IntegratedStabilityDecision.verify(record.stabilityDecision);
    }

    /** Prepara uma decisão humana; aprovação só ocorre se todos os gates técnicos passarem. */
    static review(
        report: ConfirmatoryDecisionReport,
        human: HumanPromotionDecisionInput['human'],
        decisionId: string,
        version: string
    ): HumanPromotionAuthorization {
        this.verify(report);
        return HumanPromotionAuthorizationProtocol.assess({
            decisionId,
            version,
            stabilityDecision: report.stabilityDecision,
            human
        });
    }

    /** Persiste a decisão explicitamente solicitada no ledger CP-11; nunca publica ou ativa pesos. */
    static recordHumanDecision(
        report: ConfirmatoryDecisionReport,
        human: HumanPromotionDecisionInput['human'],
        decisionId: string,
        version: string,
        ledger: HumanPromotionAuthorizationLedger
    ): { authorization: HumanPromotionAuthorization; event: HumanPromotionDecisionEvent } {
        if (!ledger) throw new Error('[ConfirmatoryDecisionOrchestrator] Ledger CP-11 é obrigatório para persistência explícita.');
        const authorization = this.review(report, human, decisionId, version);
        const event = ledger.registrarDecisao(authorization);
        return { authorization, event };
    }
}
