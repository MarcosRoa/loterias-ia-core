// ============================================
// CAMINHO: src/ai/services/PredictiveTrainingProfileFactory.ts
// DATA: 10/11/2026
// MOTIVO: Montar o adaptador preditivo exclusivamente a partir de perfis versionados e aprovados por loteria e período.
// ============================================
// IMPLEMENTA:
// - Ligação entre TrainingProfileRegistry e PredictiveCalibrationAdapter.
// - Resolução exata por modalidade e período.
// - Baseline matemático disponível para auditoria mesmo durante a fase draft.
// - Bloqueio de treino quando os parâmetros do perfil não foram revisados/aprovados.
// - Nenhum fallback para pesos, configurações ou períodos diferentes.
// ============================================

import { TrainingAdapterRegistry, createPredictiveTrainingAdapterRegistry } from './TrainingAdapterRegistry';
import { TrainingProfileRegistry } from './TrainingProfileRegistry';

export function createProfileBackedPredictiveTrainingAdapterRegistry(
    profiles: TrainingProfileRegistry
): TrainingAdapterRegistry {
    if (!(profiles instanceof TrainingProfileRegistry)) {
        throw new Error('[PredictiveTrainingProfileFactory] Informe uma instância válida de TrainingProfileRegistry.');
    }
    return createPredictiveTrainingAdapterRegistry(profiles.asPredictiveAdapterOptions());
}
