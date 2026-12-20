// CP-13 — AUDITORIA EXPLÍCITA DA COBERTURA ESPECIALIZADA
// Mantém cobertura nativa de campanhas separada de walk-forward especializado diagnóstico.

import { CsvLoader } from '../../services/CsvLoader';
import { TrainingAdapterCoverageDeclaration } from './TrainingCapabilityMatrix';
import { SpecializedLotteryId, SpecializedLotteryTrainingRegistry } from './SpecializedLotteryTrainingRegistry';

export type SpecializedCapabilityStatus =
    | 'native-declared-supported'
    | 'specialized-diagnostic-only'
    | 'requires-runtime-check'
    | 'missing-native-adapter'
    | 'unsupported-lottery';

export interface SpecializedCapabilityEntry {
    engine: string;
    lottery: string;
    status: SpecializedCapabilityStatus;
    source: 'native' | 'specialized' | 'none';
    reason: string;
}

export interface SpecializedCapabilityAudit {
    entries: SpecializedCapabilityEntry[];
    summary: Record<SpecializedCapabilityStatus, number> & { requested: number };
}

function normalizeEngine(value: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new Error('[SpecializedCapabilityAudit] Engine inválido.');
    return value.trim().toLowerCase();
}

function normalizeLottery(value: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new Error('[SpecializedCapabilityAudit] Loteria inválida.');
    return CsvLoader.normalizeLotteryType(value);
}

/**
 * Cruza declarações nativas com o registro diagnóstico especializado.
 * A presença de um adaptador especializado NUNCA é promovida a suporte de campanha nativa.
 */
export function buildSpecializedLotteryCapabilityAudit(
    engines: readonly string[],
    lotteries: readonly string[],
    nativeAdapters: readonly TrainingAdapterCoverageDeclaration[],
    specializedRegistry: SpecializedLotteryTrainingRegistry
): SpecializedCapabilityAudit {
    if (!Array.isArray(engines) || engines.length === 0) throw new Error('[SpecializedCapabilityAudit] Informe engines.');
    if (!Array.isArray(lotteries) || lotteries.length === 0) throw new Error('[SpecializedCapabilityAudit] Informe loterias.');
    if (!Array.isArray(nativeAdapters)) throw new Error('[SpecializedCapabilityAudit] Catálogo nativo inválido.');
    if (!specializedRegistry) throw new Error('[SpecializedCapabilityAudit] Registro especializado obrigatório.');

    const engineIds = engines.map(normalizeEngine);
    const lotteryIds = lotteries.map(normalizeLottery);
    if (new Set(engineIds).size !== engineIds.length) throw new Error('[SpecializedCapabilityAudit] Engines duplicadas.');
    if (new Set(lotteryIds).size !== lotteryIds.length) throw new Error('[SpecializedCapabilityAudit] Loterias duplicadas.');

    const native = new Map<string, readonly string[] | null>();
    for (const adapter of nativeAdapters) {
        if (!adapter || typeof adapter !== 'object') throw new Error('[SpecializedCapabilityAudit] Adaptador nativo inválido.');
        const engine = normalizeEngine(adapter.engine);
        if (engine !== adapter.engine || native.has(engine)) throw new Error(`[SpecializedCapabilityAudit] ID nativo duplicado ou não canônico: ${adapter.engine}.`);
        if (adapter.supportedLotteries !== null && !Array.isArray(adapter.supportedLotteries)) {
            throw new Error(`[SpecializedCapabilityAudit] supportedLotteries inválido para ${engine}.`);
        }
        const supported = adapter.supportedLotteries?.map(normalizeLottery) ?? null;
        if (supported && new Set(supported).size !== supported.length) throw new Error(`[SpecializedCapabilityAudit] Loterias duplicadas em ${engine}.`);
        native.set(engine, supported);
    }

    const specialized = new Set(specializedRegistry.getRegisteredAdapters().map(item => `${item.engine}|${item.lottery}`));
    const entries: SpecializedCapabilityEntry[] = [];
    for (const engine of engineIds) {
        for (const lottery of lotteryIds) {
            const nativeCoverage = native.get(engine);
            if (native.has(engine) && nativeCoverage === null) {
                entries.push({ engine, lottery, status: 'requires-runtime-check', source: 'native', reason: 'Adaptador nativo sem catálogo declarativo; requer verificação dinâmica no contexto real.' });
            } else if (nativeCoverage?.includes(lottery)) {
                entries.push({ engine, lottery, status: 'native-declared-supported', source: 'native', reason: 'Suporte declarado pelo adaptador nativo de campanhas.' });
            } else if (specialized.has(`${engine}|${lottery}`)) {
                entries.push({ engine, lottery, status: 'specialized-diagnostic-only', source: 'specialized', reason: 'Existe walk-forward especializado diagnóstico; não equivale a campanha nativa, aprovação ou suporte de produção.' });
            } else if (!native.has(engine)) {
                entries.push({ engine, lottery, status: 'missing-native-adapter', source: 'none', reason: 'Não existe adaptador nativo nem adaptador especializado registrado para esta combinação.' });
            } else {
                entries.push({ engine, lottery, status: 'unsupported-lottery', source: 'none', reason: 'O adaptador nativo não declara esta modalidade e não há adaptador especializado registrado.' });
            }
        }
    }

    const statuses: SpecializedCapabilityStatus[] = [
        'native-declared-supported', 'specialized-diagnostic-only', 'requires-runtime-check',
        'missing-native-adapter', 'unsupported-lottery'
    ];
    const summary = Object.fromEntries(statuses.map(status => [status, entries.filter(entry => entry.status === status).length])) as Record<SpecializedCapabilityStatus, number>;
    return { entries, summary: { requested: entries.length, ...summary } };
}

export function isSpecializedLotteryId(value: string): value is SpecializedLotteryId {
    return ['duplasena', 'supersete', 'loteca'].includes(normalizeLottery(value));
}
