/**
 * CP-17A — Parser estrutural da +Milionária.
 * Lê as colunas oficiais por identidade, nunca pela faixa numérica dos valores.
 * Preserva Trevo 1 e Trevo 2 como dimensões posicionais independentes e mantém
 * `trevos: [trevo1, trevo2]` para compatibilidade com consumidores existentes.
 */
import { BaseParser, ParseResult } from './BaseParser';

export type MilionariaTrevoPair = readonly [trevo1: number, trevo2: number];
export interface MilionariaDrawExtras {
    readonly trevo1: number;
    readonly trevo2: number;
    /** Compatibilidade legada; a ordem corresponde às colunas Trevo1 e Trevo2. */
    readonly trevos: MilionariaTrevoPair;
}

const REQUIRED_HEADERS = [
    'concurso', 'data sorteio', 'bola1', 'bola2', 'bola3',
    'bola4', 'bola5', 'bola6', 'trevo1', 'trevo2'
] as const;

function normalizeHeader(value: string): string {
    return value.trim().replace(/^\uFEFF/, '').toLocaleLowerCase('pt-BR')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
}

export class MilionariaParser extends BaseParser {
    constructor() {
        super({ maxNumero: 50, incluirZero: false, numerosPadrao: 6, manterOrdem: false });
    }

    private parseCsvLine(line: string, lineNumber: number, delimiter: string): string[] {
        const fields: string[] = [];
        let value = '';
        let quoted = false;
        for (let index = 0; index < line.length; index += 1) {
            const char = line[index];
            if (char === '"') {
                if (quoted && line[index + 1] === '"') {
                    value += '"';
                    index += 1;
                } else if (quoted) {
                    quoted = false;
                } else if (value.length === 0) {
                    quoted = true;
                } else {
                    throw new Error(`[MilionariaParser] Aspa fora de campo citado na linha ${lineNumber}.`);
                }
            } else if (char === delimiter && !quoted) {
                fields.push(value.trim());
                value = '';
            } else {
                value += char;
            }
        }
        if (quoted) throw new Error(`[MilionariaParser] Aspas não fechadas na linha ${lineNumber}.`);
        fields.push(value.trim());
        return fields;
    }

    private parseDateStrict(raw: string, lineNumber: number): string {
        const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw)
            ?? /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
        if (!match) throw new Error(`[MilionariaParser] Data inválida na linha ${lineNumber}: "${raw}".`);
        let year: number, month: number, day: number;
        if (raw.includes('/')) {
            day = Number(match[1]); month = Number(match[2]); year = Number(match[3]);
        } else {
            year = Number(match[1]); month = Number(match[2]); day = Number(match[3]);
        }
        const date = new Date(Date.UTC(year, month - 1, day));
        if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
            throw new Error(`[MilionariaParser] Data inexistente na linha ${lineNumber}: "${raw}".`);
        }
        return `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${String(year).padStart(4, '0')}`;
    }

    private readInteger(raw: string | undefined, label: string, lineNumber: number, min: number, max: number): number {
        const value = (raw ?? '').trim();
        if (!/^\d+$/.test(value)) throw new Error(`[MilionariaParser] ${label} ausente ou inválido na linha ${lineNumber}: "${value}".`);
        const number = Number(value);
        if (!Number.isSafeInteger(number) || number < min || number > max) {
            throw new Error(`[MilionariaParser] ${label} fora do domínio ${min}..${max} na linha ${lineNumber}: "${value}".`);
        }
        return number;
    }

    parse(texto: string): ParseResult {
        if (typeof texto !== 'string' || !texto.trim()) throw new Error('[MilionariaParser] Conteúdo CSV vazio.');
        const normalized = texto.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
        const lines = normalized.split('\n');
        const firstLine = lines.find(line => line.trim());
        if (!firstLine) throw new Error('[MilionariaParser] Nenhuma linha encontrada.');
        const delimiter = (firstLine.match(/;/g)?.length ?? 0) >= (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
        const firstFields = this.parseCsvLine(firstLine, lines.indexOf(firstLine) + 1, delimiter);
        const normalizedHeaders = firstFields.map(normalizeHeader);
        const hasHeader = normalizedHeaders.includes('concurso') && normalizedHeaders.includes('data sorteio');
        let indexes: Record<string, number>;
        let startLine: number;
        if (hasHeader) {
            indexes = Object.fromEntries(REQUIRED_HEADERS.map(header => {
                const index = normalizedHeaders.indexOf(header);
                if (index < 0) throw new Error(`[MilionariaParser] Cabeçalho obrigatório ausente: "${header}".`);
                return [header, index];
            }));
            startLine = lines.indexOf(firstLine) + 1;
        } else {
            // Layout sem cabeçalho aceito para fixtures e integrações legadas:
            // concurso, data, seis bolas, Trevo 1, Trevo 2.
            indexes = Object.fromEntries(REQUIRED_HEADERS.map((header, index) => [header, index]));
            startLine = lines.indexOf(firstLine);
        }

        const concursos: number[] = [];
        const dados: number[][] = [];
        const datas: string[] = [];
        const dadosExtras: MilionariaDrawExtras[] = [];
        const seen = new Set<number>();
        let previousContest = 0;
        let previousDate = '';

        for (let lineIndex = startLine; lineIndex < lines.length; lineIndex += 1) {
            const rawLine = lines[lineIndex];
            if (!rawLine.trim()) continue;
            const lineNumber = lineIndex + 1;
            const columns = this.parseCsvLine(rawLine, lineNumber, delimiter);
            // Linhas completamente vazias no fim do CSV são ignoradas; registros
            // parcialmente preenchidos são erro explícito, nunca descartados.
            if (columns.every(value => value.trim() === '')) continue;
            const get = (header: typeof REQUIRED_HEADERS[number]) => columns[indexes[header]];
            const contest = this.readInteger(get('concurso'), 'Concurso', lineNumber, 1, Number.MAX_SAFE_INTEGER);
            if (seen.has(contest)) throw new Error(`[MilionariaParser] Concurso duplicado na linha ${lineNumber}: ${contest}.`);
            if (contest <= previousContest) throw new Error(`[MilionariaParser] Concursos fora de ordem na linha ${lineNumber}: ${contest} após ${previousContest}.`);
            const date = this.parseDateStrict((get('data sorteio') ?? '').trim(), lineNumber);
            const [day, month, year] = date.split('/').map(Number);
            const isoDate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
            if (previousDate && isoDate < previousDate) throw new Error(`[MilionariaParser] Datas fora de ordem na linha ${lineNumber}: ${date}.`);

            const numbers = ([1, 2, 3, 4, 5, 6] as const).map(position =>
                this.readInteger(get(`bola${position}` as typeof REQUIRED_HEADERS[number]), `Bola${position}`, lineNumber, 1, 50)
            );
            if (new Set(numbers).size !== 6) throw new Error(`[MilionariaParser] Dezenas principais repetidas na linha ${lineNumber}, concurso ${contest}.`);
            const trevo1 = this.readInteger(get('trevo1'), 'Trevo1', lineNumber, 1, 6);
            const trevo2 = this.readInteger(get('trevo2'), 'Trevo2', lineNumber, 1, 6);
            if (trevo1 === trevo2) throw new Error(`[MilionariaParser] Trevo1 e Trevo2 não podem ser iguais na linha ${lineNumber}, concurso ${contest}.`);

            seen.add(contest);
            previousContest = contest;
            previousDate = isoDate;
            concursos.push(contest);
            dados.push(numbers.sort((a, b) => a - b));
            datas.push(date);
            dadosExtras.push(Object.freeze({ trevo1, trevo2, trevos: Object.freeze([trevo1, trevo2]) as MilionariaTrevoPair }));
        }
        if (dados.length === 0) throw new Error('[MilionariaParser] Nenhum concurso válido foi encontrado.');
        return { concursos, dados, datas, dadosExtras };
    }
}
