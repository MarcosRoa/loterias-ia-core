// ============================================
// CAMINHO: src/security/CsvAccess.ts
// DATA: 10/11/2026
// MOTIVO: Impedir que parâmetros de rota sejam usados para selecionar caminhos arbitrários de arquivos CSV.
// ============================================
// IMPLEMENTA:
// - Allowlist explícita das dez modalidades suportadas.
// - Normalização de acentos e aliases conhecidos.
// - Resolução somente para nomes fixos de arquivos CSV.
// - Rejeição de traversal, separadores e nomes desconhecidos.
// ============================================

const CSV_FILES: Readonly<Record<string, string>> = Object.freeze({
    megasena: 'megasena.csv',
    quina: 'quina.csv',
    lotofacil: 'lotofacil.csv',
    lotomania: 'lotomania.csv',
    duplasena: 'duplasena.csv',
    timemania: 'timemania.csv',
    milionaria: 'milionaria.csv',
    diadesorte: 'diadesorte.csv',
    supersete: 'supersete.csv',
    loteca: 'loteca.csv'
});

export function normalizeLotteryRouteParameter(value: unknown): string | null {
    if (typeof value !== 'string' || value.length === 0 || value.length > 40) return null;
    if (value.includes('/') || value.includes('\\') || value.includes('..') || value.includes('%')) return null;

    const normalized = value
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[\s_-]/g, '');

    const aliases: Readonly<Record<string, string>> = {
        mega: 'megasena',
        megasena: 'megasena',
        quina: 'quina',
        lotofacil: 'lotofacil',
        lotomania: 'lotomania',
        duplasena: 'duplasena',
        timemania: 'timemania',
        milionaria: 'milionaria',
        '+milionaria': 'milionaria',
        diadesorte: 'diadesorte',
        supersete: 'supersete',
        loteca: 'loteca'
    };

    return aliases[normalized] ?? null;
}

export function resolveCsvFileName(value: unknown): string | null {
    const lottery = normalizeLotteryRouteParameter(value);
    return lottery ? CSV_FILES[lottery] ?? null : null;
}

export const CSV_LOTTERY_KEYS = Object.freeze(Object.keys(CSV_FILES));
