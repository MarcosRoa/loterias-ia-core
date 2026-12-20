// ============================================
// CAMINHO: src/ai/services/TrainingCapabilityMatrix.ts
// DATA: 16/11/2026
// MOTIVO: Expor uma matriz auditável de cobertura real dos adaptadores por motor e modalidade.
// RESPONSABILIDADE: Classificar cada combinação solicitada sem carregar CSV, preparar jobs ou executar treinamento.
// INTEGRAÇÕES: TrainingAdapterRegistry.getCoverageCatalog; TRAINING_ENGINE_IDS; TRAINING_LOTTERY_IDS.
// CONTRATOS: Somente supportedLotteries declaradas autorizam status "supported"; catálogo nulo exige verificação dinâmica.
// DEPENDÊNCIAS FUTURAS: CP-6R.5 poderá usar a matriz no preflight integrado e comparar com perfis pré-registrados.
// RESTRIÇÕES: Não cria adaptadores, não amplia cobertura, não aprova perfis, não abre holdout e não altera runtime/publicação.
// ============================================

import { CsvLoader } from '../../services/CsvLoader';

export type TrainingCapabilityStatus =
    | 'declared-supported'
    | 'unsupported-lottery'
    | 'missing-adapter'
    | 'requires-runtime-check';

export interface TrainingAdapterCoverageDeclaration {
    engine: string;
    supportedLotteries: readonly string[] | null;
}

export interface TrainingCapabilityEntry {
    engine: string;
    lottery: string;
    status: TrainingCapabilityStatus;
    reason: string;
}

export interface TrainingCapabilitySummary {
    requested: number;
    declaredSupported: number;
    unsupportedLottery: number;
    missingAdapter: number;
    requiresRuntimeCheck: number;
}

export interface TrainingCapabilityMatrix {
    entries: TrainingCapabilityEntry[];
    summary: TrainingCapabilitySummary;
}

function canonicalEngine(value: string): string {
    if (typeof value !== 'string' || !value.trim()) {
        throw new Error('[TrainingCapabilityMatrix] engine vazio ou inválido.');
    }
    return value.trim().toLowerCase();
}

function canonicalLottery(value: string): string {
    if (typeof value !== 'string' || !value.trim()) {
        throw new Error('[TrainingCapabilityMatrix] lottery vazia ou inválida.');
    }
    return CsvLoader.normalizeLotteryType(value);
}

/**
 * Produz uma linha para cada motor × modalidade. A função é somente declarativa:
 * não consulta CSVs, não invoca supports(), não chama factories e não treina modelos.
 */
export function buildTrainingCapabilityMatrix(
    engines: readonly string[],
    lotteries: readonly string[],
    adapters: readonly TrainingAdapterCoverageDeclaration[]
): TrainingCapabilityMatrix {
    if (!Array.isArray(engines) || engines.length === 0) {
        throw new Error('[TrainingCapabilityMatrix] Informe ao menos um motor.');
    }
    if (!Array.isArray(lotteries) || lotteries.length === 0) {
        throw new Error('[TrainingCapabilityMatrix] Informe ao menos uma modalidade.');
    }
    if (!Array.isArray(adapters)) {
        throw new Error('[TrainingCapabilityMatrix] Declarações de adaptadores inválidas.');
    }

    const normalizedEngines = [...new Set(engines.map(canonicalEngine))];
    const normalizedLotteries = [...new Set(lotteries.map(canonicalLottery))];
    if (normalizedEngines.length !== engines.length) {
        throw new Error('[TrainingCapabilityMatrix] Motores duplicados após normalização.');
    }
    if (normalizedLotteries.length !== lotteries.length) {
        throw new Error('[TrainingCapabilityMatrix] Modalidades duplicadas após normalização.');
    }

    const adapterByEngine = new Map<string, TrainingAdapterCoverageDeclaration>();
    for (const declaration of adapters) {
        if (!declaration || typeof declaration !== 'object') {
            throw new Error('[TrainingCapabilityMatrix] Declaração de adaptador inválida.');
        }
        const engine = canonicalEngine(declaration.engine);
        if (engine !== declaration.engine) {
            throw new Error(`[TrainingCapabilityMatrix] ID de adaptador não canônico: ${declaration.engine}.`);
        }
        if (adapterByEngine.has(engine)) {
            throw new Error(`[TrainingCapabilityMatrix] Adaptador duplicado: ${engine}.`);
        }
        if (declaration.supportedLotteries !== null && !Array.isArray(declaration.supportedLotteries)) {
            throw new Error(`[TrainingCapabilityMatrix] supportedLotteries inválido para ${engine}.`);
        }
        const supported = declaration.supportedLotteries?.map(canonicalLottery) ?? null;
        if (supported && new Set(supported).size !== supported.length) {
            throw new Error(`[TrainingCapabilityMatrix] Modalidades duplicadas no adaptador ${engine}.`);
        }
        adapterByEngine.set(engine, {
            engine,
            supportedLotteries: supported
        });
    }

    const entries: TrainingCapabilityEntry[] = [];
    for (const engine of normalizedEngines) {
        const adapter = adapterByEngine.get(engine);
        for (const lottery of normalizedLotteries) {
            if (!adapter) {
                entries.push({
                    engine,
                    lottery,
                    status: 'missing-adapter',
                    reason: `Nenhum adaptador registrado para o motor "${engine}".`
                });
                continue;
            }
            if (adapter.supportedLotteries === null) {
                entries.push({
                    engine,
                    lottery,
                    status: 'requires-runtime-check',
                    reason: `O adaptador "${engine}" não declara a lista de modalidades; supports(context) precisa ser verificado no contexto real.`
                });
                continue;
            }
            if (adapter.supportedLotteries.includes(lottery)) {
                entries.push({
                    engine,
                    lottery,
                    status: 'declared-supported',
                    reason: `A modalidade "${lottery}" está declarada no contrato do adaptador "${engine}".`
                });
                continue;
            }
            entries.push({
                engine,
                lottery,
                status: 'unsupported-lottery',
                reason: `O adaptador "${engine}" não declara suporte à modalidade "${lottery}".`
            });
        }
    }

    const count = (status: TrainingCapabilityStatus) => entries.filter(entry => entry.status === status).length;
    return {
        entries,
        summary: {
            requested: entries.length,
            declaredSupported: count('declared-supported'),
            unsupportedLottery: count('unsupported-lottery'),
            missingAdapter: count('missing-adapter'),
            requiresRuntimeCheck: count('requires-runtime-check')
        }
    };
}
