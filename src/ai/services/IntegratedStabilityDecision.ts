// ============================================
// CAMINHO: src/ai/services/IntegratedStabilityDecision.ts
// DATA: 15/11/2026
// CP-6R.2: CP-6R.2 eleva o envelope para schema 2.0.0 e revalida OOS, Holm, Bootstrap reproduzível, ratificação do delta e partições das três janelas.
// MOTIVO: Integrar os contratos CP-3/CP-4 à avaliação temporal CP-5 sem congelar critérios ainda pendentes.
// ============================================
// IMPLEMENTA:
// - Envelope versionado por loteria × período × engine.
// - Consome evidências de Bootstrap, multiplicidade, delta e janelas sem duplicar seus cálculos.
// - Mantém status explícitos pending/inconclusive/eligible-for-human-review/rejected.
// - Preserva ausência de comparador confirmatório, delta ou critérios numéricos como pendência, nunca como aprovação.
// - Não publica pesos, não aprova engine e não abre holdout.

import { fingerprintDataset } from './DatasetFingerprint';
import { ConfirmatoryHolmEvidence, getVerifiedHolmOosEvidence, getVerifiedHolmTarget, verifyConfirmatoryHolmEvidence } from './ConfirmatoryHolmEvidence';
import { HYPERGEOMETRIC_NULL_COMPARATOR_ID, HYPERGEOMETRIC_NULL_COMPARATOR_VERSION, hypergeometricComparatorFingerprint } from './ConfirmatoryOosEvidence';
import { RatifiedPracticalDeltaDecision, verifyRatifiedPracticalDeltaDecision } from './PracticalEffectDeltaProtocol';
import { partitionThreeStabilityWindows } from './StabilityWindowEvaluator';
import { HypergeometricBaseline } from './HypergeometricBaseline';
import { ConfirmatoryPairedBlockBootstrapResult, PairedBlockBootstrap } from './PairedBlockBootstrap';

export type StabilityDecisionStatus = 'pending' | 'inconclusive' | 'eligible-for-human-review' | 'rejected';
export interface StabilityDecisionInput {
    lottery: string;
    period: string;
    engine: string;
    /** Identidade adicional obrigatória para Dupla Sena. */
    drawNumber?: 1 | 2;
    /** Coluna posicional obrigatória para Super Sete. */
    column?: 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6' | 'C7';
    /** Janela mensal independente da Super Sete; period permanece canônico (all). */
    monthlyFilter?: '1m' | '3m' | '6m';
    evidenceVersion: string;
    comparator: { id: string; version: string; fingerprint: string; role: 'confirmatory' | 'diagnostic' | 'missing' };
    bootstrap: ConfirmatoryPairedBlockBootstrapResult;
    multiplicity: { method: 'holm-bonferroni' | 'benjamini-hochberg' | 'benjamini-yekutieli' | 'missing'; familyId: string | null; adjustedPValue: number | null; familyComplete: boolean; familyEvidence: ConfirmatoryHolmEvidence | null };
    practicalEffect: { delta: number | null; decisionHash: string | null; frozen: boolean; ratified: boolean; ratification: RatifiedPracticalDeltaDecision | null };
    windows: Array<{ startDate: string; endDate: string; evaluatedDraws: number; meanHits: number; expectedMeanHits: number; liftPerDraw: number; scoreHistogram: Record<string, number>; datasetHash: string; modelHash: string }>;
    requiredWindows: number | null;
    minimumDrawsPerWindow: number | null;
    alpha: number | null;
}
export interface StabilityDecisionRecord extends StabilityDecisionInput {
    schemaVersion: '2.0.0';
    status: StabilityDecisionStatus;
    reasons: string[];
    positiveWindows: number;
    decisionHash: string;
    publicationAllowed: false;
    engineActivationAllowed: false;
}

const HASH = /^[a-f0-9]{64}$/i;
function validDate(value: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const time = Date.parse(`${value}T00:00:00.000Z`);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export class IntegratedStabilityDecision {
    static assess(input: StabilityDecisionInput): StabilityDecisionRecord {
        if (!input || !input.lottery?.trim() || !input.period?.trim() || !input.engine?.trim() || !input.evidenceVersion?.trim()) {
            throw new Error('[IntegratedStabilityDecision] Identidade loteria/período/engine/versão é obrigatória.');
        }
        const reasons: string[] = [];
        if (input.comparator.role !== 'confirmatory') reasons.push('Comparador confirmatório ausente ou ainda diagnóstico.');
        if (!input.comparator.id || !input.comparator.version || !HASH.test(input.comparator.fingerprint)) reasons.push('Identidade/fingerprint do comparador incompleto.');
        if (input.bootstrap.status !== 'estimated' || !input.bootstrap.interval) reasons.push('Bootstrap confirmatório não estimável ou intervalo ausente.');
        else if (!Number.isFinite(input.bootstrap.interval.lower) || !Number.isFinite(input.bootstrap.interval.upper) || input.bootstrap.interval.lower > input.bootstrap.interval.upper) throw new Error('[IntegratedStabilityDecision] Intervalo Bootstrap inválido.');
        if (!HASH.test(input.bootstrap.configHash) || !input.bootstrap.method.trim() ||
            !HASH.test(input.bootstrap.sourceEvidenceHash ?? '') || !HASH.test(input.bootstrap.comparatorFingerprint ?? '') ||
            !Number.isFinite(input.bootstrap.observedMeanDifference)) reasons.push('Configuração Bootstrap não está vinculada à evidência OOS e ao comparador confirmatório.');
        if (input.multiplicity.method !== 'holm-bonferroni' || !input.multiplicity.familyId || !input.multiplicity.familyComplete || input.multiplicity.adjustedPValue === null || !input.multiplicity.familyEvidence) {
            reasons.push('Evidência confirmatória global Holm incompleta ou ausente.');
        } else {
            verifyConfirmatoryHolmEvidence(input.multiplicity.familyEvidence);
            const family = input.multiplicity.familyEvidence;
            if (input.lottery === 'duplasena' && input.drawNumber !== 1 && input.drawNumber !== 2) {
                throw new Error('[IntegratedStabilityDecision] Dupla Sena exige drawNumber 1 ou 2.');
            }
            if (input.lottery !== 'duplasena' && input.drawNumber !== undefined) {
                throw new Error('[IntegratedStabilityDecision] drawNumber só é permitido para Dupla Sena.');
            }
            if (input.lottery === 'supersete' && !/^C[1-7]$/.test(input.column ?? '')) throw new Error('[IntegratedStabilityDecision] Super Sete exige coluna C1..C7.');
            if (input.monthlyFilter !== undefined) throw new Error('[IntegratedStabilityDecision] Filtros mensais foram desativados; somente períodos canônicos são aceitos.');
            if (input.lottery !== 'supersete' && input.column !== undefined) throw new Error('[IntegratedStabilityDecision] column só é permitido para Super Sete.');
            if (input.monthlyFilter !== undefined && input.lottery !== 'supersete') throw new Error('[IntegratedStabilityDecision] monthlyFilter só é permitido para Super Sete.');
            const targetKey = input.lottery === 'duplasena'
                ? `${input.lottery}|${input.period}|${input.engine}|${input.drawNumber}`
                : input.lottery === 'supersete'
                    ? `${input.lottery}|${input.period}|${input.engine}|${input.column}${input.monthlyFilter ? `|${input.monthlyFilter}` : ''}`
                    : `${input.lottery}|${input.period}|${input.engine}`;
            const target = getVerifiedHolmTarget(family, targetKey);
            const oosEvidence = getVerifiedHolmOosEvidence(family, targetKey);
            const expectedComparatorFingerprint = hypergeometricComparatorFingerprint(oosEvidence.baselineConfig);
            if (family.familyId !== input.multiplicity.familyId ||
                family.alpha !== input.alpha || target.adjustedPValue !== input.multiplicity.adjustedPValue || !target.significant) {
                reasons.push('Manifesto Holm não corresponde à hipótese-alvo, ao alfa ou ao p-value ajustado registrado.');
            }
            if (oosEvidence.column !== input.column || oosEvidence.fullDatasetHash !== family.preRegisteredFamily.hypotheses.find(item => item.key === targetKey)?.datasetHash ||
                oosEvidence.metricProvenance.gamesPerDraw !== 1 || oosEvidence.metricProvenance.metric !== 'mean-hits-per-game') {
                reasons.push('Evidência OOS não corresponde ao dataset ou à métrica confirmatória registrada.');
            }
            if (input.comparator.id !== HYPERGEOMETRIC_NULL_COMPARATOR_ID ||
                input.comparator.version !== HYPERGEOMETRIC_NULL_COMPARATOR_VERSION ||
                input.comparator.fingerprint !== expectedComparatorFingerprint ||
                input.bootstrap.comparatorFingerprint !== expectedComparatorFingerprint ||
                input.bootstrap.sourceEvidenceHash !== oosEvidence.evidenceHash) {
                reasons.push('Comparador/Bootstrap não estão vinculados ao baseline hipergeométrico e à mesma evidência OOS do Holm.');
            }
            try {
                PairedBlockBootstrap.verifyConfirmatory(oosEvidence, input.bootstrap);
            } catch (error) {
                reasons.push(error instanceof Error ? error.message : String(error));
            }
            if (Math.abs(input.bootstrap.observedMeanDifference - oosEvidence.baselineResult.liftPerDraw) > 1e-12) {
                reasons.push('Bootstrap não reproduz o lift da evidência OOS confirmatória.');
            }
            const expectedModelHash = fingerprintDataset({ lottery: oosEvidence.lottery, period: oosEvidence.period, engine: oosEvidence.engine, ...(oosEvidence.drawNumber === undefined ? {} : { drawNumber: oosEvidence.drawNumber }), ...(oosEvidence.column === undefined ? {} : { column: oosEvidence.column }), ...(input.monthlyFilter === undefined ? {} : { monthlyFilter: input.monthlyFilter }), weights: oosEvidence.candidateWeights });
            if (input.windows.some(window => window.modelHash !== expectedModelHash)) {
                reasons.push('Janelas de estabilidade não pertencem aos pesos da evidência OOS confirmatória.');
            }
            const partitions = partitionThreeStabilityWindows(oosEvidence.validationDraws);
            if (partitions.length !== input.windows.length) {
                reasons.push('Janelas de estabilidade não reproduzem a partição cronológica canônica da evidência OOS.');
            } else {
                const observationByIdentity = new Map(oosEvidence.observations.map(item => [
                    `${item.contest}|${item.date}|${item.drawNumber ?? 1}`,
                    item.candidateHits
                ]));
                partitions.forEach((partition, index) => {
                    const window = input.windows[index];
                    const scores = partition.draws.map(draw => {
                        const record = draw as { contest?: number; date?: string; drawNumber?: number };
                        return observationByIdentity.get(`${record.contest}|${record.date}|${record.drawNumber ?? 1}`);
                    });
                    if (scores.some(score => score === undefined)) {
                        reasons.push(`Janela ${index + 1} contém concurso sem score OOS correspondente.`);
                        return;
                    }
                    const baseline = HypergeometricBaseline.avaliar(scores as number[], oosEvidence.baselineConfig);
                    if (window.startDate !== partition.startDate || window.endDate !== partition.endDate ||
                        window.evaluatedDraws !== baseline.evaluatedDraws ||
                        window.datasetHash !== fingerprintDataset(partition.draws) ||
                        Math.abs(window.meanHits - baseline.observedMeanHits) > 1e-12 ||
                        Math.abs(window.expectedMeanHits - baseline.expectedMeanHits) > 1e-12 ||
                        Math.abs(window.liftPerDraw - baseline.liftPerDraw) > 1e-12 ||
                        fingerprintDataset(window.scoreHistogram) !== fingerprintDataset(baseline.scoreHistogram)) {
                        reasons.push(`Janela ${index + 1} diverge da reavaliação OOS e do baseline hipergeométrico.`);
                    }
                });
            }
            const weightedWindowLift = input.windows.reduce((sum, window) => sum + window.liftPerDraw * window.evaluatedDraws, 0) /
                Math.max(1, input.windows.reduce((sum, window) => sum + window.evaluatedDraws, 0));
            if (Math.abs(weightedWindowLift - oosEvidence.baselineResult.liftPerDraw) > 1e-12) {
                reasons.push('A média ponderada das janelas não reproduz o lift global da evidência OOS.');
            }
        }
        if (!input.practicalEffect.ratification) {
            reasons.push('Delta numérico ainda não possui ratificação humana verificável.');
        } else {
            verifyRatifiedPracticalDeltaDecision(input.practicalEffect.ratification);
            const deltaDecision = input.practicalEffect.ratification;
            if (!input.practicalEffect.frozen || !input.practicalEffect.ratified ||
                input.practicalEffect.delta !== deltaDecision.delta || input.practicalEffect.decisionHash !== deltaDecision.decisionHash ||
                deltaDecision.lottery !== input.lottery || deltaDecision.period !== input.period || deltaDecision.engine !== input.engine || deltaDecision.drawNumber !== input.drawNumber || deltaDecision.column !== input.column ||
                deltaDecision.comparatorId !== input.comparator.id || deltaDecision.comparatorVersion !== input.comparator.version ||
                deltaDecision.comparatorFingerprint !== input.comparator.fingerprint ||
                deltaDecision.holdoutOpenedAt !== null) {
                reasons.push('Ratificação do delta não corresponde ao perfil, ao comparador ou ao congelamento pré-holdout.');
            }
        }
        if (input.practicalEffect.delta === null || input.practicalEffect.delta <= 0 ||
            !input.practicalEffect.decisionHash || !HASH.test(input.practicalEffect.decisionHash)) {
            reasons.push('Delta numérico ainda não congelado e ratificado; relevância prática permanece pendente.');
        }
        if (!Number.isInteger(input.requiredWindows) || (input.requiredWindows ?? 0) < 3 || !Number.isInteger(input.minimumDrawsPerWindow) || (input.minimumDrawsPerWindow ?? 0) < 1) reasons.push('Critérios numéricos de estabilidade ainda não definidos.');
        if (input.alpha === null || !Number.isFinite(input.alpha) || input.alpha <= 0 || input.alpha >= 1) reasons.push('Alfa confirmatório não definido.');
        const seenHashes = new Set<string>();
        let previousEnd = '';
        let positiveWindows = 0;
        for (const [index, window] of input.windows.entries()) {
            if (!validDate(window.startDate) || !validDate(window.endDate) || window.endDate < window.startDate || (previousEnd && window.startDate <= previousEnd)) throw new Error(`[IntegratedStabilityDecision] Janela ${index + 1} tem datas inválidas, sobrepostas ou fora de ordem.`);
            previousEnd = window.endDate;
            if (!Number.isInteger(window.evaluatedDraws) || window.evaluatedDraws < 1 || !Number.isFinite(window.liftPerDraw) || !HASH.test(window.datasetHash) || !HASH.test(window.modelHash) || seenHashes.has(window.datasetHash)) throw new Error(`[IntegratedStabilityDecision] Evidência inválida na janela ${index + 1}.`);
            seenHashes.add(window.datasetHash);
            if (window.liftPerDraw > 0) positiveWindows += 1;
            if (input.minimumDrawsPerWindow !== null && window.evaluatedDraws < input.minimumDrawsPerWindow) reasons.push(`Janela ${index + 1} abaixo do mínimo de concursos definido.`);
        }
        if (input.requiredWindows === null || input.windows.length < input.requiredWindows) reasons.push('Quantidade de janelas insuficiente para o critério definido.');
        if (input.requiredWindows !== null && positiveWindows < input.requiredWindows) reasons.push('Nem todas as janelas exigidas apresentam lift positivo.');
        const status: StabilityDecisionStatus = reasons.some(reason => reason.includes('inválid')) ? 'rejected' : reasons.length ? (input.bootstrap.status === 'not-estimable' ? 'inconclusive' : 'pending') : 'eligible-for-human-review';
        const payload = { ...JSON.parse(JSON.stringify(input)), schemaVersion: '2.0.0' as const, status, reasons, positiveWindows, publicationAllowed: false as const, engineActivationAllowed: false as const };
        return { ...payload, decisionHash: fingerprintDataset(payload) };
    }

    static verify(record: StabilityDecisionRecord): void {
        if (!record || record.schemaVersion !== '2.0.0' || record.publicationAllowed !== false || record.engineActivationAllowed !== false) throw new Error('[IntegratedStabilityDecision] Envelope inválido ou permissivo.');
        const { decisionHash, ...payload } = record;
        if (fingerprintDataset(payload) !== decisionHash) throw new Error('[IntegratedStabilityDecision] Hash do envelope adulterado.');
        const rebuilt = this.assess(payload);
        if (rebuilt.status !== record.status || fingerprintDataset(rebuilt.reasons) !== fingerprintDataset(record.reasons) ||
            rebuilt.positiveWindows !== record.positiveWindows) {
            throw new Error('[IntegratedStabilityDecision] Resultado não corresponde às evidências recalculadas.');
        }
    }
}
