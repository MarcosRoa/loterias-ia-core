// ============================================
// Arquivo: src/ai/services/ConfirmatoryOosEvidence.ts
// Data: 15/11/2026
// CP-6R.2: CP-6R.2 acrescenta procedência explícita da métrica (um jogo por concurso) e fingerprint canônico do comparador hipergeométrico; schema 1.1.0.
// Motivo da criação: CP-6R.1 — vincular cada p-value confirmatório aos resultados OOS
// individuais, reproduzíveis e identificados por concurso, impedindo a entrada direta
// de p-values sem a evidência que os originou.
//
// Responsabilidade:
// - Construir evidência OOS a partir dos concursos efetivamente avaliados pela TrainingCampaign.
// - Preservar identidade, ordem, scores, pesos, dataset completo e janela OOS.
// - Recalcular a estatística hipergeométrica a partir dos scores individuais.
// - Revalidar o conteúdo e os fingerprints ao consumir a evidência.
//
// Integrações:
// - TrainingCampaign fornece validationDraws, scores, pesos, contexto e baseline congelado.
// - ConfirmatoryHolmEvidence consome e valida este contrato antes de ajustar Holm.
// - HypothesisFamilyStore fornece datasetHash e baseline pré-registrados.
//
// Contratos e restrições:
// - O baseline matemático hipergeométrico é a referência confirmatória registrada em 020-G.
// - Pesos neutros permanecem exclusivamente diagnósticos e não são usados neste módulo.
// - Nenhum p-value é aceito como entrada; ele é recalculado dos scores OOS.
// - Hashes garantem integridade/reprodutibilidade do envelope, não assinatura digital nem
//   atestação externa de execução do motor.
// - Não abre holdout, executa campanhas, aprova perfis ou publica pesos.
// ============================================

import { fingerprintDataset } from './DatasetFingerprint';
import {
    HypergeometricBaseline,
    HypergeometricBaselineConfig,
    HypergeometricBaselineResult
} from './HypergeometricBaseline';

export const CONFIRMATORY_OOS_EVIDENCE_PROTOCOL = 'oos-hypergeometric-confirmatory-020G-v2-metric-provenance' as const;

export interface ConfirmatoryOosContext {
    lottery: string;
    period: string;
    engine: string;
    /** Obrigatório para Dupla Sena; separa as hipóteses confirmatórias. */
    drawNumber?: 1 | 2;
    /** Coluna posicional obrigatória para Super Sete. */
    column?: 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6' | 'C7';
    /** Hash do dataset completo congelado antes da execução. */
    datasetHash: string;
}

export interface ConfirmatoryOosObservation {
    contest: number;
    date: string;
    drawNumber?: 1 | 2;
    candidateHits: number;
}

export interface ConfirmatoryMetricProvenance {
    metric: 'mean-hits-per-game';
    unit: 'hits-per-game';
    gamesPerDraw: 1;
    aggregation: 'single-game-per-contest';
}

export interface ConfirmatoryOosEvidenceInput {
    context: ConfirmatoryOosContext;
    metricProvenance: ConfirmatoryMetricProvenance;
    validationDraws: readonly unknown[];
    candidateScores: readonly number[];
    candidateWeights: unknown;
    baselineConfig: HypergeometricBaselineConfig;
}

export interface ConfirmatoryOosEvidence {
    schemaVersion: '1.1.0';
    protocol: typeof CONFIRMATORY_OOS_EVIDENCE_PROTOCOL;
    hypothesisKey: string;
    lottery: string;
    period: string;
    engine: string;
    drawNumber?: 1 | 2;
    column?: 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6' | 'C7';
    evaluationProtocol: 'expanding-window';
    metric: 'mean-hits-per-game';
    metricProvenance: ConfirmatoryMetricProvenance;
    fullDatasetHash: string;
    validationDatasetHash: string;
    weightsFingerprint: string;
    baselineConfig: HypergeometricBaselineConfig;
    /** Registros brutos que permitem recomputar o hash da janela OOS. */
    validationDraws: unknown[];
    /** Observações individuais pareadas por identidade de concurso. */
    observations: ConfirmatoryOosObservation[];
    baselineResult: HypergeometricBaselineResult;
    candidateWeights: unknown;
    evidenceHash: string;
}

const HASH_PATTERN = /^[a-f0-9]{64}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function assertDate(value: unknown, field: string): asserts value is string {
    if (typeof value !== 'string' || !DATE_PATTERN.test(value)) {
        throw new Error(`[ConfirmatoryOosEvidence] ${field} deve usar YYYY-MM-DD.`);
    }
    const timestamp = Date.parse(`${value}T00:00:00.000Z`);
    if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value) {
        throw new Error(`[ConfirmatoryOosEvidence] ${field} contém data inválida.`);
    }
}

function normalizeIdentity(draw: unknown, index: number): Omit<ConfirmatoryOosObservation, 'candidateHits'> {
    if (!draw || typeof draw !== 'object' || Array.isArray(draw)) {
        throw new Error(`[ConfirmatoryOosEvidence] Concurso OOS ${index + 1} não é um objeto válido.`);
    }
    const record = draw as Record<string, unknown>;
    if (!Number.isSafeInteger(record.contest) || (record.contest as number) <= 0) {
        throw new Error(`[ConfirmatoryOosEvidence] Número do concurso inválido no registro ${index + 1}.`);
    }
    assertDate(record.date, `validationDraws[${index}].date`);
    if (record.drawNumber !== undefined && record.drawNumber !== 1 && record.drawNumber !== 2) {
        throw new Error(`[ConfirmatoryOosEvidence] drawNumber inválido no registro ${index + 1}.`);
    }
    return {
        contest: record.contest as number,
        date: record.date,
        ...(record.drawNumber !== undefined ? { drawNumber: record.drawNumber as 1 | 2 } : {})
    };
}

export const HYPERGEOMETRIC_NULL_COMPARATOR_ID = 'hypergeometric-null';
export const HYPERGEOMETRIC_NULL_COMPARATOR_VERSION = '1.0.0';

export function hypergeometricComparatorFingerprint(config: HypergeometricBaselineConfig): string {
    if (!config || !Number.isInteger(config.populationSize) || config.populationSize < 2 ||
        !Number.isInteger(config.drawnNumbers) || config.drawnNumbers < 1 || config.drawnNumbers > config.populationSize ||
        !Number.isInteger(config.selectedNumbers) || config.selectedNumbers < 1 || config.selectedNumbers > config.populationSize) {
        throw new Error('[ConfirmatoryOosEvidence] Configuração do comparador hipergeométrico inválida.');
    }
    return fingerprintDataset({
        protocol: 'hypergeometric-null-comparator-v1',
        config: canonicalBaselineConfig(config)
    });
}

function canonicalBaselineConfig(config: HypergeometricBaselineConfig): HypergeometricBaselineConfig {
    return {
        populationSize: config.populationSize,
        drawnNumbers: config.drawnNumbers,
        selectedNumbers: config.selectedNumbers,
        exactCalculationMaxDraws: config.exactCalculationMaxDraws ?? 300
    };
}

function buildPayload(input: ConfirmatoryOosEvidenceInput) {
    if (!input || !input.context) {
        throw new Error('[ConfirmatoryOosEvidence] Contexto OOS é obrigatório.');
    }
    for (const field of ['lottery', 'period', 'engine'] as const) {
        if (typeof input.context[field] !== 'string' || !input.context[field].trim()) {
            throw new Error(`[ConfirmatoryOosEvidence] ${field} é obrigatório.`);
        }
    }
    if (!HASH_PATTERN.test(input.context.datasetHash)) {
        throw new Error('[ConfirmatoryOosEvidence] Hash do dataset completo inválido.');
    }
    if (!input.metricProvenance || input.metricProvenance.metric !== 'mean-hits-per-game' ||
        input.metricProvenance.unit !== 'hits-per-game' || input.metricProvenance.gamesPerDraw !== 1 ||
        input.metricProvenance.aggregation !== 'single-game-per-contest') {
        throw new Error('[ConfirmatoryOosEvidence] Procedência da métrica ausente ou incompatível; exige um jogo por concurso e média de acertos por jogo.');
    }
    if (!Array.isArray(input.validationDraws) || input.validationDraws.length < 1 ||
        !Array.isArray(input.candidateScores) || input.candidateScores.length !== input.validationDraws.length) {
        throw new Error('[ConfirmatoryOosEvidence] Draws e scores OOS devem ter o mesmo tamanho positivo.');
    }

    const identities = input.validationDraws.map(normalizeIdentity);
    const identityKeys = identities.map(item => `${item.contest}|${item.date}|${item.drawNumber ?? 1}`);
    if (new Set(identityKeys).size !== identityKeys.length) {
        throw new Error('[ConfirmatoryOosEvidence] A janela OOS contém identidade de concurso duplicada.');
    }

    const observations = identities.map((identity, index) => ({
        ...identity,
        candidateHits: input.candidateScores[index]
    }));
    const baselineConfig = canonicalBaselineConfig(input.baselineConfig);
    const baselineResult = HypergeometricBaseline.avaliar(input.candidateScores, baselineConfig);
    const validationDraws = JSON.parse(JSON.stringify(input.validationDraws)) as unknown[];
    const candidateWeights = JSON.parse(JSON.stringify(input.candidateWeights)) as unknown;
    const weightsFingerprint = fingerprintDataset(candidateWeights);
    const validationDatasetHash = fingerprintDataset(validationDraws);
    if (input.context.lottery === 'duplasena' && input.context.drawNumber !== 1 && input.context.drawNumber !== 2) throw new Error('[ConfirmatoryOosEvidence] Dupla Sena exige drawNumber 1 ou 2.');
    if (input.context.lottery !== 'duplasena' && input.context.drawNumber !== undefined) throw new Error('[ConfirmatoryOosEvidence] drawNumber só pode ser usado para Dupla Sena.');
    if (input.context.lottery === 'supersete' && !/^C[1-7]$/.test(input.context.column ?? '')) throw new Error('[ConfirmatoryOosEvidence] Super Sete exige coluna C1..C7.');
    if (input.context.lottery !== 'supersete' && input.context.column !== undefined) throw new Error('[ConfirmatoryOosEvidence] column só pode ser usado para Super Sete.');
    const hypothesisKey = input.context.lottery === 'duplasena'
        ? `${input.context.lottery}|${input.context.period}|${input.context.engine}|${input.context.drawNumber}`
        : input.context.lottery === 'supersete'
            ? `${input.context.lottery}|${input.context.period}|${input.context.engine}|${input.context.column}`
            : `${input.context.lottery}|${input.context.period}|${input.context.engine}`;

    return {
        schemaVersion: '1.1.0' as const,
        protocol: CONFIRMATORY_OOS_EVIDENCE_PROTOCOL,
        hypothesisKey,
        lottery: input.context.lottery,
        period: input.context.period,
        engine: input.context.engine,
        ...(input.context.drawNumber === undefined ? {} : { drawNumber: input.context.drawNumber }),
        ...(input.context.column === undefined ? {} : { column: input.context.column }),
        evaluationProtocol: 'expanding-window' as const,
        metric: 'mean-hits-per-game' as const,
        metricProvenance: { ...input.metricProvenance },
        fullDatasetHash: input.context.datasetHash.toLowerCase(),
        validationDatasetHash,
        weightsFingerprint,
        baselineConfig,
        validationDraws,
        observations,
        baselineResult,
        candidateWeights
    };
}

/** Cria evidência OOS canônica; não recebe nem aceita p-value informado pelo chamador. */
export function createConfirmatoryOosEvidence(input: ConfirmatoryOosEvidenceInput): ConfirmatoryOosEvidence {
    const payload = buildPayload(input);
    // O snapshot dos pesos é mantido no envelope para que o fingerprint possa ser revalidado.
    return { ...payload, evidenceHash: fingerprintDataset(payload) };
}

/** Recalcula hash, identidade, scores, baseline e p-value a partir dos registros OOS armazenados. */
export function verifyConfirmatoryOosEvidence(value: unknown): asserts value is ConfirmatoryOosEvidence {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('[ConfirmatoryOosEvidence] Evidência OOS ausente ou inválida.');
    }
    const record = value as ConfirmatoryOosEvidence & { candidateWeights?: unknown };
    if (record.schemaVersion !== '1.1.0' || record.protocol !== CONFIRMATORY_OOS_EVIDENCE_PROTOCOL ||
        record.evaluationProtocol !== 'expanding-window' || record.metric !== 'mean-hits-per-game') {
        throw new Error('[ConfirmatoryOosEvidence] Versão, protocolo ou métrica incompatível.');
    }
    if (record.candidateWeights === undefined || fingerprintDataset(record.candidateWeights) !== record.weightsFingerprint) {
        throw new Error('[ConfirmatoryOosEvidence] Fingerprint dos pesos candidatos não confere.');
    }
    const rebuilt = buildPayload({
        context: {
            lottery: record.lottery,
            period: record.period,
            engine: record.engine,
            ...(record.drawNumber === undefined ? {} : { drawNumber: record.drawNumber }),
            ...(record.column === undefined ? {} : { column: record.column }),
            datasetHash: record.fullDatasetHash
        },
        metricProvenance: record.metricProvenance,
        validationDraws: record.validationDraws,
        candidateScores: record.observations?.map(item => item.candidateHits) ?? [],
        candidateWeights: record.candidateWeights,
        baselineConfig: record.baselineConfig
    });
    const payload = { ...rebuilt };
    const suppliedPayload = { ...record } as Record<string, unknown>;
    delete suppliedPayload.evidenceHash;
    if (fingerprintDataset(payload) !== fingerprintDataset(suppliedPayload) ||
        fingerprintDataset(rebuilt.observations) !== fingerprintDataset(record.observations) ||
        fingerprintDataset(rebuilt.baselineResult) !== fingerprintDataset(record.baselineResult) ||
        rebuilt.hypothesisKey !== record.hypothesisKey ||
        rebuilt.validationDatasetHash !== record.validationDatasetHash ||
        rebuilt.weightsFingerprint !== record.weightsFingerprint ||
        fingerprintDataset({ ...rebuilt, candidateWeights: record.candidateWeights }) !== record.evidenceHash) {
        throw new Error('[ConfirmatoryOosEvidence] Evidência OOS adulterada ou estatística não reproduzível.');
    }
}

/** Compara baseline congelado com a configuração efetivamente usada na evidência. */
export function confirmatoryBaselineMatches(
    left: HypergeometricBaselineConfig,
    right: HypergeometricBaselineConfig
): boolean {
    return fingerprintDataset(canonicalBaselineConfig(left)) === fingerprintDataset(canonicalBaselineConfig(right));
}
