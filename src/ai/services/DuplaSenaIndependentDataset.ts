// CAMINHO: src/ai/services/DuplaSenaIndependentDataset.ts
// DATA: 26/11/2026
// MOTIVO: Implementar a separação independente dos dois sorteios da Dupla Sena.
// RESPONSABILIDADE: Separar o dataset canônico da Dupla Sena em séries completas e independentes por sorteio.
// RESTRIÇÕES: Não treina automaticamente, não publica pesos e não autoriza produção.


import type { TrainingDraw } from './TrainingDatasetFactory';
import { groupDuplaSenaContests } from './SpecializedLotteryContracts';
import { createHash } from 'node:crypto';

export interface DuplaSenaDrawDatasets {
  first: TrainingDraw[];
  second: TrainingDraw[];
  contestCount: number;
  firstDatasetHash: string;
  secondDatasetHash: string;
}

/** Exige exatamente dois resultados por concurso e nunca achata os dois sorteios numa única série. */
export function splitDuplaSenaDrawDatasets(draws: readonly TrainingDraw[]): DuplaSenaDrawDatasets {
  if (!Array.isArray(draws) || draws.length === 0) throw new Error('[DuplaSenaIndependentDataset] Histórico vazio.');
  const grouped = groupDuplaSenaContests(draws);
  const first = grouped.map(c => ({...c.first, numbers:[...c.first.numbers]}));
  const second = grouped.map(c => ({...c.second, numbers:[...c.second.numbers]}));
  if (first.length !== second.length || first.some((d,i) => d.contest !== second[i].contest || d.date !== second[i].date)) {
    throw new Error('[DuplaSenaIndependentDataset] Pareamento dos dois sorteios inconsistente.');
  }
  const hash = (items: readonly TrainingDraw[]) => createHash('sha256').update(JSON.stringify(
    items.map(d => ({contest:d.contest,date:d.date,drawNumber:d.drawNumber,numbers:d.numbers}))
  )).digest('hex');
  return { first, second, contestCount:grouped.length, firstDatasetHash:hash(first), secondDatasetHash:hash(second) };
}
