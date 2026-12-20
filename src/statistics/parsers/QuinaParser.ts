// ============================================
// CP-20A — Parser Quina com contrato estrito.
// Rejeita concursos malformados; nunca ignora, completa ou trunca dezenas.
// ============================================
import { BaseParser, ParseResult } from './BaseParser';

export class QuinaParser extends BaseParser {
    constructor() {
        super({ maxNumero: 80, incluirZero: false, numerosPadrao: 5, manterOrdem: false });
    }

    parse(texto: string): ParseResult {
        if (typeof texto !== 'string' || !texto.trim()) {
            throw new Error('[QuinaParser] Conteúdo CSV vazio.');
        }

        const linhas = texto.replace(/^\uFEFF/, '').split(/\r?\n/);
        const primeiraLinha = linhas.find(line => line.trim().length > 0);
        if (!primeiraLinha) throw new Error('[QuinaParser] CSV sem linhas de dados.');
        const sep = this.detectarSeparador([primeiraLinha]);
        const concursos: number[] = [];
        const dados: number[][] = [];
        const datas: string[] = [];
        const seenContests = new Set<number>();

        for (let index = 0; index < linhas.length; index += 1) {
            const raw = linhas[index];
            if (!raw.trim()) continue;
            const colunas = this.limparColunas(raw.split(sep).map(value => value.trim()));
            const primeiraColuna = (colunas[0] ?? '').replace(/^\uFEFF/, '').trim().toLowerCase();
            if (['concurso', 'concurso nº', 'concurso numero'].includes(primeiraColuna)) continue;

            const { data, dataIndex } = this.extrairData(colunas);
            if (!data || dataIndex < 1) {
                throw new Error(`[QuinaParser] Data do sorteio ausente ou inválida na linha ${index + 1}.`);
            }
            this.assertCalendarDate(data, index + 1);

            const concursoRaw = colunas[dataIndex - 1] ?? '';
            if (!/^\d+$/.test(concursoRaw)) {
                throw new Error(`[QuinaParser] Número do concurso inválido na linha ${index + 1}: "${concursoRaw}".`);
            }
            const concurso = Number(concursoRaw);
            if (!Number.isSafeInteger(concurso) || concurso < 1) {
                throw new Error(`[QuinaParser] Número do concurso fora do domínio na linha ${index + 1}: "${concursoRaw}".`);
            }
            if (seenContests.has(concurso)) {
                throw new Error(`[QuinaParser] Concurso duplicado ${concurso} na linha ${index + 1}.`);
            }

            const rawNumbers = colunas.slice(dataIndex + 1);
            if (rawNumbers.length !== 5) {
                throw new Error(`[QuinaParser] Concurso ${concurso} deve conter exatamente cinco dezenas; recebidas=${rawNumbers.length} na linha ${index + 1}.`);
            }
            const numbers = rawNumbers.map((value, numberIndex) => {
                if (!/^\d+$/.test(value)) {
                    throw new Error(`[QuinaParser] Dezena ${numberIndex + 1} inválida no concurso ${concurso}: "${value}".`);
                }
                const parsed = Number(value);
                if (!Number.isInteger(parsed) || parsed < 1 || parsed > 80) {
                    throw new Error(`[QuinaParser] Dezena fora do intervalo 1..80 no concurso ${concurso}: "${value}".`);
                }
                return parsed;
            });
            if (new Set(numbers).size !== 5) {
                throw new Error(`[QuinaParser] Concurso ${concurso} contém dezenas repetidas.`);
            }

            seenContests.add(concurso);
            concursos.push(concurso);
            dados.push(numbers.sort((a, b) => a - b));
            datas.push(data);
        }

        if (dados.length === 0) throw new Error('[QuinaParser] CSV não contém concursos válidos.');
        return { concursos, dados, datas };
    }

    private assertCalendarDate(date: string, line: number): void {
        const [day, month, year] = date.split('/').map(Number);
        const candidate = new Date(Date.UTC(year, month - 1, day));
        if (candidate.getUTCFullYear() !== year || candidate.getUTCMonth() !== month - 1 || candidate.getUTCDate() !== day) {
            throw new Error(`[QuinaParser] Data inexistente na linha ${line}: "${date}".`);
        }
    }
}
