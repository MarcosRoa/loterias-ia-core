// CP-29A — parser Loteca estrito: os 14 resultados de cada concurso são obrigatórios.
import { BaseParser, ParseResult } from './BaseParser';

export class LotecaParser extends BaseParser {
    constructor() {
        super({ maxNumero: 2, incluirZero: false, numerosPadrao: 14, manterOrdem: true });
    }

    parse(texto: string): ParseResult {
        if (typeof texto !== 'string' || !texto.trim()) throw new Error('[LotecaParser] CSV vazio.');
        const linhas = texto.replace(/^\uFEFF/, '').split(/\r?\n/);
        const firstLine = linhas.find(line => line.trim());
        if (!firstLine) throw new Error('[LotecaParser] CSV sem linhas de dados.');
        const sep = this.detectarSeparador([firstLine]);
        const dados: number[][] = [];
        const datas: string[] = [];
        const concursos: number[] = [];
        const vistos = new Set<number>();
        let ultimoConcurso = 0;
        let ultimaData = 0;

        for (let index = 0; index < linhas.length; index += 1) {
            const raw = linhas[index];
            if (!raw.trim()) continue;
            const colunas = this.limparColunas(raw.split(sep).map(value => value.trim().replace(/^"|"$/g, '')));
            const first = (colunas[0] ?? '').replace(/^\uFEFF/, '').trim().toLowerCase();
            const second = (colunas[1] ?? '').trim().toLowerCase();
            if (first === 'concurso' && second.startsWith('data')) continue;

            const line = index + 1;
            const { data, dataIndex } = this.extrairData(colunas);
            if (!data || dataIndex < 1) throw new Error(`[LotecaParser] Linha ${line}: data do concurso ausente ou inválida.`);
            const contestRaw = colunas[dataIndex - 1] ?? '';
            if (!/^\d+$/.test(contestRaw)) throw new Error(`[LotecaParser] Linha ${line}: concurso inválido "${contestRaw}".`);
            const contest = Number(contestRaw);
            if (!Number.isSafeInteger(contest) || contest < 1) throw new Error(`[LotecaParser] Linha ${line}: concurso fora do domínio.`);
            if (vistos.has(contest)) throw new Error(`[LotecaParser] Linha ${line}: concurso duplicado ${contest}.`);
            if (contest <= ultimoConcurso) throw new Error(`[LotecaParser] Linha ${line}: concurso fora de ordem ${contest} após ${ultimoConcurso}.`);

            const [day, month, year] = data.split('/').map(Number);
            const date = new Date(year, month - 1, day);
            const timestamp = date.getTime();
            if (!Number.isFinite(timestamp) || date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
                throw new Error(`[LotecaParser] Linha ${line}: data inexistente "${data}".`);
            }
            if (timestamp <= ultimaData) throw new Error(`[LotecaParser] Linha ${line}: data não crescente no concurso ${contest}.`);

            const resultColumns = colunas.slice(dataIndex + 1);
            if (resultColumns.length !== 14) {
                throw new Error(`[LotecaParser] Concurso ${contest}: esperados exatamente 14 resultados; recebidos ${resultColumns.length}.`);
            }
            const results = resultColumns.map((value, resultIndex) => {
                const normalized = value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
                if (normalized === '1' || normalized === 'coluna 1') return 1;
                if (normalized === 'x' || normalized === '0' || normalized === 'coluna do meio') return 0;
                if (normalized === '2' || normalized === 'coluna 2') return 2;
                throw new Error(`[LotecaParser] Concurso ${contest}, jogo ${resultIndex + 1}: resultado inválido "${value}".`);
            });

            vistos.add(contest);
            ultimoConcurso = contest;
            ultimaData = timestamp;
            concursos.push(contest);
            dados.push(results);
            datas.push(data);
        }
        if (!concursos.length) throw new Error('[LotecaParser] CSV não contém concursos válidos.');
        return { concursos, dados, datas };
    }
}
