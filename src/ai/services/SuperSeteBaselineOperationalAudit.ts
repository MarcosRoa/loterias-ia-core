import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { GLOBAL_WEIGHT_ENGINES } from './GlobalProvisionalWeightCatalog';
import { PERIOD_KEYS } from '../config/periods';
import { SuperSetePositionalWeightRegistry } from './SuperSetePositionalWeightRegistry';

export interface SuperSeteBaselineAuditEntry {
  period: string; engine: string; column: number; modelVersion: string;
  operationalRole: 'baseline' | 'trained'; validated: boolean; fileSha256: string;
}
export interface SuperSeteBaselineAuditReport {
  schemaVersion: '1.0.0'; lottery: 'supersete'; expected: 378; resolved: number;
  baseline: number; trained: number; statisticallyValidated: number; insufficientHistory: number;
  publicationPerformed: false; activationPerformed: false; entries: SuperSeteBaselineAuditEntry[];
}

export class SuperSeteBaselineOperationalAudit {
  static executar(registry = new SuperSetePositionalWeightRegistry()): SuperSeteBaselineAuditReport {
    const entries: SuperSeteBaselineAuditEntry[] = [];
    let insufficientHistory = 0;
    for (const period of PERIOD_KEYS) {
      if (!registry.isPeriodEligible(period)) { insufficientHistory += GLOBAL_WEIGHT_ENGINES.length * 7; continue; }
      for (const engine of GLOBAL_WEIGHT_ENGINES) for (let column = 1; column <= 7; column++) {
      const item = registry.resolve(period, engine, column);
      const digest = createHash('sha256').update(fs.readFileSync(item.filePath)).digest('hex');
      entries.push({ period, engine, column, modelVersion: item.modelVersion, operationalRole: item.operationalRole, validated: item.validated, fileSha256: digest });
      }
    }
    if (entries.length + insufficientHistory !== 378 || new Set(entries.map(e => `${e.period}|${e.engine}|${e.column}`)).size !== entries.length) {
      throw new Error(`[CP-19C] Matriz de cobertura operacional incompleta: elegíveis=${entries.length}, sem histórico=${insufficientHistory}, esperado=378.`);
    }
    if (entries.some(e => e.operationalRole !== 'baseline' || e.validated !== false)) {
      throw new Error('[CP-19C] O baseline deve ser reconhecido operacionalmente sem declarar validação estatística.');
    }
    return { schemaVersion: '1.0.0', lottery: 'supersete', expected: 378, resolved: entries.length, baseline: entries.filter(e => e.operationalRole === 'baseline').length, trained: entries.filter(e => e.operationalRole === 'trained').length, statisticallyValidated: entries.filter(e => e.validated).length, insufficientHistory, publicationPerformed: false, activationPerformed: false, entries };
  }
}
