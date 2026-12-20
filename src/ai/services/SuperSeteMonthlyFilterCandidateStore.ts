/** CP30.2-B: store legado preservado somente para compatibilidade de imports históricos. */
import type { SuperSeteMonthlyTrainingReport } from './SuperSeteMonthlyFilterTraining';
export interface SuperSeteMonthlyFilterPersistResult {
  runId: string; persisted: number; manifestPath: string; manifestSha256: string;
  publicationPerformed: false; activationPerformed: false;
}
export class SuperSeteMonthlyFilterCandidateStore {
  constructor(_root?: string) {}
  persist(_report: SuperSeteMonthlyTrainingReport, _trainedAt?: string): never {
    throw new Error('[CP30.2-B] Persistência de candidatos mensais desativada. Nenhum candidato 1m/3m/6m pode ser criado.');
  }
}
