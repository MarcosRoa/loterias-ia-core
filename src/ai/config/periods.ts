/** CP31-PROD-02 | Rejeita chaves herdadas do protótipo. */
// ============================================
// CAMINHO: src/ai/config/periods.ts
// DATA: 08/11/2026
// MOTIVO: Padronizar os filtros temporais e corrigir limites de calendário.
// ============================================
// IMPLEMENTA:
// - Chaves canônicas 1y, 3y, 5y, 7y, 9y e all.
// - Normalização estrita dos valores recebidos pela API e pelo núcleo.
// - Cálculo da data inicial com ajuste para anos bissextos.
// - Contrato único utilizado por estatísticas, treinamento e pesos.
// ============================================

/** Chaves canônicas utilizadas internamente pelo núcleo Railway. */
export const PERIOD_KEYS = [
    '1y',
    '3y',
    '5y',
    '7y',
    '9y',
    'all'
] as const;

/** Tipo único de período válido para a API, o carregador e o registro de pesos. */
export type PeriodKey = typeof PERIOD_KEYS[number];

/** Metadados fixos dos filtros suportados pela plataforma. */
export interface PeriodDefinition {
    key: PeriodKey;
    label: string;
    years: number | null;
    description: string;
}

/**
 * Catálogo canônico dos períodos.
 * "all" significa todos os concursos disponíveis no CSV validado da modalidade.
 */
export const PERIOD_DEFINITIONS: Readonly<Record<PeriodKey, PeriodDefinition>> = {
    '1y': {
        key: '1y',
        label: '1 ano',
        years: 1,
        description: 'Concursos com data dentro do último ano.'
    },
    '3y': {
        key: '3y',
        label: '3 anos',
        years: 3,
        description: 'Concursos com data dentro dos últimos três anos.'
    },
    '5y': {
        key: '5y',
        label: '5 anos',
        years: 5,
        description: 'Concursos com data dentro dos últimos cinco anos.'
    },
    '7y': {
        key: '7y',
        label: '7 anos',
        years: 7,
        description: 'Concursos com data dentro dos últimos sete anos.'
    },
    '9y': {
        key: '9y',
        label: '9 anos',
        years: 9,
        description: 'Concursos com data dentro dos últimos nove anos.'
    },
    all: {
        key: 'all',
        label: 'Todos os concursos',
        years: null,
        description: 'Todos os concursos disponíveis no CSV validado da modalidade.'
    }
};

/**
 * Converte valores conhecidos da interface/API para a chave canônica.
 * Aceita, por exemplo, 3, "3", "3y" e "3 anos".
 * Não aceita períodos antigos não suportados (como "2y" ou "6m").
 */
export function normalizePeriod(value: unknown): PeriodKey {
    if (typeof value === 'number' && Number.isInteger(value)) {
        value = String(value);
    }

    if (typeof value !== 'string') {
        throw new Error(
            `[Periods] Período inválido: esperado um dos valores ${PERIOD_KEYS.join(', ')}.`
        );
    }

    const normalized = value
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, '');

    const aliases: Readonly<Record<string, PeriodKey>> = {
        '1': '1y',
        '1y': '1y',
        '1ano': '1y',
        '1anos': '1y',
        '3': '3y',
        '3y': '3y',
        '3anos': '3y',
        '5': '5y',
        '5y': '5y',
        '5anos': '5y',
        '7': '7y',
        '7y': '7y',
        '7anos': '7y',
        '9': '9y',
        '9y': '9y',
        '9anos': '9y',
        'all': 'all',
        'todos': 'all',
        'todososconcursos': 'all',
        'todosconcursos': 'all'
    };

    const period = Object.prototype.hasOwnProperty.call(aliases,normalized) ? aliases[normalized] : undefined;

    if (!period) {
        throw new Error(
            `[Periods] Período não suportado: "${String(value)}". ` +
            `Use 1, 3, 5, 7, 9 ou "all".`
        );
    }

    return period;
}

/**
 * Calcula a data inicial do período a partir de uma data de referência.
 * Retorna null para "all". A função não filtra os concursos.
 *
 * Quando o dia não existe no ano de destino (29/02, por exemplo), utiliza
 * o último dia válido do mês de destino, evitando avançar para março.
 */
export function getPeriodStartDate(
    periodValue: unknown,
    referenceDate: Date = new Date()
): Date | null {
    const period = normalizePeriod(periodValue);

    if (!(referenceDate instanceof Date) || Number.isNaN(referenceDate.getTime())) {
        throw new Error('[Periods] Data de referência inválida.');
    }

    const years = PERIOD_DEFINITIONS[period].years;

    if (years === null) {
        return null;
    }

    const targetYear = referenceDate.getFullYear() - years;
    const targetMonth = referenceDate.getMonth();
    const targetDay = Math.min(
        referenceDate.getDate(),
        new Date(targetYear, targetMonth + 1, 0).getDate()
    );

    const startDate = new Date(referenceDate.getTime());
    startDate.setFullYear(targetYear, targetMonth, targetDay);
    return startDate;
}

/** Type guard para validar uma chave canônica já normalizada. */
export function isPeriodKey(value: unknown): value is PeriodKey {
    return typeof value === 'string' && (PERIOD_KEYS as readonly string[]).includes(value);
}
