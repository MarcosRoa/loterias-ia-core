// CP-24 — parser estrito e isolado da Dupla Sena.
import { BaseParser, ParseResult } from './BaseParser';

export class DuplasenaParser extends BaseParser {
    constructor() {
        super({ maxNumero: 50, incluirZero: false, numerosPadrao: 6, manterOrdem: false });
    }

    parse(texto: string): ParseResult {
        if (typeof texto !== 'string' || !texto.trim()) {
            throw new Error('DuplasenaParser: CSV vazio.');
        }
        const rawLines = texto.replace(/^\uFEFF/, '').split(/\r?\n/);
        const lines = rawLines.map((line, index) => ({ line: line.trim(), index: index + 1 }))
            .filter(item => item.line.length > 0);
        if (lines.length < 2) throw new Error('DuplasenaParser: cabeçalho e ao menos um concurso são obrigatórios.');

        const sep = lines[0].line.includes(';') ? ';' : ',';
        const header = lines[0].line.split(sep).map(value => value.trim().toLowerCase());
        if (!header.some(value => value.includes('concurso')) || !header.some(value => value.includes('data'))) {
            throw new Error('DuplasenaParser: cabeçalho oficial não reconhecido.');
        }

        const dados: number[][] = [];
        const datas: string[] = [];
        const concursos: number[] = [];
        let previousContest = 0;
        let previousDate = '';

        for (const item of lines.slice(1)) {
            const columns = item.line.split(sep).map(value => value.trim());
            if (columns.length !== 15) {
                throw new Error(`DuplasenaParser: linha ${item.index} deve conter exatamente 15 colunas (incluindo separador vazio); segundo sorteio incompleto ou estrutura inválida; recebeu ${columns.length}.`);
            }
            const contestRaw = columns[0];
            const dateRaw = columns[1];
            if (!/^\d+$/.test(contestRaw)) throw new Error(`DuplasenaParser: concurso inválido na linha ${item.index}.`);
            const contest = Number(contestRaw);
            if (!Number.isSafeInteger(contest) || contest < 1 || contest <= previousContest) {
                throw new Error(`DuplasenaParser: concurso duplicado ou fora de ordem na linha ${item.index}: ${contestRaw}.`);
            }
            const dateMatch = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(dateRaw) ||
                /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateRaw);
            if (!dateMatch) throw new Error(`DuplasenaParser: data inválida na linha ${item.index}: ${dateRaw}.`);
            const year = Number(dateRaw.length === 10 && dateRaw[4] === '-' ? dateMatch[1] : dateMatch[3]);
            const month = Number(dateRaw.length === 10 && dateRaw[4] === '-' ? dateMatch[2] : dateMatch[2]);
            const day = Number(dateRaw.length === 10 && dateRaw[4] === '-' ? dateMatch[3] : dateMatch[1]);
            const parsedDate = new Date(Date.UTC(year, month - 1, day));
            if (parsedDate.getUTCFullYear() !== year || parsedDate.getUTCMonth() !== month - 1 || parsedDate.getUTCDate() !== day) {
                throw new Error(`DuplasenaParser: data inexistente na linha ${item.index}: ${dateRaw}.`);
            }
            const normalizedDate = `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;
            const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
            if (previousDate && dateKey < previousDate) {
                throw new Error(`DuplasenaParser: data fora de ordem na linha ${item.index}.`);
            }
            if (columns[8] !== '' && columns[8] !== '0') throw new Error(`DuplasenaParser: separador entre sorteios deve estar vazio ou conter 0 na linha ${item.index}; recebido "${columns[8]}".`);

            const readDraw = (start: number, label: string): number[] => {
                const values = columns.slice(start, start + 6).map(Number);
                const raw = columns.slice(start, start + 6);
                if (raw.length !== 6 || raw.some(value => !/^\d+$/.test(value))) {
                    throw new Error(`DuplasenaParser: ${label} incompleto/inválido no concurso ${contest}.`);
                }
                if (values.some(value => !Number.isInteger(value) || value < 1 || value > 50)) {
                    throw new Error(`DuplasenaParser: ${label} contém dezena fora de 1..50 no concurso ${contest}.`);
                }
                if (new Set(values).size !== 6) throw new Error(`DuplasenaParser: dezenas repetidas no ${label} do concurso ${contest}.`);
                return values.sort((a, b) => a - b);
            };
            const first = readDraw(2, 'primeiro sorteio');
            const second = readDraw(9, 'segundo sorteio');
            dados.push(first, second);
            datas.push(normalizedDate, normalizedDate);
            concursos.push(contest, contest);
            previousContest = contest;
            previousDate = dateKey;
        }
        if (!dados.length) throw new Error('DuplasenaParser: nenhum concurso válido encontrado.');
        return { concursos, dados, datas };
    }
}
