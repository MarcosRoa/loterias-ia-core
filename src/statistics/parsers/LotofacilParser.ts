/**
 * CAMINHO: src/statistics/parsers/LotofacilParser.ts
 * DATA: 01/12/2026
 * MOTIVO: CP-21A — substituir parsing permissivo por validação estrita dos 15 números da Lotofácil.
 * RESPONSABILIDADE: preservar integralmente concursos, datas e exatamente 15 dezenas únicas entre 1 e 25.
 * INTEGRAÇÕES: BaseParser, ParserFactory, CsvLoader e TrainingDatasetFactory.
 * CONTRATO: rejeita linhas inválidas; não ignora, completa, deduplica ou trunca dezenas.
 */
import { BaseParser, ParseResult } from './BaseParser';

export class LotofacilParser extends BaseParser {
    constructor() {
        super({ maxNumero: 25, incluirZero: false, numerosPadrao: 15, manterOrdem: false });
    }

    parse(texto: string): ParseResult {
        if (typeof texto !== 'string' || !texto.trim()) {
            throw new Error('[LotofacilParser] Conteúdo CSV vazio.');
        }

        const linhas = texto.replace(/^\uFEFF/, '').split(/\r?\n/);
        const primeiraLinha = linhas.find(line => line.trim().length > 0);
        if (!primeiraLinha) throw new Error('[LotofacilParser] CSV sem linhas de dados.');
        const separador = this.detectarSeparador([primeiraLinha]);
        const concursos: number[] = [];
        const dados: number[][] = [];
        const datas: string[] = [];
        const concursosVistos = new Set<number>();
        let concursoAnterior = 0;
        let dataAnterior: number | null = null;

        for (let index = 0; index < linhas.length; index += 1) {
            const linha = linhas[index];
            if (!linha.trim()) continue;

            const colunas = this.limparColunas(linha.split(separador).map(value => value.trim()));
            const primeiraColuna = (colunas[0] ?? '').replace(/^\uFEFF/, '').trim().toLowerCase();
            if (['concurso', 'concurso nº', 'concurso numero', 'concurso n'].includes(primeiraColuna)) continue;

            const { data, dataIndex } = this.extrairData(colunas);
            if (!data || dataIndex < 1) {
                throw new Error(`[LotofacilParser] Data do sorteio ausente ou inválida na linha ${index + 1}.`);
            }
            this.assertCalendarDate(data, index + 1);

            const concursoRaw = colunas[dataIndex - 1] ?? '';
            if (!/^\d+$/.test(concursoRaw)) {
                throw new Error(`[LotofacilParser] Número do concurso inválido na linha ${index + 1}: "${concursoRaw}".`);
            }
            const concurso = Number(concursoRaw);
            if (!Number.isSafeInteger(concurso) || concurso < 1) {
                throw new Error(`[LotofacilParser] Número do concurso fora do domínio na linha ${index + 1}: "${concursoRaw}".`);
            }
            if (concursosVistos.has(concurso)) {
                throw new Error(`[LotofacilParser] Concurso duplicado ${concurso} na linha ${index + 1}.`);
            }
            if (concurso <= concursoAnterior) {
                throw new Error(`[LotofacilParser] Ordem de concursos inválida na linha ${index + 1}: ${concurso} após ${concursoAnterior}.`);
            }

            const valores = colunas.slice(dataIndex + 1);
            if (valores.length !== 15) {
                throw new Error(`[LotofacilParser] Concurso ${concurso} deve conter exatamente 15 dezenas; recebidas=${valores.length} na linha ${index + 1}.`);
            }
            const numeros = valores.map((valor, numeroIndex) => {
                if (!/^\d+$/.test(valor)) {
                    throw new Error(`[LotofacilParser] Dezena ${numeroIndex + 1} inválida no concurso ${concurso}: "${valor}".`);
                }
                const numero = Number(valor);
                if (!Number.isInteger(numero) || numero < 1 || numero > 25) {
                    throw new Error(`[LotofacilParser] Dezena fora do intervalo 1..25 no concurso ${concurso}: "${valor}".`);
                }
                return numero;
            });
            if (new Set(numeros).size !== 15) {
                throw new Error(`[LotofacilParser] Concurso ${concurso} contém dezenas repetidas.`);
            }

            const [dia, mes, ano] = data.split('/').map(Number);
            const timestamp = Date.UTC(ano, mes - 1, dia);
            if (dataAnterior !== null && timestamp < dataAnterior) {
                throw new Error(`[LotofacilParser] Data regressiva no concurso ${concurso} na linha ${index + 1}.`);
            }

            concursosVistos.add(concurso);
            concursoAnterior = concurso;
            dataAnterior = timestamp;
            concursos.push(concurso);
            dados.push(numeros.sort((a, b) => a - b));
            datas.push(data);
        }

        if (dados.length === 0) throw new Error('[LotofacilParser] CSV não contém concursos válidos.');
        return { concursos, dados, datas };
    }

    private assertCalendarDate(date: string, line: number): void {
        const [day, month, year] = date.split('/').map(Number);
        const candidate = new Date(Date.UTC(year, month - 1, day));
        if (candidate.getUTCFullYear() !== year || candidate.getUTCMonth() !== month - 1 || candidate.getUTCDate() !== day) {
            throw new Error(`[LotofacilParser] Data inexistente na linha ${line}: "${date}".`);
        }
    }
}
