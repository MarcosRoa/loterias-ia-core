// ============================================
// CAMINHO: src/ai/services/StatisticalApprovalGate.ts
// DATA: 10/11/2026
// MOTIVO: Revalidar baseline, FDR e histogramas das janelas antes de permitir a promoção de pesos.
// ============================================
// IMPLEMENTA:
// - Ajuste Benjamini-Yekutieli (FDR) dos p-values de uma família de hipóteses.
// - Avaliação unilateral contra baseline probabilístico declarado.
// - Exigência de lift positivo e estabilidade em janelas temporais não sobrepostas.
// - Bloqueio de promoção quando falta evidência, mesmo que a campanha tenha sido concluída.
// ============================================

import { HypergeometricBaseline, HypergeometricBaselineResult } from './HypergeometricBaseline';
import { FrozenHypothesisFamilyManifest, verifyFrozenHypothesisFamily } from './HypothesisFamilyStore';

export interface PValueHypothesis {
    key: string;
    pValue: number;
}

export interface AdjustedPValue {
    key: string;
    pValue: number;
    adjustedPValue: number;
    rank: number;
    familySize: number;
}

export interface StabilityWindowEvidence {
    startDate: string;
    endDate: string;
    datasetHash: string;
    modelHash: string;
    evaluatedDraws: number;
    meanHits: number;
    expectedMeanHits: number;
    liftPerDraw: number;
    /** Histograma de scores da janela, revalidado contra a distribuição nula. */
    scoreHistogram: Record<string, number>;
}

export interface WeightPromotionEvidence {
    evaluationProtocol: 'expanding-window';
    baselineMethod: 'hypergeometric';
    chanceBaseline: HypergeometricBaselineResult;
    hypothesisKey: string;
    /** Família completa usada no ajuste FDR desta campanha pré-definida. */
    hypotheses: PValueHypothesis[];
    /** Manifesto imutável congelado antes do treinamento; vincula escopo, datasets e baselines. */
    hypothesisFamily: FrozenHypothesisFamilyManifest;
    pValueRaw: number;
    pValueAdjusted: number;
    alpha: number;
    correctionMethod: 'benjamini-yekutieli';
    correctionFamilySize: number;
    liftPerDraw: number;
    windows: StabilityWindowEvidence[];
    minimumStabilityWindows: number;
    /** Piso operacional de amostras por janela; não substitui o teste de potência estatística. */
    minimumStabilityDrawsPerWindow?: number;
}

export interface PromotionAssessment {
    eligible: boolean;
    hypothesisKey: string;
    hypotheses: PValueHypothesis[];
    /** Presente somente quando o pipeline recebeu um manifesto pré-registrado. */
    hypothesisFamily?: FrozenHypothesisFamilyManifest;
    pValueRaw: number | null;
    pValueAdjusted: number | null;
    alpha: number;
    correctionFamilySize: number;
    liftPerDraw: number | null;
    windowsEvaluated: number;
    positiveWindows: number;
    requiredWindows: number;
    reasons: string[];
}

function validateProbability(value: number, field: string): void {
    if (!Number.isFinite(value) || value < 0 || value > 1) {
        throw new Error(`[StatisticalApprovalGate] ${field} deve estar entre 0 e 1.`);
    }
}

function parseIsoDate(value: string, field: string): number {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new Error(`[StatisticalApprovalGate] ${field} deve usar YYYY-MM-DD.`);
    }
    const timestamp = Date.parse(`${value}T00:00:00.000Z`);
    if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value) {
        throw new Error(`[StatisticalApprovalGate] ${field} contém data inválida.`);
    }
    return timestamp;
}

export class StatisticalApprovalGate {
    static ajustarBenjaminiYekutieli(hypotheses: readonly PValueHypothesis[]): AdjustedPValue[] {
        if (!Array.isArray(hypotheses)) {
            throw new Error('[StatisticalApprovalGate] hypotheses deve ser uma lista.');
        }
        const seen = new Set<string>();
        const sorted = hypotheses.map(item => {
            if (!item || typeof item.key !== 'string' || !item.key.trim()) {
                throw new Error('[StatisticalApprovalGate] Cada hipótese precisa de uma chave.');
            }
            if (seen.has(item.key)) {
                throw new Error(`[StatisticalApprovalGate] Hipótese duplicada: ${item.key}.`);
            }
            seen.add(item.key);
            validateProbability(item.pValue, `pValue(${item.key})`);
            return { key: item.key, pValue: item.pValue };
        }).sort((a, b) => a.pValue - b.pValue || a.key.localeCompare(b.key));

        const familySize = sorted.length;
        const dependenceCorrection = Array.from({ length: familySize }, (_, index) => 1 / (index + 1))
            .reduce((sum, value) => sum + value, 0);
        const adjusted = new Array<number>(familySize);
        let runningMinimum = 1;
        for (let index = familySize - 1; index >= 0; index -= 1) {
            const rank = index + 1;
            // Benjamini–Yekutieli controla FDR mesmo sob dependência arbitrária entre hipóteses.
            const candidate = Math.min(1, sorted[index].pValue * familySize * dependenceCorrection / rank);
            runningMinimum = Math.min(runningMinimum, candidate);
            adjusted[index] = runningMinimum;
        }

        return sorted.map((item, index) => ({
            ...item,
            adjustedPValue: adjusted[index],
            rank: index + 1,
            familySize
        }));
    }

    static assess(input: {
        hypothesisKey: string;
        hypotheses: readonly PValueHypothesis[];
        pValueRaw: number | null;
        pValueAdjusted: number | null;
        alpha?: number;
        correctionFamilySize: number;
        liftPerDraw: number | null;
        windows: readonly StabilityWindowEvidence[];
        minimumStabilityWindows?: number;
        minimumStabilityDrawsPerWindow?: number;
        hypothesisFamily?: FrozenHypothesisFamilyManifest;
    }): PromotionAssessment {
        const alpha = input.alpha ?? 0.05;
        const requiredWindows = input.minimumStabilityWindows ?? 3;
        const requiredDrawsPerWindow = input.minimumStabilityDrawsPerWindow ?? 10;
        validateProbability(alpha, 'alpha');
        if (!Number.isInteger(input.correctionFamilySize) || input.correctionFamilySize < 0) {
            throw new Error('[StatisticalApprovalGate] correctionFamilySize inválido.');
        }
        if (!Number.isInteger(requiredWindows) || requiredWindows < 3) {
            throw new Error('[StatisticalApprovalGate] minimumStabilityWindows não pode ser menor que 3.');
        }
        if (!Number.isInteger(requiredDrawsPerWindow) || requiredDrawsPerWindow < 1) {
            throw new Error('[StatisticalApprovalGate] minimumStabilityDrawsPerWindow deve ser inteiro positivo.');
        }

        const reasons: string[] = [];
        const hypotheses = [...(input.hypotheses ?? [])].map(item => ({ ...item }));
        let hypothesisFamily: FrozenHypothesisFamilyManifest | undefined;
        if (input.hypothesisFamily) {
            verifyFrozenHypothesisFamily(input.hypothesisFamily);
            const declaredKeys = input.hypothesisFamily.hypotheses.map(item => item.key).sort();
            const assessedKeys = hypotheses.map(item => item.key).sort();
            if (declaredKeys.length !== assessedKeys.length || declaredKeys.some((key, index) => key !== assessedKeys[index])) {
                reasons.push('A família FDR avaliada não corresponde ao manifesto congelado antes do treinamento.');
            } else {
                hypothesisFamily = JSON.parse(JSON.stringify(input.hypothesisFamily)) as FrozenHypothesisFamilyManifest;
            }
        }
        if (typeof input.hypothesisKey !== 'string' || !input.hypothesisKey.trim()) {
            reasons.push('A hipótese avaliada não possui chave estável.');
        }
        if (input.pValueRaw === null || input.pValueAdjusted === null) {
            reasons.push('Não existe avaliação estatística contra o baseline do acaso.');
        } else {
            validateProbability(input.pValueRaw, 'pValueRaw');
            validateProbability(input.pValueAdjusted, 'pValueAdjusted');
            if (input.pValueAdjusted > alpha) {
                reasons.push(`p-value ajustado (${input.pValueAdjusted.toFixed(6)}) acima do alfa (${alpha}).`);
            }
            if (hypotheses.length !== input.correctionFamilySize) {
                reasons.push('A família de hipóteses não corresponde ao tamanho declarado para a correção FDR.');
            } else {
                const ownHypothesis = hypotheses.find(item => item.key === input.hypothesisKey);
                if (!ownHypothesis || Math.abs(ownHypothesis.pValue - input.pValueRaw) > 1e-12) {
                    reasons.push('O p-value bruto não corresponde à hipótese identificada na família FDR.');
                } else {
                    const recomputed = this.ajustarBenjaminiYekutieli(hypotheses)
                        .find(item => item.key === input.hypothesisKey);
                    if (!recomputed || Math.abs(recomputed.adjustedPValue - input.pValueAdjusted) > 1e-12) {
                        reasons.push('O p-value ajustado não corresponde à correção Benjamini-Yekutieli da família registrada.');
                    }
                }
            }
        }
        if (input.liftPerDraw === null || !Number.isFinite(input.liftPerDraw) || input.liftPerDraw <= 0) {
            reasons.push('O lift médio sobre o acaso não é positivo.');
        }
        if (input.correctionFamilySize < 1) {
            reasons.push('A família de hipóteses corrigida está vazia.');
        }

        const windows = [...(input.windows ?? [])];
        let positiveWindows = 0;
        const windowHashes = new Set<string>();
        const modelHashes = new Set<string>();
        let previousEnd = Number.NEGATIVE_INFINITY;
        for (let index = 0; index < windows.length; index += 1) {
            const window = windows[index];
            const start = parseIsoDate(window.startDate, `windows[${index}].startDate`);
            const end = parseIsoDate(window.endDate, `windows[${index}].endDate`);
            if (end < start) {
                throw new Error(`[StatisticalApprovalGate] Janela ${index + 1} termina antes de começar.`);
            }
            if (start <= previousEnd) {
                throw new Error('[StatisticalApprovalGate] As janelas de estabilidade devem ser cronológicas e não sobrepostas.');
            }
            previousEnd = end;
            if (!/^[a-f0-9]{64}$/i.test(window.datasetHash) || windowHashes.has(window.datasetHash)) {
                throw new Error('[StatisticalApprovalGate] Cada janela deve ter hash SHA-256 único.');
            }
            windowHashes.add(window.datasetHash);
            if (!/^[a-f0-9]{64}$/i.test(window.modelHash)) {
                throw new Error('[StatisticalApprovalGate] Cada janela deve identificar o hash do modelo.');
            }
            modelHashes.add(window.modelHash);
            if (!Number.isInteger(window.evaluatedDraws) || window.evaluatedDraws < 1 ||
                !Number.isFinite(window.meanHits) || !Number.isFinite(window.expectedMeanHits) ||
                !Number.isFinite(window.liftPerDraw) ||
                !window.scoreHistogram || typeof window.scoreHistogram !== 'object' || Array.isArray(window.scoreHistogram) ||
                Math.abs((window.meanHits - window.expectedMeanHits) - window.liftPerDraw) > 1e-8) {
                throw new Error(`[StatisticalApprovalGate] Evidência inválida na janela ${index + 1}.`);
            }
            if (window.evaluatedDraws < requiredDrawsPerWindow) {
                reasons.push(`Janela ${index + 1} possui ${window.evaluatedDraws} concursos; mínimo operacional exigido ${requiredDrawsPerWindow}.`);
            }
            if (window.liftPerDraw > 0) positiveWindows += 1;
        }

        if (modelHashes.size > 1) {
            reasons.push('As janelas de estabilidade não pertencem à mesma versão de modelo.');
        }
        if (windows.length > 0 && input.liftPerDraw !== null) {
            const totalDraws = windows.reduce((sum, window) => sum + window.evaluatedDraws, 0);
            const weightedLift = totalDraws > 0
                ? windows.reduce((sum, window) => sum + window.liftPerDraw * window.evaluatedDraws, 0) / totalDraws
                : Number.NaN;
            if (!Number.isFinite(weightedLift) || Math.abs(weightedLift - input.liftPerDraw) > 1e-8) {
                reasons.push('O lift agregado não corresponde à média ponderada das janelas de estabilidade.');
            }
        }
        if (windows.length < requiredWindows) {
            reasons.push(`Estabilidade insuficiente: ${windows.length}/${requiredWindows} janelas não sobrepostas.`);
        }
        if (positiveWindows < requiredWindows) {
            reasons.push(`Lift positivo em ${positiveWindows}/${requiredWindows} janelas; todas as janelas mínimas devem ser positivas.`);
        }

        return {
            eligible: reasons.length === 0,
            hypothesisKey: input.hypothesisKey,
            hypotheses,
            hypothesisFamily,
            pValueRaw: input.pValueRaw,
            pValueAdjusted: input.pValueAdjusted,
            alpha,
            correctionFamilySize: input.correctionFamilySize,
            liftPerDraw: input.liftPerDraw,
            windowsEvaluated: windows.length,
            positiveWindows,
            requiredWindows,
            reasons
        };
    }

    /**
     * Revalida a evidência legada e a estatística BY como diagnóstico exploratório,
     * sem transformar significância FDR em gate confirmatório de publicação.
     */
    static assertEvidenceIntegrity(evidence: WeightPromotionEvidence): void {
        if (!evidence || evidence.evaluationProtocol !== 'expanding-window' || evidence.baselineMethod !== 'hypergeometric' ||
            evidence.correctionMethod !== 'benjamini-yekutieli' || !Array.isArray(evidence.hypotheses) ||
            !evidence.hypothesisFamily || !Array.isArray(evidence.windows) || evidence.windows.length < 1) {
            throw new Error('[StatisticalApprovalGate] Evidência diagnóstica incompleta ou protocolo não suportado.');
        }
        verifyFrozenHypothesisFamily(evidence.hypothesisFamily);
        const frozenKeys = evidence.hypothesisFamily.hypotheses.map(item => item.key).sort();
        const evidenceKeys = evidence.hypotheses.map(item => item.key).sort();
        if (frozenKeys.length !== evidenceKeys.length || frozenKeys.some((key, index) => key !== evidenceKeys[index])) {
            throw new Error('[StatisticalApprovalGate] A família exploratória não corresponde ao manifesto congelado.');
        }
        const target = evidence.hypothesisFamily.hypotheses.find(item => item.key === evidence.hypothesisKey);
        if (!target) throw new Error('[StatisticalApprovalGate] Hipótese-alvo ausente do manifesto congelado.');
        const canonical = (config: NonNullable<typeof evidence.chanceBaseline.config>) => JSON.stringify({
            populationSize: config.populationSize, drawnNumbers: config.drawnNumbers,
            selectedNumbers: config.selectedNumbers, exactCalculationMaxDraws: config.exactCalculationMaxDraws ?? 300
        });
        if (canonical(target.chanceBaseline) !== canonical(evidence.chanceBaseline.config) || evidence.chanceBaseline.tail !== 'greater') {
            throw new Error('[StatisticalApprovalGate] Configuração do baseline diverge do manifesto congelado.');
        }
        const baseline = HypergeometricBaseline.avaliarHistograma(evidence.chanceBaseline.scoreHistogram, evidence.chanceBaseline.config);
        for (const field of ['evaluatedDraws','observedTotalHits','observedMeanHits','expectedMeanHits','variancePerDraw','standardErrorOfMean','liftPerDraw','liftPercent','zScore','pValue'] as const) {
            const a = evidence.chanceBaseline[field], b = baseline[field];
            if (typeof a !== 'number' || typeof b !== 'number' || Math.abs(a - b) > 1e-10) {
                throw new Error(`[StatisticalApprovalGate] Baseline diagnóstico divergente: ${field}.`);
            }
        }
        if (Math.abs(evidence.pValueRaw - baseline.pValue) > 1e-10 || Math.abs(evidence.liftPerDraw - baseline.liftPerDraw) > 1e-10) {
            throw new Error('[StatisticalApprovalGate] p-value bruto ou lift diverge do baseline recalculado.');
        }
        const by = this.ajustarBenjaminiYekutieli(evidence.hypotheses).find(item => item.key === evidence.hypothesisKey);
        if (!by || Math.abs(by.adjustedPValue - evidence.pValueAdjusted) > 1e-12 ||
            evidence.correctionFamilySize !== evidence.hypotheses.length || evidence.alpha <= 0 || evidence.alpha >= 1) {
            throw new Error('[StatisticalApprovalGate] Diagnóstico exploratório BY inconsistente com a família registrada.');
        }
        for (let index = 0; index < evidence.windows.length; index += 1) {
            const window = evidence.windows[index];
            const result = HypergeometricBaseline.avaliarHistograma(window.scoreHistogram, evidence.chanceBaseline.config);
            if (result.evaluatedDraws !== window.evaluatedDraws || Math.abs(result.observedMeanHits - window.meanHits) > 1e-10 ||
                Math.abs(result.expectedMeanHits - window.expectedMeanHits) > 1e-10 || Math.abs(result.liftPerDraw - window.liftPerDraw) > 1e-10) {
                throw new Error(`[StatisticalApprovalGate] Evidência de histograma incompatível na janela ${index + 1}.`);
            }
        }
    }

    static assertPromotable(evidence: WeightPromotionEvidence): void {
        if (!evidence || evidence.evaluationProtocol !== 'expanding-window' ||
            evidence.baselineMethod !== 'hypergeometric' ||
            evidence.correctionMethod !== 'benjamini-yekutieli' ||
            !Array.isArray(evidence.hypotheses) || typeof evidence.hypothesisKey !== 'string' || !evidence.hypothesisFamily) {
            throw new Error('[StatisticalApprovalGate] Protocolo, baseline ou correção estatística não suportados.');
        }
        verifyFrozenHypothesisFamily(evidence.hypothesisFamily);
        const frozenKeys = evidence.hypothesisFamily.hypotheses.map(item => item.key).sort();
        const evidenceKeys = evidence.hypotheses.map(item => item.key).sort();
        if (frozenKeys.length !== evidenceKeys.length || frozenKeys.some((key, index) => key !== evidenceKeys[index])) {
            throw new Error('[StatisticalApprovalGate] A família FDR não corresponde ao manifesto congelado.');
        }
        const frozenTarget = evidence.hypothesisFamily.hypotheses.find(item => item.key === evidence.hypothesisKey);
        if (!frozenTarget) {
            throw new Error('[StatisticalApprovalGate] A hipótese publicada não está no manifesto congelado.');
        }
        const baselineConfig = evidence.chanceBaseline?.config;
        const canonicalBaselineConfig = (config: NonNullable<typeof baselineConfig>) => JSON.stringify({
            populationSize: config.populationSize,
            drawnNumbers: config.drawnNumbers,
            selectedNumbers: config.selectedNumbers,
            // A omissão é semanticamente igual ao default aplicado por HypergeometricBaseline.
            exactCalculationMaxDraws: config.exactCalculationMaxDraws ?? 300
        });
        if (!baselineConfig || canonicalBaselineConfig(frozenTarget.chanceBaseline) !== canonicalBaselineConfig(baselineConfig)) {
            throw new Error('[StatisticalApprovalGate] O baseline usado diverge do baseline congelado para a hipótese publicada.');
        }
        if (!evidence.chanceBaseline || evidence.chanceBaseline.tail !== 'greater') {
            throw new Error('[StatisticalApprovalGate] Evidência do baseline hipergeométrico ausente ou incompatível.');
        }
        const recomputedBaseline = HypergeometricBaseline.avaliarHistograma(
            evidence.chanceBaseline.scoreHistogram,
            evidence.chanceBaseline.config
        );
        const baselineFields: Array<keyof HypergeometricBaselineResult> = [
            'method', 'evaluatedDraws', 'observedTotalHits', 'observedMeanHits',
            'expectedMeanHits', 'variancePerDraw', 'standardErrorOfMean',
            'liftPerDraw', 'liftPercent', 'zScore', 'pValue'
        ];
        for (const field of baselineFields) {
            const original = evidence.chanceBaseline[field];
            const recomputed = recomputedBaseline[field];
            const matches = typeof original === 'number' && typeof recomputed === 'number'
                ? (Number.isFinite(original) && Number.isFinite(recomputed)
                    ? Math.abs(original - recomputed) <= 1e-10
                    : original === recomputed)
                : original === recomputed;
            if (!matches) {
                throw new Error(`[StatisticalApprovalGate] Campo do baseline não confere com o histograma: ${field}.`);
            }
        }
        if (JSON.stringify(evidence.chanceBaseline.scoreHistogram) !== JSON.stringify(recomputedBaseline.scoreHistogram)) {
            throw new Error('[StatisticalApprovalGate] Histograma do baseline não está em formato canônico.');
        }
        if (Math.abs(evidence.pValueRaw - recomputedBaseline.pValue) > 1e-10 ||
            Math.abs(evidence.liftPerDraw - recomputedBaseline.liftPerDraw) > 1e-10) {
            throw new Error('[StatisticalApprovalGate] O p-value ou lift informado não corresponde ao baseline recalculado.');
        }

        for (let index = 0; index < evidence.windows.length; index += 1) {
            const window = evidence.windows[index];
            const windowBaseline = HypergeometricBaseline.avaliarHistograma(
                window.scoreHistogram,
                evidence.chanceBaseline.config
            );
            if (
                windowBaseline.evaluatedDraws !== window.evaluatedDraws ||
                Math.abs(windowBaseline.observedMeanHits - window.meanHits) > 1e-10 ||
                Math.abs(windowBaseline.expectedMeanHits - window.expectedMeanHits) > 1e-10 ||
                Math.abs(windowBaseline.liftPerDraw - window.liftPerDraw) > 1e-10
            ) {
                throw new Error(`[StatisticalApprovalGate] Histograma ou métricas incompatíveis na janela ${index + 1}.`);
            }
        }

        const assessment = this.assess({
            hypothesisKey: evidence.hypothesisKey,
            hypotheses: evidence.hypotheses,
            pValueRaw: evidence.pValueRaw,
            pValueAdjusted: evidence.pValueAdjusted,
            alpha: evidence.alpha,
            correctionFamilySize: evidence.correctionFamilySize,
            liftPerDraw: evidence.liftPerDraw,
            windows: evidence.windows,
            minimumStabilityWindows: evidence.minimumStabilityWindows,
            minimumStabilityDrawsPerWindow: evidence.minimumStabilityDrawsPerWindow ?? 10,
            hypothesisFamily: evidence.hypothesisFamily
        });
        if (evidence.windows.some(window =>
            Math.abs(window.expectedMeanHits - recomputedBaseline.expectedMeanHits) > 1e-10
        )) {
            throw new Error('[StatisticalApprovalGate] Uma ou mais janelas usam expectativa incompatível com o baseline da modalidade.');
        }
        if (!assessment.eligible) {
            throw new Error(
                '[StatisticalApprovalGate] Pesos não podem ser publicados: ' + assessment.reasons.join(' ')
            );
        }
    }
}

export default StatisticalApprovalGate;
