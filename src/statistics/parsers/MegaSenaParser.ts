// CP-29A — parser Mega-Sena estrito: nenhuma linha de concurso malformada é descartada.
import { BaseParser, ParseResult } from './BaseParser';

export class MegaSenaParser extends BaseParser {
    constructor() {
        super({ maxNumero: 60, incluirZero: false, numerosPadrao: 6, manterOrdem: false });
    }

    parse(texto: string): ParseResult {
        if (typeof texto !== 'string' || !texto.trim()) {
            throw new Error('[MegaSenaParser] Conteúdo CSV vazio.');
        }

        const linhas = texto.replace(/^\uFEFF/, '').split(/\r?\n/);
        const primeiraLinha = linhas.find(line => line.trim().length > 0);
        if (!primeiraLinha) throw new Error('[MegaSenaParser] CSV sem linhas de dados.');
        const separador = this.detectarSeparador([primeiraLinha]);
        const concursos: number[] = [];
        const dados: number[][] = [];
        const datas: string[] = [];
        const vistos = new Set<number>();
        let ultimoConcurso = 0;
        let ultimaData = 0;

        for (let index = 0; index < linhas.length; index += 1) {
            const raw = linhas[index];
            if (!raw.trim()) continue;
            const colunas = this.limparColunas(raw.split(separador).map(value => value.trim().replace(/^"|"$/g, '')));
            const first = (colunas[0] ?? '').replace(/^\uFEFF/, '').trim().toLowerCase();
            const second = (colunas[1] ?? '').trim().toLowerCase();
            if (first === 'concurso' && second.startsWith('data')) continue;

            const line = index + 1;
            const { data, dataIndex } = this.extrairData(colunas);
            if (!data) throw new Error(`[MegaSenaParser] Linha ${line}: data do sorteio ausente ou inválida.`);
            if (dataIndex < 1) throw new Error(`[MegaSenaParser] Linha ${line}: concurso ausente antes da data.`);
            if (colunas.length < dataIndex + 7) {
                throw new Error(`[MegaSenaParser] Linha ${line}: esperado concurso, data e seis dezenas; recebidas ${colunas.length} colunas.`);
            }
            const concursoRaw = colunas[dataIndex - 1] ?? '';
            if (!/^\d+$/.test(concursoRaw)) {
                throw new Error(`[MegaSenaParser] Linha ${line}: número do concurso inválido: "${concursoRaw}".`);
            }
            const concurso = Number(concursoRaw);
            if (!Number.isSafeInteger(concurso) || concurso < 1) {
                throw new Error(`[MegaSenaParser] Linha ${line}: número do concurso fora do domínio: "${concursoRaw}".`);
            }
            if (vistos.has(concurso)) throw new Error(`[MegaSenaParser] Linha ${line}: concurso duplicado ${concurso}.`);
            if (concurso <= ultimoConcurso) throw new Error(`[MegaSenaParser] Linha ${line}: concurso fora de ordem ${concurso} após ${ultimoConcurso}.`);

            const [day, month, year] = data.split('/').map(Number);
            const timestamp = new Date(year, month - 1, day).getTime();
            if (!Number.isFinite(timestamp) || new Date(timestamp).getDate() !== day || new Date(timestamp).getMonth() !== month - 1) {
                throw new Error(`[MegaSenaParser] Linha ${line}: data inexistente "${data}".`);
            }
            if (timestamp <= ultimaData) throw new Error(`[MegaSenaParser] Linha ${line}: data não crescente no concurso ${concurso}.`);

            // Somente as seis colunas oficiais após a data são dezenas. Campos auxiliares
            // posteriores do arquivo da Caixa não podem ser interpretados como dezenas.
            const rawNumbers = colunas.slice(dataIndex + 1, dataIndex + 7);
            if (rawNumbers.length !== 6) throw new Error(`[MegaSenaParser] Concurso ${concurso}: esperadas seis dezenas.`);
            const numbers = rawNumbers.map((value, numberIndex) => {
                if (!/^\d{1,2}$/.test(value)) throw new Error(`[MegaSenaParser] Concurso ${concurso}: dezena ${numberIndex + 1} inválida ("${value}").`);
                const number = Number(value);
                if (!Number.isInteger(number) || number < 1 || number > 60) throw new Error(`[MegaSenaParser] Concurso ${concurso}: dezena ${numberIndex + 1} fora do intervalo 1..60.`);
                return number;
            });
            if (new Set(numbers).size !== 6) throw new Error(`[MegaSenaParser] Concurso ${concurso}: dezenas repetidas.`);

            vistos.add(concurso);
            ultimoConcurso = concurso;
            ultimaData = timestamp;
            concursos.push(concurso);
            dados.push(numbers.sort((a, b) => a - b));
            datas.push(data);
        }

        if (!concursos.length) throw new Error('[MegaSenaParser] CSV não contém concursos válidos.');
        return { concursos, dados, datas };
    }
}
