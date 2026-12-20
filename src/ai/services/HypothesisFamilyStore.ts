// ============================================
// CAMINHO: src/ai/services/HypothesisFamilyStore.ts
// DATA: 10/11/2026
// MOTIVO: Congelar e persistir a família de hipóteses antes do treinamento, evitando seleção posterior dos testes.
// ============================================
// IMPLEMENTA:
// - Definição prévia das combinações loteria × período × motor elegíveis.
// - Registro do dataset e do baseline matemático de cada hipótese.
// - Hash SHA-256 canônico da família, independente da ordem de entrada.
// - Persistência imutável antes da execução das campanhas.
// - Verificação separada do hash estatístico e do hash de integridade do manifesto.
// - Reutilização idempotente do mesmo plano sem alterar o instante original de congelamento.
// ============================================

import fs from 'node:fs';
import path from 'node:path';
import { fingerprintDataset } from './DatasetFingerprint';
import { HypergeometricBaselineConfig } from './HypergeometricBaseline';

export interface FrozenHypothesisDefinition {
    key: string;
    lottery: string;
    period: string;
    engine: string;
    /** Presente exclusivamente nas hipóteses Dupla Sena; separa os dois sorteios. */
    drawNumber?: 1 | 2;
    /** Obrigatória para Super Sete; mantém cada coluna como hipótese independente. */
    column?: 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6' | 'C7';
    datasetHash: string;
    chanceBaseline: HypergeometricBaselineConfig;
}

export interface HypothesisFamilyScope {
    lotteries: string[];
    periods: string[];
    engines: string[];
}

export interface FrozenHypothesisFamilyManifest {
    schemaVersion: '1.1.0';
    familyId: string;
    /** Hash do conteúdo estatístico: escopo, datasets e baselines. */
    familyHash: string;
    /** Hash de integridade do manifesto completo, incluindo frozenAt. */
    manifestHash: string;
    frozenAt: string;
    referenceDate: string;
    scope: HypothesisFamilyScope;
    hypotheses: FrozenHypothesisDefinition[];
}

export interface FreezeHypothesisFamilyInput {
    frozenAt: string;
    referenceDate: string;
    scope: HypothesisFamilyScope;
    hypotheses: readonly FrozenHypothesisDefinition[];
}

const HASH_PATTERN = /^[a-f0-9]{64}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function assertIsoDate(value: string, field: string): void {
    if (!DATE_PATTERN.test(value)) {
        throw new Error(`[HypothesisFamilyStore] ${field} deve usar YYYY-MM-DD.`);
    }
    const timestamp = Date.parse(`${value}T00:00:00.000Z`);
    if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value) {
        throw new Error(`[HypothesisFamilyStore] ${field} contém uma data inválida.`);
    }
}

function assertIsoTimestamp(value: string, field: string): void {
    if (typeof value !== 'string' || !value.includes('T') || Number.isNaN(Date.parse(value)) ||
        new Date(value).toISOString() !== value) {
        throw new Error(`[HypothesisFamilyStore] ${field} deve ser timestamp ISO-8601 canônico.`);
    }
}

function uniqueSorted(values: readonly string[], field: string): string[] {
    if (!Array.isArray(values) || values.length === 0 || values.some(value => typeof value !== 'string' || !value.trim())) {
        throw new Error(`[HypothesisFamilyStore] ${field} deve conter identificadores não vazios.`);
    }
    const normalized = [...new Set(values.map(value => value.trim()))].sort();
    return normalized;
}

function validateBaselineConfig(config: HypergeometricBaselineConfig, key: string): void {
    if (!config || typeof config !== 'object' ||
        !Number.isInteger(config.populationSize) || config.populationSize < 2 ||
        !Number.isInteger(config.drawnNumbers) || config.drawnNumbers < 1 ||
        config.drawnNumbers > config.populationSize ||
        !Number.isInteger(config.selectedNumbers) || config.selectedNumbers < 1 ||
        config.selectedNumbers > config.populationSize ||
        (config.exactCalculationMaxDraws !== undefined &&
            (!Number.isInteger(config.exactCalculationMaxDraws) || config.exactCalculationMaxDraws < 1))) {
        throw new Error(`[HypothesisFamilyStore] Baseline matemático inválido para ${key}.`);
    }
}

function canonicalPayload(input: {
    referenceDate: string;
    scope: HypothesisFamilyScope;
    hypotheses: readonly FrozenHypothesisDefinition[];
}) {
    return {
        schemaVersion: '1.1.0' as const,
        referenceDate: input.referenceDate,
        scope: {
            lotteries: [...input.scope.lotteries].sort(),
            periods: [...input.scope.periods].sort(),
            engines: [...input.scope.engines].sort()
        },
        hypotheses: [...input.hypotheses]
            .sort((a, b) => a.key.localeCompare(b.key))
            .map(item => ({
                key: item.key,
                lottery: item.lottery,
                period: item.period,
                engine: item.engine,
                ...(item.drawNumber === undefined ? {} : { drawNumber: item.drawNumber }),
                ...(item.column === undefined ? {} : { column: item.column }),
                datasetHash: item.datasetHash,
                chanceBaseline: { ...item.chanceBaseline }
            }))
    };
}

export function buildFrozenHypothesisFamily(input: FreezeHypothesisFamilyInput): FrozenHypothesisFamilyManifest {
    if (!input || typeof input !== 'object') {
        throw new Error('[HypothesisFamilyStore] Entrada da família ausente.');
    }
    assertIsoTimestamp(input.frozenAt, 'frozenAt');
    assertIsoDate(input.referenceDate, 'referenceDate');

    const scope: HypothesisFamilyScope = {
        lotteries: uniqueSorted(input.scope?.lotteries ?? [], 'scope.lotteries'),
        periods: uniqueSorted(input.scope?.periods ?? [], 'scope.periods'),
        engines: uniqueSorted(input.scope?.engines ?? [], 'scope.engines')
    };

    if (!Array.isArray(input.hypotheses) || input.hypotheses.length === 0) {
        throw new Error('[HypothesisFamilyStore] A família precisa conter ao menos uma hipótese elegível.');
    }

    const seen = new Set<string>();
    const hypotheses = [...input.hypotheses]
        .map(item => ({
            ...item,
            lottery: item.lottery.trim().toLowerCase(),
            period: item.period.trim().toLowerCase(),
            engine: item.engine.trim().toLowerCase(),
            datasetHash: item.datasetHash.toLowerCase(),
            chanceBaseline: { ...item.chanceBaseline }
        }))
        .sort((a, b) => a.key.localeCompare(b.key));

    for (const item of hypotheses) {
        if (item.lottery === 'supersete' && !/^C[1-7]$/.test(item.column ?? '')) throw new Error(`[HypothesisFamilyStore] Super Sete exige coluna C1..C7 em ${item.key}.`);
        if (item.lottery !== 'supersete' && item.column !== undefined) throw new Error(`[HypothesisFamilyStore] column só pode ser usado por Super Sete: ${item.key}.`);
        if (item.lottery === 'duplasena' && item.drawNumber !== 1 && item.drawNumber !== 2) {
            throw new Error(`[HypothesisFamilyStore] Dupla Sena exige drawNumber 1 ou 2 em ${item.key}.`);
        }
        if (item.lottery !== 'duplasena' && item.drawNumber !== undefined) {
            throw new Error(`[HypothesisFamilyStore] drawNumber só pode ser usado pela Dupla Sena: ${item.key}.`);
        }
        const expectedKey = item.lottery === 'duplasena'
            ? `${item.lottery}|${item.period}|${item.engine}|${item.drawNumber}`
            : item.lottery === 'supersete'
                ? `${item.lottery}|${item.period}|${item.engine}|${item.column}`
                : `${item.lottery}|${item.period}|${item.engine}`;
        if (!item.key || item.key !== expectedKey) {
            throw new Error(`[HypothesisFamilyStore] Chave de hipótese incompatível: ${String(item.key)}; esperado ${expectedKey}.`);
        }
        if (seen.has(item.key)) {
            throw new Error(`[HypothesisFamilyStore] Hipótese duplicada: ${item.key}.`);
        }
        seen.add(item.key);
        if (!HASH_PATTERN.test(item.datasetHash)) {
            throw new Error(`[HypothesisFamilyStore] datasetHash inválido para ${item.key}.`);
        }
        if (!scope.lotteries.includes(item.lottery) || !scope.periods.includes(item.period) || !scope.engines.includes(item.engine)) {
            throw new Error(`[HypothesisFamilyStore] A hipótese ${item.key} está fora do escopo congelado.`);
        }
        validateBaselineConfig(item.chanceBaseline, item.key);
    }

    const payload = canonicalPayload({ referenceDate: input.referenceDate, scope, hypotheses });
    const familyHash = fingerprintDataset(payload);
    const familyId = `family-${familyHash.slice(0, 24)}`;
    const manifestHash = fingerprintDataset({ familyId, familyHash, frozenAt: input.frozenAt });
    return {
        ...payload,
        familyId,
        familyHash,
        manifestHash,
        frozenAt: input.frozenAt
    };
}

export function verifyFrozenHypothesisFamily(value: unknown): asserts value is FrozenHypothesisFamilyManifest {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('[HypothesisFamilyStore] Manifesto de família inválido.');
    }
    const manifest = value as Partial<FrozenHypothesisFamilyManifest>;
    if (manifest.schemaVersion !== '1.1.0' || typeof manifest.familyId !== 'string' ||
        typeof manifest.familyHash !== 'string' || !HASH_PATTERN.test(manifest.familyHash) ||
        typeof manifest.manifestHash !== 'string' || !HASH_PATTERN.test(manifest.manifestHash) ||
        manifest.familyId !== `family-${manifest.familyHash.slice(0, 24)}`) {
        throw new Error('[HypothesisFamilyStore] Identidade ou versão da família inválida.');
    }
    assertIsoTimestamp(manifest.frozenAt!, 'frozenAt');
    assertIsoDate(manifest.referenceDate!, 'referenceDate');

    const rebuilt = buildFrozenHypothesisFamily({
        frozenAt: manifest.frozenAt!,
        referenceDate: manifest.referenceDate!,
        scope: manifest.scope!,
        hypotheses: manifest.hypotheses!
    });
    if (rebuilt.familyHash !== manifest.familyHash || rebuilt.familyId !== manifest.familyId) {
        throw new Error('[HypothesisFamilyStore] Hash da família não confere com o conteúdo congelado.');
    }
    const expectedManifestHash = fingerprintDataset({
        familyId: manifest.familyId,
        familyHash: manifest.familyHash,
        frozenAt: manifest.frozenAt
    });
    if (expectedManifestHash !== manifest.manifestHash) {
        throw new Error('[HypothesisFamilyStore] Hash de integridade do manifesto não confere.');
    }
}

function writeImmutableJson(filePath: string, value: FrozenHypothesisFamilyManifest): FrozenHypothesisFamilyManifest {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const content = `${JSON.stringify(value, null, 2)}\n`;
    if (fs.existsSync(filePath)) {
        const existing = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
        verifyFrozenHypothesisFamily(existing);
        const stored = existing as FrozenHypothesisFamilyManifest;
        if (stored.familyHash !== value.familyHash) {
            throw new Error(`[HypothesisFamilyStore] Já existe conteúdo diferente para a família ${path.basename(filePath)}.`);
        }
        // O ID representa o plano estatístico. Repetir o mesmo plano retorna o
        // manifesto original, preservando o instante em que ele foi congelado.
        return stored;
    }

    const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    let descriptor: number | undefined;
    try {
        descriptor = fs.openSync(temporaryPath, 'wx', 0o600);
        fs.writeFileSync(descriptor, content, 'utf8');
        fs.fsyncSync(descriptor);
        fs.closeSync(descriptor);
        descriptor = undefined;
        fs.renameSync(temporaryPath, filePath);
        return value;
    } catch (error) {
        if (descriptor !== undefined) fs.closeSync(descriptor);
        try { fs.unlinkSync(temporaryPath); } catch { /* limpeza best effort */ }
        if (fs.existsSync(filePath)) {
            const existing = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
            verifyFrozenHypothesisFamily(existing);
            const stored = existing as FrozenHypothesisFamilyManifest;
            if (stored.familyHash === value.familyHash) return stored;
        }
        throw error;
    }
}

export class HypothesisFamilyStore {
    constructor(private readonly rootDirectory = path.join(process.cwd(), 'artifacts', 'training-runs', 'families')) {}

    freeze(input: FreezeHypothesisFamilyInput): { manifest: FrozenHypothesisFamilyManifest; filePath: string } {
        const manifest = buildFrozenHypothesisFamily(input);
        const filePath = path.join(this.rootDirectory, `${manifest.familyId}.json`);
        const persisted = writeImmutableJson(filePath, manifest);
        return { manifest: persisted, filePath };
    }

    load(filePath: string): FrozenHypothesisFamilyManifest {
        const manifest = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
        verifyFrozenHypothesisFamily(manifest);
        return manifest;
    }
}
