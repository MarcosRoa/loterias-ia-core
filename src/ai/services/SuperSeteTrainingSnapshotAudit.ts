import fs from 'node:fs';
import path from 'node:path';

export interface SuperSeteTrainingRecipeAudit {
  snapshotPath: string;
  snapshot: string | null;
  current: string;
  upToDate: boolean;
}

/**
 * A auditoria da Super Sete deve consultar o snapshot isolado da modalidade.
 * O manifesto agregado csv-training-snapshot.json pertence ao fluxo multi-loterias
 * e pode conter uma receita antiga sem refletir o treinamento específico da Super Sete.
 */
export function inspectSuperSeteTrainingRecipe(
  projectRoot: string,
  currentRecipe: string
): SuperSeteTrainingRecipeAudit {
  if (!currentRecipe.trim()) throw new Error('[SuperSeteRecipeAudit] Receita atual inválida.');
  const snapshotPath = path.join(projectRoot, 'artifacts', 'training-state', 'supersete-snapshot.json');
  if (!fs.existsSync(snapshotPath)) {
    return { snapshotPath, snapshot: null, current: currentRecipe, upToDate: false };
  }
  const state = JSON.parse(fs.readFileSync(snapshotPath, 'utf8')) as {
    snapshot?: { trainingRecipeVersion?: unknown };
  };
  const value = state?.snapshot?.trainingRecipeVersion;
  const snapshot = typeof value === 'string' && value.trim() ? value : null;
  return { snapshotPath, snapshot, current: currentRecipe, upToDate: snapshot === currentRecipe };
}
