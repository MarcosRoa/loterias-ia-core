// CAMINHO: src/ai/services/SpecializedLotteryContracts.ts
// DATA: 18/11/2026
// MOTIVO: Fechar contratos de domínio especializados que não podem ser representados pelo scorer numérico genérico.
// RESPONSABILIDADE: Agrupar os dois sorteios da Dupla Sena por concurso, validar e avaliar as sete posições da Super Sete e validar/avaliar os 14 prognósticos da Loteca.
// INTEGRAÇÕES: TrainingDatasetFactory; testes especializados; futura camada de treinamento específica para Super Sete e Loteca.
// CONTRATOS: Dupla Sena é uma unidade temporal por concurso com dois resultados identificados; Super Sete compara dígitos por coluna; Loteca compara 14 resultados 1/X/2 na posição original.
// DEPENDÊNCIAS FUTURAS: Adaptadores especializados de treino/avaliação e evidência OOS por concurso/rodada, sem reutilizar o adaptador numérico genérico.
// RESTRIÇÕES: Não declara suporte de nenhum engine, não cria campanha/perfil, não aprova metodologia, não abre holdout, não publica pesos e não ativa engine.

import type { TrainingDraw } from './TrainingDatasetFactory';

export interface DuplaSenaContest {
  contest: number;
  date: string;
  first: TrainingDraw;
  second: TrainingDraw;
}

export interface SuperSetePositionResult {
  positionHits: number[];
  totalPositionHits: number;
  exactGame: boolean;
}

export interface DuplaSenaTicketEvaluation {
  firstDrawHits: number;
  secondDrawHits: number;
  firstDrawPrizeTier: 3 | 4 | 5 | 6 | null;
  secondDrawPrizeTier: 3 | 4 | 5 | 6 | null;
  totalPrizeOccurrences: number;
}

export interface LotecaRoundResult {
  matchHits: number;
  exactRound: boolean;
  perMatch: boolean[];
}

function assertIntegerArray(values: readonly number[], count: number, min: number, max: number, label: string): void {
  if (!Array.isArray(values) || values.length !== count) {
    throw new Error(`${label}: quantidade inválida; esperado ${count}, recebido ${values?.length ?? 0}.`);
  }
  if (values.some(value => !Number.isInteger(value) || value < min || value > max)) {
    throw new Error(`${label}: valores devem ser inteiros no domínio ${min}..${max}.`);
  }
}

/** Agrupa sem separar primeiro/segundo sorteio e rejeita concursos incompletos ou duplicados. */
export function groupDuplaSenaContests(draws: readonly TrainingDraw[]): DuplaSenaContest[] {
  if (!Array.isArray(draws) || draws.length === 0) throw new Error('[DuplaSena] Histórico vazio.');
  const groups = new Map<string, TrainingDraw[]>();
  for (const draw of draws) {
    if (!draw || !Number.isInteger(draw.contest) || draw.contest < 1 || !draw.date ||
        (draw.drawNumber !== 1 && draw.drawNumber !== 2)) {
      throw new Error('[DuplaSena] Cada resultado precisa de concurso, data e drawNumber 1 ou 2.');
    }
    assertIntegerArray(draw.numbers, 6, 1, 50, `[DuplaSena] concurso ${draw.contest}`);
    if (new Set(draw.numbers).size !== 6) throw new Error(`[DuplaSena] Concurso ${draw.contest}: dezenas repetidas.`);
    const key = `${draw.contest}|${draw.date}`;
    const group = groups.get(key) ?? [];
    group.push(draw);
    groups.set(key, group);
  }
  return [...groups.entries()].map(([key, group]) => {
    if (group.length !== 2 || group.filter(item => item.drawNumber === 1).length !== 1 ||
        group.filter(item => item.drawNumber === 2).length !== 1) {
      throw new Error(`[DuplaSena] Concurso ${key} precisa conter exatamente um primeiro e um segundo sorteio.`);
    }
    const [contestText, date] = key.split('|');
    return {
      contest: Number(contestText), date,
      first: group.find(item => item.drawNumber === 1)!,
      second: group.find(item => item.drawNumber === 2)!
    };
  }).sort((a, b) => a.contest - b.contest || a.date.localeCompare(b.date));
}

/** A mesma aposta simples é confrontada separadamente com os dois resultados do concurso. */
export function evaluateDuplaSenaTicket(ticket: readonly number[], contest: DuplaSenaContest): DuplaSenaTicketEvaluation {
  assertIntegerArray(ticket, 6, 1, 50, '[DuplaSena] aposta');
  if (new Set(ticket).size !== 6) throw new Error('[DuplaSena] A aposta não pode conter dezenas repetidas.');
  const firstDrawHits = ticket.filter(number => contest.first.numbers.includes(number)).length;
  const secondDrawHits = ticket.filter(number => contest.second.numbers.includes(number)).length;
  const prizeTier = (hits: number): 3 | 4 | 5 | 6 | null => hits >= 3 ? hits as 3 | 4 | 5 | 6 : null;
  return {
    firstDrawHits,
    secondDrawHits,
    firstDrawPrizeTier: prizeTier(firstDrawHits),
    secondDrawPrizeTier: prizeTier(secondDrawHits),
    totalPrizeOccurrences: Number(firstDrawHits >= 3) + Number(secondDrawHits >= 3)
  };
}

/** Avalia sete colunas independentes; repetição do mesmo dígito em colunas diferentes é válida. */
export function evaluateSuperSetePositions(ticket: readonly number[], target: readonly number[]): SuperSetePositionResult {
  assertIntegerArray(ticket, 7, 0, 9, '[SuperSete] aposta');
  assertIntegerArray(target, 7, 0, 9, '[SuperSete] resultado');
  const positionHits = ticket.map((digit, index) => digit === target[index] ? 1 : 0);
  const totalPositionHits = positionHits.reduce<number>((sum, hit) => sum + hit, 0);
  return { positionHits, totalPositionHits, exactGame: totalPositionHits === 7 };
}

/** Valida os 14 resultados da Loteca sem reordenar partidas nem converter 1/X/2 em dezenas. */
export function validateLotecaOutcomes(outcomes: readonly number[], label = '[Loteca] resultado'): void {
  assertIntegerArray(outcomes, 14, 0, 2, label);
}

export function evaluateLotecaRound(predictions: readonly number[], outcomes: readonly number[]): LotecaRoundResult {
  validateLotecaOutcomes(predictions, '[Loteca] prognóstico');
  validateLotecaOutcomes(outcomes, '[Loteca] resultado');
  const perMatch = predictions.map((prediction, index) => prediction === outcomes[index]);
  const matchHits = perMatch.filter(Boolean).length;
  return { matchHits, exactRound: matchHits === 14, perMatch };
}

/** Valida as dimensões especiais durante a preparação do dataset, sem declarar suporte de treinamento. */
export function validateSpecializedTrainingDraw(lottery: string, draw: TrainingDraw, index: number): void {
  if (lottery === 'supersete') {
    assertIntegerArray(draw.numbers, 7, 0, 9, `[SuperSete] histórico[${index}]`);
    return;
  }
  if (lottery === 'loteca') {
    validateLotecaOutcomes(draw.numbers, `[Loteca] histórico[${index}]`);
  }
}
