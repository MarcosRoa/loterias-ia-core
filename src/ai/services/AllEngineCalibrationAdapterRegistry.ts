// ============================================
// CAMINHO: src/ai/services/AllEngineCalibrationAdapterRegistry.ts
// DATA: 12/11/2026
// MOTIVO: Disponibilizar registro offline explícito para os oito adaptadores nativos, sem ativar motores no runtime de geração.
// PACOTE: 017-I-C/H
// ============================================
// IMPLEMENTA:
// - Registra Conservative, Balanced, Aggressive, Statistical, Specialist, Hybrid, Probability e SmartRandom.
// - Exige configuração/callbacks de cada adaptador, sem pesos ou treinadores implícitos.
// - Mantém a publicação e o runtime fora desta fábrica.
// ============================================

import { TrainingAdapterRegistry } from './TrainingAdapterRegistry';
import { ConservativeCalibrationAdapter, ConservativeCalibrationAdapterOptions } from './ConservativeCalibrationAdapter';
import { BalancedCalibrationAdapter, BalancedCalibrationAdapterOptions } from './BalancedCalibrationAdapter';
import { AggressiveCalibrationAdapter, AggressiveCalibrationAdapterOptions } from './AggressiveCalibrationAdapter';
import { StatisticalCalibrationAdapter } from './StatisticalCalibrationAdapter';
import { SpecialistCalibrationAdapter } from './SpecialistCalibrationAdapter';
import { HybridCalibrationAdapter } from './HybridCalibrationAdapter';
import { ProbabilityCalibrationAdapter } from './ProbabilityCalibrationAdapter';
import { SmartRandomCalibrationAdapter } from './SmartRandomCalibrationAdapter';
import { AdaptiveEngineCalibrationOptions } from './AdaptiveEngineCalibrationSupport';

export interface AllEngineCalibrationAdapterRegistryOptions {
    conservative: ConservativeCalibrationAdapterOptions;
    balanced: BalancedCalibrationAdapterOptions;
    aggressive: AggressiveCalibrationAdapterOptions;
    statistical: AdaptiveEngineCalibrationOptions;
    specialist: AdaptiveEngineCalibrationOptions;
    hybrid: AdaptiveEngineCalibrationOptions;
    probability: AdaptiveEngineCalibrationOptions;
    smartrandom: AdaptiveEngineCalibrationOptions;
}

/** Cria um registro offline completo; não modifica EngineFactory nem o runtime de geração. */
export function createAllEngineCalibrationAdapterRegistry(options: AllEngineCalibrationAdapterRegistryOptions): TrainingAdapterRegistry {
    if (!options) throw new Error('[AllEngineCalibrationAdapterRegistry] Configurações dos oito adaptadores são obrigatórias.');
    return new TrainingAdapterRegistry()
        .register(new ConservativeCalibrationAdapter(options.conservative))
        .register(new BalancedCalibrationAdapter(options.balanced))
        .register(new AggressiveCalibrationAdapter(options.aggressive))
        .register(new StatisticalCalibrationAdapter(options.statistical))
        .register(new SpecialistCalibrationAdapter(options.specialist))
        .register(new HybridCalibrationAdapter(options.hybrid))
        .register(new ProbabilityCalibrationAdapter(options.probability))
        .register(new SmartRandomCalibrationAdapter(options.smartrandom));
}
