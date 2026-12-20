/** CP30.2-B: módulo legado preservado somente para compatibilidade de imports históricos. */
export const SUPERSETE_MONTHLY_TRAINING_RECIPE = 'supersete-month-filters-disabled-legacy';
export interface SuperSeteMonthlyTrainingReport {
  schemaVersion: '1.0.0'; lottery: 'supersete'; recipeVersion: typeof SUPERSETE_MONTHLY_TRAINING_RECIPE;
  referenceDate: string; requested: 189; completed: number; belowBaseline: number; insufficientHistory: number; insufficientData: number;
  publicationPerformed: false; activationPerformed: false; candidates: unknown[];
}
export class SuperSeteMonthlyFilterTraining {
  static executar(_options: { loader?: unknown; referenceDate?: Date } = {}): never {
    throw new Error('[CP30.2-B] Treinamento mensal 1m/3m/6m desativado. O treinamento operacional usa somente 1y, 3y, 5y, 7y, 9y e all.');
  }
}
