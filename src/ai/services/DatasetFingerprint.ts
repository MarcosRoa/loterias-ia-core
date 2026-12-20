// ============================================
// CAMINHO: src/ai/services/DatasetFingerprint.ts
// DATA: 08/11/2026
// MOTIVO: Gerar uma identificação SHA-256 reproduzível do dataset normalizado utilizado no treinamento.
// ============================================
// IMPLEMENTA:
// - Serialização canônica com chaves de objetos ordenadas.
// - Preservação da ordem de arrays e de resultados posicionais (Super Sete).
// - Conversão determinística de datas.
// - Rejeição de valores não serializáveis ou numéricos inválidos.
// ============================================

import { createHash } from 'node:crypto';

function canonicalize(value: unknown, seen: Set<object>): unknown {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw new Error('[DatasetFingerprint] Número não finito no dataset.');
        return value;
    }
    if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol' || value === undefined) {
        throw new Error(`[DatasetFingerprint] Valor não serializável: ${typeof value}.`);
    }
    if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) throw new Error('[DatasetFingerprint] Data inválida no dataset.');
        return value.toISOString();
    }
    if (Array.isArray(value)) {
        if (seen.has(value)) throw new Error('[DatasetFingerprint] Referência circular no dataset.');
        seen.add(value);
        const result = value.map(item => canonicalize(item, seen));
        seen.delete(value);
        return result;
    }
    if (typeof value === 'object') {
        const objectValue = value as Record<string, unknown>;
        if (seen.has(objectValue)) throw new Error('[DatasetFingerprint] Referência circular no dataset.');
        seen.add(objectValue);
        const result: Record<string, unknown> = {};
        for (const key of Object.keys(objectValue).sort()) {
            // Propriedades opcionais com undefined são omitidas, como no JSON.stringify.
            if (objectValue[key] === undefined) continue;
            result[key] = canonicalize(objectValue[key], seen);
        }
        seen.delete(objectValue);
        return result;
    }
    throw new Error('[DatasetFingerprint] Tipo não suportado no dataset.');
}

export function fingerprintDataset(value: unknown): string {
    const canonical = canonicalize(value, new Set<object>());
    return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}
