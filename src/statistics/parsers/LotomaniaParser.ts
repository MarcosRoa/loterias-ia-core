/**
 * CP-23 — Parser estrito da Lotomania.
 * Caminho: src/statistics/parsers/LotomaniaParser.ts
 * Data: 01/12/2026
 * Motivo: rejeitar concursos incompletos, excedentes, duplicados ou inválidos sem truncamento silencioso.
 * Descrição: preserva 00..99 e exige exatamente 20 dezenas únicas por concurso.
 */
import { BaseParser, ParseResult } from './BaseParser';

export class LotomaniaParser extends BaseParser {
    constructor() {
        super({ maxNumero: 99, incluirZero: true, numerosPadrao: 20, manterOrdem: false });
    }

    parse(texto: string): ParseResult {
        if (typeof texto !== 'string' || !texto.trim()) throw new Error('[LotomaniaParser] CSV vazio.');
        const linhas = texto.replace(/^\uFEFF/, '').split(/\r?\n/);
        const concursos: number[] = [];
        const dados: number[][] = [];
        const datas: string[] = [];
        const vistos = new Set<number>();
        let ultimoConcurso = 0;
        let ultimaData = '';

        for (let indice = 0; indice < linhas.length; indice += 1) {
            const linha = linhas[indice].trim();
            if (!linha) continue;
            const separador = linha.includes(';') ? ';' : ',';
            const colunas = linha.split(separador).map(valor => valor.trim());
            while (colunas.length && colunas[colunas.length - 1] === '') colunas.pop();
            if (/^concurso$/i.test((colunas[0] ?? '').replace(/^\uFEFF/, ''))) continue;

            const { data, dataIndex } = this.extrairData(colunas);
            if (!data || dataIndex < 1) throw new Error(`[LotomaniaParser] Linha ${indice + 1}: concurso/data ausente ou inválido.`);
            const concursoTexto = colunas[dataIndex - 1];
            if (!/^\d+$/.test(concursoTexto)) throw new Error(`[LotomaniaParser] Linha ${indice + 1}: número do concurso inválido.`);
            const concurso = Number(concursoTexto);
            if (!Number.isSafeInteger(concurso) || concurso < 1) throw new Error(`[LotomaniaParser] Linha ${indice + 1}: número do concurso fora do domínio.`);
            if (vistos.has(concurso)) throw new Error(`[LotomaniaParser] Concurso duplicado: ${concurso}.`);
            if (concurso <= ultimoConcurso) throw new Error(`[LotomaniaParser] Ordem de concursos inválida: ${concurso} após ${ultimoConcurso}.`);

            const [dia, mes, ano] = data.split('/').map(Number);
            const dataObj = new Date(Date.UTC(ano, mes - 1, dia));
            if (dataObj.getUTCFullYear() !== ano || dataObj.getUTCMonth() !== mes - 1 || dataObj.getUTCDate() !== dia) {
                throw new Error(`[LotomaniaParser] Linha ${indice + 1}: data inexistente (${data}).`);
            }
            const dataIso = `${ano.toString().padStart(4, '0')}-${mes.toString().padStart(2, '0')}-${dia.toString().padStart(2, '0')}`;
            if (ultimaData && dataIso < ultimaData) throw new Error(`[LotomaniaParser] Data regressiva no concurso ${concurso}.`);

            const valores = colunas.slice(dataIndex + 1);
            if (valores.length !== 20) throw new Error(`[LotomaniaParser] Concurso ${concurso}: esperado exatamente 20 dezenas; recebido ${valores.length}.`);
            const dezenas = valores.map((valor, posicao) => {
                if (!/^\d{1,2}$/.test(valor)) throw new Error(`[LotomaniaParser] Concurso ${concurso}: dezena ${posicao + 1} inválida ("${valor}").`);
                const numero = Number(valor);
                if (!Number.isInteger(numero) || numero < 0 || numero > 99) throw new Error(`[LotomaniaParser] Concurso ${concurso}: dezena ${posicao + 1} fora do intervalo 00..99.`);
                return numero;
            });
            if (new Set(dezenas).size !== 20) throw new Error(`[LotomaniaParser] Concurso ${concurso}: dezenas repetidas.`);

            concursos.push(concurso);
            dados.push([...dezenas].sort((a, b) => a - b));
            datas.push(data);
            vistos.add(concurso);
            ultimoConcurso = concurso;
            ultimaData = dataIso;
        }
        if (!concursos.length) throw new Error('[LotomaniaParser] Nenhum concurso válido encontrado.');
        return { concursos, dados, datas };
    }
}
