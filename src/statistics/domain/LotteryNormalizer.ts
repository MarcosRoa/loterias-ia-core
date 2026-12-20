/**
 * CAMINHO: src/statistics/domain/LotteryNormalizer.ts
 * DATA: 19/11/2026
 * MOTIVO: Normalizar os resultados dos parsers em concursos canônicos e validar todas as dimensões.
 * RESPONSABILIDADE: Validar integridade, alinhar metadados e preservar dimensões posicionais/categóricas.
 * INTEGRAÇÕES: LotteryIdentity, BaseParser.ParseResult e camada de entrada dos motores.
 * RESTRIÇÕES: Não descarta silenciosamente linhas inválidas, não inventa dimensões ausentes e não mistura categorias com dezenas.
 */

import type { ParseResult } from '../parsers/BaseParser';
import { getLotteryIdentity, LotteryId, LotteryIdentityContract } from './LotteryIdentity';

export interface NormalizedLotteryContest {
    readonly lotteryId: LotteryId;
    readonly contest: number;
    readonly date: string;
    /** Resultado principal; posição preservada apenas quando o contrato assim determina. */
    readonly primary: readonly number[];
    /** Dimensões auxiliares tipadas: time, trevos ou mês, sem achatamento em dezenas. */
    readonly auxiliary: Readonly<Record<string, string | number | readonly number[]>>;
    /** Dois resultados da Dupla Sena são agrupados no mesmo concurso. */
    readonly outcomes?: readonly [readonly number[], readonly number[]];
    readonly sourceRows: readonly number[];
}

export interface NormalizedLotteryDataset {
    readonly identity: LotteryIdentityContract;
    readonly contests: readonly NormalizedLotteryContest[];
    readonly sourceRowCount: number;
    readonly normalizedContestCount: number;
}

function fail(lottery: LotteryId, row: number, message: string): never {
    throw new Error(`[LotteryNormalizer:${lottery}] linha ${row + 1}: ${message}`);
}

function parseDate(value: string, lottery: LotteryId, row: number): string {
    if (typeof value !== 'string') fail(lottery, row, 'data ausente ou inválida.');
    let year: number, month: number, day: number;
    const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (br) {
        day = Number(br[1]); month = Number(br[2]); year = Number(br[3]);
    } else if (iso) {
        year = Number(iso[1]); month = Number(iso[2]); day = Number(iso[3]);
    } else {
        fail(lottery, row, `data "${value}" fora dos formatos DD/MM/AAAA ou AAAA-MM-DD.`);
    }
    const date = new Date(Date.UTC(year!, month! - 1, day!));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month! - 1 || date.getUTCDate() !== day) {
        fail(lottery, row, `data inexistente: "${value}".`);
    }
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function validateNumbers(
    values: readonly number[], count: number, min: number, max: number,
    allowRepeated: boolean, lottery: LotteryId, row: number, dimension: string
): number[] {
    if (!Array.isArray(values) || values.length !== count) {
        fail(lottery, row, `${dimension}: esperado ${count} valores; recebido ${values?.length ?? 0}.`);
    }
    if (values.some(value => !Number.isInteger(value) || value < min || value > max)) {
        fail(lottery, row, `${dimension}: valores devem ser inteiros entre ${min} e ${max}.`);
    }
    if (!allowRepeated && new Set(values).size !== values.length) {
        fail(lottery, row, `${dimension}: valores duplicados não são permitidos.`);
    }
    return [...values];
}

function validatePrimary(identity: LotteryIdentityContract, values: readonly number[], row: number): number[] {
    const d = identity.primary;
    return validateNumbers(values, d.count, d.min!, d.max!, d.allowRepeated, identity.id, row, d.id);
}

function normalizeAuxiliary(
    identity: LotteryIdentityContract, raw: unknown, row: number
): Readonly<Record<string, string | number | readonly number[]>> {
    if (identity.auxiliary.length === 0) {
        if (raw !== undefined && raw !== null && raw !== '') {
            fail(identity.id, row, 'dimensão auxiliar inesperada para esta loteria.');
        }
        return Object.freeze({});
    }
    if (raw === undefined || raw === null || raw === '') {
        fail(identity.id, row, `dimensão auxiliar obrigatória ausente: ${identity.auxiliary.map(x => x.id).join(', ')}.`);
    }

    if (identity.id === 'timemania') {
        if (typeof raw !== 'string' || !raw.trim()) fail(identity.id, row, 'Time do Coração precisa ser um nome não vazio.');
        return Object.freeze({ timeCoracao: raw.trim().replace(/\s+/g, ' ') });
    }

    if (identity.id === 'diadesorte') {
        const month = typeof raw === 'number' ? raw : Number(raw);
        if (!Number.isInteger(month) || month < 1 || month > 12) fail(identity.id, row, 'Mês da Sorte deve ser inteiro entre 1 e 12.');
        return Object.freeze({ mesSorte: month });
    }

    if (identity.id === 'milionaria') {
        const value = raw as { trevo1?: unknown; trevo2?: unknown; trevos?: unknown };
        const legacyPair = Array.isArray(value?.trevos) ? value.trevos : undefined;
        const first = value?.trevo1 ?? legacyPair?.[0];
        const second = value?.trevo2 ?? legacyPair?.[1];
        const normalized = validateNumbers(
            [Number(first), Number(second)], 2, 1, 6, false, identity.id, row, 'Trevo 1/Trevo 2'
        );
        if (value?.trevos !== undefined && (!Array.isArray(value.trevos) || value.trevos.length !== 2 ||
            Number(value.trevos[0]) !== normalized[0] || Number(value.trevos[1]) !== normalized[1])) {
            fail(identity.id, row, 'trevos legado diverge das colunas posicionais Trevo1 e Trevo2.');
        }
        return Object.freeze({
            trevo1: normalized[0],
            trevo2: normalized[1],
            trevos: Object.freeze([...normalized])
        });
    }

    fail(identity.id, row, 'contrato auxiliar sem normalizador implementado.');
}

function validateAligned(result: ParseResult, identity: LotteryIdentityContract): void {
    if (!result || !Array.isArray(result.concursos) || !Array.isArray(result.dados) || !Array.isArray(result.datas)) {
        throw new Error(`[LotteryNormalizer:${identity.id}] ParseResult inválido: concursos, dados e datas são obrigatórios.`);
    }
    const n = result.dados.length;
    if (result.concursos.length !== n || result.datas.length !== n) {
        throw new Error(`[LotteryNormalizer:${identity.id}] ParseResult desalinhado: concursos=${result.concursos.length}, dados=${n}, datas=${result.datas.length}.`);
    }
    if (result.dadosExtras !== undefined && (!Array.isArray(result.dadosExtras) || result.dadosExtras.length !== n)) {
        throw new Error(`[LotteryNormalizer:${identity.id}] dadosExtras precisa estar ausente ou alinhado às ${n} linhas.`);
    }
}

export function normalizeLotteryDataset(lottery: string, result: ParseResult): NormalizedLotteryDataset {
    const identity = getLotteryIdentity(lottery);
    validateAligned(result, identity);

    const rows = result.dados.map((numbers, index) => {
        const contest = result.concursos[index];
        if (!Number.isInteger(contest) || contest < 1) fail(identity.id, index, `número de concurso inválido: ${contest}.`);
        return {
            contest,
            date: parseDate(result.datas[index], identity.id, index),
            primary: validatePrimary(identity, numbers, index),
            auxiliary: normalizeAuxiliary(identity, result.dadosExtras?.[index], index),
            sourceRow: index
        };
    });

    if (identity.id === 'duplasena') {
        const grouped = new Map<number, typeof rows>();
        for (const row of rows) {
            const group = grouped.get(row.contest) ?? [];
            group.push(row);
            grouped.set(row.contest, group);
        }
        const contests: NormalizedLotteryContest[] = [];
        for (const [contest, group] of grouped) {
            if (group.length !== 2) {
                fail(identity.id, group[0]?.sourceRow ?? 0, `concurso ${contest} precisa conter exatamente os dois sorteios; encontrados ${group.length}.`);
            }
            if (group[0].date !== group[1].date) fail(identity.id, group[1].sourceRow, `data divergente entre os sorteios do concurso ${contest}.`);
            contests.push(Object.freeze({
                lotteryId: identity.id, contest, date: group[0].date,
                primary: Object.freeze([...group[0].primary]),
                auxiliary: Object.freeze({}),
                outcomes: Object.freeze([
                    Object.freeze([...group[0].primary]),
                    Object.freeze([...group[1].primary])
                ]) as readonly [readonly number[], readonly number[]],
                sourceRows: Object.freeze(group.map(x => x.sourceRow))
            }));
        }
        contests.sort((a, b) => a.contest - b.contest);
        return Object.freeze({
            identity, contests: Object.freeze(contests),
            sourceRowCount: rows.length, normalizedContestCount: contests.length
        });
    }

    const seen = new Set<number>();
    const contests = rows.map(row => {
        if (seen.has(row.contest)) fail(identity.id, row.sourceRow, `concurso duplicado: ${row.contest}.`);
        seen.add(row.contest);
        return Object.freeze({
            lotteryId: identity.id, contest: row.contest, date: row.date,
            primary: Object.freeze([...row.primary]), auxiliary: row.auxiliary,
            sourceRows: Object.freeze([row.sourceRow])
        });
    }).sort((a, b) => a.contest - b.contest);

    return Object.freeze({
        identity, contests: Object.freeze(contests),
        sourceRowCount: rows.length, normalizedContestCount: contests.length
    });
}
