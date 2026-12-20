// ============================================
// CAMINHO: src/ai/services/DuplaSenaWeightCodec.ts
// DATA: 27/11/2026
// MOTIVO: Serializar pesos dos nove motores no formato plano exigido pelo WeightMetadata/WeightRegistry, preservando esquemas aninhados.
// RESPONSABILIDADE: Converter pesos tipados para mapa numérico versionável e restaurar a estrutura original sem perda de identidade.
// INTEGRAÇÕES: DuplaSenaIndependentEngineTraining; WeightMetadata; WeightRegistry; PeriodEngineWeightAdapter.
// CONTRATOS: Chaves aninhadas usam caminhos separados por ponto; somente folhas numéricas finitas são aceitas; não inventa nem normaliza pesos.
// RESTRIÇÕES: Não publica, aprova ou ativa pesos; não altera schemas de outras loterias.
// ============================================

export type RegistryWeightMap = Record<string, number>;

export function flattenEngineWeights(value: unknown): RegistryWeightMap {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('[DuplaSenaWeightCodec] Pesos devem ser objeto.');
    }
    const result: RegistryWeightMap = {};
    const visit = (node: unknown, prefix: string): void => {
        if (!node || typeof node !== 'object' || Array.isArray(node)) {
            throw new Error(`[DuplaSenaWeightCodec] Nó inválido em ${prefix || '(raiz)'}.`);
        }
        for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
            if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(key)) throw new Error(`[DuplaSenaWeightCodec] Nome de fator inválido: ${key}.`);
            const path = prefix ? `${prefix}.${key}` : key;
            if (typeof child === 'number') {
                if (!Number.isFinite(child)) throw new Error(`[DuplaSenaWeightCodec] Peso não finito: ${path}.`);
                if (Object.prototype.hasOwnProperty.call(result, path)) throw new Error(`[DuplaSenaWeightCodec] Fator duplicado: ${path}.`);
                result[path] = child;
            } else {
                visit(child, path);
            }
        }
    };
    visit(value, '');
    if (Object.keys(result).length === 0) throw new Error('[DuplaSenaWeightCodec] Nenhum fator numérico encontrado.');
    return Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b)));
}

export function restoreEngineWeights(flat: RegistryWeightMap): Record<string, unknown> {
    if (!flat || typeof flat !== 'object' || Array.isArray(flat) || Object.keys(flat).length === 0) {
        throw new Error('[DuplaSenaWeightCodec] Mapa de pesos vazio ou inválido.');
    }
    const root: Record<string, unknown> = {};
    for (const [path, weight] of Object.entries(flat)) {
        if (!Number.isFinite(weight)) throw new Error(`[DuplaSenaWeightCodec] Peso não finito: ${path}.`);
        const parts = path.split('.');
        if (parts.some(part => !/^[A-Za-z][A-Za-z0-9_-]*$/.test(part))) throw new Error(`[DuplaSenaWeightCodec] Caminho inválido: ${path}.`);
        let cursor = root;
        for (let index = 0; index < parts.length - 1; index += 1) {
            const part = parts[index];
            const current = cursor[part];
            if (current === undefined) cursor[part] = {};
            else if (!current || typeof current !== 'object' || Array.isArray(current)) throw new Error(`[DuplaSenaWeightCodec] Colisão de caminho: ${path}.`);
            cursor = cursor[part] as Record<string, unknown>;
        }
        const leaf = parts[parts.length - 1];
        if (Object.prototype.hasOwnProperty.call(cursor, leaf)) throw new Error(`[DuplaSenaWeightCodec] Fator duplicado: ${path}.`);
        cursor[leaf] = weight;
    }
    return root;
}
