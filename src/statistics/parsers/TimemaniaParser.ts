// ============================================
// CP-16A — PARSER ESTRUTURAL DA TIMEMANIA
// ============================================
// Mantém as duas dimensões separadas: sete dezenas e Time do Coração.
// Não cria aliases de clubes nem tenta corrigir grafias por inferência.

import { BaseParser, ParseResult } from './BaseParser';

export class TimemaniaParser extends BaseParser {
    constructor() {
        super({
            maxNumero: 80,
            incluirZero: false,
            numerosPadrao: 7,
            manterOrdem: false
        });
    }

    private splitSemicolonLine(line: string, lineNumber: number): string[] {
        const fields: string[] = [];
        let value = '';
        let quoted = false;

        for (let index = 0; index < line.length; index += 1) {
            const char = line[index];
            if (char === '"') {
                if (quoted && line[index + 1] === '"') {
                    value += '"';
                    index += 1;
                } else {
                    quoted = !quoted;
                }
            } else if (char === ';' && !quoted) {
                fields.push(value.trim());
                value = '';
            } else {
                value += char;
            }
        }

        if (quoted) {
            throw new Error(`[TimemaniaParser] Aspas não fechadas na linha ${lineNumber}.`);
        }
        fields.push(value.trim());
        return fields;
    }

    parse(texto: string): ParseResult {
        if (typeof texto !== 'string' || !texto.trim()) {
            throw new Error('[TimemaniaParser] Conteúdo CSV vazio.');
        }

        if (texto.includes('\uFFFD')) throw new Error('[TimemaniaParser] CSV contém caractere de substituição U+FFFD; codificação/identidade textual corrompida.');
        if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(texto)) throw new Error('[TimemaniaParser] CSV contém caracteres de controle inválidos.');
        const normalizedText = texto.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
        const lines = normalizedText.split('\n');
        const concursos: number[] = [];
        const dados: number[][] = [];
        const datas: string[] = [];
        const dadosExtras: string[] = [];
        const seenContests = new Set<number>();

        for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
            const rawLine = lines[lineIndex];
            if (!rawLine.trim()) continue;

            const columns = this.splitSemicolonLine(rawLine, lineIndex + 1);
            const first = (columns[0] ?? '').replace(/^\uFEFF/, '').trim().toLocaleLowerCase('pt-BR');

            if (first === 'concurso' || first === 'concurso ') {
                const header = columns.map(value => value.trim().toLocaleLowerCase('pt-BR').normalize('NFC'));
                const expected = ['concurso','data sorteio','bola1','bola2','bola3','bola4','bola5','bola6','bola7'];
                if (header.length !== 10 || expected.some((value, index) => header[index] !== value)) {
                    throw new Error('[TimemaniaParser] Cabeçalho incompatível: esperadas as colunas Concurso, Data Sorteio, Bola1..Bola7 e Time Coração.');
                }
                const teamHeader = header[9].normalize('NFD').replace(/[\u0300-\u036f]/g, '');
                if (teamHeader !== 'time coracao') throw new Error('[TimemaniaParser] Cabeçalho da coluna Time do Coração inválido.');
                continue;
            }
            const { data, dataIndex } = this.extrairData(columns);
            if (!data) {
                throw new Error(`[TimemaniaParser] Data ausente ou inválida na linha ${lineIndex + 1}.`);
            }

            const contestIndex = dataIndex - 1;
            if (contestIndex < 0) {
                throw new Error(`[TimemaniaParser] Concurso ausente na linha ${lineIndex + 1}.`);
            }
            const contestText = columns[contestIndex]?.trim() ?? '';
            if (!/^\d+$/.test(contestText)) {
                throw new Error(`[TimemaniaParser] Concurso inválido na linha ${lineIndex + 1}: "${contestText}".`);
            }
            const contest = Number(contestText);
            if (!Number.isSafeInteger(contest) || contest < 1 || seenContests.has(contest)) {
                throw new Error(`[TimemaniaParser] Concurso inválido ou duplicado na linha ${lineIndex + 1}: ${contestText}.`);
            }

            // A estrutura oficial é: concurso, data, sete dezenas, Time do Coração.
            const teamIndex = dataIndex + 8;
            const team = columns[teamIndex]?.trim() ?? '';
            if (!team || /^\d+$/.test(team) || /[\uFFFD\u0000-\u001F]/.test(team)) {
                throw new Error(`[TimemaniaParser] Time do Coração ausente/inválido na linha ${lineIndex + 1}.`);
            }

            const numberFields = columns.slice(dataIndex + 1, dataIndex + 8);
            if (numberFields.length !== 7) {
                throw new Error(`[TimemaniaParser] Esperadas exatamente sete dezenas na linha ${lineIndex + 1}; recebidas ${numberFields.length}.`);
            }
            const numbers = numberFields.map((field, index) => {
                if (!/^\d+$/.test(field)) {
                    throw new Error(`[TimemaniaParser] Dezena ${index + 1} inválida na linha ${lineIndex + 1}: "${field}".`);
                }
                const number = Number(field);
                if (!Number.isInteger(number) || number < 1 || number > 80) {
                    throw new Error(`[TimemaniaParser] Dezena fora do intervalo 1..80 na linha ${lineIndex + 1}: ${field}.`);
                }
                return number;
            });

            if (new Set(numbers).size !== 7) {
                throw new Error(`[TimemaniaParser] Dezenas repetidas na linha ${lineIndex + 1}.`);
            }

            seenContests.add(contest);
            concursos.push(contest);
            dados.push(numbers.sort((a, b) => a - b));
            datas.push(data);
            dadosExtras.push(team);
        }

        if (dados.length === 0) {
            throw new Error('[TimemaniaParser] Nenhum concurso válido foi encontrado.');
        }

        return { concursos, dados, datas, dadosExtras };
    }
}
