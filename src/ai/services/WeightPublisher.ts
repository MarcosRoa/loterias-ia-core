// ============================================
// CAMINHO: src/ai/services/WeightPublisher.ts
// DATA: 18/11/2026
// MOTIVO: CP-11 conecta publicação de pesos à aprovação humana CP-6 registrada e vigente no ledger.
// RESPONSABILIDADE: Construir metadados revalidados e delegar publicação imutável ao WeightRegistry.
// INTEGRAÇÕES: HumanPromotionAuthorizationProtocol, HumanPromotionAuthorizationLedger, ConfirmatoryOosEvidence e WeightRegistry.
// CONTRATOS: Criar metadados não publica; publicar exige ledger CP-11 e identidade/evidência exatas.
// DEPENDÊNCIAS FUTURAS: Assinatura digital específica para decisão de promoção.
// RESTRIÇÕES: Não aprova perfis, não cria evidência, não ativa engines e não faz deploy.
// ============================================
// IMPLEMENTA:
// - Construção de metadados a partir de um job concluído.
// - Identificação SHA-256 do dataset e da configuração de pesos.
// - Exigência de comparação contra acaso, FDR e três janelas estáveis.
// - Publicação integrada ao WeightRegistry, sem sobrescrever versões antigas.
// - Recusa explícita de campanhas isoladas ainda não aprovadas.
// ============================================

import { fingerprintDataset } from './DatasetFingerprint';
import type { TrainingJobResult } from './TrainingPipeline';
import { validateWeightMetadata, WeightMetadata } from './WeightMetadata';
import { StabilityWindowEvidence, StatisticalApprovalGate, WeightPromotionEvidence } from './StatisticalApprovalGate';
import { WeightPublicationResult, WeightRegistry } from './WeightRegistry';
import { HumanPromotionAuthorization, HumanPromotionAuthorizationProtocol } from './HumanPromotionAuthorization';
import { getVerifiedHolmOosEvidence } from './ConfirmatoryHolmEvidence';
import { HumanPromotionAuthorizationLedger } from './HumanPromotionAuthorizationLedger';
import { hypergeometricComparatorFingerprint, verifyConfirmatoryOosEvidence } from './ConfirmatoryOosEvidence';

export interface PublishApprovedModelInput<TWeights> {
    job: TrainingJobResult<TWeights>;
    trainedAt: string;
    /** Três ou mais janelas forward, distintas e não sobrepostas, produzidas pela avaliação de estabilidade. */
    stabilityWindows: readonly StabilityWindowEvidence[];
    /** Decisão humana CP-6 vinculada ao envelope CP-5 e ao hash exato dos pesos. */
    promotionAuthorization: HumanPromotionAuthorization;
    /** Ledger CP-11 obrigatório no momento da publicação; não é necessário para a construção pura de metadados. */
    promotionAuthorizationLedger?: Pick<HumanPromotionAuthorizationLedger, 'exigirAprovacao'>;
}

function isNumericWeightMap(value: unknown): value is Record<string, number> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const entries = Object.entries(value as Record<string, unknown>);
    return entries.length > 0 && entries.every(([key, weight]) =>
        key.trim().length > 0 && typeof weight === 'number' && Number.isFinite(weight) && weight >= 0
    );
}

function validateIsoTimestamp(value: string, field: string): void {
    if (typeof value !== 'string' || Number.isNaN(Date.parse(value)) || !value.includes('T')) {
        throw new Error(`[WeightPublisher] ${field} deve ser timestamp ISO-8601.`);
    }
}

export class WeightPublisher {
    static criarMetadadosAprovados<TWeights>(input: PublishApprovedModelInput<TWeights>): WeightMetadata {
        const job = input?.job;
        if (!input?.promotionAuthorization) throw new Error('[WeightPublisher] Autorização humana CP-6 obrigatória.');
        HumanPromotionAuthorizationProtocol.verify(input.promotionAuthorization);
        if (input.promotionAuthorization.status !== 'approved' || input.promotionAuthorization.publicationAllowed !== true) {
            throw new Error('[WeightPublisher] A decisão humana não autorizou a publicação.');
        }
        if (!job || job.status !== 'completed' || !job.report || !job.report.passed) {
            throw new Error('[WeightPublisher] O job precisa estar concluído, conter relatório e superar o lift mínimo contra o acaso.');
        }
        validateIsoTimestamp(input.trainedAt, 'trainedAt');
        const report = job.report;
        const context = report.context;
        const dataset = context.dataset;
        if (!dataset?.datasetHash || !/^[a-f0-9]{64}$/i.test(dataset.datasetHash)) {
            throw new Error('[WeightPublisher] O contexto não contém hash SHA-256 do dataset.');
        }
        if (!dataset.referenceDate) {
            throw new Error('[WeightPublisher] O contexto não contém data de referência do dataset.');
        }
        if (!report.trainingWindow.startDate || !report.trainingWindow.endDate ||
            !report.validationWindow.startDate || !report.validationWindow.endDate) {
            throw new Error('[WeightPublisher] As datas das janelas de treinamento e validação são obrigatórias.');
        }
        if (report.trainingWindow.endDate >= report.validationWindow.startDate) {
            throw new Error('[WeightPublisher] A janela de treinamento deve terminar antes da janela de validação.');
        }
        if (!report.chanceBaseline) {
            throw new Error('[WeightPublisher] A campanha não contém baseline hipergeométrico do acaso.');
        }
        if (!report.confirmatoryOosEvidence) {
            throw new Error('[WeightPublisher] A campanha não contém evidência OOS confirmatória com procedência métrica.');
        }
        verifyConfirmatoryOosEvidence(report.confirmatoryOosEvidence);
        const oosEvidence = report.confirmatoryOosEvidence;
        if (oosEvidence.hypothesisKey !== job.key || oosEvidence.fullDatasetHash !== dataset.datasetHash ||
            oosEvidence.validationDatasetHash !== report.validationWindow.datasetHash ||
            oosEvidence.observations.length !== report.validationDraws ||
            fingerprintDataset(oosEvidence.candidateWeights) !== fingerprintDataset(report.candidateWeights) ||
            fingerprintDataset(oosEvidence.baselineResult) !== fingerprintDataset(report.chanceBaseline) ||
            fingerprintDataset(oosEvidence.observations.map(item => item.candidateHits)) !== fingerprintDataset(report.candidate.scores) ||
            !report.candidate.metricProvenance || fingerprintDataset(oosEvidence.metricProvenance) !== fingerprintDataset(report.candidate.metricProvenance)) {
            throw new Error('[WeightPublisher] A evidência OOS não corresponde ao dataset, aos scores, aos pesos ou à métrica do relatório.');
        }
        const familyEvidence = input.promotionAuthorization.stabilityDecision.multiplicity.familyEvidence;
        if (!familyEvidence) throw new Error('[WeightPublisher] Autorização humana não contém família Holm verificável.');
        const authorizedOosEvidence = getVerifiedHolmOosEvidence(familyEvidence, job.key);
        if (authorizedOosEvidence.evidenceHash !== oosEvidence.evidenceHash) {
            throw new Error('[WeightPublisher] A autorização humana foi emitida para outra evidência OOS.');
        }
        const expectedComparatorFingerprint = hypergeometricComparatorFingerprint(oosEvidence.baselineConfig);
        if (input.promotionAuthorization.stabilityDecision.bootstrap.sourceEvidenceHash !== oosEvidence.evidenceHash ||
            input.promotionAuthorization.stabilityDecision.bootstrap.comparatorFingerprint !== expectedComparatorFingerprint) {
            throw new Error('[WeightPublisher] Bootstrap da autorização não está vinculado à evidência OOS e ao baseline desta campanha.');
        }
        if (
            report.candidate.evaluatedDraws !== report.validationDraws ||
            Math.abs(report.candidate.meanHits - report.chanceBaseline.observedMeanHits) > 1e-10
        ) {
            throw new Error('[WeightPublisher] A média e a quantidade de avaliações do candidato divergem do baseline calculado sobre seus scores.');
        }
        // As janelas aceitas pelo publicador precisam ser exatamente as calculadas pela campanha.
        // O caller não pode substituir ou fabricar evidência no momento da publicação.
        if (!Array.isArray(report.stabilityWindows) || report.stabilityWindows.length !== input.stabilityWindows.length ||
            fingerprintDataset(report.stabilityWindows) !== fingerprintDataset(input.stabilityWindows)) {
            throw new Error('[WeightPublisher] As janelas fornecidas divergem das evidências produzidas pela campanha.');
        }
        if (!Number.isInteger(report.minimumStabilityDrawsPerWindow) || report.minimumStabilityDrawsPerWindow < 1) {
            throw new Error('[WeightPublisher] O mínimo de concursos por janela não está registrado no relatório.');
        }
        // O publicador revalida a evidência; uma avaliação preliminar isolada não promove pesos.
        const assessment = job.promotionAssessment;
        if (!assessment) {
            throw new Error('[WeightPublisher] A avaliação estatística ajustada por FDR está ausente.');
        }
        // assessment/FDR permanece diagnóstico exploratório; o gate confirmatório é o envelope CP-5/CP-6 com Holm recalculado.
        if (assessment.hypothesisKey !== job.key || !assessment.hypothesisFamily ||
            assessment.pValueRaw === null || assessment.pValueAdjusted === null ||
            !Number.isInteger(assessment.correctionFamilySize) || assessment.correctionFamilySize < 1 ||
            assessment.hypotheses.length !== assessment.correctionFamilySize ||
            assessment.liftPerDraw === null ||
            Math.abs(assessment.pValueRaw - report.chanceBaseline.pValue) > 1e-12 ||
            Math.abs(assessment.liftPerDraw - report.chanceBaseline.liftPerDraw) > 1e-12) {
            // O p-value pode ser exatamente zero; por isso a validação é explícita, sem truthiness.
            throw new Error('[WeightPublisher] A avaliação estatística ajustada por FDR está incompleta ou diverge do relatório.');
        }
        if (!isNumericWeightMap(job.report.candidateWeights)) {
            throw new Error('[WeightPublisher] Este publicador aceita somente mapas planos de pesos numéricos.');
        }

        const frozenHypothesis = assessment.hypothesisFamily.hypotheses.find(item => item.key === job.key);
        if (!frozenHypothesis || frozenHypothesis.datasetHash !== dataset.datasetHash) {
            throw new Error('[WeightPublisher] A hipótese congelada não corresponde ao hash do dataset do job.');
        }

        const weights = { ...(report.candidateWeights as Record<string, number>) };
        const modelHash = fingerprintDataset({
            lottery: context.lottery, period: context.period, engine: context.engine,
            ...(context.drawNumber === undefined ? {} : { drawNumber: context.drawNumber }),
            ...(context.column === undefined ? {} : { column: context.column }),
            ...(context.monthlyFilter === undefined ? {} : { monthlyFilter: context.monthlyFilter }),
            weights
        });
        if (!Array.isArray(input.stabilityWindows) || input.stabilityWindows.length < 3) {
            throw new Error('[WeightPublisher] Estabilidade insuficiente: são exigidas ao menos três janelas verificáveis.');
        }
        const authorization = input.promotionAuthorization;
        const evidence: WeightPromotionEvidence = {
            evaluationProtocol: 'expanding-window',
            baselineMethod: 'hypergeometric',
            chanceBaseline: report.chanceBaseline,
            hypothesisKey: assessment.hypothesisKey,
            hypotheses: assessment.hypotheses.map(item => ({ ...item })),
            hypothesisFamily: assessment.hypothesisFamily,
            pValueRaw: assessment.pValueRaw,
            pValueAdjusted: assessment.pValueAdjusted,
            alpha: assessment.alpha,
            correctionMethod: 'benjamini-yekutieli',
            correctionFamilySize: assessment.correctionFamilySize,
            liftPerDraw: assessment.liftPerDraw,
            windows: [...input.stabilityWindows],
            minimumStabilityWindows: 3,
            minimumStabilityDrawsPerWindow: report.minimumStabilityDrawsPerWindow
        };
        const windowDraws = evidence.windows.reduce((sum, window) => sum + window.evaluatedDraws, 0);
        if (windowDraws !== report.validationDraws) {
            throw new Error('[WeightPublisher] As três janelas devem particionar exatamente a quantidade de concursos de validação.');
        }
        if (report.chanceBaseline.evaluatedDraws !== report.validationDraws) {
            throw new Error('[WeightPublisher] O baseline do acaso e o relatório precisam avaliar a mesma quantidade de concursos.');
        }
        if (evidence.windows.some(window => window.modelHash !== modelHash)) {
            throw new Error('[WeightPublisher] As janelas de estabilidade não pertencem aos pesos candidatos deste job.');
        }
        StatisticalApprovalGate.assertEvidenceIntegrity(evidence);
        const authorizationKey = authorization.stabilityDecision.lottery === 'duplasena'
            ? `${authorization.stabilityDecision.lottery}|${authorization.stabilityDecision.period}|${authorization.stabilityDecision.engine}|${authorization.stabilityDecision.drawNumber}`
            : authorization.stabilityDecision.lottery === 'supersete'
                ? `${authorization.stabilityDecision.lottery}|${authorization.stabilityDecision.period}|${authorization.stabilityDecision.engine}|${authorization.stabilityDecision.column}${authorization.stabilityDecision.monthlyFilter ? `|${authorization.stabilityDecision.monthlyFilter}` : ''}`
                : `${authorization.stabilityDecision.lottery}|${authorization.stabilityDecision.period}|${authorization.stabilityDecision.engine}`;
        if (authorizationKey !== job.key || authorization.stabilityDecision.windows.length !== input.stabilityWindows.length ||
            authorization.stabilityDecision.windows.some((window, index) => {
                const source = input.stabilityWindows[index];
                return window.modelHash !== modelHash || window.startDate !== source.startDate || window.endDate !== source.endDate ||
                    window.evaluatedDraws !== source.evaluatedDraws || window.datasetHash !== source.datasetHash || window.modelHash !== source.modelHash ||
                    Math.abs(window.meanHits - source.meanHits) > 1e-12 ||
                    Math.abs(window.expectedMeanHits - source.expectedMeanHits) > 1e-12 ||
                    Math.abs(window.liftPerDraw - source.liftPerDraw) > 1e-12 ||
                    fingerprintDataset(window.scoreHistogram) !== fingerprintDataset(source.scoreHistogram);
            })) {
            throw new Error('[WeightPublisher] Autorização humana não corresponde à chave, aos pesos ou às janelas desta campanha.');
        }

        const compactTimestamp = input.trainedAt.replace(/[^0-9]/g, '').slice(0, 14);
        const modelVersion = `v1-${compactTimestamp}-${modelHash.slice(0, 12)}`;

        if (report.trainingDraws + report.validationDraws !== dataset.selectedDraws) {
            throw new Error('[WeightPublisher] Treinamento e validação não particionam a quantidade de concursos do dataset.');
        }
        const metadata: WeightMetadata = {
            schemaVersion: '2.5.0',
            datasetDraws: dataset.selectedDraws,
            modelVersion,
            lottery: context.lottery,
            period: context.period as WeightMetadata['period'],
            engine: context.engine,
            ...(context.drawNumber === undefined ? {} : { drawNumber: context.drawNumber }),
            ...(context.column === undefined ? {} : { dimension: context.column }),
            ...(context.monthlyFilter === undefined ? {} : { monthlyFilter: context.monthlyFilter }),
            status: 'approved',
            createdAt: input.trainedAt,
            trainedAt: input.trainedAt,
            sourceDatasetHash: dataset.datasetHash,
            sourceDatasetAsOf: dataset.referenceDate,
            trainingWindow: {
                startDate: report.trainingWindow.startDate,
                endDate: report.trainingWindow.endDate,
                draws: report.trainingDraws
            },
            validation: {
                startDate: report.validationWindow.startDate,
                endDate: report.validationWindow.endDate,
                draws: report.validationDraws,
                metrics: {
                    evaluatedDraws: report.chanceBaseline.evaluatedDraws,
                    modelScore: report.candidate.meanHits,
                    baselineScore: report.chanceBaseline.expectedMeanHits,
                    improvementPercent: report.chanceBaseline.liftPercent,
                    metricName: 'mean_hits_vs_hypergeometric_null'
                }
            },
            promotionEvidence: evidence,
            promotionAuthorization: authorization,
            weights
        };
        // Valida o mesmo contrato que será exigido pelo Registry antes de devolver o objeto.
        validateWeightMetadata(metadata);
        return metadata;
    }

    static publicar<TWeights>(
        input: PublishApprovedModelInput<TWeights>,
        registry: WeightRegistry = new WeightRegistry()
    ): WeightPublicationResult {
        const metadata = this.criarMetadadosAprovados(input);
        if (!input.promotionAuthorizationLedger) {
            throw new Error('[WeightPublisher] Ledger CP-11 de decisões humanas é obrigatório para publicar pesos.');
        }
        return registry.publishApproved(metadata, input.promotionAuthorizationLedger);
    }
}

export default WeightPublisher;
