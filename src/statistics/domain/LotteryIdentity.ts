/**
 * CAMINHO: src/statistics/domain/LotteryIdentity.ts
 * DATA: 19/11/2026
 * MOTIVO: Centralizar identidade canônica, aliases e regras estruturais das dez loterias.
 * RESPONSABILIDADE: Fornecer contratos imutáveis de domínio para normalização e integração dos motores.
 * INTEGRAÇÕES: ParserFactory, LotteryNormalizer e futuras camadas de inteligência especializada.
 * RESTRIÇÕES: Não implementa estratégia de motor, não cria defaults metodológicos e não declara aprovação/ativação.
 */

export type LotteryId =
    | 'megasena' | 'quina' | 'lotofacil' | 'lotomania' | 'duplasena'
    | 'timemania' | 'milionaria' | 'loteca' | 'diadesorte' | 'supersete';

export type LotteryDimensionKind = 'unordered-numeric' | 'positional-numeric' | 'categorical' | 'match-outcome';

export interface LotteryDimensionContract {
    readonly id: string;
    readonly kind: LotteryDimensionKind;
    readonly count: number;
    readonly min?: number;
    readonly max?: number;
    readonly allowRepeated: boolean;
    readonly ordered: boolean;
}

export interface LotteryIdentityContract {
    readonly id: LotteryId;
    readonly canonicalName: string;
    readonly aliases: readonly string[];
    readonly primary: LotteryDimensionContract;
    readonly auxiliary: readonly LotteryDimensionContract[];
    readonly outcomesPerContest: 1 | 2;
    readonly parserRowsPerContest: 1 | 2;
}

const numeric = (
    id: string, count: number, min: number, max: number,
    ordered = false, allowRepeated = false
): LotteryDimensionContract => Object.freeze({
    id, kind: ordered ? 'positional-numeric' : 'unordered-numeric',
    count, min, max, allowRepeated, ordered
});

const categorical = (id: string): LotteryDimensionContract => Object.freeze({
    id, kind: 'categorical', count: 1, allowRepeated: false, ordered: false
});

const CONTRACTS: Readonly<Record<LotteryId, LotteryIdentityContract>> = Object.freeze({
    megasena: Object.freeze({
        id: 'megasena', canonicalName: 'Mega-Sena',
        aliases: ['mega-sena', 'mega sena', 'megasena'],
        primary: numeric('dezenas', 6, 1, 60), auxiliary: [],
        outcomesPerContest: 1, parserRowsPerContest: 1
    }),
    quina: Object.freeze({
        id: 'quina', canonicalName: 'Quina', aliases: ['quina'],
        primary: numeric('dezenas', 5, 1, 80), auxiliary: [],
        outcomesPerContest: 1, parserRowsPerContest: 1
    }),
    lotofacil: Object.freeze({
        id: 'lotofacil', canonicalName: 'Lotofácil',
        aliases: ['lotofacil', 'lotofácil', 'lotofacil'],
        primary: numeric('dezenas', 15, 1, 25), auxiliary: [],
        outcomesPerContest: 1, parserRowsPerContest: 1
    }),
    lotomania: Object.freeze({
        id: 'lotomania', canonicalName: 'Lotomania', aliases: ['lotomania'],
        primary: numeric('dezenas', 20, 0, 99), auxiliary: [],
        outcomesPerContest: 1, parserRowsPerContest: 1
    }),
    duplasena: Object.freeze({
        id: 'duplasena', canonicalName: 'Dupla Sena',
        aliases: ['duplasena', 'dupla-sena', 'dupla sena'],
        primary: numeric('dezenas', 6, 1, 50), auxiliary: [],
        outcomesPerContest: 2, parserRowsPerContest: 2
    }),
    timemania: Object.freeze({
        id: 'timemania', canonicalName: 'Timemania', aliases: ['timemania'],
        primary: numeric('dezenas', 7, 1, 80),
        auxiliary: [categorical('timeCoracao')],
        outcomesPerContest: 1, parserRowsPerContest: 1
    }),
    milionaria: Object.freeze({
        id: 'milionaria', canonicalName: '+Milionária',
        aliases: ['milionaria', '+milionaria', 'mais milionaria', 'mais-milionaria'],
        primary: numeric('dezenas', 6, 1, 50),
        auxiliary: [numeric('trevo1', 1, 1, 6, true, true), numeric('trevo2', 1, 1, 6, true, true)],
        outcomesPerContest: 1, parserRowsPerContest: 1
    }),
    loteca: Object.freeze({
        id: 'loteca', canonicalName: 'Loteca', aliases: ['loteca'],
        primary: Object.freeze({
            id: 'partidas', kind: 'match-outcome' as const, count: 14,
            min: 0, max: 2, allowRepeated: true, ordered: true
        }),
        auxiliary: [], outcomesPerContest: 1, parserRowsPerContest: 1
    }),
    diadesorte: Object.freeze({
        id: 'diadesorte', canonicalName: 'Dia de Sorte',
        aliases: ['diadesorte', 'dia-de-sorte', 'dia de sorte'],
        primary: numeric('dezenas', 7, 1, 31),
        auxiliary: [categorical('mesSorte')],
        outcomesPerContest: 1, parserRowsPerContest: 1
    }),
    supersete: Object.freeze({
        id: 'supersete', canonicalName: 'Super Sete',
        aliases: ['supersete', 'super-sete', 'super sete'],
        primary: numeric('colunas', 7, 0, 9, true, true),
        auxiliary: [], outcomesPerContest: 1, parserRowsPerContest: 1
    })
});

function normalizeAlias(value: string): string {
    return value.trim().toLocaleLowerCase('pt-BR')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[\s_-]/g, '');
}

const ALIAS_INDEX = new Map<string, LotteryId>();
for (const contract of Object.values(CONTRACTS)) {
    ALIAS_INDEX.set(normalizeAlias(contract.id), contract.id);
    for (const alias of contract.aliases) ALIAS_INDEX.set(normalizeAlias(alias), contract.id);
}

export function resolveLotteryId(value: string): LotteryId {
    if (typeof value !== 'string' || !value.trim()) {
        throw new Error('[LotteryIdentity] Identificador da loteria é obrigatório.');
    }
    const id = ALIAS_INDEX.get(normalizeAlias(value));
    if (!id) throw new Error(`[LotteryIdentity] Loteria não reconhecida: "${value}".`);
    return id;
}

export function getLotteryIdentity(value: string): LotteryIdentityContract {
    return CONTRACTS[resolveLotteryId(value)];
}

export function listLotteryIdentities(): readonly LotteryIdentityContract[] {
    return Object.values(CONTRACTS);
}
