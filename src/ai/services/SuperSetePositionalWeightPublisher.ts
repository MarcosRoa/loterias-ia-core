/** CP-28-A | Projeta metadados CP-11 aprovados no registro posicional consumido pelo runtime Super Sete. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { WeightMetadata } from './WeightMetadata';
import { validateWeightMetadata } from './WeightMetadata';
import type { HumanPromotionAuthorizationLedger } from './HumanPromotionAuthorizationLedger';
import { fingerprintDataset } from './DatasetFingerprint';
import { PERIOD_KEYS } from '../config/periods';
import { GLOBAL_WEIGHT_ENGINES } from './GlobalProvisionalWeightCatalog';
import { validateSuperSeteEngineParameters, type SuperSeteEngineParameters } from './SuperSeteEngineParameters';
import { SuperSetePositionalWeightRegistry } from './SuperSetePositionalWeightRegistry';
import { resolveProjectPath } from './ProjectPaths';

const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
const canonicalFile = (period: string, engine: string, column: number) => path.posix.join('supersete', period, engine, `column-${column}.json`);

interface PositionalEntry {
  lottery: 'supersete'; period: string; engine: string; column: number; file: string;
  status: string; modelVersion: string; operationalRole: 'baseline' | 'trained'; sha256: string;
}
interface PositionalManifest {
  schemaVersion: '1.0.0'; updatedAt: string; lottery: 'supersete'; dimensions: unknown;
  entryCount: number; entries: PositionalEntry[];
}
interface PositionalModel {
  schemaVersion: '1.0.0'; status: 'provisional' | 'trained' | 'approved'; validated: boolean;
  source: string; identity: { lottery: 'supersete'; period: any; engine: any; column: number };
  modelVersion: string; createdAt: string; weights: Record<string, number>;
  engineParameters: SuperSeteEngineParameters; operationalRole: 'baseline' | 'trained';
  engineParametersStatus?: 'baseline' | 'trained';
  promotionEvidence?: {
    schemaVersion: '1.0.0'; decisionId: string; authorizationHash: string; promotionEvidenceHash: string;
    datasetHash: string; referenceDate: string; metricName: string; trainingSamples: number;
    holdoutSamples: number; holdoutImprovement: number; baselineModelVersion: string;
    weightsHash: string; protocol: 'cp11-confirmatory-oos-holm-bootstrap';
  };
}

export interface SuperSetePositionalPublicationResult {
  published: true; key: string; modelVersion: string; filePath: string; registryPath: string;
  fileSha256: string; backupDirectory: string; decisionId: string; activationPerformed: false;
}

/**
 * Único adaptador autorizado para projetar aprovação CP-11 no registro posicional.
 * A publicação promove apenas os coeficientes aprovados no envelope CP-11. Os
 * engineParameters existentes são preservados e explicitamente marcados como baseline;
 * não se afirma que parâmetros de runtime tenham sido treinados por esse job.
 */
export class SuperSetePositionalWeightPublisher {
  private readonly weightsRoot: string;
  private readonly registryPath: string;
  private readonly governanceRoot: string;

  constructor(options: { weightsRoot?: string; registryPath?: string; governanceRoot?: string } = {}) {
    this.weightsRoot = path.resolve(options.weightsRoot ?? resolveProjectPath('src', 'ai', 'config', 'weights'));
    this.registryPath = path.resolve(options.registryPath ?? resolveProjectPath('src', 'ai', 'config', 'supersete-positional-weight-registry.json'));
    this.governanceRoot = path.resolve(options.governanceRoot ?? resolveProjectPath('artifacts', 'weight-governance'));
  }

  publishApprovedMetadata(
    metadata: WeightMetadata,
    ledger: Pick<HumanPromotionAuthorizationLedger, 'exigirAprovacao' | 'exigirAprovacaoPorChave'>
  ): SuperSetePositionalPublicationResult {
    fs.mkdirSync(path.dirname(this.registryPath), { recursive: true });
    const lockPath = `${this.registryPath}.cp28a.lock`;
    let lockDescriptor: number | undefined;
    let ownsLock = false;
    try {
      lockDescriptor = fs.openSync(lockPath, 'wx', 0o600);
      ownsLock = true;
      fs.writeFileSync(lockDescriptor, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
      fs.fsyncSync(lockDescriptor);
      return this.publishUnderLock(metadata, ledger);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error('[CP-28-A] Outra publicação posicional está em andamento (lock ativo).');
      }
      throw error;
    } finally {
      if (lockDescriptor !== undefined) fs.closeSync(lockDescriptor);
      if (ownsLock) { try { fs.unlinkSync(lockPath); } catch { /* lock já removido */ } }
    }
  }

  private publishUnderLock(
    metadata: WeightMetadata,
    ledger: Pick<HumanPromotionAuthorizationLedger, 'exigirAprovacao' | 'exigirAprovacaoPorChave'>
  ): SuperSetePositionalPublicationResult {
    if (metadata.monthlyFilter !== undefined) throw new Error('[CP30.2-B] Publicação posicional mensal desativada; somente os 378 contextos canônicos podem ser promovidos.');
    validateWeightMetadata(metadata);
    if (metadata.schemaVersion !== '2.5.0' || metadata.status !== 'approved' || metadata.lottery !== 'supersete' ||
        !/^C[1-7]$/.test(metadata.dimension ?? '') || !metadata.promotionAuthorization || !metadata.promotionEvidence) {
      throw new Error('[CP-28-A] Metadados CP-11 aprovados para Super Sete, com dimensão C1..C7, são obrigatórios.');
    }
    const column = Number(metadata.dimension!.slice(1));
    const key = `supersete|${metadata.period}|${metadata.engine}|${metadata.dimension}`;
    const authorization = metadata.promotionAuthorization;
    ledger.exigirAprovacao(authorization);
    const exactAuthorization = ledger.exigirAprovacaoPorChave(key);
    if (exactAuthorization.authorizationHash !== authorization.authorizationHash ||
        exactAuthorization.decisionId !== authorization.decisionId ||
        authorization.stabilityDecision.lottery !== 'supersete' || authorization.stabilityDecision.period !== metadata.period ||
        authorization.stabilityDecision.engine !== metadata.engine || authorization.stabilityDecision.column !== metadata.dimension ||
        authorization.stabilityDecision.monthlyFilter !== undefined) {
      throw new Error(`[CP-28-A] A autorização CP-11 não corresponde à identidade exata ${key}.`);
    }

    const manifest = this.readManifest();
    if (manifest.entries.length !== 378) throw new Error('[CP-28-A] O registro posicional precisa conter os 378 contextos canônicos.');
    const entry = manifest.entries.find(item => item.period === metadata.period && item.engine === metadata.engine && item.column === column);
    if (!entry) throw new Error(`[CP-28-A] Contexto posicional ausente: ${key}.`);
    const expectedFile = canonicalFile(metadata.period, metadata.engine, column);
    if (entry.file !== expectedFile) throw new Error(`[CP-28-A] Caminho posicional não canônico: ${key}.`);
    const target = this.containedPath(this.weightsRoot, entry.file);
    if (!fs.existsSync(target)) throw new Error(`[CP-28-A] Arquivo baseline ausente: ${key}.`);
    const previous = fs.readFileSync(target);
    if (!/^[a-f0-9]{64}$/i.test(entry.sha256) || sha256(previous) !== entry.sha256) throw new Error(`[CP-28-A] Hash do baseline ausente ou divergente do registro: ${key}.`);
    const old = JSON.parse(previous.toString('utf8')) as PositionalModel;
    if (old.identity?.lottery !== 'supersete' || old.identity.period !== metadata.period || old.identity.engine !== metadata.engine ||
        old.identity.column !== column || old.status !== 'provisional' || old.validated !== false || old.operationalRole !== 'baseline' ||
        entry.status !== 'provisional' || entry.operationalRole !== 'baseline' || entry.modelVersion !== old.modelVersion) {
      throw new Error(`[CP-28-A] Publicação recusada: o destino não é um baseline provisional íntegro (${key}).`);
    }
    const oldParameters = validateSuperSeteEngineParameters(old.engineParameters);
    const oldWeightKeys = Object.keys(old.weights ?? {}).sort();
    const newWeightKeys = Object.keys(metadata.weights ?? {}).sort();
    if (!oldWeightKeys.length || JSON.stringify(oldWeightKeys) !== JSON.stringify(newWeightKeys)) {
      throw new Error(`[CP-28-A] Os coeficientes aprovados não correspondem ao contrato de pesos do runtime (${key}).`);
    }
    if (Object.values(metadata.weights).some(value => !Number.isFinite(value) || value < 0)) {
      throw new Error(`[CP-28-A] Coeficiente aprovado inválido (${key}).`);
    }

    const weightsHash = fingerprintDataset(metadata.weights);
    const promotionEvidenceHash = fingerprintDataset(metadata.promotionEvidence);
    const nextModel: PositionalModel = {
      schemaVersion: '1.0.0', status: 'approved', validated: true,
      source: 'cp28a-shared-cp11-weight-promotion',
      identity: { lottery: 'supersete', period: metadata.period, engine: metadata.engine as any, column },
      modelVersion: metadata.modelVersion, createdAt: metadata.createdAt,
      weights: { ...metadata.weights }, engineParameters: oldParameters,
      operationalRole: 'trained', engineParametersStatus: 'baseline',
      promotionEvidence: {
        schemaVersion: '1.0.0', decisionId: authorization.decisionId,
        authorizationHash: authorization.authorizationHash, promotionEvidenceHash,
        datasetHash: metadata.sourceDatasetHash, referenceDate: metadata.sourceDatasetAsOf,
        metricName: metadata.validation.metrics.metricName,
        trainingSamples: metadata.trainingWindow.draws, holdoutSamples: metadata.validation.draws,
        holdoutImprovement: metadata.validation.metrics.improvementPercent,
        baselineModelVersion: old.modelVersion, weightsHash,
        protocol: 'cp11-confirmatory-oos-holm-bootstrap'
      }
    };
    const nextBytes = Buffer.from(`${JSON.stringify(nextModel, null, 2)}\n`, 'utf8');
    const nextHash = sha256(nextBytes);
    const nextManifest = JSON.parse(JSON.stringify(manifest)) as PositionalManifest;
    const nextEntry = nextManifest.entries.find(item => item.period === metadata.period && item.engine === metadata.engine && item.column === column)!;
    nextEntry.status = 'approved'; nextEntry.modelVersion = metadata.modelVersion;
    nextEntry.operationalRole = 'trained'; nextEntry.sha256 = nextHash;
    nextManifest.updatedAt = metadata.createdAt;

    const stamp = metadata.createdAt.replace(/[:.]/g, '-');
    const backupDirectory = path.join(this.governanceRoot, 'history', 'supersete', `cp28a-${stamp}-${authorization.authorizationHash.slice(0, 12)}`);
    fs.mkdirSync(backupDirectory, { recursive: true });
    fs.copyFileSync(this.registryPath, path.join(backupDirectory, 'supersete-positional-weight-registry.json'));
    const backupFile = path.join(backupDirectory, 'weights', ...entry.file.split('/'));
    fs.mkdirSync(path.dirname(backupFile), { recursive: true }); fs.writeFileSync(backupFile, previous);
    fs.writeFileSync(path.join(backupDirectory, 'backup-manifest.json'), JSON.stringify({
      schemaVersion: '1.0.0', lottery: 'supersete', key, createdAt: metadata.createdAt,
      decisionId: authorization.decisionId, authorizationHash: authorization.authorizationHash,
      registryFile: 'supersete-positional-weight-registry.json',
      files: [{ file: entry.file, sha256: sha256(previous) }]
    }, null, 2) + '\n');
    fs.writeFileSync(path.join(backupDirectory, 'publication-audit.json'), JSON.stringify({
      schemaVersion: '1.0.0', lottery: 'supersete', key, publishedAt: metadata.createdAt,
      modelVersion: metadata.modelVersion, datasetHash: metadata.sourceDatasetHash,
      promotionEvidenceHash, authorizationDecisionId: authorization.decisionId,
      authorizationHash: authorization.authorizationHash, weightsHash, fileSha256: nextHash,
      engineParametersStatus: 'baseline', activationPerformed: false
    }, null, 2) + '\n');

    const modelTemp = `${target}.${randomUUID()}.tmp`;
    const registryTemp = `${this.registryPath}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(modelTemp, nextBytes, { flag: 'wx' });
      fs.writeFileSync(registryTemp, `${JSON.stringify(nextManifest, null, 2)}\n`, { flag: 'wx' });
      fs.renameSync(modelTemp, target);
      fs.renameSync(registryTemp, this.registryPath);
    } catch (error) {
      try { if (fs.existsSync(modelTemp)) fs.unlinkSync(modelTemp); } catch { /* best effort */ }
      try { if (fs.existsSync(registryTemp)) fs.unlinkSync(registryTemp); } catch { /* best effort */ }
      try { fs.writeFileSync(target, previous); } catch { /* backup preservado para recuperação */ }
      try { fs.copyFileSync(path.join(backupDirectory, 'supersete-positional-weight-registry.json'), this.registryPath); } catch { /* backup preservado para recuperação */ }
      throw new Error(`[CP-28-A] Projeção posicional falhou; rollback local tentado. Backup: ${backupDirectory}. Causa: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { published: true, key, modelVersion: metadata.modelVersion, filePath: target, registryPath: this.registryPath,
      fileSha256: nextHash, backupDirectory, decisionId: authorization.decisionId, activationPerformed: false };
  }

  rollback(backupDirectory: string): { restored: number; registryRestored: true } {
    const root = path.resolve(this.governanceRoot, 'history', 'supersete');
    const backup = path.resolve(backupDirectory);
    if (backup !== root && !backup.startsWith(root + path.sep)) throw new Error('[CP-28-A] Backup fora da raiz de governança.');
    const lockPath = `${this.registryPath}.cp28a.lock`;
    let descriptor: number | undefined;
    try {
      descriptor = fs.openSync(lockPath, 'wx', 0o600);
      const manifestPath = path.join(backup, 'backup-manifest.json');
      if (!fs.existsSync(manifestPath)) throw new Error('[CP-28-A] Manifesto de backup ausente.');
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { registryFile: string; files: Array<{ file: string; sha256: string }> };
      if (manifest.registryFile !== 'supersete-positional-weight-registry.json' || !Array.isArray(manifest.files) || manifest.files.length !== 1) {
        throw new Error('[CP-28-A] Manifesto de rollback inválido.');
      }
      const item = manifest.files[0];
      const source = this.containedPath(path.join(backup, 'weights'), item.file);
      const target = this.containedPath(this.weightsRoot, item.file);
      const bytes = fs.readFileSync(source);
      if (sha256(bytes) !== item.sha256) throw new Error('[CP-28-A] Hash do backup inválido; rollback bloqueado.');
      const registryBackup = this.containedPath(backup, manifest.registryFile);
      fs.copyFileSync(source, target);
      fs.copyFileSync(registryBackup, this.registryPath);
      return { restored: 1, registryRestored: true };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('[CP-28-A] Rollback bloqueado: existe outra publicação em andamento.');
      throw error;
    } finally {
      if (descriptor !== undefined) fs.closeSync(descriptor);
      if (descriptor !== undefined) { try { fs.unlinkSync(lockPath); } catch { /* best effort */ } }
    }
  }

  private readManifest(): PositionalManifest {
    if (!fs.existsSync(this.registryPath)) throw new Error('[CP-28-A] Registro posicional ausente.');
    const manifest = JSON.parse(fs.readFileSync(this.registryPath, 'utf8')) as PositionalManifest;
    if (manifest.schemaVersion !== '1.0.0' || manifest.lottery !== 'supersete' || !Array.isArray(manifest.entries)) {
      throw new Error('[CP-28-A] Estrutura do registro posicional inválida.');
    }
    const keys = new Set(manifest.entries.map(item => `${item.period}|${item.engine}|${item.column}`));
    for (const entry of manifest.entries) {
      if (!/^[a-f0-9]{64}$/i.test(entry.sha256 ?? '')) {
        throw new Error(`[CP-28-A] Entrada posicional sem SHA-256 obrigatório: ${entry.period}|${entry.engine}|${entry.column}.`);
      }
    }
    const expected = new Set(PERIOD_KEYS.flatMap(period => GLOBAL_WEIGHT_ENGINES.flatMap(engine => Array.from({ length: 7 }, (_, index) => `${period}|${engine}|${index + 1}`))));
    if (keys.size !== manifest.entries.length || keys.size !== 378 || [...expected].some(key => !keys.has(key))) {
      throw new Error('[CP-28-A] Registro posicional não corresponde exatamente aos 378 contextos canônicos.');
    }
    // monthlyEntries legados são ignorados; somente as 378 entradas canônicas são validadas.
    return manifest;
  }

  private containedPath(root: string, relative: string): string {
    if (path.isAbsolute(relative)) throw new Error('[CP-28-A] Caminho absoluto proibido.');
    const base = path.resolve(root), target = path.resolve(base, relative);
    if (target !== base && !target.startsWith(base + path.sep)) throw new Error('[CP-28-A] Caminho fora da raiz permitida.');
    return target;
  }
}
