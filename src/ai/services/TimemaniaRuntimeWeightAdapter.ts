/** CP-16E — conecta as duas dimensões Timemania ao resolvedor compartilhado de pesos.
 * A chave é sempre loteria|dimensão|motor|período; não existe fallback entre blocos.
 */
import { EngineRuntimeWeightResolver, RuntimeResolvedWeightConfiguration } from './EngineRuntimeWeightResolver';
import { normalizePeriod, type PeriodKey } from '../config/periods';
import { TIMEMANIA_ENGINES, type TimemaniaDimension, type TimemaniaEngineId } from './TimemaniaIndependentWeightRegistry';
import { TIMEMANIA_NUMBER_FACTORS, TIMEMANIA_TEAM_FACTORS } from './TimemaniaIndependentTraining';

export interface TimemaniaResolvedWeights extends RuntimeResolvedWeightConfiguration {
  lottery: 'timemania';
  dimension: TimemaniaDimension;
  period: PeriodKey;
  engine: TimemaniaEngineId;
}

export class TimemaniaRuntimeWeightAdapter {
  constructor(private readonly resolver = new EngineRuntimeWeightResolver()) {}

  resolve(dimension: TimemaniaDimension, engine: TimemaniaEngineId, period: '1y' | '3y' | '5y' | '7y' | '9y' | 'all'): TimemaniaResolvedWeights {
    if (dimension !== 'numbers' && dimension !== 'team') throw new Error(`[TimemaniaRuntime] Dimensão inválida: ${String(dimension)}.`);
    if (!TIMEMANIA_ENGINES.includes(engine)) throw new Error(`[TimemaniaRuntime] Motor inválido: ${String(engine)}.`);
    const canonical = normalizePeriod(period);
    const resolved = this.resolver.resolve('timemania', canonical, engine, undefined, dimension);
    const scoringWeights = resolved.weights;
    const engineWeights = resolved.engineWeights ?? resolved.weights;
    const expectedScoring = dimension === 'numbers' ? [...TIMEMANIA_NUMBER_FACTORS].sort() : [...TIMEMANIA_TEAM_FACTORS].sort();
    const scoringKeys = Object.keys(scoringWeights).sort();
    if (scoringKeys.length !== expectedScoring.length || scoringKeys.some((key, index) => key !== expectedScoring[index])) {
      throw new Error(`[TimemaniaRuntime] Fatores de scoring incompatíveis em timemania|${dimension}|${engine}|${canonical}.`);
    }
    const validateDistribution = (values: Record<string, number>, label: string) => {
      const numbers = Object.values(values);
      if (!numbers.length || numbers.some(value => !Number.isFinite(value) || value < 0 || value > 1) ||
          Math.abs(numbers.reduce((sum, value) => sum + value, 0) - 1) > 1e-9) {
        throw new Error(`[TimemaniaRuntime] Distribuição ${label} inválida em timemania|${dimension}|${engine}|${canonical}.`);
      }
    };
    // Cada motor mantém seu próprio contrato de seleção; não forçamos os nove a usar o mesmo schema.
    validateDistribution(engineWeights, 'do motor');
    validateDistribution(scoringWeights, 'de scoring');
    return { ...resolved, lottery: 'timemania', dimension, period: canonical, engine, weights: { ...scoringWeights }, engineWeights: { ...engineWeights } };
  }

  auditMatrix(): { expected: number; resolved: number; missing: string[] } {
    const missing: string[] = [];
    let resolved = 0;
    for (const dimension of ['numbers', 'team'] as const) {
      for (const period of ['1y', '3y', '5y', '7y', '9y', 'all'] as const) {
        for (const engine of TIMEMANIA_ENGINES) {
          try { this.resolve(dimension, engine, period); resolved += 1; }
          catch (error) { missing.push(`${dimension}|${engine}|${period}: ${error instanceof Error ? error.message : String(error)}`); }
        }
      }
    }
    return { expected: 108, resolved, missing };
  }
}
