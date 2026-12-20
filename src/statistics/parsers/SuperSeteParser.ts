/**
 * CAMINHO: src/statistics/parsers/SuperSeteParser.ts
 * DATA: 19/11/2026
 * MOTIVO: Garantir leitura estrita de Concurso, Data Sorteio e sete colunas posicionais do Super Sete.
 * RESPONSABILIDADE: Preservar C1..C7, zeros e ordem; rejeitar linhas incompletas ou malformadas sem descarte silencioso.
 * INTEGRAÇÕES: BaseParser; LotteryNormalizer; SuperSeteColumnAnalytics.
 */
import { BaseParser, ParseResult } from './BaseParser';

function parseCalendarDate(value: string): number | null {
    const match = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (!match) return null;
    const day = Number(match[1]);
    const month = Number(match[2]);
    const year = Number(match[3]);
    const date = new Date(year, month - 1, day);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
    return date.getTime();
}

export class SuperSeteParser extends BaseParser {
    constructor() {
        super({ maxNumero: 9, incluirZero: true, numerosPadrao: 7, manterOrdem: true });
    }

    parse(texto: string): ParseResult {
        if (typeof texto !== 'string' || !texto.trim()) {
            throw new Error('[SuperSeteParser] CSV vazio.');
        }
        const linhas = texto.replace(/^\uFEFF/, '').split(/\r?\n/);
        const primeiraLinha = linhas.find(line => line.trim().length > 0) ?? '';
        const separador = primeiraLinha.includes(';') ? ';' : ',';
        const concursos: number[] = [];
        const dados: number[][] = [];
        const datas: string[] = [];
        const vistos = new Set<number>();
        let concursoAnterior = 0;
        let dataAnterior = Number.NEGATIVE_INFINITY;

        linhas.forEach((linha, index) => {
            if (!linha.trim()) return;
            const colunas = linha.split(separador).map(value => value.trim().replace(/^"|"$/g, ''));
            const first = (colunas[0] ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
            if (first === 'concurso' || first === 'concurso numero' || first === 'numero do concurso') return;
            const linhaNumero = index + 1;
            // A Caixa ou o processo de atualização pode acrescentar delimitadores vazios
            // após as sete posições. Aceitamos somente excedentes vazios e os removemos;
            // qualquer conteúdo após C7 continua sendo erro explícito.
            while (colunas.length > 9 && colunas[colunas.length - 1].trim() === '') {
                colunas.pop();
            }
            if (colunas.length !== 9) {
                throw new Error(`[SuperSeteParser] Linha ${linhaNumero}: esperado concurso, data e sete colunas; recebidas ${colunas.length} células após remover somente excedentes vazias.`);
            }
            const contestText = colunas[0];
            if (!/^\d+$/.test(contestText)) throw new Error(`[SuperSeteParser] Linha ${linhaNumero}: concurso inválido "${contestText}".`);
            const contest = Number(contestText);
            if (!Number.isSafeInteger(contest) || contest < 1) throw new Error(`[SuperSeteParser] Linha ${linhaNumero}: número de concurso inválido ${contestText}.`);
            if (vistos.has(contest)) throw new Error(`[SuperSeteParser] Linha ${linhaNumero}: concurso duplicado ${contest}.`);
            const date = this.parseData(colunas[1]);
            if (!date) throw new Error(`[SuperSeteParser] Linha ${linhaNumero}: data inválida "${colunas[1]}".`);
            const dateTimestamp = parseCalendarDate(date);
            if (dateTimestamp === null) throw new Error(`[SuperSeteParser] Linha ${linhaNumero}: data inexistente ou inválida "${colunas[1]}".`);
            if (contest <= concursoAnterior) throw new Error(`[SuperSeteParser] Linha ${linhaNumero}: concursos devem estar em ordem crescente; ${contest} após ${concursoAnterior}.`);
            if (dateTimestamp <= dataAnterior) throw new Error(`[SuperSeteParser] Linha ${linhaNumero}: datas devem estar em ordem estritamente crescente; ${date} não sucede a data anterior.`);
            const digits = colunas.slice(2, 9).map((value, column) => {
                if (!/^\d$/.test(value)) throw new Error(`[SuperSeteParser] Linha ${linhaNumero}, coluna ${column + 1}: esperado um dígito entre 0 e 9; recebido "${value}".`);
                return Number(value);
            });
            if (digits.length !== 7) throw new Error(`[SuperSeteParser] Linha ${linhaNumero}: esperado exatamente sete dígitos.`);
            vistos.add(contest);
            concursoAnterior = contest;
            dataAnterior = dateTimestamp;
            concursos.push(contest);
            datas.push(date);
            dados.push(digits);
        });

        if (dados.length === 0) throw new Error('[SuperSeteParser] Nenhum concurso válido foi encontrado no CSV.');
        return { concursos, dados, datas };
    }
}
