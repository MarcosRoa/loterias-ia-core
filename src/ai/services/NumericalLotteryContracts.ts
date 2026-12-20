// CP-13 — INTEGRAÇÃO DE CONTRATOS ENTRE MOTORES E DOMÍNIOS NUMÉRICOS
// CAMINHO: src/ai/services/NumericalLotteryContracts.ts
// DATA: 18/11/2026
// MOTIVO: Consolidar validação de configuração por separado entre quantidade sorteada e quantidade apostada.
// RESPONSABILIDADE: Declarar contratos de domínio e impedir configurações ambíguas nos adaptadores.
// INTEGRAÇÕES: TrainingDatasetFactory; oito adaptadores nativos; PredictiveCalibrationAdapter; testes de domínio.
// CONTRATOS: Quantidade histórica e tamanho de aposta são dimensões distintas; configurações divergentes exigem contagem histórica explícita.
// DEPENDÊNCIAS FUTURAS: Integração de geração e avaliação por modalidade; bloqueios confirmatórios permanecem até os contratos auxiliares e posicionais estarem completos.
// RESTRIÇÕES: Não amplia compatibilidade de engines nem executa campanhas, treinamento operacional, aprovação ou publicação.
// ============================================================
// ============================================
// CAMINHO: src/ai/services/NumericalLotteryContracts.ts
// DATA: 18/11/2026
// MOTIVO: Consolidar os contratos de domínio das modalidades numéricas para impedir que o pipeline trate regras distintas como uma loteria genérica.
// RESPONSABILIDADE: Declarar universo, quantidade sorteada, tamanho de aposta, estrutura posicional, resultados por concurso e dimensões auxiliares; validar históricos e jogos gerados sem combinar métricas metodologicamente não ratificadas.
// INTEGRAÇÕES: TrainingDatasetFactory; futuros adaptadores de treinamento, geradores e avaliadores específicos por modalidade.
// CONTRATOS: Dupla Sena possui dois sorteios por concurso; Lotomania sorteia 20 e aposta 50; Timemania sorteia 7 e aposta 10 com Time do Coração; +Milionária possui 6 dezenas e 2 trevos; Dia de Sorte possui 7 dezenas e Mês da Sorte; Super Sete possui 7 posições independentes com dígitos 0..9 e repetição permitida entre colunas.
// DEPENDÊNCIAS FUTURAS: Adaptadores de treino/avaliação por dimensão, geradores que consumam este contrato e ratificação da métrica primária/composição de extras antes de campanhas confirmatórias.
// RESTRIÇÕES: Não declara compatibilidade de engines; não cria perfis; não aprova hipóteses; não executa treinamento/campanhas; não combina acertos auxiliares em uma métrica primária; Loteca permanece fora deste contrato numérico.
// ============================================

import type { TrainingDraw } from './TrainingDatasetFactory';

export type NumericalLotteryId =
    | 'megasena'
    | 'quina'
    | 'lotofacil'
    | 'duplasena'
    | 'lotomania'
    | 'timemania'
    | 'milionaria'
    | 'diadesorte'
    | 'supersete';

export interface NumericalLotteryDomainContract {
    id: NumericalLotteryId;
    draw: {
        numberCount: number;
        minNumber: number;
        maxNumber: number;
        allowRepeatedValues: boolean;
        outcomesPerContest: 1 | 2;
        positional: boolean;
    };
    ticket: {
        numberCount: number;
        minNumber: number;
        maxNumber: number;
        allowRepeatedValues: boolean;
        positional: boolean;
    };
    auxiliaryDimensions: readonly ('timeCoracao' | 'trevos' | 'mesSorte')[];
    notes: readonly string[];
}

const CONTRACTS: Readonly<Record<NumericalLotteryId, NumericalLotteryDomainContract>> = {
    megasena: {
        id: 'megasena', draw: { numberCount: 6, minNumber: 1, maxNumber: 60, allowRepeatedValues: false, outcomesPerContest: 1, positional: false },
        ticket: { numberCount: 6, minNumber: 1, maxNumber: 60, allowRepeatedValues: false, positional: false },
        auxiliaryDimensions: [], notes: []
    },
    quina: {
        id: 'quina', draw: { numberCount: 5, minNumber: 1, maxNumber: 80, allowRepeatedValues: false, outcomesPerContest: 1, positional: false },
        ticket: { numberCount: 5, minNumber: 1, maxNumber: 80, allowRepeatedValues: false, positional: false },
        auxiliaryDimensions: [], notes: []
    },
    lotofacil: {
        id: 'lotofacil', draw: { numberCount: 15, minNumber: 1, maxNumber: 25, allowRepeatedValues: false, outcomesPerContest: 1, positional: false },
        ticket: { numberCount: 15, minNumber: 1, maxNumber: 25, allowRepeatedValues: false, positional: false },
        auxiliaryDimensions: [], notes: []
    },
    duplasena: {
        id: 'duplasena', draw: { numberCount: 6, minNumber: 1, maxNumber: 50, allowRepeatedValues: false, outcomesPerContest: 2, positional: false },
        ticket: { numberCount: 6, minNumber: 1, maxNumber: 50, allowRepeatedValues: false, positional: false },
        auxiliaryDimensions: [], notes: ['O primeiro e o segundo sorteios são resultados distintos do mesmo concurso.']
    },
    lotomania: {
        id: 'lotomania', draw: { numberCount: 20, minNumber: 0, maxNumber: 99, allowRepeatedValues: false, outcomesPerContest: 1, positional: false },
        ticket: { numberCount: 50, minNumber: 0, maxNumber: 99, allowRepeatedValues: false, positional: false },
        auxiliaryDimensions: [], notes: ['A avaliação precisa preservar explicitamente o evento de zero acertos.']
    },
    timemania: {
        id: 'timemania', draw: { numberCount: 7, minNumber: 1, maxNumber: 80, allowRepeatedValues: false, outcomesPerContest: 1, positional: false },
        ticket: { numberCount: 10, minNumber: 1, maxNumber: 80, allowRepeatedValues: false, positional: false },
        auxiliaryDimensions: ['timeCoracao'], notes: ['Time do Coração é dimensão categórica independente das dezenas.']
    },
    milionaria: {
        id: 'milionaria', draw: { numberCount: 6, minNumber: 1, maxNumber: 50, allowRepeatedValues: false, outcomesPerContest: 1, positional: false },
        ticket: { numberCount: 6, minNumber: 1, maxNumber: 50, allowRepeatedValues: false, positional: false },
        auxiliaryDimensions: ['trevos'], notes: ['Dois trevos de 1 a 6 constituem dimensão auxiliar independente.']
    },
    diadesorte: {
        id: 'diadesorte', draw: { numberCount: 7, minNumber: 1, maxNumber: 31, allowRepeatedValues: false, outcomesPerContest: 1, positional: false },
        ticket: { numberCount: 7, minNumber: 1, maxNumber: 31, allowRepeatedValues: false, positional: false },
        auxiliaryDimensions: ['mesSorte'], notes: ['Mês da Sorte é dimensão categórica de 1 a 12.']
    },
    supersete: {
        id: 'supersete', draw: { numberCount: 7, minNumber: 0, maxNumber: 9, allowRepeatedValues: true, outcomesPerContest: 1, positional: true },
        ticket: { numberCount: 7, minNumber: 0, maxNumber: 9, allowRepeatedValues: true, positional: true },
        auxiliaryDimensions: [], notes: ['Cada posição/coluna é uma variável própria; valores iguais em colunas distintas são válidos.']
    }
};


export interface NumericalLotteryEngineConfiguration {
    maxNumero: number;
    incluirZero: boolean;
    /** Quantidade selecionada no jogo final. */
    quantidadeNumeros: number;
    /** Quantidade de números em cada resultado histórico; obrigatória quando difere da aposta. */
    quantidadeNumerosSorteadas?: number;
}

/**
 * Confere se a configuração fornecida pelo adaptador representa exatamente o contrato oficial
 * da modalidade. Não cria defaults para parâmetros metodológicos ou de seleção.
 */
export function validateNumericalLotteryEngineConfiguration(
    lottery: string,
    configuration: NumericalLotteryEngineConfiguration,
    engine: string
): void {
    const contract = getNumericalLotteryContract(lottery);
    if (contract.draw.positional || contract.ticket.positional) {
        throw new Error(`[${engine}] ${contract.id} exige adaptador posicional dedicado; configuração numérica genérica recusada.`);
    }
    if (!configuration || !Number.isInteger(configuration.maxNumero) || configuration.maxNumero < 1 ||
        configuration.incluirZero !== (contract.draw.minNumber === 0) ||
        !Number.isInteger(configuration.quantidadeNumeros) ||
        configuration.quantidadeNumeros !== contract.ticket.numberCount) {
        throw new Error(`[${engine}] Configuração do domínio principal incompatível com o contrato de ${contract.id}. ` +
            `Esperada quantidade de aposta ${contract.ticket.numberCount} e incluirZero=${contract.draw.minNumber === 0}.`);
    }
    const drawCount = configuration.quantidadeNumerosSorteadas;
    if (drawCount === undefined && contract.draw.numberCount !== contract.ticket.numberCount) {
        throw new Error(`[${engine}] ${contract.id} exige quantidadeNumerosSorteadas=${contract.draw.numberCount}; ` +
            `a quantidade da aposta (${contract.ticket.numberCount}) não pode ser reutilizada para validar o histórico.`);
    }
    if ((drawCount ?? configuration.quantidadeNumeros) !== contract.draw.numberCount) {
        throw new Error(`[${engine}] Quantidade histórica incompatível para ${contract.id}: ` +
            `esperado ${contract.draw.numberCount}, recebido ${drawCount ?? configuration.quantidadeNumeros}.`);
    }
}

export function getNumericalLotteryContract(lottery: string): NumericalLotteryDomainContract {
    if (typeof lottery !== 'string' || !lottery.trim()) {
        throw new Error('[NumericalLotteryContracts] Identificador de loteria obrigatório.');
    }
    const id = lottery.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\s_-]/g, '');
    if (id === 'milionaria' || id === '+milionaria') return CONTRACTS.milionaria;
    if (!(id in CONTRACTS)) {
        throw new Error(`[NumericalLotteryContracts] Modalidade não numérica ou sem contrato: ${lottery}.`);
    }
    return CONTRACTS[id as NumericalLotteryId];
}

function validateValues(
    values: readonly number[],
    rule: NumericalLotteryDomainContract['draw'] | NumericalLotteryDomainContract['ticket'],
    label: string
): void {
    if (!Array.isArray(values) || values.length !== rule.numberCount) {
        throw new Error(`${label}: quantidade inválida; esperado ${rule.numberCount}, recebido ${values?.length ?? 0}.`);
    }
    if (values.some(value => !Number.isInteger(value) || value < rule.minNumber || value > rule.maxNumber)) {
        throw new Error(`${label}: valor fora do domínio ${rule.minNumber}..${rule.maxNumber}.`);
    }
    if (!rule.allowRepeatedValues && new Set(values).size !== values.length) {
        throw new Error(`${label}: valores repetidos não são permitidos.`);
    }
}

export function validateTrainingDrawForLottery(lottery: string, draw: TrainingDraw, index = 0): void {
    const contract = getNumericalLotteryContract(lottery);
    validateValues(draw?.numbers ?? [], contract.draw, `[${contract.id}] histórico[${index}]`);

    if (contract.id === 'duplasena') {
        if (draw.drawNumber !== 1 && draw.drawNumber !== 2) {
            throw new Error('[duplasena] Cada resultado histórico precisa identificar drawNumber 1 ou 2.');
        }
    } else if (draw.drawNumber !== undefined) {
        throw new Error(`[${contract.id}] drawNumber só é permitido na Dupla Sena.`);
    }

    const extras = draw.extras;
    if (contract.id === 'timemania') {
        if (typeof extras !== 'string' || !extras.trim()) {
            throw new Error(`[timemania] Time do Coração ausente ou inválido no histórico[${index}].`);
        }
    } else if (contract.id === 'milionaria') {
        const trevos = (extras as { trevos?: unknown } | null)?.trevos;
        if (!Array.isArray(trevos) || trevos.length !== 2 || trevos.some(value => !Number.isInteger(value) || value < 1 || value > 6) || new Set(trevos).size !== 2) {
            throw new Error(`[milionaria] Histórico[${index}] precisa conter dois trevos distintos de 1 a 6.`);
        }
    } else if (contract.id === 'diadesorte') {
        if (!Number.isInteger(extras) || (extras as number) < 1 || (extras as number) > 12) {
            throw new Error(`[diadesorte] Mês da Sorte inválido ou ausente no histórico[${index}].`);
        }
    }
}

export function validateTrainingDatasetForLottery(lottery: string, draws: readonly TrainingDraw[]): void {
    const contract = getNumericalLotteryContract(lottery);
    if (!Array.isArray(draws) || draws.length === 0) {
        throw new Error(`[${contract.id}] Histórico vazio.`);
    }
    draws.forEach((draw, index) => validateTrainingDrawForLottery(contract.id, draw, index));

    const grouped = new Map<string, TrainingDraw[]>();
    for (const draw of draws) {
        const key = `${draw.contest}|${draw.date}`;
        const group = grouped.get(key) ?? [];
        group.push(draw);
        grouped.set(key, group);
    }
    for (const [key, group] of grouped) {
        if (contract.draw.outcomesPerContest === 2) {
            const sequence = group.map(draw => draw.drawNumber).sort();
            if (group.length !== 2 || sequence[0] !== 1 || sequence[1] !== 2) {
                throw new Error(`[duplasena] Concurso ${key} precisa conter exatamente os sorteios 1 e 2.`);
            }
        } else if (group.length !== 1) {
            throw new Error(`[${contract.id}] Concurso duplicado: ${key}.`);
        }
    }
}

export interface LotteryTicketLike {
    numeros?: number[];
    colunas?: number[][];
    timeCoracao?: string;
    trevos?: number[];
    mesSorte?: number;
}

export function validateGeneratedTicket(lottery: string, ticket: LotteryTicketLike, index = 0): void {
    const contract = getNumericalLotteryContract(lottery);
    if (!ticket || typeof ticket !== 'object') throw new Error(`[${contract.id}] Jogo gerado[${index}] inválido.`);

    if (contract.id === 'supersete') {
        if (!Array.isArray(ticket.colunas) || ticket.colunas.length !== 7 || ticket.colunas.some(column =>
            !Array.isArray(column) || column.length !== 1 || !Number.isInteger(column[0]) || column[0] < 0 || column[0] > 9
        )) {
            throw new Error('[supersete] O jogo precisa conter sete colunas independentes, cada uma com um dígito de 0 a 9.');
        }
    } else {
        validateValues(ticket.numeros ?? [], contract.ticket, `[${contract.id}] jogo gerado[${index}]`);
    }

    if (contract.id === 'timemania' && (typeof ticket.timeCoracao !== 'string' || !ticket.timeCoracao.trim())) {
        throw new Error('[timemania] O jogo gerado precisa informar o Time do Coração.');
    }
    if (contract.id === 'milionaria') {
        const trevos = ticket.trevos;
        if (!Array.isArray(trevos) || trevos.length !== 2 || trevos.some(value => !Number.isInteger(value) || value < 1 || value > 6) || new Set(trevos).size !== 2) {
            throw new Error('[milionaria] O jogo gerado precisa conter dois trevos distintos de 1 a 6.');
        }
    }
    if (contract.id === 'diadesorte' && (!Number.isInteger(ticket.mesSorte) || ticket.mesSorte! < 1 || ticket.mesSorte! > 12)) {
        throw new Error('[diadesorte] O jogo gerado precisa informar Mês da Sorte de 1 a 12.');
    }
}

/** Retorna acertos por dimensão, sem criar uma métrica composta não ratificada. */
export function evaluateLotteryTicketHits(
    lottery: string,
    ticket: LotteryTicketLike,
    draw: TrainingDraw
): { mainHits: number; auxiliaryHits: Readonly<Record<string, number>>; positionalHits?: number } {
    const contract = getNumericalLotteryContract(lottery);
    validateGeneratedTicket(contract.id, ticket);
    validateTrainingDrawForLottery(contract.id, draw);

    if (contract.id === 'supersete') {
        const positionalHits = ticket.colunas!.reduce((sum, column, index) => sum + (column[0] === draw.numbers[index] ? 1 : 0), 0);
        return { mainHits: positionalHits, positionalHits, auxiliaryHits: {} };
    }

    const drawn = new Set(draw.numbers);
    const mainHits = (ticket.numeros ?? []).filter(value => drawn.has(value)).length;
    const auxiliaryHits: Record<string, number> = {};
    if (contract.id === 'timemania') auxiliaryHits.timeCoracao = ticket.timeCoracao === draw.extras ? 1 : 0;
    if (contract.id === 'milionaria') {
        const drawnTrevos = new Set((draw.extras as { trevos: number[] }).trevos);
        auxiliaryHits.trevos = (ticket.trevos ?? []).filter(value => drawnTrevos.has(value)).length;
    }
    if (contract.id === 'diadesorte') auxiliaryHits.mesSorte = ticket.mesSorte === draw.extras ? 1 : 0;
    return { mainHits, auxiliaryHits };
}
