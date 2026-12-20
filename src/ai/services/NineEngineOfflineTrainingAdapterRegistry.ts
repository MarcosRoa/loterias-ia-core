// ============================================
// CAMINHO: src/ai/services/NineEngineOfflineTrainingAdapterRegistry.ts
// PACOTE: CP-19D-B
// RESPONSABILIDADE: Compor os nove adaptadores nativos em um único registro offline compartilhado.
// INTEGRIDADE: Não cria pesos, perfis, aprovações, campanhas, publicações ou ativações.
// ============================================

import { AdaptiveEngineCalibrationOptions } from './AdaptiveEngineCalibrationSupport';
import { AllEngineCalibrationAdapterRegistryOptions, createAllEngineCalibrationAdapterRegistry } from './AllEngineCalibrationAdapterRegistry';
import { PredictiveCalibrationAdapter, PredictiveCalibrationAdapterOptions } from './PredictiveCalibrationAdapter';
import { TrainingAdapterRegistry, TRAINING_ENGINE_IDS } from './TrainingAdapterRegistry';

export interface NineEngineOfflineTrainingAdapterRegistryOptions extends AllEngineCalibrationAdapterRegistryOptions {
    predictive: PredictiveCalibrationAdapterOptions;
}

/**
 * Cria o registro offline canônico com os nove motores.
 *
 * Cada adaptador mantém seu scorer, treinador, pesos, configuração e cobertura próprios.
 * As opções são callbacks por TrainingContext; portanto, a resolução pode permanecer
 * vinculada a loteria × dimensão × motor × período sem compartilhar estado entre jobs.
 *
 * Esta factory apenas compõe adaptadores já existentes. Não executa callbacks de
 * configuração, não carrega datasets, não treina, não aprova, não publica e não ativa runtime.
 */
export function createNineEngineOfflineTrainingAdapterRegistry(
    options: NineEngineOfflineTrainingAdapterRegistryOptions
): TrainingAdapterRegistry {
    if (!options || typeof options !== 'object') {
        throw new Error('[NineEngineOfflineTrainingAdapterRegistry] Configuração dos nove adaptadores é obrigatória.');
    }
    if (!options.predictive || typeof options.predictive.getCalibrationConfig !== 'function' ||
        typeof options.predictive.getCampaignConfig !== 'function') {
        throw new Error('[NineEngineOfflineTrainingAdapterRegistry] Configuração do adaptador predictive está ausente ou incompleta.');
    }

    const registry = createAllEngineCalibrationAdapterRegistry(options);
    registry.register(new PredictiveCalibrationAdapter(options.predictive));

    const registered = registry.getRegisteredEngines();
    const expected = [...TRAINING_ENGINE_IDS].sort();
    if (registered.length !== expected.length || registered.some((engine, index) => engine !== expected[index])) {
        throw new Error(
            `[NineEngineOfflineTrainingAdapterRegistry] Cobertura de registro divergente. ` +
            `Esperado=${expected.join(',')}; recebido=${registered.join(',')}.`
        );
    }
    return registry;
}

/** Tipo auxiliar para consumidores que montam configurações adaptativas por contexto. */
export type NineEngineAdaptiveOptions = AdaptiveEngineCalibrationOptions;
