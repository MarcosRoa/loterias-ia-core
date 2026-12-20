/** CP31-PROD-01: identificação do algoritmo de geração, compatível com eventos anteriores. */
/** CAMINHO: src/ai/services/GenerationProvenance.ts | PACOTE: CP30.3-B-REV1 | FINALIDADE: integração empírica descritiva no fluxo nativo. */
/**
 * CAMINHO: src/ai/services/GenerationProvenance.ts
 * DATA: 2026-12-06
 * PACOTE: CP-25 — proveniência ponta a ponta da geração.
 * MOTIVO: preservar identidade, dataset, seed e pesos efetivamente resolvidos
 * durante uma geração, sem depender de estado global compartilhado entre requests.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { withMetaRegistryScope } from './MetaRuntimeWeights';
import { fingerprintDataset } from './DatasetFingerprint';

export interface RuntimeWeightProvenance {
    lottery: string;
    dimension: string;
    period: string;
    engine: string;
    status: 'approved' | 'provisional';
    source: 'meta-weight-registry' | 'weight-registry' | 'global-provisional-catalog' | 'supersete-positional-registry';
    weightsFingerprint: string;
    trainingDatasetHash?: string;
    modelVersion?: string;
    column?: number;
}

export interface EmpiricalReferenceProvenance {
    lottery:string; dimension:string; period:string; engine:string;
    status:'descriptive_baseline_only'; method:'bounded-relative-frequency-v1'; strength:number;
    artifactSha256:string; sourceSha256:string; referenceSha256:string;
    inputScoresSha256:string; outputScoresSha256:string;
}
export interface GenerationProvenanceInput {
    lottery: string;
    period: string;
    engine: string;
    seed: number;
    datasetHash: string;
    datasetRows: number;
    datasetFirstDate: string | null;
    datasetLastDate: string | null;
    runtimeAlgorithmVersion?: string;
    requestedGames: number;
}

export interface GenerationProvenance {
    schemaVersion: '1.0.0';
    generationId: string;
    lottery: string;
    period: string;
    engine: string;
    seed: number;
    dataset: { sha256: string; rows: number; firstDate: string | null; lastDate: string | null };
    runtimeAlgorithmVersion?: string;
    requestedGames: number;
    generatedGames: number;
    runtimeWeights: RuntimeWeightProvenance[];
    empiricalReferences?: EmpiricalReferenceProvenance[];
    weightResolution: 'captured' | 'not-observed';
    gamesSha256: string;
    startedAt: string;
    completedAt: string;
    provenanceSha256: string;
}

interface ActiveGeneration extends GenerationProvenanceInput {
    generationId: string;
    startedAt: string;
    runtimeWeights: RuntimeWeightProvenance[];
    empiricalReferences: EmpiricalReferenceProvenance[];
}

const storage = new AsyncLocalStorage<ActiveGeneration>();

function assertHash(value: string, label: string): void {
    if (!/^[a-f0-9]{64}$/i.test(value)) throw new Error(`[GenerationProvenance] ${label} deve ser SHA-256 hexadecimal.`);
}

export function withGenerationProvenance<T>(input: GenerationProvenanceInput, operation: () => T): { value: T; provenance: GenerationProvenance } {
    if (!input.lottery.trim() || !input.period.trim() || !input.engine.trim()) throw new Error('[GenerationProvenance] Loteria, período e motor são obrigatórios.');
    if (!Number.isSafeInteger(input.seed) || input.seed < 0 || input.seed > 0xffffffff) throw new Error('[GenerationProvenance] Seed deve ser inteiro entre 0 e 2^32-1.');
    if (!Number.isSafeInteger(input.datasetRows) || input.datasetRows < 1 || !Number.isSafeInteger(input.requestedGames) || input.requestedGames < 1) throw new Error('[GenerationProvenance] Quantidade de linhas e jogos deve ser positiva.');
    assertHash(input.datasetHash, 'datasetHash');
    const active: ActiveGeneration = { ...input, generationId: randomUUID(), startedAt: new Date().toISOString(), runtimeWeights: [], empiricalReferences: [] };
    const value = storage.run(active, () => withMetaRegistryScope(operation));
    if (value && typeof (value as any).then === 'function') throw new Error('[GenerationProvenance] A operação deve ser síncrona para manter a captura transacional.');
    return { value, provenance: finalizeGenerationProvenance(active, value) };
}

/** Registra somente resoluções bem-sucedidas; falhas continuam sendo lançadas pelo resolver. */
export function recordRuntimeWeightProvenance(item: RuntimeWeightProvenance): void {
    const active = storage.getStore();
    if (!active) return;
    assertHash(item.weightsFingerprint, 'weightsFingerprint');
    if (item.trainingDatasetHash !== undefined) assertHash(item.trainingDatasetHash, 'trainingDatasetHash');
    const key = `${item.lottery}|${item.dimension}|${item.period}|${item.engine}|${item.column ?? ''}|${item.weightsFingerprint}`;
    if (!active.runtimeWeights.some(existing => `${existing.lottery}|${existing.dimension}|${existing.period}|${existing.engine}|${existing.column ?? ''}|${existing.weightsFingerprint}` === key)) active.runtimeWeights.push({ ...item });
}

export function recordEmpiricalReferenceProvenance(item: EmpiricalReferenceProvenance):void {
    const active=storage.getStore(); if(!active)return;
    if(item.lottery!==active.lottery||item.period!==active.period||item.engine!==active.engine) throw new Error('[GenerationProvenance] Referência fora do contexto.');
    for(const hash of [item.artifactSha256,item.sourceSha256,item.referenceSha256,item.inputScoresSha256,item.outputScoresSha256])assertHash(hash,'empiricalReference');
    if(!active.empiricalReferences.some(x=>x.dimension===item.dimension&&x.inputScoresSha256===item.inputScoresSha256&&x.outputScoresSha256===item.outputScoresSha256))active.empiricalReferences.push({...item});
}
function finalizeGenerationProvenance(active: ActiveGeneration, result: unknown): GenerationProvenance {
    const games = result && typeof result === 'object' && Array.isArray((result as any).games) ? (result as any).games : [];
    const payload = {
        schemaVersion: '1.0.0' as const,
        generationId: active.generationId,
        lottery: active.lottery,
        period: active.period,
        engine: active.engine,
        seed: active.seed,
        dataset: { sha256: active.datasetHash, rows: active.datasetRows, firstDate: active.datasetFirstDate, lastDate: active.datasetLastDate },
        ...(active.runtimeAlgorithmVersion ? {runtimeAlgorithmVersion:active.runtimeAlgorithmVersion}:{}),
        requestedGames: active.requestedGames,
        generatedGames: games.length,
        runtimeWeights: [...active.runtimeWeights],
        ...(active.empiricalReferences.length ? {empiricalReferences: [...active.empiricalReferences]} : {}),
        weightResolution: active.runtimeWeights.length > 0 ? 'captured' as const : 'not-observed' as const,
        gamesSha256: fingerprintDataset(games),
        startedAt: active.startedAt,
        completedAt: new Date().toISOString()
    };
    return { ...payload, provenanceSha256: fingerprintDataset(payload) };
}
