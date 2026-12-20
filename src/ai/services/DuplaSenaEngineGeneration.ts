/** CAMINHO: src/ai/services/DuplaSenaEngineGeneration.ts | PACOTE: CP30.3-B-REV1 | FINALIDADE: integração empírica descritiva no fluxo nativo. */
// CAMINHO: src/ai/services/DuplaSenaEngineGeneration.ts
// DATA: 27/11/2026
// MOTIVO: Integrar a especialização dos dois sorteios à geração efetiva dos nove motores.
// RESPONSABILIDADE: Gerar uma aposta simples de seis dezenas usando estatísticas separadas e pesos independentes aprovados ou provisórios do catálogo compartilhado.
// INTEGRAÇÕES: DuplaSenaAnalytics; SpecializedLotteryContracts; EngineExtras.
// CONTRATOS: A mesma aposta concorre nos dois sorteios; resultados são analisados separadamente; seleção é determinística por seed.
// RESTRIÇÕES: Consulta chave exata sem fallback; identifica pesos provisórios; não declara eficácia preditiva nem altera publicação ou autorização.

import { applyEmpiricalScores } from './EmpiricalReferenceRuntime';
import { analyzeDuplaSena } from './DuplaSenaAnalytics';
import { evaluateDuplaSenaTicket, groupDuplaSenaContests } from './SpecializedLotteryContracts';
import type { TrainingDraw } from './TrainingDatasetFactory';
import { WeightRegistry } from './WeightRegistry';
import { DuplaSenaRuntimeWeightAdapter } from './DuplaSenaRuntimeWeightAdapter';
import { normalizePeriod, PeriodKey } from '../config/periods';
import { validateEngineWeights } from './PeriodEngineWeightAdapter';
import { buildDuplaSenaJointProposal, type DuplaSenaNumberRank } from './DuplaSenaJointSelection';

export type DuplaSenaEngineStrategy =
  | 'statistical' | 'hybrid' | 'specialist' | 'smartrandom' | 'probability'
  | 'predictive' | 'conservative' | 'balanced' | 'aggressive';

export interface DuplaSenaEngineContestInput {
  contest: number;
  date: string;
  first: readonly number[];
  second: readonly number[];
}

export interface DuplaSenaGeneratedGame {
  numeros: number[];
  explicacao: string[];
}

/** Fatores comuns aos dois perfis independentes; cada sorteio mantém seu próprio vetor. */
export const DUPLA_SENA_GENERATION_WEIGHT_FACTORS = ['frequency', 'recent', 'delay', 'crossDrawRepeat'] as const;
export type DuplaSenaGenerationWeights = Record<typeof DUPLA_SENA_GENERATION_WEIGHT_FACTORS[number], number>;

export interface DuplaSenaGenerationOptions {
  period?: string | number;
  /** Injeção para testes; em produção usa o WeightRegistry compartilhado. */
  weightRegistry?: Pick<WeightRegistry, 'resolve'>;
  /** Mantido para compatibilidade de testes; o runtime padrão sempre consulta a matriz aprovada/provisória. */
  useApprovedIndependentWeights?: boolean;
  /** Injeção do adaptador real para testes de integração. */
  runtimeWeightAdapter?: Pick<DuplaSenaRuntimeWeightAdapter, 'resolvePair'>;
}

function resolveIndependentWeights(
  strategy: DuplaSenaEngineStrategy, periodValue: string | number | undefined, registry: Pick<WeightRegistry, 'resolve'>
): { first: DuplaSenaGenerationWeights; second: DuplaSenaGenerationWeights; period: PeriodKey } {
  if (periodValue === undefined || periodValue === null || periodValue === '') throw new Error('[DuplaSenaEngineGeneration] O período é obrigatório para consultar pesos independentes.');
  const period = normalizePeriod(periodValue);
  const first = registry.resolve('duplasena', period, strategy, 1).weights as DuplaSenaGenerationWeights;
  const second = registry.resolve('duplasena', period, strategy, 2).weights as DuplaSenaGenerationWeights;
  validateEngineWeights(strategy, first, DUPLA_SENA_GENERATION_WEIGHT_FACTORS);
  validateEngineWeights(strategy, second, DUPLA_SENA_GENERATION_WEIGHT_FACTORS);
  return { first, second, period };
}

function buildDrawRanking(
  frequencies: Record<number, number>, recentCounts: Record<number, number>, delays: Record<number, number>,
  repeated: Record<number, number>, weights: DuplaSenaGenerationWeights, dimension:string, strategy:DuplaSenaEngineStrategy, period:PeriodKey
): DuplaSenaNumberRank[] {
  const maxFrequency = Math.max(1, ...Object.values(frequencies));
  const maxRecent = Math.max(1, ...Object.values(recentCounts));
  const maxDelay = Math.max(1, ...Object.values(delays));
  const maxRepeated = Math.max(1, ...Object.values(repeated));
  const native = Array.from({ length: 50 }, (_, index) => {
    const number = index + 1;
    const score = weights.frequency * frequencies[number] / maxFrequency +
      weights.recent * recentCounts[number] / maxRecent +
      weights.delay * delays[number] / maxDelay +
      weights.crossDrawRepeat * repeated[number] / maxRepeated;
    return { number, score };
  });
  return applyEmpiricalScores('duplasena',dimension,native.map(item=>({value:item.number,score:item.score})),strategy,period).sort((a,b)=>b.score-a.score||a.value-b.value).map((item,index)=>({number:item.value,rank:index+1}));
}

const PROFILE: Readonly<Record<DuplaSenaEngineStrategy, { first: number; second: number; recent: number; delay: number; joint: number; diversity: number }>> = {
  statistical:  { first: .50, second: .50, recent: .20, delay: .10, joint: .00, diversity: .10 },
  hybrid:      { first: .35, second: .35, recent: .20, delay: .05, joint: .05, diversity: .10 },
  specialist:  { first: .40, second: .40, recent: .15, delay: .10, joint: .10, diversity: .10 },
  smartrandom: { first: .30, second: .30, recent: .15, delay: .05, joint: .05, diversity: .15 },
  probability: { first: .45, second: .45, recent: .15, delay: .00, joint: .05, diversity: .05 },
  predictive:  { first: .30, second: .30, recent: .25, delay: .05, joint: .10, diversity: .05 },
  conservative:{ first: .45, second: .45, recent: .10, delay: .15, joint: .00, diversity: .05 },
  balanced:    { first: .40, second: .40, recent: .15, delay: .05, joint: .05, diversity: .10 },
  aggressive:  { first: .25, second: .25, recent: .30, delay: .05, joint: .15, diversity: .05 }
};

function seeded(seed: number): () => number {
  let state = (Math.trunc(seed) >>> 0) || 0x9e3779b9;
  return () => {
    state += 0x6D2B79F5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function toTrainingDraws(contests: readonly DuplaSenaEngineContestInput[]): TrainingDraw[] {
  return contests.flatMap((contest, index) => ([
    { contest: contest.contest, date: contest.date, timestamp: Date.parse(`${contest.date}T12:00:00Z`), numbers: [...contest.first], extras: null, sourceIndex: index * 2, drawNumber: 1 as const },
    { contest: contest.contest, date: contest.date, timestamp: Date.parse(`${contest.date}T12:00:00Z`), numbers: [...contest.second], extras: null, sourceIndex: index * 2 + 1, drawNumber: 2 as const }
  ]));
}

/** Executa a rota Dupla Sena para um motor; exige concursos completos e preserva os dois resultados. */
export function generateDuplaSenaGames(
  contests: readonly DuplaSenaEngineContestInput[],
  strategy: DuplaSenaEngineStrategy,
  quantity: number,
  seed: number,
  options: DuplaSenaGenerationOptions = {}
): DuplaSenaGeneratedGame[] {
  if (!Number.isInteger(quantity) || quantity < 1) throw new Error('[DuplaSenaEngineGeneration] Quantidade de jogos inválida.');
  if (!Number.isFinite(seed)) throw new Error('[DuplaSenaEngineGeneration] Seed inválida.');
  if (!PROFILE[strategy]) throw new Error(`[DuplaSenaEngineGeneration] Estratégia desconhecida: ${strategy}.`);
  const grouped = groupDuplaSenaContests(toTrainingDraws(contests));
  if (grouped.length < 10) throw new Error(`[DuplaSenaEngineGeneration] São necessários ao menos 10 concursos completos; recebidos ${grouped.length}.`);
  const analytics = analyzeDuplaSena(toTrainingDraws(contests));
  const profile = PROFILE[strategy];
  // O runtime nunca usa silenciosamente o caminho legado sem pesos. Em produção,
  // consulta primeiro pesos aprovados e, na ausência deles, a matriz provisória
  // compartilhada, sempre pela chave exata de motor/período/sorteio.
  const useIndependentWeights = options.useApprovedIndependentWeights !== false;
  const independentWeights = useIndependentWeights
    ? options.weightRegistry
      ? resolveIndependentWeights(strategy, options.period, options.weightRegistry)
      : (() => {
          if (options.period === undefined || options.period === null || options.period === '') {
            throw new Error('[DuplaSenaEngineGeneration] O período é obrigatório para consultar pesos independentes.');
          }
          const pair = (options.runtimeWeightAdapter ?? new DuplaSenaRuntimeWeightAdapter()).resolvePair(strategy, options.period);
          return { first: pair.first.weights, second: pair.second.weights, period: normalizePeriod(options.period), status: pair.first.status === 'approved' && pair.second.status === 'approved' ? 'approved' as const : 'provisional' as const };
        })()
    : null;
  const rng = seeded(seed);
  const previous: number[][] = [];
  const games: DuplaSenaGeneratedGame[] = [];
  const maxFrequency = Math.max(1, ...Object.values(analytics.firstDraw.frequencies), ...Object.values(analytics.secondDraw.frequencies));
  const maxRecent = Math.max(1, ...Object.values(analytics.firstDraw.windows[20]), ...Object.values(analytics.secondDraw.windows[20]));
  const maxDelay = Math.max(1, ...Object.values(analytics.firstDraw.delays), ...Object.values(analytics.secondDraw.delays));
  const maxJoint = Math.max(1, ...Object.values(analytics.jointDraw.repeatedNumberFrequencies));
  const weightedProposal = independentWeights ? buildDuplaSenaJointProposal(
    buildDrawRanking(analytics.firstDraw.frequencies, analytics.firstDraw.windows[20], analytics.firstDraw.delays, analytics.jointDraw.repeatedNumberFrequencies, independentWeights.first, 'draw-1',strategy,independentWeights.period),
    buildDrawRanking(analytics.secondDraw.frequencies, analytics.secondDraw.windows[20], analytics.secondDraw.delays, analytics.jointDraw.repeatedNumberFrequencies, independentWeights.second, 'draw-2',strategy,independentWeights.period)
  ) : null;
  const rankScore = new Map(weightedProposal?.ranking.map(item => [item.number, 1 / item.rankSum]) ?? []);

  for (let gameIndex = 0; gameIndex < quantity; gameIndex += 1) {
    const scores = Array.from({ length: 50 }, (_, offset) => {
      const number = offset + 1;
      const first = analytics.firstDraw.frequencies[number] / maxFrequency;
      const second = analytics.secondDraw.frequencies[number] / maxFrequency;
      const recent = (analytics.firstDraw.windows[20][number] + analytics.secondDraw.windows[20][number]) / (2 * maxRecent);
      const delay = (analytics.firstDraw.delays[number] + analytics.secondDraw.delays[number]) / (2 * maxDelay);
      const joint = analytics.jointDraw.repeatedNumberFrequencies[number] / maxJoint;
      const frequency = profile.first * first + profile.second * second;
      const legacyScore = frequency + profile.recent * recent + profile.delay * delay + profile.joint * joint + .01;
      const score = Math.max(.0001, weightedProposal ? (rankScore.get(number) ?? 0) : legacyScore);
      const repetitionPenalty = previous.filter(game => game.includes(number)).length * profile.diversity;
      return { number, weight: Math.max(.0001, score - repetitionPenalty), first, second };
    });
    const chosen: number[] = [];
    while (chosen.length < 6) {
      const available = scores.filter(item => !chosen.includes(item.number));
      const total = available.reduce((sum, item) => sum + item.weight, 0);
      let cursor = rng() * total;
      let selected = available[available.length - 1];
      for (const item of available) {
        cursor -= item.weight;
        if (cursor <= 0) { selected = item; break; }
      }
      chosen.push(selected.number);
    }
    const numbers = chosen.sort((a, b) => a - b);
    // Avaliação contratual de uma aposta nos dois resultados do último concurso histórico; não é métrica de previsão.
    evaluateDuplaSenaTicket(numbers, grouped[grouped.length - 1]);
    previous.push(numbers);
    games.push({ numeros: numbers, explicacao: [
      `Estratégia do motor: ${strategy}.`,
      weightedProposal
        ? `Pesos ${'status' in independentWeights! && independentWeights!.status === 'provisional' ? 'provisórios' : 'aprovados'} consultados separadamente para os sorteios 1 e 2 (${independentWeights!.period}); combinação por ranking Borda.`
        : 'Pesos independentes desabilitados explicitamente; esta rota não deve ser usada no runtime de produção.',
      'Atrasos, janelas recentes e repetição entre sorteios entram como dimensões distintas.',
      'Uma única aposta de seis dezenas é válida para os dois sorteios.',
      'Evidência preditiva fora da amostra não é inferida por esta geração.'
    ] });
  }
  return games;
}
