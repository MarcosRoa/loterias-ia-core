/**
 * CP-18A — Contrato de domínio do Dia de Sorte.
 * Mantém as sete dezenas e o Mês da Sorte em dimensões independentes,
 * preservando o alinhamento por concurso/data.
 */
import type { ParseResult } from '../parsers/BaseParser';
import { PeriodContext } from '../../services/PeriodContext';

export const DIA_DE_SORTE_LOTTERY = 'diadesorte' as const;
export const DIA_DE_SORTE_DIMENSIONS = {
    numbers: 'main',
    month: 'month'
} as const;

export interface DiaDeSorteParsedDataset extends ParseResult {
    dadosExtras: number[];
}

export class DiaDeSorteDatasetContract {
    static validate(parsed: ParseResult): asserts parsed is DiaDeSorteParsedDataset {
        if (!parsed || !Array.isArray(parsed.concursos) || !Array.isArray(parsed.dados) ||
            !Array.isArray(parsed.datas) || !Array.isArray(parsed.dadosExtras)) {
            throw new Error('[DiaDeSorteDatasetContract] Estrutura incompleta: concursos, dados, datas e dadosExtras são obrigatórios.');
        }
        const size = parsed.concursos.length;
        if (size === 0 || parsed.dados.length !== size || parsed.datas.length !== size || parsed.dadosExtras.length !== size) {
            throw new Error(`[DiaDeSorteDatasetContract] Arrays desalinhados ou vazios: concursos=${size}, dados=${parsed.dados.length}, datas=${parsed.datas.length}, meses=${parsed.dadosExtras.length}.`);
        }
        const contests = new Set<number>();
        let previousContest = 0;
        let previousDate = Number.NEGATIVE_INFINITY;
        for (let i = 0; i < size; i++) {
            const contest = parsed.concursos[i];
            if (!Number.isSafeInteger(contest) || contest <= 0 || contests.has(contest)) {
                throw new Error(`[DiaDeSorteDatasetContract] Concurso inválido ou duplicado no índice ${i}: ${contest}.`);
            }
            contests.add(contest);
            if (contest <= previousContest) {
                throw new Error(`[DiaDeSorteDatasetContract] Concursos fora de ordem: ${contest} após ${previousContest}.`);
            }
            previousContest = contest;
            let timestamp: number;
            try { timestamp = PeriodContext.parseDate(parsed.datas[i]).getTime(); }
            catch (error) {
                throw new Error(`[DiaDeSorteDatasetContract] Data inválida no concurso ${contest}: ${error instanceof Error ? error.message : String(error)}`);
            }
            if (timestamp <= previousDate) {
                throw new Error(`[DiaDeSorteDatasetContract] Datas duplicadas ou fora de ordem no concurso ${contest}.`);
            }
            previousDate = timestamp;
            const numbers = parsed.dados[i];
            if (!Array.isArray(numbers) || numbers.length !== 7 ||
                numbers.some(n => !Number.isInteger(n) || n < 1 || n > 31) ||
                new Set(numbers).size !== 7) {
                throw new Error(`[DiaDeSorteDatasetContract] O concurso ${contest} deve conter exatamente sete dezenas distintas entre 1 e 31.`);
            }
            const month = parsed.dadosExtras[i];
            if (!Number.isInteger(month) || month < 1 || month > 12) {
                throw new Error(`[DiaDeSorteDatasetContract] Mês da Sorte inválido no concurso ${contest}: ${month}.`);
            }
        }
    }

    static projectDimensions(parsed: ParseResult): {
        numbers: number[][];
        months: number[];
        contests: number[];
        dates: string[];
    } {
        this.validate(parsed);
        return {
            numbers: parsed.dados.map(row => row.slice()),
            months: (parsed.dadosExtras as number[]).slice(),
            contests: parsed.concursos.slice(),
            dates: parsed.datas.slice()
        };
    }
}
