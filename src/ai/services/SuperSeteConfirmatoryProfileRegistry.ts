// CP-28-F — Registro explícito e imutável dos perfis confirmatórios do Super Sete.
// Não escolhe hiperparâmetros, não aprova resultados e não publica pesos.
import { createHash } from 'node:crypto';
import { PERIOD_KEYS, PeriodKey, normalizePeriod } from '../config/periods';
import { GLOBAL_WEIGHT_ENGINES, GlobalWeightEngine } from './GlobalProvisionalWeightCatalog';
import { fingerprintDataset } from './DatasetFingerprint';
import type { TrainingCampaignConfig, TrainingContext } from './TrainingCampaign';
import type { PairedBlockBootstrapConfig } from './PairedBlockBootstrap';
import { HYPERGEOMETRIC_NULL_COMPARATOR_ID, HYPERGEOMETRIC_NULL_COMPARATOR_VERSION, hypergeometricComparatorFingerprint } from './ConfirmatoryOosEvidence';
import type { SuperSetePredictiveCalibrationConfig } from './SuperSetePredictiveConfirmatoryAdapter';

export type SuperSeteProfileColumn = 'C1'|'C2'|'C3'|'C4'|'C5'|'C6'|'C7';
export type SuperSeteProfileEligibility = 'eligible'|'insufficient-history'|'insufficient-data';
export type SuperSeteProfileStatus = 'draft'|'preregistered'|'not-applicable';

export interface SuperSeteConfirmatoryProfileEntry {
  key: string;
  profileId: string;
  lottery: 'supersete';
  period: PeriodKey;
  engine: GlobalWeightEngine;
  column: SuperSeteProfileColumn;
  eligibility: SuperSeteProfileEligibility;
  eligibilityReason: string | null;
  datasetHash: string | null;
  status: SuperSeteProfileStatus;
  evaluationSeed: number | null;
  campaignConfig: TrainingCampaignConfig | null;
  predictiveCalibrationConfig: SuperSetePredictiveCalibrationConfig | null;
  confirmatory: {
    alpha: number;
    bootstrapConfig: PairedBlockBootstrapConfig;
    comparator: { id: typeof HYPERGEOMETRIC_NULL_COMPARATOR_ID; version: typeof HYPERGEOMETRIC_NULL_COMPARATOR_VERSION; populationSize: 10; drawnNumbers: 1; selectedNumbers: 1; fingerprint: string };
    requiredWindows: 3;
    minimumDrawsPerWindow: number;
    minimumPracticalGain: number;
    evidenceVersion: string;
    calibrationMethodVersion: string;
    campaignMethodVersion: string;
  } | null;
  rationale: string | null;
}

export interface SuperSeteConfirmatoryProfileManifest {
  schemaVersion: '1.0.0';
  manifestType: 'supersete-confirmatory-profile-manifest';
  status: 'draft'|'preregistered';
  createdAt: string;
  referenceDate: string;
  datasetSource: 'public/csv/supersete.csv';
  profiles: SuperSeteConfirmatoryProfileEntry[];
  preRegistration: null | { registeredBy: string; registeredAt: string; rationale: string; methodologyVersion: string };
  manifestHash: string;
}

export interface SuperSeteProfileDatasetSnapshot {
  period: PeriodKey;
  eligibility: SuperSeteProfileEligibility;
  datasetHashByColumn?: Readonly<Record<SuperSeteProfileColumn, string>>;
  reason?: string;
}

const COLUMNS: readonly SuperSeteProfileColumn[] = ['C1','C2','C3','C4','C5','C6','C7'];
const HASH = /^[a-f0-9]{64}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TS = /^\d{4}-\d{2}-\d{2}T/;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const keyOf = (period: string, engine: string, column: string) => `supersete|${period}|${engine}|${column}`;

function assertDate(value: string, label: string): void {
  if (!ISO_DATE.test(value) || !Number.isFinite(Date.parse(`${value}T00:00:00.000Z`)) || new Date(`${value}T00:00:00.000Z`).toISOString().slice(0,10) !== value) {
    throw new Error(`[CP-28-F] ${label} deve ser uma data ISO YYYY-MM-DD válida.`);
  }
}
function assertTimestamp(value: string, label: string): void {
  if (!ISO_TS.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error(`[CP-28-F] ${label} deve ser timestamp ISO UTC canônico.`);
}
function payloadOf(manifest: Omit<SuperSeteConfirmatoryProfileManifest,'manifestHash'> | SuperSeteConfirmatoryProfileManifest) {
  const { manifestHash: _ignored, ...payload } = manifest as SuperSeteConfirmatoryProfileManifest;
  return payload;
}
export function computeSuperSeteProfileManifestHash(manifest: Omit<SuperSeteConfirmatoryProfileManifest,'manifestHash'> | SuperSeteConfirmatoryProfileManifest): string {
  return fingerprintDataset(payloadOf(manifest));
}

export function createSuperSeteConfirmatoryProfileTemplate(input: {
  referenceDate: string;
  createdAt: string;
  datasets: readonly SuperSeteProfileDatasetSnapshot[];
}): SuperSeteConfirmatoryProfileManifest {
  assertDate(input.referenceDate, 'referenceDate');
  assertTimestamp(input.createdAt, 'createdAt');
  const datasets = new Map<PeriodKey, SuperSeteProfileDatasetSnapshot>();
  for (const dataset of input.datasets) {
    const period = normalizePeriod(dataset.period);
    if (datasets.has(period)) throw new Error(`[CP-28-F] Snapshot de período duplicado: ${period}.`);
    datasets.set(period, dataset);
  }
  if (datasets.size !== PERIOD_KEYS.length) throw new Error('[CP-28-F] São obrigatórios snapshots dos seis períodos canônicos.');
  const profiles: SuperSeteConfirmatoryProfileEntry[] = [];
  for (const period of PERIOD_KEYS) {
    const snapshot = datasets.get(period)!;
    if (snapshot.eligibility === 'eligible' && (!snapshot.datasetHashByColumn || COLUMNS.some(column => !HASH.test(snapshot.datasetHashByColumn?.[column] ?? '')))) {
      throw new Error(`[CP-28-F] ${period}: datasetHash SHA-256 por coluna é obrigatório para período elegível.`);
    }
    for (const engine of GLOBAL_WEIGHT_ENGINES) for (const column of COLUMNS) {
      const key = keyOf(period, engine, column);
      const eligible = snapshot.eligibility === 'eligible';
      profiles.push({
        key, profileId: `${engine}:supersete:${period}:${column}`, lottery: 'supersete', period, engine, column,
        eligibility: snapshot.eligibility, eligibilityReason: eligible ? null : (snapshot.reason ?? `Histórico insuficiente para ${period}; período será ignorado sem erro.`),
        datasetHash: eligible ? snapshot.datasetHashByColumn![column].toLowerCase() : null,
        status: eligible ? 'draft' : 'not-applicable', evaluationSeed: null,
        campaignConfig: null, predictiveCalibrationConfig: engine === 'predictive' ? null : null,
        confirmatory: null, rationale: null
      });
    }
  }
  const base: Omit<SuperSeteConfirmatoryProfileManifest,'manifestHash'> = {
    schemaVersion: '1.0.0', manifestType: 'supersete-confirmatory-profile-manifest', status: 'draft',
    createdAt: input.createdAt, referenceDate: input.referenceDate, datasetSource: 'public/csv/supersete.csv',
    profiles, preRegistration: null
  };
  return { ...base, manifestHash: computeSuperSeteProfileManifestHash(base) };
}

function validateCampaignConfig(config: TrainingCampaignConfig, key: string, minimumDrawsPerWindow: number): void {
  if (!config || !Number.isFinite(config.trainingFraction) || config.trainingFraction <= 0 || config.trainingFraction >= 1 ||
      !Number.isInteger(config.minValidationDraws) || config.minValidationDraws < minimumDrawsPerWindow * 3 ||
      !Number.isInteger(config.campaignEvaluationDraws) || (config.campaignEvaluationDraws ?? 0) < config.minValidationDraws ||
      !Number.isFinite(config.minAbsoluteGain) || config.minAbsoluteGain <= 0 ||
      config.minimumStabilityDrawsPerWindow !== minimumDrawsPerWindow) {
    throw new Error(`[CP-28-F] ${key}: campaignConfig incompleto/incompatível com três janelas de estabilidade.`);
  }
}
function validateEntry(entry: SuperSeteConfirmatoryProfileEntry): void {
  const expectedKey = keyOf(entry.period, entry.engine, entry.column);
  if (entry.key !== expectedKey || entry.profileId !== `${entry.engine}:supersete:${entry.period}:${entry.column}` ||
      entry.lottery !== 'supersete' || !GLOBAL_WEIGHT_ENGINES.includes(entry.engine) || !COLUMNS.includes(entry.column)) {
    throw new Error(`[CP-28-F] Identidade do perfil divergente: ${entry.key}.`);
  }
  if (entry.eligibility !== 'eligible') {
    if (entry.status !== 'not-applicable' || entry.datasetHash !== null || entry.campaignConfig !== null || entry.confirmatory !== null) throw new Error(`[CP-28-F] ${entry.key}: período inelegível não pode conter configuração executável.`);
    return;
  }
  if (!HASH.test(entry.datasetHash ?? '')) throw new Error(`[CP-28-F] ${entry.key}: datasetHash ausente/inválido.`);
  if (entry.status === 'draft') return;
  if (entry.status !== 'preregistered' || !Number.isSafeInteger(entry.evaluationSeed)) throw new Error(`[CP-28-F] ${entry.key}: pré-registro exige seed inteira e status preregistered.`);
  const c = entry.confirmatory;
  if (!c || !Number.isFinite(c.alpha) || c.alpha <= 0 || c.alpha >= 1 || c.requiredWindows !== 3 ||
      !Number.isInteger(c.minimumDrawsPerWindow) || c.minimumDrawsPerWindow < 1 ||
      !Number.isFinite(c.minimumPracticalGain) || c.minimumPracticalGain <= 0 ||
      !c.evidenceVersion?.trim() || !c.calibrationMethodVersion?.trim() || !c.campaignMethodVersion?.trim()) {
    throw new Error(`[CP-28-F] ${entry.key}: parâmetros confirmatórios explícitos e versionados são obrigatórios.`);
  }
  const expectedComparatorFingerprint = hypergeometricComparatorFingerprint({ populationSize: 10, drawnNumbers: 1, selectedNumbers: 1 });
  if (!c.comparator || c.comparator.id !== HYPERGEOMETRIC_NULL_COMPARATOR_ID || c.comparator.version !== HYPERGEOMETRIC_NULL_COMPARATOR_VERSION ||
      c.comparator.populationSize !== 10 || c.comparator.drawnNumbers !== 1 || c.comparator.selectedNumbers !== 1 || c.comparator.fingerprint !== expectedComparatorFingerprint) {
    throw new Error(`[CP-28-F] ${entry.key}: comparador hipergeométrico pré-registrado deve ser o baseline posicional 1/10.`);
  }
  const b = c.bootstrapConfig;
  if (!b || !Number.isSafeInteger(b.replicates) || b.replicates < 1 || !Number.isFinite(b.confidenceLevel) || b.confidenceLevel <= 0.5 || b.confidenceLevel >= 1 ||
      !Number.isSafeInteger(b.seed) || !Number.isSafeInteger(b.maxLag) || b.maxLag < 1) throw new Error(`[CP-28-F] ${entry.key}: bootstrap precisa de replicates, confidenceLevel, seed e maxLag explícitos.`);
  validateCampaignConfig(entry.campaignConfig!, entry.key, c.minimumDrawsPerWindow);
  if (Math.abs(entry.campaignConfig!.minAbsoluteGain - c.minimumPracticalGain) > 1e-12) throw new Error(`[CP-28-F] ${entry.key}: minAbsoluteGain diverge do minimumPracticalGain pré-registrado.`);
  if (entry.engine === 'predictive') {
    const p = entry.predictiveCalibrationConfig;
    if (!p || !Number.isInteger(p.minTreino) || p.minTreino < 4 || !Number.isInteger(p.passo) || p.passo < 1 ||
        !Number.isInteger(p.topPatternsCount) || p.topPatternsCount < 1 || !Number.isInteger(p.numbersPerPattern) || p.numbersPerPattern < 1 ||
        !Number.isInteger(p.recentWindow) || p.recentWindow < 1 || !p.adaptiveLearning ||
        ['pesoMinimo','pesoMaximo','alteracaoMaxima','amostrasMinimas','concursosMinimos','sensibilidade','suavizacao'].some(k => !Number.isFinite((p.adaptiveLearning as any)[k]))) {
      throw new Error(`[CP-28-F] ${entry.key}: calibração Predictive completa é obrigatória.`);
    }
  } else if (entry.predictiveCalibrationConfig !== null) throw new Error(`[CP-28-F] ${entry.key}: calibração Predictive só pertence ao motor predictive.`);
  if (!entry.rationale?.trim()) throw new Error(`[CP-28-F] ${entry.key}: justificativa metodológica obrigatória.`);
}

export function sealSuperSeteConfirmatoryProfileManifest(input: {
  manifest: SuperSeteConfirmatoryProfileManifest;
  registeredBy: string;
  registeredAt: string;
  rationale: string;
  methodologyVersion: string;
}): SuperSeteConfirmatoryProfileManifest {
  const manifest = clone(input.manifest);
  if (!input.registeredBy?.trim() || !input.rationale?.trim() || !input.methodologyVersion?.trim()) throw new Error('[CP-28-F] Responsável, justificativa e versão metodológica são obrigatórios.');
  assertTimestamp(input.registeredAt, 'registeredAt');
  if (manifest.status !== 'draft' || manifest.preRegistration !== null) throw new Error('[CP-28-F] Manifesto já pré-registrado; não pode ser sobrescrito.');
  const keys = new Set<string>();
  for (const entry of manifest.profiles) {
    if (keys.has(entry.key)) throw new Error(`[CP-28-F] Perfil duplicado: ${entry.key}.`);
    keys.add(entry.key);
    validateEntry(entry);
  }
  if (manifest.profiles.length !== PERIOD_KEYS.length * GLOBAL_WEIGHT_ENGINES.length * COLUMNS.length) throw new Error('[CP-28-F] A matriz deve conter exatamente 378 identidades.');
  const eligible = manifest.profiles.filter(entry => entry.eligibility === 'eligible');
  if (!eligible.length || eligible.some(entry => entry.status !== 'preregistered')) throw new Error(`[CP-28-F] Todos os ${eligible.length} contextos elegíveis precisam de perfil completo e pré-registrado.`);
  manifest.status = 'preregistered';
  manifest.preRegistration = { registeredBy: input.registeredBy.trim(), registeredAt: input.registeredAt, rationale: input.rationale.trim(), methodologyVersion: input.methodologyVersion.trim() };
  manifest.manifestHash = computeSuperSeteProfileManifestHash(manifest);
  return manifest;
}

export class SuperSeteConfirmatoryProfileRegistry {
  readonly manifestHash: string;
  private readonly entries = new Map<string, SuperSeteConfirmatoryProfileEntry>();
  constructor(manifest: SuperSeteConfirmatoryProfileManifest) {
    if (!manifest || manifest.schemaVersion !== '1.0.0' || manifest.manifestType !== 'supersete-confirmatory-profile-manifest' || manifest.status !== 'preregistered' || !manifest.preRegistration) throw new Error('[CP-28-F] Runtime exige manifesto confirmatório pré-registrado.');
    assertDate(manifest.referenceDate, 'referenceDate');
    assertTimestamp(manifest.createdAt, 'createdAt');
    assertTimestamp(manifest.preRegistration.registeredAt, 'preRegistration.registeredAt');
    if (computeSuperSeteProfileManifestHash(manifest) !== manifest.manifestHash) throw new Error('[CP-28-F] Hash do manifesto alterado; pré-registro inválido.');
    if (manifest.profiles.length !== PERIOD_KEYS.length * GLOBAL_WEIGHT_ENGINES.length * COLUMNS.length) throw new Error('[CP-28-F] Manifesto não cobre as 378 identidades.');
    for (const entry of manifest.profiles) {
      validateEntry(entry);
      if (this.entries.has(entry.key)) throw new Error(`[CP-28-F] Perfil duplicado: ${entry.key}.`);
      this.entries.set(entry.key, clone(entry));
    }
    this.manifestHash = manifest.manifestHash;
  }
  getCampaignConfig(context: TrainingContext): TrainingCampaignConfig {
    const entry = this.requireEntry(context);
    return clone(entry.campaignConfig!);
  }
  getCalibrationConfig(context: TrainingContext): SuperSetePredictiveCalibrationConfig {
    const entry = this.requireEntry(context);
    if (entry.engine !== 'predictive' || !entry.predictiveCalibrationConfig) throw new Error(`[CP-28-F] ${entry.key}: perfil de calibração Predictive ausente.`);
    return clone(entry.predictiveCalibrationConfig);
  }
  getConfirmatoryConfig(context: TrainingContext): NonNullable<SuperSeteConfirmatoryProfileEntry['confirmatory']> {
    return clone(this.requireEntry(context).confirmatory!);
  }
  verifyJobBinding(context: TrainingContext): void { this.requireEntry(context); }
  private requireEntry(context: TrainingContext): SuperSeteConfirmatoryProfileEntry {
    if (context?.lottery !== 'supersete' || !context.dataset?.datasetHash || !/^C[1-7]$/.test(context.column ?? '')) throw new Error('[CP-28-F] Contexto exige Super Sete, hash do dataset e coluna C1..C7.');
    const period = normalizePeriod(context.period);
    const key = keyOf(period, context.engine, context.column!);
    const entry = this.entries.get(key);
    if (!entry || entry.status !== 'preregistered' || entry.eligibility !== 'eligible') throw new Error(`[CP-28-F] Perfil pré-registrado ausente/inelegível: ${key}.`);
    if (entry.datasetHash !== context.dataset.datasetHash) throw new Error(`[CP-28-F] Dataset mudou após o pré-registro: ${key}. Gere novo manifesto; não reutilize parâmetros com CSV diferente.`);
    return entry;
  }
}

export function verifySuperSeteConfirmatoryProfileManifestHash(manifest: SuperSeteConfirmatoryProfileManifest): boolean {
  return Boolean(manifest && HASH.test(manifest.manifestHash) && computeSuperSeteProfileManifestHash(manifest) === manifest.manifestHash);
}
