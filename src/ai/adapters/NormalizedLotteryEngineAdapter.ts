/**
 * CAMINHO: src/ai/adapters/NormalizedLotteryEngineAdapter.ts
 * DATA: 19/11/2026
 * MOTIVO: Conectar datasets canônicos das dez loterias ao contrato legado de entrada dos motores.
 * RESPONSABILIDADE: Converter concursos normalizados em histórico e extras tipados, preservando dimensões auxiliares e agrupamentos.
 * INTEGRAÇÕES: LotteryIdentity, LotteryNormalizer, EngineFactory e BaseEngine.
 * RESTRIÇÕES: Não declara compatibilidade semântica de geração; não achata categorias em dezenas; não descarta a associação dos dois sorteios da Dupla Sena.
 */

import type { EngineConfig, EngineExtras } from '../engines/BaseEngine';
import type { NormalizedLotteryDataset } from '../../statistics/domain/LotteryNormalizer';
import type { LotteryId } from '../../statistics/domain/LotteryIdentity';

export interface EngineInputConfiguration {
    nome?: string;
    lotteryType?: string;
    maxNumero?: number;
    numerosPadrao?: number;
    incluirZero?: boolean;
    temDispersao?: boolean;
    temTime?: boolean;
    temTrevos?: boolean;
    temMes?: boolean;
    isSuperSete?: boolean;
    isLoteca?: boolean;
    period?: string | number;
}

export interface DuplaSenaEngineContest {
    contest: number;
    date: string;
    first: readonly number[];
    second: readonly number[];
}

export interface NormalizedLotteryEngineInput {
    readonly lotteryId: LotteryId;
    readonly dados: number[][];
    readonly config: EngineConfig;
    readonly extras: EngineExtras;
    readonly contestNumbers: readonly number[];
    readonly contestDates: readonly string[];
}

interface LotteryRuntimeShape {
    maxNumero: number;
    incluirZero: boolean;
    ticketSize: number;
}

const RUNTIME_SHAPES: Readonly<Record<LotteryId, LotteryRuntimeShape>> = {
    megasena: { maxNumero: 60, incluirZero: false, ticketSize: 6 },
    quina: { maxNumero: 80, incluirZero: false, ticketSize: 5 },
    lotofacil: { maxNumero: 25, incluirZero: false, ticketSize: 15 },
    lotomania: { maxNumero: 99, incluirZero: true, ticketSize: 50 },
    duplasena: { maxNumero: 50, incluirZero: false, ticketSize: 6 },
    timemania: { maxNumero: 80, incluirZero: false, ticketSize: 10 },
    milionaria: { maxNumero: 50, incluirZero: false, ticketSize: 6 },
    loteca: { maxNumero: 2, incluirZero: true, ticketSize: 14 },
    diadesorte: { maxNumero: 31, incluirZero: false, ticketSize: 7 },
    supersete: { maxNumero: 9, incluirZero: true, ticketSize: 7 }
};

function clonePrimary(values: readonly number[]): number[] {
    return [...values];
}

/**
 * Prepara uma entrada canônica para a interface histórica dos motores.
 * Os dados auxiliares são alinhados aos concursos, e não tratados como dezenas.
 */
export function adaptNormalizedDatasetForEngine(
    dataset: NormalizedLotteryDataset,
    requested: EngineInputConfiguration = {}
): NormalizedLotteryEngineInput {
    if (!dataset || !dataset.identity || !Array.isArray(dataset.contests) || dataset.contests.length === 0) {
        throw new Error('[NormalizedLotteryEngineAdapter] Dataset normalizado vazio ou inválido.');
    }

    const lotteryId = dataset.identity.id;
    const shape = RUNTIME_SHAPES[lotteryId];
    if (!shape) throw new Error(`[NormalizedLotteryEngineAdapter] Sem contrato de runtime para ${lotteryId}.`);

    if (requested.lotteryType && requested.lotteryType !== lotteryId) {
        throw new Error(`[NormalizedLotteryEngineAdapter] lotteryType divergente: dataset=${lotteryId}, config=${requested.lotteryType}.`);
    }
    if (requested.maxNumero !== undefined && requested.maxNumero !== shape.maxNumero) {
        throw new Error(`[NormalizedLotteryEngineAdapter] maxNumero incompatível para ${lotteryId}: esperado ${shape.maxNumero}, recebido ${requested.maxNumero}.`);
    }
    if (requested.incluirZero !== undefined && requested.incluirZero !== shape.incluirZero) {
        throw new Error(`[NormalizedLotteryEngineAdapter] incluirZero incompatível para ${lotteryId}: esperado ${shape.incluirZero}.`);
    }
    if (requested.numerosPadrao !== undefined && requested.numerosPadrao !== shape.ticketSize) {
        throw new Error(`[NormalizedLotteryEngineAdapter] numerosPadrao incompatível para ${lotteryId}: esperado ${shape.ticketSize}, recebido ${requested.numerosPadrao}.`);
    }

    const duplaSenaContests: DuplaSenaEngineContest[] = [];
    const dados: number[][] = [];
    const dadosTimes: string[] = [];
    const dadosTrevos: { trevos: number[] }[] = [];
    const dadosMeses: number[] = [];

    for (const contest of dataset.contests) {
        if (contest.lotteryId !== lotteryId) {
            throw new Error(`[NormalizedLotteryEngineAdapter] Concurso ${contest.contest} pertence a ${contest.lotteryId}, esperado ${lotteryId}.`);
        }
        if (lotteryId === 'duplasena') {
            if (!contest.outcomes || contest.outcomes.length !== 2) {
                throw new Error(`[NormalizedLotteryEngineAdapter] Dupla Sena concurso ${contest.contest} sem os dois resultados agrupados.`);
            }
            const first = clonePrimary(contest.outcomes[0]);
            const second = clonePrimary(contest.outcomes[1]);
            duplaSenaContests.push({ contest: contest.contest, date: contest.date, first, second });
            // A interface histórica dos motores recebe duas linhas; o vínculo original permanece em duplaSenaContests.
            dados.push(first, second);
            continue;
        }

        dados.push(clonePrimary(contest.primary));
        if (lotteryId === 'timemania') {
            const team = contest.auxiliary.timeCoracao;
            if (typeof team !== 'string' || !team.trim()) {
                throw new Error(`[NormalizedLotteryEngineAdapter] Timemania concurso ${contest.contest} sem Time do Coração.`);
            }
            dadosTimes.push(team);
        } else if (lotteryId === 'milionaria') {
            const trevos = contest.auxiliary.trevos;
            if (!Array.isArray(trevos) || trevos.length !== 2) {
                throw new Error(`[NormalizedLotteryEngineAdapter] +Milionária concurso ${contest.contest} sem dois trevos.`);
            }
            dadosTrevos.push({ trevos: [...trevos] as number[] });
        } else if (lotteryId === 'diadesorte') {
            const month = contest.auxiliary.mesSorte;
            if (typeof month !== 'number' || !Number.isInteger(month)) {
                throw new Error(`[NormalizedLotteryEngineAdapter] Dia de Sorte concurso ${contest.contest} sem Mês da Sorte válido.`);
            }
            dadosMeses.push(month);
        }
    }

    const extras: EngineExtras = {};
    if (lotteryId === 'timemania') extras.dadosTimes = dadosTimes;
    if (lotteryId === 'milionaria') extras.dadosTrevos = dadosTrevos;
    if (lotteryId === 'diadesorte') extras.dadosMeses = dadosMeses;
    if (lotteryId === 'duplasena') extras.duplaSenaContests = duplaSenaContests;

    const config: EngineConfig = {
        nome: requested.nome ?? dataset.identity.canonicalName,
        lotteryType: lotteryId,
        maxNumero: shape.maxNumero,
        numerosPadrao: shape.ticketSize,
        incluirZero: shape.incluirZero,
        temDispersao: requested.temDispersao ?? true,
        temTime: lotteryId === 'timemania',
        temTrevos: lotteryId === 'milionaria',
        temMes: lotteryId === 'diadesorte',
        isSuperSete: lotteryId === 'supersete',
        isLoteca: lotteryId === 'loteca',
        ...(requested.period !== undefined ? { period: requested.period } : {})
    };

    return Object.freeze({
        lotteryId,
        dados,
        config,
        extras,
        contestNumbers: Object.freeze(dataset.contests.map(item => item.contest)),
        contestDates: Object.freeze(dataset.contests.map(item => item.date))
    });
}
