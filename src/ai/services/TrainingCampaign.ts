// CP-13 — CONTINUIDADE DA INTEGRAÇÃO DAS DEZ LOTERIAS
// CAMINHO: src/ai/services/TrainingCampaign.ts
// DATA: 18/11/2026
// MOTIVO: Adicionar evidência diagnóstica de zero acertos e dimensões auxiliares sem alterar a métrica primária.
// RESPONSABILIDADE: Definir os campos opcionais de avaliação que preservam a separação de dimensões.
// INTEGRAÇÕES: TrainingJobFactory; NumericalAuxiliaryDimensionEvaluator; TrainingPipeline.
// CONTRATOS: zeroHitRate e auxiliaryDimensionEvidence são diagnósticos separados; nenhum score composto é calculado.
// DEPENDÊNCIAS FUTURAS: Relatórios de campanha e ledger de evidências poderão persistir os campos sem promovê-los a métrica confirmatória.
// RESTRIÇÕES: Não altera decisões metodológicas, aprovação, holdout, publicação ou ativação.
// ============================================================
// ============================================
// CAMINHO: src/ai/services/TrainingCampaign.ts
// DATA: 15/11/2026
// CP-6R.2: CP-6R.2 só emite evidência confirmatória quando o adaptador declara metricProvenance compatível; engines antigos continuam sem alteração e ficam bloqueados para promoção.
// MOTIVO: Preservar contexto do dataset, estabilidade e evidência OOS pareada por concurso, validando identidade e alinhamento dos scores.
// ============================================
// IMPLEMENTA:
// - Contexto canônico por loteria, período e motor.
// - Metadados da janela temporal e da origem dos registros.
// - Separação cronológica entre treino e validação.
// - Validação dos pesos e das métricas produzidas pelos adaptadores.
// - Retorno do candidato sem publicação automática.
// ============================================

import { normalizePeriod, PeriodKey } from '../config/periods';
import { HypergeometricBaseline, HypergeometricBaselineConfig, HypergeometricBaselineResult } from './HypergeometricBaseline';
import { fingerprintDataset } from './DatasetFingerprint';
import { ConfirmatoryMetricProvenance, ConfirmatoryOosEvidence, createConfirmatoryOosEvidence } from './ConfirmatoryOosEvidence';
import { StabilityWindowEvaluator } from './StabilityWindowEvaluator';
import type { StabilityWindowEvidence } from './StatisticalApprovalGate';

export interface TrainingDatasetContext {
    period: PeriodKey;
    referenceDate: string;
    startDate: string | null;
    endDate: string;
    sourceDraws: number;
    selectedDraws: number;
    firstDate: string | null;
    lastDate: string | null;
    datasetHash?: string;
}

export interface TrainingContext {
    lottery: string;
    period: string;
    engine: string;
    /** Identidade adicional exclusiva da Dupla Sena; ausente nas demais loterias. */
    drawNumber?: 1 | 2;
    /** Coluna posicional exclusiva da Super Sete. */
    column?: 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6' | 'C7';
    /** Janela mensal independente da Super Sete; exige period=all. */
    monthlyFilter?: '1m' | '3m' | '6m';
    /** Metadados preservados desde CsvLoader; ausente somente em jobs manuais/legados. */
    dataset?: TrainingDatasetContext;
}

export interface TrainingCampaignConfig {
    /** Fração inicial do histórico reservada para treinamento: (0, 1). */
    trainingFraction: number;
    /** Mínimo de concursos no segmento de avaliação da campanha, separado da reserva de calibração e do holdout final. */
    minValidationDraws: number;
    /** Quantidade exata de concursos reservada à avaliação da campanha antes da calibração/holdout. */
    campaignEvaluationDraws?: number;
    /** Override interno de contagem inteira para preservar a partição após reservar avaliação/calibração/holdout. Nunca vem do manifesto. */
    trainingDrawsOverride?: number;
    /** Ganho mínimo absoluto da média de acertos sobre o baseline. */
    minAbsoluteGain: number;
    /** Ganho mínimo relativo percentual sobre o baseline, quando baseline > 0. */
    minRelativeGainPercent?: number;
    /** Mínimo operacional de concursos em cada uma das três janelas de estabilidade; padrão 10. */
    minimumStabilityDrawsPerWindow?: number;
}

export interface EvaluationDrawEvidence {
    contest: number;
    date: string;
    drawNumber?: 1 | 2;
    hits: number;
}

export interface EvaluationResult {
    evaluatedDraws: number;
    meanHits: number;
    /** Scores na mesma ordem exata dos concursos recebidos em evaluate(). */
    scores: number[];
    /** Identidade explícita por alvo; quando presente, deve corresponder à ordem de validationDraws. */
    drawEvidence?: readonly EvaluationDrawEvidence[];
    /** Procedência da métrica primária; exigida para evidência confirmatória. */
    metricProvenance?: ConfirmatoryMetricProvenance;
    /** Diagnósticos independentes: não são combinados à métrica primária. */
    zeroHitDraws?: number;
    zeroHitRate?: number;
    auxiliaryDimensionEvidence?: readonly {
        contest: number;
        date: string;
        dimension: 'timeCoracao' | 'trevos' | 'mesSorte';
        predicted: string | number | readonly number[];
        actual: string | number | readonly number[];
        hits: number;
    }[];
}

export interface PairedEvidenceReference {
    /** Identificador estável da referência diagnóstica; não equivale à referência confirmatória oficial. */
    id: 'predictive-neutral-weights';
    version: 1;
    role: 'diagnostic';
    /** Fingerprint SHA-256 dos pesos neutros efetivamente usados na comparação. */
    fingerprint: string;
}

export interface PairedDrawEvidence extends EvaluationDrawEvidence {
    lottery: string;
    period: string;
    engine: string;
    comparator: 'neutral-weights-diagnostic';
    reference: PairedEvidenceReference;
    candidateHits: number;
    neutralWeightsHits: number;
    pairedDifference: number;
}

export const WALK_FORWARD_EVALUATION_PROTOCOL = 'expanding-window' as const;
export type TrainingEvaluationProtocol = typeof WALK_FORWARD_EVALUATION_PROTOCOL;

export interface TrainingCampaignCallbacks<TDraw, TWeights> {
    /** Protocolo obrigatório para evitar avaliações em lote sem ordem temporal. */
    evaluationProtocol: TrainingEvaluationProtocol;
    train(trainingDraws: readonly TDraw[], context: TrainingContext): TWeights;
    evaluate(
        validationDraws: readonly TDraw[],
        weights: TWeights,
        context: TrainingContext,
        trainingDraws?: readonly TDraw[]
    ): EvaluationResult;
    validateWeights(weights: TWeights, context: TrainingContext): void;
    /** Baseline nulo matemático. Sem ele a campanha pode ser analisada, mas não aprovada para promoção. */
    chanceBaseline?: HypergeometricBaselineConfig;
}

export interface TrainingCampaignReport<TWeights> {
    evaluationProtocol: TrainingEvaluationProtocol;
    context: TrainingContext;
    trainingDraws: number;
    validationDraws: number;
    candidateWeights: TWeights;
    candidate: EvaluationResult;
    /** Avaliação com pesos neutros, mantida apenas como diagnóstico legado. */
    baseline: EvaluationResult;
    /** Comparação matemática contra o acaso; é a referência para o critério de efeito. */
    chanceBaseline: HypergeometricBaselineResult | null;
    trainingWindow: { startDate: string | null; endDate: string | null; draws: number; datasetHash: string };
    validationWindow: { startDate: string | null; endDate: string | null; draws: number; datasetHash: string };
    absoluteGain: number;
    relativeGainPercent: number | null;
    passed: boolean;
    reasons: string[];
    status: 'candidate' | 'rejected';
    /** Evidência produzida automaticamente a partir do holdout, com pesos congelados. */
    stabilityWindows: StabilityWindowEvidence[];
    minimumStabilityDrawsPerWindow: number;
    stabilityReasons: string[];
    /** Evidência pareada por concurso contra pesos neutros; diagnóstico, não baseline confirmatório aprovado. */
    pairedEvidence: PairedDrawEvidence[];
    pairedEvidenceStatus: 'complete' | 'unavailable';
    /** Evidência OOS canônica para Holm; null quando faltam identidade ou hash do dataset. */
    confirmatoryOosEvidence: ConfirmatoryOosEvidence | null;
    confirmatoryOosEvidenceStatus: 'complete' | 'unavailable';
}

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function dateOnlyTimestamp(value: string): number | null {
    const match = value.match(DATE_ONLY_PATTERN);
    if (!match) return null;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(year, month - 1, day);

    if (
        date.getFullYear() !== year ||
        date.getMonth() !== month - 1 ||
        date.getDate() !== day
    ) {
        return null;
    }

    return new Date(year, month - 1, day).getTime();
}

function getDrawDateRange(draws: readonly unknown[]): { startDate: string | null; endDate: string | null; draws: number; datasetHash: string } {
    const dates: string[] = [];
    for (const draw of draws) {
        if (!draw || typeof draw !== 'object') continue;
        const record = draw as { date?: unknown; timestamp?: unknown };
        if (typeof record.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(record.date)) {
            dates.push(record.date);
        } else if (typeof record.timestamp === 'number' && Number.isFinite(record.timestamp)) {
            dates.push(new Date(record.timestamp).toISOString().slice(0, 10));
        }
    }
    dates.sort();
    return {
        startDate: dates[0] ?? null,
        endDate: dates[dates.length - 1] ?? null,
        draws: draws.length,
        datasetHash: fingerprintDataset(draws)
    };
}

function buildPairedEvidence<TDraw>(
    validationDraws: readonly TDraw[],
    candidate: EvaluationResult,
    neutral: EvaluationResult,
    context: TrainingContext,
    referenceFingerprint: string
): { evidence: PairedDrawEvidence[]; status: 'complete' | 'unavailable' } {
    const identities = validationDraws.map((draw, index) => {
        if (!draw || typeof draw !== 'object') return null;
        const value = draw as { contest?: unknown; date?: unknown; drawNumber?: unknown };
        const hasAnyIdentity = value.contest !== undefined || value.date !== undefined || value.drawNumber !== undefined;
        if (!hasAnyIdentity) return null;
        if (!Number.isInteger(value.contest) || (value.contest as number) <= 0 ||
            typeof value.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.date) ||
            (value.drawNumber !== undefined && value.drawNumber !== 1 && value.drawNumber !== 2)) {
            throw new Error(`[TrainingCampaign] Identidade incompleta/inválida no concurso de validação ${index}.`);
        }
        return { contest: value.contest as number, date: value.date, ...(value.drawNumber !== undefined ? { drawNumber: value.drawNumber as 1 | 2 } : {}) };
    });

    if (identities.every(item => item === null)) return { evidence: [], status: 'unavailable' };
    if (identities.some(item => item === null)) {
        throw new Error('[TrainingCampaign] Identidade de concurso deve estar presente em todos os registros de validação.');
    }

    const keys = identities.map(item => `${item!.contest}|${item!.date}|${item!.drawNumber ?? 1}`);
    if (new Set(keys).size !== keys.length) {
        throw new Error('[TrainingCampaign] Identidade de concurso duplicada no segmento de validação.');
    }

    const validateExplicit = (result: EvaluationResult, label: string) => {
        if (result.drawEvidence === undefined) return;
        if (!Array.isArray(result.drawEvidence) || result.drawEvidence.length !== identities.length) {
            throw new Error(`[TrainingCampaign] Evidência explícita ${label} não cobre todos os concursos.`);
        }
        result.drawEvidence.forEach((item, index) => {
            const expected = identities[index]!;
            if (!item || item.contest !== expected.contest || item.date !== expected.date ||
                (item.drawNumber ?? 1) !== (expected.drawNumber ?? 1) ||
                !Number.isFinite(item.hits) || item.hits !== result.scores[index]) {
                throw new Error(`[TrainingCampaign] Evidência explícita ${label} desalinhada no índice ${index}.`);
            }
        });
    };
    validateExplicit(candidate, 'candidate');
    validateExplicit(neutral, 'neutral');

    return {
        evidence: identities.map((identity, index) => ({
            ...identity!,
            lottery: context.lottery,
            period: context.period,
            engine: context.engine,
            comparator: 'neutral-weights-diagnostic' as const,
            reference: {
                id: 'predictive-neutral-weights' as const,
                version: 1 as const,
                role: 'diagnostic' as const,
                fingerprint: referenceFingerprint
            },
            candidateHits: candidate.scores[index],
            neutralWeightsHits: neutral.scores[index],
            pairedDifference: candidate.scores[index] - neutral.scores[index],
            hits: candidate.scores[index]
        })),
        status: 'complete'
    };
}

export class TrainingCampaign {
    static executar<TDraw, TWeights>(
        draws: readonly TDraw[],
        context: TrainingContext,
        baselineWeights: TWeights,
        config: TrainingCampaignConfig,
        callbacks: TrainingCampaignCallbacks<TDraw, TWeights>
    ): TrainingCampaignReport<TWeights> {
        const normalizedContext: TrainingContext = {
            ...context,
            period: normalizePeriod(context?.period)
        };
        const normalizedLotteryId = normalizedContext.lottery.trim().toLowerCase();
        if (normalizedLotteryId === 'supersete' && !/^C[1-7]$/.test(normalizedContext.column ?? '')) throw new Error('[TrainingCampaign] Super Sete exige coluna C1..C7.');
        if (normalizedLotteryId !== 'supersete' && normalizedContext.column !== undefined) throw new Error('[TrainingCampaign] column só pode ser usado para Super Sete.');
        if (normalizedContext.monthlyFilter !== undefined) throw new Error('[TrainingCampaign] Filtros mensais foram desativados; campanhas aceitam somente os seis períodos canônicos.');
        TrainingCampaign.validateInputs(draws, normalizedContext, config, callbacks);

        const normalizedLottery = normalizedContext.lottery
            .trim()
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[\s_-]/g, '');

        let trainingDraws: readonly TDraw[];
        let validationDraws: readonly TDraw[];

        if (normalizedLottery === 'duplasena' && normalizedContext.drawNumber !== undefined) {
            type DrawWithContest = { contest: number; date: string; drawNumber: 1 | 2 };
            const scopedDraws = draws as readonly (TDraw & DrawWithContest)[];
            if (normalizedContext.drawNumber !== 1 && normalizedContext.drawNumber !== 2) {
                throw new Error('[TrainingCampaign] drawNumber inválido para Dupla Sena.');
            }
            for (const draw of scopedDraws) {
                if (!Number.isInteger(draw.contest) || typeof draw.date !== 'string' || draw.drawNumber !== normalizedContext.drawNumber) {
                    throw new Error('[TrainingCampaign] Dataset Dupla Sena contaminado ou com identidade inválida para o sorteio solicitado.');
                }
            }
            const splitIndex = config.trainingDrawsOverride ?? Math.floor(scopedDraws.length * config.trainingFraction);
            trainingDraws = scopedDraws.slice(0, splitIndex);
            validationDraws = scopedDraws.slice(splitIndex);
        } else if (normalizedLottery === 'duplasena') {
            type DrawWithContest = { contest: number; date: string; drawNumber: 1 | 2 };
            const duplaDraws = draws as readonly (TDraw & DrawWithContest)[];

            for (const draw of duplaDraws) {
                if (
                    !Number.isInteger(draw.contest) ||
                    typeof draw.date !== 'string' ||
                    (draw.drawNumber !== 1 && draw.drawNumber !== 2)
                ) {
                    throw new Error('[TrainingCampaign] Registro inválido para divisão da Dupla Sena.');
                }
            }

            const contestKeys = new Map<string, number>();
            for (const draw of duplaDraws) {
                const key = `${draw.contest}|${draw.date}`;
                contestKeys.set(key, (contestKeys.get(key) ?? 0) + 1);
            }
            for (const [key, count] of contestKeys) {
                if (count !== 2) {
                    throw new Error(`[TrainingCampaign] Concurso incompleto na Dupla Sena: ${key}.`);
                }
            }

            const uniqueContestKeys = [...contestKeys.keys()];
            const splitContestIndex = config.trainingDrawsOverride ?? Math.floor(uniqueContestKeys.length * config.trainingFraction);
            const trainingContestKeys = new Set(uniqueContestKeys.slice(0, splitContestIndex));

            trainingDraws = duplaDraws.filter(draw =>
                trainingContestKeys.has(`${draw.contest}|${draw.date}`)
            );
            validationDraws = duplaDraws.filter(draw =>
                !trainingContestKeys.has(`${draw.contest}|${draw.date}`)
            );
        } else {
            const splitIndex = config.trainingDrawsOverride ?? Math.floor(draws.length * config.trainingFraction);
            trainingDraws = draws.slice(0, splitIndex);
            validationDraws = draws.slice(splitIndex);
        }

        if (validationDraws.length < config.minValidationDraws) {
            throw new Error(
                `[TrainingCampaign] Validação insuficiente: ${validationDraws.length}; ` +
                `mínimo exigido ${config.minValidationDraws}.`
            );
        }

        const candidateWeights = callbacks.train(trainingDraws, normalizedContext);
        callbacks.validateWeights(candidateWeights, normalizedContext);
        callbacks.validateWeights(baselineWeights, normalizedContext);

        const candidate = callbacks.evaluate(
            validationDraws, candidateWeights, normalizedContext, trainingDraws
        );
        const baseline = callbacks.evaluate(
            validationDraws, baselineWeights, normalizedContext, trainingDraws
        );
        TrainingCampaign.validateEvaluation(candidate, 'candidate');
        TrainingCampaign.validateEvaluation(baseline, 'baseline');

        if (
            candidate.evaluatedDraws !== validationDraws.length ||
            baseline.evaluatedDraws !== validationDraws.length
        ) {
            throw new Error(
                '[TrainingCampaign] Cada avaliação deve cobrir exatamente todo o segmento de validação.'
            );
        }

        const paired = buildPairedEvidence(
            validationDraws,
            candidate,
            baseline,
            normalizedContext,
            fingerprintDataset(baselineWeights)
        );
        const chanceBaseline = callbacks.chanceBaseline
            ? HypergeometricBaseline.avaliar(candidate.scores, callbacks.chanceBaseline)
            : null;
        const validationHasIdentity = validationDraws.some(draw => {
            if (!draw || typeof draw !== 'object') return false;
            const record = draw as { contest?: unknown; date?: unknown; drawNumber?: unknown };
            return record.contest !== undefined || record.date !== undefined || record.drawNumber !== undefined;
        });
        const confirmatoryOosEvidence = chanceBaseline && normalizedContext.dataset?.datasetHash && validationHasIdentity && candidate.metricProvenance
            ? createConfirmatoryOosEvidence({
                context: {
                    lottery: normalizedContext.lottery,
                    period: normalizedContext.period,
                    engine: normalizedContext.engine,
                    ...(normalizedContext.drawNumber === undefined ? {} : { drawNumber: normalizedContext.drawNumber }),
                    ...(normalizedContext.column === undefined ? {} : { column: normalizedContext.column }),
                    datasetHash: normalizedContext.dataset.datasetHash
                },
                metricProvenance: candidate.metricProvenance,
                validationDraws: validationDraws as readonly unknown[],
                candidateScores: candidate.scores,
                candidateWeights,
                baselineConfig: callbacks.chanceBaseline!
            })
            : null;
        const minimumStabilityDrawsPerWindow = config.minimumStabilityDrawsPerWindow ?? 10;
        const stability = chanceBaseline
            ? StabilityWindowEvaluator.avaliar({
                validationDraws,
                trainingDraws,
                candidateWeights,
                context: normalizedContext,
                expectedEvaluation: candidate,
                chanceBaseline: callbacks.chanceBaseline!,
                minimumDrawsPerWindow: minimumStabilityDrawsPerWindow,
                evaluate: callbacks.evaluate
            })
            : {
                windows: [] as StabilityWindowEvidence[],
                minimumDrawsPerWindow: minimumStabilityDrawsPerWindow,
                eligibleForStability: false,
                reasons: ['Baseline matemático do acaso não configurado; não é possível calcular janelas de estabilidade.']
            };
        // O baseline de pesos neutros continua no relatório para diagnóstico, mas não
        // é usado para afirmar vantagem estatística nem para autorizar publicação.
        const absoluteGain = chanceBaseline
            ? candidate.meanHits - chanceBaseline.expectedMeanHits
            : candidate.meanHits - baseline.meanHits;
        const relativeGainPercent = chanceBaseline
            ? chanceBaseline.liftPercent
            : (baseline.meanHits > 0 ? (absoluteGain / baseline.meanHits) * 100 : null);
        const reasons: string[] = [];

        if (!chanceBaseline) {
            reasons.push('Baseline matemático do acaso não configurado; campanha não é elegível para promoção.');
        }
        if (chanceBaseline && absoluteGain < config.minAbsoluteGain) {
            reasons.push(
                `Lift sobre o acaso ${absoluteGain.toFixed(6)} abaixo do mínimo ${config.minAbsoluteGain}.`
            );
        }
        const minRelative = config.minRelativeGainPercent ?? 0;
        if (chanceBaseline && relativeGainPercent !== null && relativeGainPercent < minRelative) {
            reasons.push(
                `Lift relativo sobre o acaso ${relativeGainPercent.toFixed(4)}% abaixo do mínimo ${minRelative}%.`
            );
        }
        if (chanceBaseline && relativeGainPercent === null && minRelative > 0) {
            reasons.push('Não é possível calcular lift relativo porque a esperança do acaso é zero.');
        }

        return {
            evaluationProtocol: callbacks.evaluationProtocol,
            context: { ...normalizedContext, dataset: normalizedContext.dataset ? { ...normalizedContext.dataset } : undefined },
            trainingDraws: trainingDraws.length,
            validationDraws: validationDraws.length,
            candidateWeights,
            candidate,
            baseline,
            chanceBaseline,
            trainingWindow: getDrawDateRange(trainingDraws),
            validationWindow: getDrawDateRange(validationDraws),
            absoluteGain,
            relativeGainPercent,
            passed: reasons.length === 0,
            reasons,
            status: reasons.length === 0 ? 'candidate' : 'rejected',
            stabilityWindows: stability.windows,
            minimumStabilityDrawsPerWindow: stability.minimumDrawsPerWindow,
            stabilityReasons: [...stability.reasons],
            pairedEvidence: paired.evidence,
            pairedEvidenceStatus: paired.status,
            confirmatoryOosEvidence,
            confirmatoryOosEvidenceStatus: confirmatoryOosEvidence ? 'complete' : 'unavailable'
        };
    }

    private static validateInputs<TDraw, TWeights>(
        draws: readonly TDraw[],
        context: TrainingContext,
        config: TrainingCampaignConfig,
        callbacks: TrainingCampaignCallbacks<TDraw, TWeights>
    ): void {
        if (!Array.isArray(draws) || draws.length < 2) {
            throw new Error('[TrainingCampaign] É necessário fornecer ao menos dois concursos.');
        }
        for (const key of ['lottery', 'period', 'engine'] as const) {
            if (typeof context?.[key] !== 'string' || !context[key].trim()) {
                throw new Error(`[TrainingCampaign] Contexto inválido: ${key}.`);
            }
        }
        if (normalizePeriod(context.period) !== context.period) {
            throw new Error('[TrainingCampaign] O período do contexto deve estar na forma canônica.');
        }
        if (context.dataset) {
            const metadata = context.dataset;
            if (metadata.datasetHash !== undefined && !/^[a-f0-9]{64}$/i.test(metadata.datasetHash)) {
                throw new Error('[TrainingCampaign] datasetHash deve ser SHA-256 hexadecimal.');
            }
            const referenceTimestamp = dateOnlyTimestamp(metadata.referenceDate);
            const endTimestamp = dateOnlyTimestamp(metadata.endDate);
            const startTimestamp = metadata.startDate === null
                ? null
                : dateOnlyTimestamp(metadata.startDate);
            const firstTimestamp = metadata.firstDate === null
                ? null
                : dateOnlyTimestamp(metadata.firstDate);
            const lastTimestamp = metadata.lastDate === null
                ? null
                : dateOnlyTimestamp(metadata.lastDate);
            const isAllPeriod = context.period === 'all';

            if (
                metadata.period !== context.period ||
                referenceTimestamp === null ||
                endTimestamp === null ||
                endTimestamp !== referenceTimestamp ||
                (metadata.startDate !== null && startTimestamp === null) ||
                (isAllPeriod && metadata.startDate !== null) ||
                (!isAllPeriod && metadata.startDate === null) ||
                !Number.isInteger(metadata.sourceDraws) ||
                !Number.isInteger(metadata.selectedDraws) ||
                metadata.sourceDraws < metadata.selectedDraws ||
                (config.trainingDrawsOverride === undefined && metadata.selectedDraws !== draws.length) ||
                (config.trainingDrawsOverride !== undefined && metadata.selectedDraws < draws.length) ||
                firstTimestamp === null ||
                lastTimestamp === null ||
                firstTimestamp > lastTimestamp ||
                lastTimestamp > referenceTimestamp ||
                (startTimestamp !== null && firstTimestamp < startTimestamp)
            ) {
                throw new Error('[TrainingCampaign] Metadados temporais incompatíveis com os draws do job.');
            }
        }
        if (!Number.isFinite(config.trainingFraction) || config.trainingFraction <= 0 || config.trainingFraction >= 1) {
            throw new Error('[TrainingCampaign] trainingFraction deve estar entre 0 e 1.');
        }
        if (!Number.isInteger(config.minValidationDraws) || config.minValidationDraws < 1) {
            throw new Error('[TrainingCampaign] minValidationDraws deve ser inteiro >= 1.');
        }
        if (config.trainingDrawsOverride !== undefined &&
            (!Number.isInteger(config.trainingDrawsOverride) || config.trainingDrawsOverride < 1 || config.trainingDrawsOverride >= draws.length)) {
            throw new Error('[TrainingCampaign] trainingDrawsOverride deve ser inteiro positivo e menor que o segmento fornecido.');
        }
        if (config.trainingDrawsOverride !== undefined &&
            (!Number.isInteger(config.campaignEvaluationDraws) || Number(config.trainingDrawsOverride) + Number(config.campaignEvaluationDraws) !== draws.length)) {
            throw new Error('[TrainingCampaign] Segmento de execução deve conter exatamente treino + avaliação da campanha, sem calibração/holdout.');
        }
        if (!Number.isFinite(config.minAbsoluteGain) || config.minAbsoluteGain < 0) {
            throw new Error('[TrainingCampaign] minAbsoluteGain deve ser finito e >= 0.');
        }
        if (
            config.minimumStabilityDrawsPerWindow !== undefined &&
            (!Number.isInteger(config.minimumStabilityDrawsPerWindow) || config.minimumStabilityDrawsPerWindow < 1)
        ) {
            throw new Error('[TrainingCampaign] minimumStabilityDrawsPerWindow deve ser inteiro positivo.');
        }
        if (
            config.minRelativeGainPercent !== undefined &&
            (!Number.isFinite(config.minRelativeGainPercent) || config.minRelativeGainPercent < 0)
        ) {
            throw new Error('[TrainingCampaign] minRelativeGainPercent deve ser finito e >= 0.');
        }
        if (callbacks?.evaluationProtocol !== WALK_FORWARD_EVALUATION_PROTOCOL) {
            throw new Error(`[TrainingCampaign] evaluationProtocol deve ser "${WALK_FORWARD_EVALUATION_PROTOCOL}".`);
        }
        if (
            typeof callbacks?.train !== 'function' ||
            typeof callbacks?.evaluate !== 'function' ||
            typeof callbacks?.validateWeights !== 'function'
        ) {
            throw new Error('[TrainingCampaign] train, evaluate e validateWeights são obrigatórios.');
        }
    }

    private static validateEvaluation(result: EvaluationResult, label: string): void {
        if (!result || !Number.isInteger(result.evaluatedDraws) || result.evaluatedDraws < 1) {
            throw new Error(`[TrainingCampaign] Avaliação ${label} inválida.`);
        }
        if (
            !Array.isArray(result.scores) ||
            result.scores.length !== result.evaluatedDraws ||
            result.scores.some(score => !Number.isFinite(score))
        ) {
            throw new Error(`[TrainingCampaign] Scores da avaliação ${label} inválidos.`);
        }
        if (!Number.isFinite(result.meanHits)) {
            throw new Error(`[TrainingCampaign] Média da avaliação ${label} inválida.`);
        }
        const computedMean = result.scores.reduce((sum, score) => sum + score, 0) / result.scores.length;
        if (Math.abs(computedMean - result.meanHits) > 1e-9) {
            throw new Error(`[TrainingCampaign] Média da avaliação ${label} não corresponde aos scores.`);
        }
    }
}
