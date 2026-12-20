// ============================================
// CAMINHO: src/ai/services/WeightMetadata.ts
// DATA: 15/11/2026
// CP-6R.2: CP-6R.2 adiciona schema 2.5.0 com validação cruzada da evidência OOS e mantém schemas 2.3/2.4 apenas para leitura histórica.
// MOTIVO: CP-6B adiciona schema 2.4.0 com autorização humana obrigatória e vínculo verificável aos pesos/janelas.
// ============================================
// IMPLEMENTA:
// - Metadados de identidade do modelo e hash do dataset.
// - Janelas cronológicas de treinamento e validação.
// - Métricas contra o baseline matemático do acaso.
// - Evidência FDR e estabilidade mínima em três janelas não sobrepostas.
// - Validação estrita antes do carregamento ou da publicação.
// ============================================

import { isPeriodKey, PeriodKey } from '../config/periods';
import { StatisticalApprovalGate, WeightPromotionEvidence } from './StatisticalApprovalGate';
import { fingerprintDataset } from './DatasetFingerprint';
import { verifyFrozenHypothesisFamily } from './HypothesisFamilyStore';
import { HumanPromotionAuthorization, HumanPromotionAuthorizationProtocol } from './HumanPromotionAuthorization';
import { getVerifiedHolmOosEvidence } from './ConfirmatoryHolmEvidence';
import { hypergeometricComparatorFingerprint, verifyConfirmatoryOosEvidence } from './ConfirmatoryOosEvidence';

export type WeightApprovalStatus = 'candidate' | 'approved' | 'rejected';

export interface WeightMetrics {
    evaluatedDraws: number;
    modelScore: number;
    baselineScore: number;
    improvementPercent: number;
    metricName: string;
}

export interface WeightMetadata {
    schemaVersion: '2.3.0' | '2.4.0' | '2.5.0';
    datasetDraws: number;
    modelVersion: string;
    lottery: string;
    period: PeriodKey;
    engine: string;
    /** Dimensão matemática/categórica independente. Ausente em metadados antigos equivale a main (ou draw-N na Dupla Sena). */
    dimension?: string;
    /** Janela mensal independente da Super Sete; period permanece all. */
    monthlyFilter?: '1m' | '3m' | '6m';
    /** Obrigatório para Dupla Sena; ausente nas demais loterias. */
    drawNumber?: 1 | 2;
    status: WeightApprovalStatus;
    createdAt: string;
    trainedAt: string;
    sourceDatasetHash: string;
    sourceDatasetAsOf: string;
    trainingWindow: {
        startDate: string;
        endDate: string;
        draws: number;
    };
    validation: {
        startDate: string;
        endDate: string;
        draws: number;
        metrics: WeightMetrics;
    };
    promotionEvidence?: WeightPromotionEvidence;
    promotionAuthorization?: HumanPromotionAuthorization;
    weights: Record<string, number>;
}

function validIsoDate(value: unknown): value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const timestamp = Date.parse(`${value}T00:00:00.000Z`);
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

function validIsoTimestamp(value: unknown): value is string {
    if (typeof value !== 'string' || !value.includes('T')) return false;
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

/** Valida metadados. Um arquivo aprovado precisa carregar toda a evidência de promoção. */
export function validateWeightMetadata(value: unknown): asserts value is WeightMetadata {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('[WeightMetadata] Metadados devem ser um objeto.');
    }

    const metadata = value as Partial<WeightMetadata>;
    for (const key of ['schemaVersion', 'modelVersion', 'lottery', 'engine', 'createdAt', 'trainedAt', 'sourceDatasetHash'] as const) {
        if (typeof metadata[key] !== 'string' || !metadata[key]?.trim()) {
            throw new Error(`[WeightMetadata] Campo obrigatório ausente ou inválido: ${key}.`);
        }
    }
    if (metadata.schemaVersion !== '2.3.0' && metadata.schemaVersion !== '2.4.0' && metadata.schemaVersion !== '2.5.0') {
        throw new Error('[WeightMetadata] schemaVersion deve ser 2.3.0/2.4.0 (históricos) ou 2.5.0 (gates CP-6R.2).');
    }
    if (!validIsoTimestamp(metadata.createdAt) || !validIsoTimestamp(metadata.trainedAt)) {
        throw new Error('[WeightMetadata] createdAt e trainedAt devem ser timestamps ISO-8601 válidos.');
    }
    if (!/^[a-f0-9]{64}$/i.test(metadata.sourceDatasetHash!)) {
        throw new Error('[WeightMetadata] sourceDatasetHash deve ser SHA-256 hexadecimal.');
    }
    if (!validIsoDate(metadata.sourceDatasetAsOf)) {
        throw new Error('[WeightMetadata] sourceDatasetAsOf deve ser uma data válida YYYY-MM-DD.');
    }
    if (metadata.dimension !== undefined && (typeof metadata.dimension !== 'string' || !/^[a-z0-9-]+$/i.test(metadata.dimension))) {
        throw new Error('[WeightMetadata] dimension deve ser identificador canônico.');
    }
    if (metadata.lottery === 'supersete' && !/^C[1-7]$/.test(metadata.dimension ?? '')) throw new Error('[WeightMetadata] Super Sete exige dimension C1..C7.');
    if (metadata.monthlyFilter !== undefined) throw new Error('[WeightMetadata] Filtros mensais foram desativados; metadados operacionais aceitam somente os seis períodos canônicos.');
    if (metadata.lottery !== 'supersete' && /^C[1-7]$/.test(metadata.dimension ?? '')) throw new Error('[WeightMetadata] Dimensão C1..C7 só pode ser usada por Super Sete.');
    if (metadata.lottery === 'duplasena' && metadata.drawNumber !== 1 && metadata.drawNumber !== 2) {
        throw new Error('[WeightMetadata] Dupla Sena exige drawNumber 1 ou 2.');
    }
    if (metadata.lottery !== 'duplasena' && metadata.drawNumber !== undefined) {
        throw new Error('[WeightMetadata] drawNumber só pode ser informado para Dupla Sena.');
    }
    if (!isPeriodKey(metadata.period)) {
        throw new Error(`[WeightMetadata] Período inválido: ${String(metadata.period)}.`);
    }
    if (!Number.isInteger(metadata.datasetDraws) || metadata.datasetDraws! < 2) {
        throw new Error('[WeightMetadata] datasetDraws deve ser inteiro >= 2.');
    }
    if (!['candidate', 'approved', 'rejected'].includes(String(metadata.status))) {
        throw new Error(`[WeightMetadata] Estado de aprovação inválido: ${String(metadata.status)}.`);
    }

    for (const [name, window] of [
        ['trainingWindow', metadata.trainingWindow],
        ['validation', metadata.validation]
    ] as const) {
        if (!window || !validIsoDate(window.startDate) || !validIsoDate(window.endDate) ||
            window.endDate < window.startDate || !Number.isInteger(window.draws) || window.draws < 1) {
            throw new Error(`[WeightMetadata] Janela inválida: ${name}.`);
        }
    }

    const trainingWindow = metadata.trainingWindow!;
    const validationWindow = metadata.validation!;
    if (trainingWindow.endDate >= validationWindow.startDate) {
        throw new Error('[WeightMetadata] A janela de treinamento deve terminar antes da validação.');
    }
    if (trainingWindow.draws + validationWindow.draws !== metadata.datasetDraws!) {
        throw new Error('[WeightMetadata] As janelas de treino e validação devem particionar exatamente o dataset.');
    }
    if (metadata.sourceDatasetAsOf < validationWindow.endDate) {
        throw new Error('[WeightMetadata] sourceDatasetAsOf não pode anteceder o fim da validação.');
    }

    const metrics = validationWindow.metrics;
    if (
        !metrics ||
        !Number.isInteger(metrics.evaluatedDraws) || metrics.evaluatedDraws < 1 ||
        !Number.isFinite(metrics.modelScore) ||
        !Number.isFinite(metrics.baselineScore) ||
        !Number.isFinite(metrics.improvementPercent) ||
        typeof metrics.metricName !== 'string' || !metrics.metricName.trim()
    ) {
        throw new Error('[WeightMetadata] Métricas de validação ausentes ou inválidas.');
    }
    if (metrics.evaluatedDraws !== validationWindow.draws) {
        throw new Error('[WeightMetadata] evaluatedDraws deve corresponder à quantidade de concursos validados.');
    }

    if (!metadata.weights || typeof metadata.weights !== 'object' || Array.isArray(metadata.weights)) {
        throw new Error('[WeightMetadata] weights deve ser um objeto de fatores numéricos.');
    }
    const entries = Object.entries(metadata.weights);
    if (entries.length === 0) throw new Error('[WeightMetadata] O arquivo não contém pesos.');
    for (const [factor, weight] of entries) {
        if (!factor.trim() || !Number.isFinite(weight) || weight < 0) {
            throw new Error(`[WeightMetadata] Peso inválido em "${factor}".`);
        }
    }

    if (metadata.status === 'approved') {
        if (metadata.schemaVersion === '2.5.0') {
            if (!metadata.promotionAuthorization) throw new Error('[WeightMetadata] Publicação v2.5.0 exige promotionAuthorization.');
            HumanPromotionAuthorizationProtocol.verify(metadata.promotionAuthorization);
            if (metadata.promotionAuthorization.schemaVersion !== '1.2.0') throw new Error('[WeightMetadata] Metadados v2.5.0 exigem autorização humana schema 1.2.0.');
            const authorization = metadata.promotionAuthorization;
            const expectedKey = metadata.lottery === 'duplasena'
                ? `${metadata.lottery}|${metadata.period}|${metadata.engine}|${metadata.drawNumber}`
                : metadata.lottery === 'supersete'
                    ? `${metadata.lottery}|${metadata.period}|${metadata.engine}|${metadata.dimension}${metadata.monthlyFilter ? `|${metadata.monthlyFilter}` : ''}`
                    : `${metadata.lottery}|${metadata.period}|${metadata.engine}`;
            if (authorization.status !== 'approved' || authorization.publicationAllowed !== true || authorization.engineActivationAllowed !== false) {
                throw new Error('[WeightMetadata] Autorização humana não permite publicação ou não está aprovada.');
            }
            const authorizationKey = authorization.stabilityDecision.lottery === 'duplasena'
                ? `${authorization.stabilityDecision.lottery}|${authorization.stabilityDecision.period}|${authorization.stabilityDecision.engine}|${authorization.stabilityDecision.drawNumber}`
                : authorization.stabilityDecision.lottery === 'supersete'
                    ? `${authorization.stabilityDecision.lottery}|${authorization.stabilityDecision.period}|${authorization.stabilityDecision.engine}|${authorization.stabilityDecision.column}${authorization.stabilityDecision.monthlyFilter ? `|${authorization.stabilityDecision.monthlyFilter}` : ''}`
                    : `${authorization.stabilityDecision.lottery}|${authorization.stabilityDecision.period}|${authorization.stabilityDecision.engine}`;
            if (authorizationKey !== expectedKey) {
                throw new Error('[WeightMetadata] Autorização humana pertence a outra loteria/período/engine.');
            }
            const confirmatoryFamilyTarget = authorization.stabilityDecision.multiplicity.familyEvidence?.preRegisteredFamily.hypotheses.find(item => item.key === expectedKey);
            const exploratoryFamilyTarget = metadata.promotionEvidence?.hypothesisFamily.hypotheses.find(item => item.key === expectedKey);
            if (!confirmatoryFamilyTarget || confirmatoryFamilyTarget.datasetHash !== metadata.sourceDatasetHash ||
                !exploratoryFamilyTarget || exploratoryFamilyTarget.datasetHash !== metadata.sourceDatasetHash) {
                throw new Error('[WeightMetadata] As famílias confirmatória e exploratória não identificam o dataset exato deste modelo.');
            }
            const canonicalBaseline = (value: unknown) => JSON.stringify(value && typeof value === 'object' ? {
                populationSize: (value as Record<string, unknown>).populationSize,
                drawnNumbers: (value as Record<string, unknown>).drawnNumbers,
                selectedNumbers: (value as Record<string, unknown>).selectedNumbers,
                exactCalculationMaxDraws: (value as Record<string, unknown>).exactCalculationMaxDraws ?? 300
            } : null);
            if (canonicalBaseline(confirmatoryFamilyTarget.chanceBaseline) !== canonicalBaseline(exploratoryFamilyTarget.chanceBaseline)) {
                throw new Error('[WeightMetadata] O baseline confirmatório diverge do baseline exploratório do mesmo dataset.');
            }
            const confirmatoryFamily = authorization.stabilityDecision.multiplicity.familyEvidence;
            if (!confirmatoryFamily) throw new Error('[WeightMetadata] Autorização humana não contém família Holm verificável.');
            const oosEvidence = getVerifiedHolmOosEvidence(confirmatoryFamily, expectedKey);
            verifyConfirmatoryOosEvidence(oosEvidence);
            const oosMismatches: string[] = [];
            if (oosEvidence.fullDatasetHash !== metadata.sourceDatasetHash) oosMismatches.push('dataset');
            if (oosEvidence.metricProvenance.gamesPerDraw !== 1) oosMismatches.push('gamesPerDraw');
            if (fingerprintDataset(oosEvidence.candidateWeights) !== fingerprintDataset(metadata.weights)) oosMismatches.push('weights');
            if (Math.abs(oosEvidence.baselineResult.pValue - (metadata.promotionEvidence?.pValueRaw ?? Number.NaN)) > 1e-12) oosMismatches.push('pValueRaw');
            if (Math.abs(oosEvidence.baselineResult.liftPerDraw - (metadata.promotionEvidence?.liftPerDraw ?? Number.NaN)) > 1e-12) oosMismatches.push('liftPerDraw');
            if (oosEvidence.observations.length !== validationWindow.draws) oosMismatches.push('drawCount');
            if (oosEvidence.observations[0]?.date !== validationWindow.startDate) oosMismatches.push('startDate');
            if (oosEvidence.observations[oosEvidence.observations.length - 1]?.date !== validationWindow.endDate) oosMismatches.push('endDate');
            if (authorization.stabilityDecision.bootstrap.sourceEvidenceHash !== oosEvidence.evidenceHash) oosMismatches.push('bootstrapSource');
            if (authorization.stabilityDecision.bootstrap.comparatorFingerprint !== hypergeometricComparatorFingerprint(oosEvidence.baselineConfig)) oosMismatches.push('bootstrapComparator');
            if (oosMismatches.length > 0) {
                throw new Error(`[WeightMetadata] Evidência OOS confirmatória diverge dos pesos, dataset, métricas ou Bootstrap autorizados: ${oosMismatches.join(', ')}.`);
            }
            if (confirmatoryFamily.familyId !== metadata.promotionEvidence?.hypothesisFamily.familyId ||
                confirmatoryFamily.preRegisteredFamily.familyHash !== metadata.promotionEvidence?.hypothesisFamily.familyHash) {
                throw new Error('[WeightMetadata] Família Holm da autorização diverge da família anexada aos metadados.');
            }
            const expectedModelHash = fingerprintDataset({ lottery: metadata.lottery, period: metadata.period, engine: metadata.engine, ...(metadata.drawNumber === undefined ? {} : { drawNumber: metadata.drawNumber }), ...(metadata.lottery === 'supersete' ? { column: metadata.dimension } : {}), ...(metadata.monthlyFilter ? { monthlyFilter: metadata.monthlyFilter } : {}), weights: metadata.weights });
            if (authorization.stabilityDecision.windows.length === 0 || authorization.stabilityDecision.windows.some(window => window.modelHash !== expectedModelHash)) {
                throw new Error('[WeightMetadata] Autorização humana não está vinculada ao hash dos pesos publicados.');
            }
            if (authorization.stabilityDecision.windows.length !== metadata.promotionEvidence?.windows.length ||
                authorization.stabilityDecision.windows.some((window, index) => {
                    const evidenceWindow = metadata.promotionEvidence!.windows[index];
                    return window.startDate !== evidenceWindow.startDate || window.endDate !== evidenceWindow.endDate ||
                        window.evaluatedDraws !== evidenceWindow.evaluatedDraws || window.datasetHash !== evidenceWindow.datasetHash ||
                        window.modelHash !== evidenceWindow.modelHash;
                })) {
                throw new Error('[WeightMetadata] Janelas da autorização humana divergem das janelas anexadas aos metadados.');
            }
        } else if (metadata.schemaVersion === '2.4.0') {

            if (!metadata.promotionAuthorization) throw new Error('[WeightMetadata] Registro histórico v2.4.0 exige autorização humana histórica.');
            HumanPromotionAuthorizationProtocol.verify(metadata.promotionAuthorization);
            if (metadata.promotionAuthorization.schemaVersion !== '1.0.0' && metadata.promotionAuthorization.schemaVersion !== '1.1.0') throw new Error('[WeightMetadata] Metadados históricos v2.4.0 exigem autorização legada 1.0/1.1.');
            const authorization = metadata.promotionAuthorization;
            const expectedKey = metadata.lottery === 'duplasena'
                ? `${metadata.lottery}|${metadata.period}|${metadata.engine}|${metadata.drawNumber}`
                : metadata.lottery === 'supersete'
                    ? `${metadata.lottery}|${metadata.period}|${metadata.engine}|${metadata.dimension}${metadata.monthlyFilter ? `|${metadata.monthlyFilter}` : ''}`
                    : `${metadata.lottery}|${metadata.period}|${metadata.engine}`;
            if (authorization.status !== 'approved' || authorization.publicationAllowed !== true || authorization.engineActivationAllowed !== false) {
                throw new Error('[WeightMetadata] Autorização humana não permite publicação ou não está aprovada.');
            }
            const authorizationKey = authorization.stabilityDecision.lottery === 'duplasena'
                ? `${authorization.stabilityDecision.lottery}|${authorization.stabilityDecision.period}|${authorization.stabilityDecision.engine}|${authorization.stabilityDecision.drawNumber}`
                : authorization.stabilityDecision.lottery === 'supersete'
                    ? `${authorization.stabilityDecision.lottery}|${authorization.stabilityDecision.period}|${authorization.stabilityDecision.engine}|${authorization.stabilityDecision.column}${authorization.stabilityDecision.monthlyFilter ? `|${authorization.stabilityDecision.monthlyFilter}` : ''}`
                    : `${authorization.stabilityDecision.lottery}|${authorization.stabilityDecision.period}|${authorization.stabilityDecision.engine}`;
            if (authorizationKey !== expectedKey) {
                throw new Error('[WeightMetadata] Autorização humana pertence a outra loteria/período/engine.');
            }
            const confirmatoryFamilyTarget = authorization.stabilityDecision.multiplicity.familyEvidence?.preRegisteredFamily.hypotheses.find(item => item.key === expectedKey);
            const exploratoryFamilyTarget = metadata.promotionEvidence?.hypothesisFamily.hypotheses.find(item => item.key === expectedKey);
            if (!confirmatoryFamilyTarget || confirmatoryFamilyTarget.datasetHash !== metadata.sourceDatasetHash ||
                !exploratoryFamilyTarget || exploratoryFamilyTarget.datasetHash !== metadata.sourceDatasetHash) {
                throw new Error('[WeightMetadata] As famílias confirmatória e exploratória não identificam o dataset exato deste modelo.');
            }
            const canonicalBaseline = (value: unknown) => JSON.stringify(value && typeof value === 'object' ? {
                populationSize: (value as Record<string, unknown>).populationSize,
                drawnNumbers: (value as Record<string, unknown>).drawnNumbers,
                selectedNumbers: (value as Record<string, unknown>).selectedNumbers,
                exactCalculationMaxDraws: (value as Record<string, unknown>).exactCalculationMaxDraws ?? 300
            } : null);
            if (canonicalBaseline(confirmatoryFamilyTarget.chanceBaseline) !== canonicalBaseline(exploratoryFamilyTarget.chanceBaseline)) {
                throw new Error('[WeightMetadata] O baseline confirmatório diverge do baseline exploratório do mesmo dataset.');
            }
            const expectedModelHash = fingerprintDataset({ lottery: metadata.lottery, period: metadata.period, engine: metadata.engine, ...(metadata.drawNumber === undefined ? {} : { drawNumber: metadata.drawNumber }), ...(metadata.lottery === 'supersete' ? { column: metadata.dimension } : {}), ...(metadata.monthlyFilter ? { monthlyFilter: metadata.monthlyFilter } : {}), weights: metadata.weights });
            if (authorization.stabilityDecision.windows.length === 0 || authorization.stabilityDecision.windows.some(window => window.modelHash !== expectedModelHash)) {
                throw new Error('[WeightMetadata] Autorização humana não está vinculada ao hash dos pesos publicados.');
            }
            if (authorization.stabilityDecision.windows.length !== metadata.promotionEvidence?.windows.length ||
                authorization.stabilityDecision.windows.some((window, index) => {
                    const evidenceWindow = metadata.promotionEvidence!.windows[index];
                    return window.startDate !== evidenceWindow.startDate || window.endDate !== evidenceWindow.endDate ||
                        (window as unknown as { draws: number }).draws !== evidenceWindow.evaluatedDraws || window.datasetHash !== evidenceWindow.datasetHash ||
                        window.modelHash !== evidenceWindow.modelHash;
                })) {
                throw new Error('[WeightMetadata] Janelas da autorização humana divergem das janelas anexadas aos metadados.');
            }
        
        } else if (metadata.promotionAuthorization) {
            throw new Error('[WeightMetadata] Metadados históricos v2.3.0 não podem carregar autorização CP-6.');
        }
        if (!metadata.promotionEvidence) {
            throw new Error('[WeightMetadata] Modelo aprovado exige promotionEvidence.');
        }
        verifyFrozenHypothesisFamily(metadata.promotionEvidence.hypothesisFamily);
        const chance = metadata.promotionEvidence.chanceBaseline;
        if (chance.evaluatedDraws !== validationWindow.draws) {
            throw new Error('[WeightMetadata] O baseline hipergeométrico deve cobrir exatamente a janela de validação.');
        }
        if (metadata.schemaVersion === '2.4.0' || metadata.schemaVersion === '2.5.0') {
            // BY/FDR é preservado e recalculado apenas como diagnóstico exploratório.
            StatisticalApprovalGate.assertEvidenceIntegrity(metadata.promotionEvidence);
        } else {
            // Compatibilidade histórica: registros v2.3.0 mantêm a regra antiga, sem nova publicação.
            StatisticalApprovalGate.assertPromotable(metadata.promotionEvidence);
        }
        const targetHypothesisKey = metadata.lottery === 'duplasena'
            ? `${metadata.lottery}|${metadata.period}|${metadata.engine}|${metadata.drawNumber}`
            : metadata.lottery === 'supersete'
                ? `${metadata.lottery}|${metadata.period}|${metadata.engine}|${metadata.dimension}${metadata.monthlyFilter ? `|${metadata.monthlyFilter}` : ''}`
                : `${metadata.lottery}|${metadata.period}|${metadata.engine}`;
        const targetHypothesis = metadata.promotionEvidence.hypothesisFamily.hypotheses.find(
            item => item.key === targetHypothesisKey
        );
        if (!targetHypothesis || targetHypothesis.datasetHash !== metadata.sourceDatasetHash) {
            throw new Error('[WeightMetadata] A hipótese publicada não corresponde à identidade e ao hash do dataset do modelo.');
        }
        if (
            Math.abs(metrics.modelScore - chance.observedMeanHits) > 1e-10 ||
            Math.abs(metrics.baselineScore - chance.expectedMeanHits) > 1e-10 ||
            Math.abs(metrics.improvementPercent - chance.liftPercent) > 1e-8 ||
            metrics.metricName !== 'mean_hits_vs_hypergeometric_null'
        ) {
            throw new Error('[WeightMetadata] As métricas publicadas divergem da evidência hipergeométrica recalculada.');
        }
        const expectedModelHash = fingerprintDataset({
            lottery: metadata.lottery, period: metadata.period, engine: metadata.engine, ...(metadata.drawNumber === undefined ? {} : { drawNumber: metadata.drawNumber }), ...(metadata.lottery === 'supersete' ? { column: metadata.dimension } : {}), ...(metadata.monthlyFilter ? { monthlyFilter: metadata.monthlyFilter } : {}), weights: metadata.weights
        });
        if (metadata.promotionEvidence.windows.some(window => window.modelHash !== expectedModelHash)) {
            throw new Error('[WeightMetadata] As janelas de estabilidade não correspondem aos pesos e à identidade deste modelo.');
        }
        const validationStart = validationWindow.startDate;
        const validationEnd = validationWindow.endDate;
        if (metadata.promotionEvidence.windows.some(window =>
            window.startDate < validationStart || window.endDate > validationEnd
        )) {
            throw new Error('[WeightMetadata] As janelas de estabilidade devem estar dentro da janela de validação registrada.');
        }
        const stabilityDraws = metadata.promotionEvidence.windows.reduce(
            (sum, window) => sum + window.evaluatedDraws, 0
        );
        if (stabilityDraws !== validationWindow.draws) {
            throw new Error('[WeightMetadata] A soma das janelas de estabilidade deve corresponder aos concursos de validação.');
        }
    }
}
