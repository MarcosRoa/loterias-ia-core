// CAMINHO: src/ai/services/LotecaEvidenceStatisticalAudit.ts
// DATA: 11/12/2026
// MOTIVO: Comparar motores da Loteca usando previsões pareadas por concurso, sem transformar diagnóstico em aprovação.
// RESPONSABILIDADE: Validar evidências OOS, executar bootstrap em blocos e correção de Holm nas comparações exploratórias.
// INTEGRAÇÕES: replay CP-29C-B; script audit-loteca-engine-comparison.
// RESTRIÇÕES: Não inventa baseline, não abre holdout, não aprova perfis, não publica pesos e não ativa runtime.

export const LOTECA_EVIDENCE_PERIODS = ['1y', '3y', '5y', '7y', '9y', 'all'] as const;
export const LOTECA_EVIDENCE_ENGINES = [
    'aggressive', 'balanced', 'conservative', 'hybrid', 'predictive',
    'probability', 'smartrandom', 'specialist', 'statistical'
] as const;

export interface LotecaDrawEvidence {
    contest: number;
    date: string;
    modelFingerprint: string;
    prediction: number[];
    actual: number[];
    hits: number;
}

export interface LotecaEvidenceRecord {
    lottery: 'loteca';
    period: typeof LOTECA_EVIDENCE_PERIODS[number];
    engine: typeof LOTECA_EVIDENCE_ENGINES[number];
    referenceDate: string;
    evaluationSeed: number;
    minimumTrainingRounds: number;
    selectedDraws: number;
    datasetHash: string;
    candidateArtifactSha256: string;
    candidateModelFingerprint: string;
    walkForward: { evaluatedUnits: number; meanHits: number; totalHits: number; maxHitsPerUnit: number };
    drawEvidence: LotecaDrawEvidence[];
}

export interface LotecaEvidenceManifest {
    schemaVersion: string;
    manifestType: 'loteca-candidate-oos-evidence-replay';
    lottery: 'loteca';
    periods: string[];
    engines: string[];
    candidateCount: number;
    evidenceUnits: number;
    sourceCandidateHashesVerified: boolean;
    sourceDatasetAndModelFingerprintsReproduced: boolean;
    governance: {
        confirmatoryHoldoutOpened: boolean;
        profilesApproved: boolean;
        weightsPublished: boolean;
        runtimeActivated: boolean;
    };
}

export interface LotecaEvidenceEnvelope {
    manifest: LotecaEvidenceManifest;
    evidence: { schemaVersion: string; evidenceType: string; records: LotecaEvidenceRecord[] };
}

export interface LotecaEngineComparison {
    period: string;
    engineA: string;
    engineB: string;
    evaluatedContests: number;
    blockLength: number;
    meanHitDifferenceAminusB: number;
    confidenceInterval95: [number, number];
    pValueRaw: number;
    pValueHolm: number;
    significantAfterHolm: boolean;
}

export interface LotecaEvidenceAuditReport {
    schemaVersion: '1.0.0';
    reportType: 'loteca-exploratory-paired-engine-comparison';
    generatedAt: string;
    source: { candidateCount: number; evidenceUnits: number; periods: string[]; engines: string[] };
    validation: { records: number; comparisons: number; pairedContestSetsValidated: true };
    method: { bootstrap: 'circular-moving-block'; replicates: number; familywiseCorrection: 'Holm'; alpha: number; blockLengthRule: 'round(n^(1/3))'; baseline: 'not-present-in-source-evidence' };
    engineSummaries: Array<{ period: string; engine: string; evaluatedContests: number; meanHits: number; totalHits: number }>;
    comparisons: LotecaEngineComparison[];
    interpretation: { status: 'exploratory-only'; baselineComparisonPerformed: false; approvalEligible: false; confirmatoryHoldoutOpened: false; profilesApproved: false; weightsPublished: false; runtimeActivated: false; note: string };
}

function assert(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(`[LotecaEvidenceStatisticalAudit] ${message}`);
}

function isSha256(value: unknown): value is string {
    return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
}

function validateEnvelope(envelope: LotecaEvidenceEnvelope): LotecaEvidenceRecord[] {
    assert(envelope && envelope.manifest && envelope.evidence, 'Envelope manifest/evidence obrigatório.');
    const { manifest } = envelope;
    const { evidence } = envelope;
    assert(manifest.manifestType === 'loteca-candidate-oos-evidence-replay' && manifest.lottery === 'loteca', 'Manifesto não corresponde à evidência OOS da Loteca.');
    assert(evidence.evidenceType === 'loteca-walk-forward-per-contest-oos', 'Tipo de evidência incompatível.');
    assert(manifest.candidateCount === 54 && Number.isInteger(manifest.evidenceUnits) && manifest.evidenceUnits > 0, 'Contagem do manifesto inválida.');
    assert(manifest.sourceCandidateHashesVerified === true && manifest.sourceDatasetAndModelFingerprintsReproduced === true, 'Hashes/fingerprints de origem não foram reproduzidos.');
    assert(manifest.governance && !manifest.governance.confirmatoryHoldoutOpened && !manifest.governance.profilesApproved && !manifest.governance.weightsPublished && !manifest.governance.runtimeActivated, 'A evidência não pode declarar governança já promovida.');
    assert(Array.isArray(evidence.records) && evidence.records.length === 54, 'Esperados 54 registros (9 motores × 6 períodos).');
    const expectedKeys = new Set<string>();
    const byPeriod = new Map<string, Map<string, Set<string>>>();
    let totalUnits = 0;
    for (const record of evidence.records) {
        assert(record.lottery === 'loteca', 'Registro de outra loteria encontrado.');
        assert((LOTECA_EVIDENCE_PERIODS as readonly string[]).includes(record.period), `Período inválido: ${record.period}.`);
        assert((LOTECA_EVIDENCE_ENGINES as readonly string[]).includes(record.engine), `Motor inválido: ${record.engine}.`);
        const key = `${record.period}|${record.engine}`;
        assert(!expectedKeys.has(key), `Registro duplicado: ${key}.`);
        expectedKeys.add(key);
        assert(isSha256(record.datasetHash) && isSha256(record.candidateArtifactSha256) && isSha256(record.candidateModelFingerprint), `Fingerprint/hash inválido em ${key}.`);
        assert(Array.isArray(record.drawEvidence) && record.drawEvidence.length === record.walkForward.evaluatedUnits, `Quantidade de evidências divergente em ${key}.`);
        assert(record.walkForward.maxHitsPerUnit === 14, `Máximo de acertos inválido em ${key}.`);
        const seen = new Set<string>();
        let sum = 0;
        let previousDate = '';
        for (const draw of record.drawEvidence) {
            assert(Number.isInteger(draw.contest) && draw.contest > 0 && /^\d{4}-\d{2}-\d{2}$/.test(draw.date), `Identidade de concurso inválida em ${key}.`);
            const drawKey = `${draw.contest}|${draw.date}`;
            assert(!seen.has(drawKey), `Concurso duplicado em ${key}: ${drawKey}.`);
            seen.add(drawKey);
            assert(!previousDate || draw.date >= previousDate, `Evidência fora de ordem em ${key}.`);
            previousDate = draw.date;
            assert(isSha256(draw.modelFingerprint), `Fingerprint do fold inválido em ${key}/${drawKey}.`);
            assert(Array.isArray(draw.prediction) && draw.prediction.length === 14 && draw.prediction.every(x => Number.isInteger(x) && x >= 0 && x <= 2), `Prognóstico inválido em ${key}/${drawKey}.`);
            assert(Array.isArray(draw.actual) && draw.actual.length === 14 && draw.actual.every(x => Number.isInteger(x) && x >= 0 && x <= 2), `Resultado inválido em ${key}/${drawKey}.`);
            const hits = draw.prediction.reduce((count, value, index) => count + (value === draw.actual[index] ? 1 : 0), 0);
            assert(draw.hits === hits, `Contagem de acertos não confere em ${key}/${drawKey}.`);
            sum += hits;
        }
        assert(sum === record.walkForward.totalHits, `Total de acertos divergente em ${key}.`);
        assert(Math.abs(sum / seen.size - record.walkForward.meanHits) < 1e-10, `Média de acertos divergente em ${key}.`);
        totalUnits += seen.size;
        if (!byPeriod.has(record.period)) byPeriod.set(record.period, new Map());
        byPeriod.get(record.period)!.set(record.engine, seen);
    }
    assert(expectedKeys.size === 54, 'Matriz motor/período incompleta.');
    assert(totalUnits === manifest.evidenceUnits, `Total de unidades divergente do manifesto: ${totalUnits} != ${manifest.evidenceUnits}.`);
    for (const period of LOTECA_EVIDENCE_PERIODS) {
        const engines = byPeriod.get(period);
        assert(engines?.size === 9, `Matriz de motores incompleta no período ${period}.`);
        const reference = engines!.get(LOTECA_EVIDENCE_ENGINES[0])!;
        for (const engine of LOTECA_EVIDENCE_ENGINES.slice(1)) {
            const current = engines!.get(engine)!;
            assert(current.size === reference.size && [...reference].every(id => current.has(id)), `Conjunto de concursos não pareado em ${period}/${engine}.`);
        }
    }
    return evidence.records;
}

function hashSeed(value: string): number {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i += 1) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
    return hash >>> 0 || 1;
}

function makeRandom(seed: number): () => number {
    let state = seed >>> 0 || 1;
    return () => {
        state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
        return (state >>> 0) / 0x100000000;
    };
}

function quantile(sorted: number[], probability: number): number {
    const position = (sorted.length - 1) * probability;
    const lower = Math.floor(position);
    const upper = Math.ceil(position);
    if (lower === upper) return sorted[lower];
    return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function movingBlockBootstrap(differences: number[], replicates: number, seed: number): { interval: [number, number]; pValue: number; blockLength: number } {
    const n = differences.length;
    const observed = differences.reduce((sum, value) => sum + value, 0) / n;
    const blockLength = Math.max(2, Math.min(n, Math.round(Math.cbrt(n))));
    const centered = differences.map(value => value - observed);
    const random = makeRandom(seed);
    const means = new Array<number>(replicates);
    let extreme = 0;
    for (let sample = 0; sample < replicates; sample += 1) {
        let sum = 0;
        let count = 0;
        while (count < n) {
            const start = Math.floor(random() * n);
            for (let offset = 0; offset < blockLength && count < n; offset += 1) {
                sum += differences[(start + offset) % n];
                count += 1;
            }
        }
        means[sample] = sum / n;
        let nullSum = 0;
        count = 0;
        while (count < n) {
            const start = Math.floor(random() * n);
            for (let offset = 0; offset < blockLength && count < n; offset += 1) {
                nullSum += centered[(start + offset) % n];
                count += 1;
            }
        }
        if (Math.abs(nullSum / n) >= Math.abs(observed)) extreme += 1;
    }
    means.sort((a, b) => a - b);
    return { interval: [quantile(means, 0.025), quantile(means, 0.975)], pValue: (extreme + 1) / (replicates + 1), blockLength };
}

function applyHolm(comparisons: LotecaEngineComparison[], alpha: number): void {
    const ordered = [...comparisons].sort((a, b) => a.pValueRaw - b.pValueRaw);
    let adjustedFloor = 0;
    for (let index = 0; index < ordered.length; index += 1) {
        const adjusted = Math.min(1, (ordered.length - index) * ordered[index].pValueRaw);
        adjustedFloor = Math.max(adjustedFloor, adjusted);
        ordered[index].pValueHolm = adjustedFloor;
        ordered[index].significantAfterHolm = adjustedFloor < alpha;
    }
}

export function auditLotecaEngineComparisons(envelope: LotecaEvidenceEnvelope, options: { replicates?: number; alpha?: number; generatedAt?: string } = {}): LotecaEvidenceAuditReport {
    const replicates = options.replicates ?? 1999;
    const alpha = options.alpha ?? 0.05;
    assert(Number.isInteger(replicates) && replicates >= 199, 'replicates deve ser inteiro >= 199.');
    assert(Number.isFinite(alpha) && alpha > 0 && alpha < 1, 'alpha deve estar entre zero e um.');
    const records = validateEnvelope(envelope);
    const recordMap = new Map(records.map(record => [`${record.period}|${record.engine}`, record]));
    const engineSummaries: LotecaEvidenceAuditReport['engineSummaries'] = [];
    const comparisons: LotecaEngineComparison[] = [];
    for (const period of LOTECA_EVIDENCE_PERIODS) {
        const periodRecords = LOTECA_EVIDENCE_ENGINES.map(engine => recordMap.get(`${period}|${engine}`)!);
        for (const record of periodRecords) {
            engineSummaries.push({ period, engine: record.engine, evaluatedContests: record.walkForward.evaluatedUnits, meanHits: record.walkForward.meanHits, totalHits: record.walkForward.totalHits });
        }
        for (let a = 0; a < periodRecords.length; a += 1) {
            for (let b = a + 1; b < periodRecords.length; b += 1) {
                const left = periodRecords[a];
                const right = periodRecords[b];
                const rightById = new Map(right.drawEvidence.map(draw => [`${draw.contest}|${draw.date}`, draw.hits]));
                const differences = left.drawEvidence.map(draw => draw.hits - rightById.get(`${draw.contest}|${draw.date}`)!);
                const result = movingBlockBootstrap(differences, replicates, hashSeed(`${period}|${left.engine}|${right.engine}`));
                comparisons.push({
                    period, engineA: left.engine, engineB: right.engine,
                    evaluatedContests: differences.length, blockLength: result.blockLength,
                    meanHitDifferenceAminusB: differences.reduce((sum, value) => sum + value, 0) / differences.length,
                    confidenceInterval95: result.interval, pValueRaw: result.pValue,
                    pValueHolm: 1, significantAfterHolm: false
                });
            }
        }
    }
    applyHolm(comparisons, alpha);
    return {
        schemaVersion: '1.0.0', reportType: 'loteca-exploratory-paired-engine-comparison',
        generatedAt: options.generatedAt ?? new Date().toISOString(),
        source: { candidateCount: 54, evidenceUnits: envelope.manifest.evidenceUnits, periods: [...LOTECA_EVIDENCE_PERIODS], engines: [...LOTECA_EVIDENCE_ENGINES] },
        validation: { records: records.length, comparisons: comparisons.length, pairedContestSetsValidated: true },
        method: { bootstrap: 'circular-moving-block', replicates, familywiseCorrection: 'Holm', alpha, blockLengthRule: 'round(n^(1/3))', baseline: 'not-present-in-source-evidence' },
        engineSummaries, comparisons,
        interpretation: {
            status: 'exploratory-only', baselineComparisonPerformed: false, approvalEligible: false,
            confirmatoryHoldoutOpened: false, profilesApproved: false, weightsPublished: false, runtimeActivated: false,
            note: 'Comparações pareadas entre motores são exploratórias. Sem baseline independente e protocolo confirmatório, nenhum resultado autoriza aprovação, publicação ou ativação de pesos.'
        }
    };
}
