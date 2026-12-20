// ============================================
// CAMINHO: src/ai/services/PairedBlockBootstrap.ts
// DATA: 15/11/2026
// CP-6R.2: CP-6R.2 adiciona estimativa confirmatória contra a esperança hipergeométrica, verificação reprodutível do resultado e tolerância numérica para séries constantes; mantém o método de pesos neutros como diagnóstico.
// MOTIVO: Implementar a análise de incerteza por Bootstrap circular pareado em blocos temporais sobre a evidência OOS por concurso da CP-2A/CP-2B.
// ============================================
// IMPLEMENTA:
// - Validação da série individual, pareada, identificada e cronológica.
// - Diagnóstico de autocorrelação e seleção empírica do horizonte de dependência.
// - Bootstrap circular de blocos com PRNG determinístico e parâmetros explícitos.
// - Sensibilidade a comprimentos adjacentes e intervalos percentis.
// - Classificação estritamente diagnóstica; não aprova engines nem abre holdout.
// ============================================

import type { PairedDrawEvidence } from './TrainingCampaign';
import { fingerprintDataset } from './DatasetFingerprint';
import { ConfirmatoryOosEvidence, hypergeometricComparatorFingerprint, verifyConfirmatoryOosEvidence } from './ConfirmatoryOosEvidence';

export interface PairedBlockBootstrapConfig {
    /** Número de reamostragens. Deve ser pré-registrado pelo responsável pela análise. */
    replicates: number;
    /** Nível bilateral do intervalo percentil, por exemplo 0.95. */
    confidenceLevel: number;
    /** Seed explícita para reprodução exata. */
    seed: number;
    /** Número máximo de lags examinados; deve ser pré-registrado. */
    maxLag: number;
}

export interface BlockLengthDiagnostic {
    method: 'first-non-positive-autocorrelation';
    selectedLength: number | null;
    examinedLags: number;
    autocorrelation: Array<{ lag: number; value: number }>;
    status: 'estimated' | 'not-estimable';
    reason?: string;
}

export interface BlockBootstrapSensitivity {
    blockLength: number;
    lower: number;
    upper: number;
    bootstrapMean: number;
}

export interface PairedBlockBootstrapResult {
    schemaVersion: 1;
    status: 'estimated' | 'not-estimable';
    evidenceClass: 'diagnostic-only';
    lottery: string;
    period: string;
    engine: string;
    comparator: 'neutral-weights-diagnostic';
    reference: PairedDrawEvidence['reference'];
    observations: number;
    observedMeanDifference: number;
    blockLength: BlockLengthDiagnostic;
    confidenceLevel: number;
    replicates: number;
    seed: number;
    interval: { lower: number; upper: number } | null;
    sensitivity: BlockBootstrapSensitivity[];
    warnings: string[];
    limitations: string[];
}


export interface ConfirmatoryPairedBlockBootstrapResult {
    schemaVersion: 2;
    status: 'estimated' | 'not-estimable';
    evidenceClass: 'confirmatory';
    lottery: string;
    period: string;
    engine: string;
    comparator: 'hypergeometric-null';
    comparatorFingerprint: string;
    sourceEvidenceHash: string;
    observations: number;
    observedMeanDifference: number;
    blockLength: BlockLengthDiagnostic;
    confidenceLevel: number;
    replicates: number;
    seed: number;
    method: 'paired-circular-block-bootstrap-first-non-positive-acf';
    config: PairedBlockBootstrapConfig;
    configHash: string;
    interval: { lower: number; upper: number } | null;
    sensitivity: BlockBootstrapSensitivity[];
    warnings: string[];
    limitations: string[];
}

function assertConfig(config: PairedBlockBootstrapConfig): void {
    if (!config || !Number.isSafeInteger(config.replicates) || config.replicates < 1) {
        throw new Error('[PairedBlockBootstrap] replicates deve ser inteiro positivo e explícito.');
    }
    if (!Number.isFinite(config.confidenceLevel) || config.confidenceLevel <= 0.5 || config.confidenceLevel >= 1) {
        throw new Error('[PairedBlockBootstrap] confidenceLevel deve estar entre 0.5 e 1.');
    }
    if (!Number.isSafeInteger(config.seed) || config.seed < 0 || config.seed > 0xffffffff) {
        throw new Error('[PairedBlockBootstrap] seed deve ser inteiro entre 0 e 2^32-1.');
    }
    if (!Number.isSafeInteger(config.maxLag) || config.maxLag < 1) {
        throw new Error('[PairedBlockBootstrap] maxLag deve ser inteiro positivo e explícito.');
    }
}

function validateEvidence(evidence: readonly PairedDrawEvidence[]): void {
    if (!Array.isArray(evidence) || evidence.length < 8) {
        throw new Error('[PairedBlockBootstrap] Série insuficiente para diagnóstico temporal: são necessários ao menos 8 concursos pareados.');
    }
    const first = evidence[0];
    if (!first) throw new Error('[PairedBlockBootstrap] Evidência vazia.');
    const keys = new Set<string>();
    let previousDate = '';
    for (let index = 0; index < evidence.length; index += 1) {
        const item = evidence[index];
        if (!item || item.lottery !== first.lottery || item.period !== first.period || item.engine !== first.engine ||
            item.comparator !== 'neutral-weights-diagnostic' || item.reference.id !== first.reference.id ||
            item.reference.version !== first.reference.version || item.reference.fingerprint !== first.reference.fingerprint ||
            item.reference.role !== 'diagnostic') {
            throw new Error(`[PairedBlockBootstrap] Metadados/comparador inconsistentes no índice ${index}.`);
        }
        if (!Number.isInteger(item.contest) || item.contest <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(item.date) ||
            !Number.isFinite(item.candidateHits) || !Number.isFinite(item.neutralWeightsHits) ||
            !Number.isFinite(item.pairedDifference) || item.pairedDifference !== item.candidateHits - item.neutralWeightsHits) {
            throw new Error(`[PairedBlockBootstrap] Observação inválida ou diferença inconsistente no índice ${index}.`);
        }
        const key = `${item.contest}|${item.date}|${item.drawNumber ?? 1}`;
        if (keys.has(key)) throw new Error(`[PairedBlockBootstrap] Concurso duplicado: ${key}.`);
        keys.add(key);
        if (index > 0 && item.date < previousDate) {
            throw new Error(`[PairedBlockBootstrap] Série fora de ordem cronológica no índice ${index}.`);
        }
        previousDate = item.date;
    }
}

function mean(values: readonly number[]): number {
    return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function autocorrelation(values: readonly number[], lag: number): number {
    const average = mean(values);
    let denominator = 0;
    let numerator = 0;
    const scale = Math.max(1, ...values.map(value => Math.abs(value)));
    for (const value of values) denominator += (value - average) ** 2;
    // Séries constantes podem produzir variância residual de ponto flutuante (ex.: 5.4).
    // Tratar variância numericamente indistinguível de zero como ausência de autocorrelação.
    if (denominator <= Number.EPSILON * scale * scale * values.length * 32) return lag === 0 ? 1 : 0;
    for (let index = lag; index < values.length; index += 1) {
        numerator += (values[index] - average) * (values[index - lag] - average);
    }
    return numerator / denominator;
}

function selectBlockLength(values: readonly number[], requestedMaxLag: number): BlockLengthDiagnostic {
    const maxLag = Math.min(requestedMaxLag, Math.floor(values.length / 3));
    const diagnostics: Array<{ lag: number; value: number }> = [];
    for (let lag = 1; lag <= maxLag; lag += 1) {
        const value = autocorrelation(values, lag);
        diagnostics.push({ lag, value });
        if (value <= 0) {
            return { method: 'first-non-positive-autocorrelation', selectedLength: lag, examinedLags: lag, autocorrelation: diagnostics, status: 'estimated' };
        }
    }
    return {
        method: 'first-non-positive-autocorrelation', selectedLength: null, examinedLags: maxLag,
        autocorrelation: diagnostics, status: 'not-estimable',
        reason: 'A autocorrelação não cruzou zero nos lags examináveis; não foi escolhido comprimento arbitrário.'
    };
}

function createRandom(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6D2B79F5) >>> 0;
        let value = state;
        value = Math.imul(value ^ (value >>> 15), value | 1);
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
}

function quantile(sorted: readonly number[], probability: number): number {
    const position = (sorted.length - 1) * probability;
    const lower = Math.floor(position);
    const upper = Math.ceil(position);
    if (lower === upper) return sorted[lower];
    const weight = position - lower;
    return sorted[lower] * (1 - weight) + sorted[upper] * weight;
}

function bootstrap(values: readonly number[], blockLength: number, config: PairedBlockBootstrapConfig): BlockBootstrapSensitivity {
    const random = createRandom((config.seed ^ Math.imul(blockLength, 0x9E3779B1)) >>> 0);
    const samples: number[] = [];
    const n = values.length;
    const tail = (1 - config.confidenceLevel) / 2;
    for (let replicate = 0; replicate < config.replicates; replicate += 1) {
        const sample: number[] = [];
        while (sample.length < n) {
            const start = Math.floor(random() * n);
            for (let offset = 0; offset < blockLength && sample.length < n; offset += 1) {
                sample.push(values[(start + offset) % n]);
            }
        }
        samples.push(mean(sample));
    }
    samples.sort((a, b) => a - b);
    return {
        blockLength,
        lower: quantile(samples, tail),
        upper: quantile(samples, 1 - tail),
        bootstrapMean: mean(samples)
    };
}

export class PairedBlockBootstrap {
    /** Estimativa confirmatória: diferença OOS por concurso contra a esperança do baseline hipergeométrico. */
    static estimateConfirmatory(
        evidence: ConfirmatoryOosEvidence,
        config: PairedBlockBootstrapConfig
    ): ConfirmatoryPairedBlockBootstrapResult {
        assertConfig(config);
        verifyConfirmatoryOosEvidence(evidence);
        if (evidence.metricProvenance.gamesPerDraw !== 1 || evidence.metricProvenance.aggregation !== 'single-game-per-contest') {
            throw new Error('[PairedBlockBootstrap] Baseline hipergeométrico atual exige exatamente um jogo por concurso.');
        }
        if (evidence.observations.length < 8) {
            throw new Error('[PairedBlockBootstrap] Série confirmatória insuficiente: são necessários ao menos 8 concursos OOS.');
        }
        const expectedPerDraw = evidence.baselineResult.expectedMeanHits;
        const differences = evidence.observations.map(item => item.candidateHits - expectedPerDraw);
        const observedMeanDifference = mean(differences);
        if (Math.abs(observedMeanDifference - evidence.baselineResult.liftPerDraw) > 1e-12) {
            throw new Error('[PairedBlockBootstrap] Diferenças pareadas não reproduzem o lift da evidência OOS.');
        }
        const selected = selectBlockLength(differences, config.maxLag);
        const comparatorFingerprint = hypergeometricComparatorFingerprint(evidence.baselineConfig);
        const configHash = fingerprintDataset({
            protocol: 'paired-circular-block-bootstrap-confirmatory-v1',
            sourceEvidenceHash: evidence.evidenceHash,
            comparatorFingerprint,
            config
        });
        const warnings: string[] = [];
        const limitations = [
            'A série é pareada por concurso entre o score do candidato e a esperança matemática hipergeométrica por concurso.',
            'O intervalo estima a incerteza temporal do lift observado; não substitui o p-value hipergeométrico nem a correção Holm global.',
            'A estimativa exige um jogo por concurso; múltiplos jogos por concurso permanecem bloqueados até baseline específico.',
            'A estimativa não escolhe delta, limiares de estabilidade, não aprova perfis e não autoriza publicação.'
        ];
        if (evidence.observations.length < 20) warnings.push('Série curta: interpretar autocorrelação e intervalos com cautela.');
        if (selected.status === 'not-estimable' || selected.selectedLength === null) {
            return {
                schemaVersion: 2, status: 'not-estimable', evidenceClass: 'confirmatory',
                lottery: evidence.lottery, period: evidence.period, engine: evidence.engine,
                comparator: 'hypergeometric-null', comparatorFingerprint,
                sourceEvidenceHash: evidence.evidenceHash, observations: evidence.observations.length,
                observedMeanDifference, blockLength: selected, confidenceLevel: config.confidenceLevel,
                replicates: config.replicates, seed: config.seed,
                method: 'paired-circular-block-bootstrap-first-non-positive-acf', config: { ...config }, configHash,
                interval: null, sensitivity: [], warnings, limitations
            };
        }
        const n = differences.length;
        const candidateLengths = [...new Set([selected.selectedLength - 1, selected.selectedLength, selected.selectedLength + 1]
            .filter(length => length >= 1 && length <= n))].sort((a, b) => a - b);
        const sensitivity = candidateLengths.map(length => bootstrap(differences, length, config));
        const primary = sensitivity.find(item => item.blockLength === selected.selectedLength)!;
        return {
            schemaVersion: 2, status: 'estimated', evidenceClass: 'confirmatory',
            lottery: evidence.lottery, period: evidence.period, engine: evidence.engine,
            comparator: 'hypergeometric-null', comparatorFingerprint,
            sourceEvidenceHash: evidence.evidenceHash, observations: evidence.observations.length,
            observedMeanDifference, blockLength: selected, confidenceLevel: config.confidenceLevel,
            replicates: config.replicates, seed: config.seed,
            method: 'paired-circular-block-bootstrap-first-non-positive-acf', config: { ...config }, configHash,
            interval: { lower: primary.lower, upper: primary.upper }, sensitivity, warnings, limitations
        };
    }

    static verifyConfirmatory(
        evidence: ConfirmatoryOosEvidence,
        result: ConfirmatoryPairedBlockBootstrapResult
    ): void {
        if (!result || result.evidenceClass !== 'confirmatory' || result.schemaVersion !== 2) {
            throw new Error('[PairedBlockBootstrap] Resultado confirmatório ausente ou incompatível.');
        }
        const rebuilt = this.estimateConfirmatory(evidence, result.config);
        if (fingerprintDataset(rebuilt) !== fingerprintDataset(result)) {
            throw new Error('[PairedBlockBootstrap] Resultado Bootstrap confirmatório adulterado ou não reproduzível.');
        }
    }

    static estimate(evidence: readonly PairedDrawEvidence[], config: PairedBlockBootstrapConfig): PairedBlockBootstrapResult {
        assertConfig(config);
        validateEvidence(evidence);
        const differences = evidence.map(item => item.pairedDifference);
        const selected = selectBlockLength(differences, config.maxLag);
        const warnings: string[] = [];
        const limitations = [
            'A referência predictive-neutral-weights é diagnóstica, não confirmatória.',
            'O intervalo é descritivo e não substitui o controle global de multiplicidade.',
            'Esta análise não define efeito mínimo prático (δ), não aprova perfil e não autoriza holdout ou publicação.'
        ];
        if (evidence.length < 20) warnings.push('Série curta: interpretar o diagnóstico de dependência e os intervalos com cautela.');
        if (selected.status === 'not-estimable' || selected.selectedLength === null) {
            return {
                schemaVersion: 1, status: 'not-estimable', evidenceClass: 'diagnostic-only',
                lottery: evidence[0].lottery, period: evidence[0].period, engine: evidence[0].engine,
                comparator: 'neutral-weights-diagnostic', reference: evidence[0].reference,
                observations: evidence.length, observedMeanDifference: mean(differences), blockLength: selected,
                confidenceLevel: config.confidenceLevel, replicates: config.replicates, seed: config.seed,
                interval: null, sensitivity: [], warnings, limitations
            };
        }
        const n = differences.length;
        const candidateLengths = [...new Set([selected.selectedLength - 1, selected.selectedLength, selected.selectedLength + 1]
            .filter(length => length >= 1 && length <= n))].sort((a, b) => a - b);
        const sensitivity = candidateLengths.map(length => bootstrap(differences, length, config));
        const primary = sensitivity.find(item => item.blockLength === selected.selectedLength)!;
        return {
            schemaVersion: 1, status: 'estimated', evidenceClass: 'diagnostic-only',
            lottery: evidence[0].lottery, period: evidence[0].period, engine: evidence[0].engine,
            comparator: 'neutral-weights-diagnostic', reference: evidence[0].reference,
            observations: evidence.length, observedMeanDifference: mean(differences), blockLength: selected,
            confidenceLevel: config.confidenceLevel, replicates: config.replicates, seed: config.seed,
            interval: { lower: primary.lower, upper: primary.upper }, sensitivity, warnings, limitations
        };
    }
}
