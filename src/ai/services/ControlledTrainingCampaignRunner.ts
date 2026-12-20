// ============================================
// CAMINHO: src/ai/services/ControlledTrainingCampaignRunner.ts
// DATA: 30/11/2026
// MOTIVO: CP-20F encaminha a execução elegível ao store compartilhado de candidatos sem alterar gates ou publicar pesos.
// RESPONSABILIDADE: Bloquear campanhas sem perfil aprovado, cobertura completa, dados íntegros ou plano experimental pré-registrado.
// INTEGRAÇÕES: OperationalTrainingCampaignPreflight; TrainingAdapterRegistry; OfflineTrainingExecutor; GlobalExperimentRegistry; EnginePeriodCandidateArtifactStore.
// CONTRATOS: Exige escopo explícito, aprovação por chave, hash atual do dataset, seed/configuração do perfil e ledger global.
// DEPENDÊNCIAS FUTURAS: CP-11 tratará decisões humanas/publicação separadamente; CP-10 não autoriza pesos nem runtime.
// RESTRIÇÕES: Não publica pesos, não habilita engines, não altera perfis e não faz fallback; execução só ocorre por chamada explícita.
// ============================================

import { CsvLoader } from '../../services/CsvLoader';
import { fingerprintDataset } from './DatasetFingerprint';
import { PERIOD_KEYS, normalizePeriod } from '../config/periods';
import { PeriodContext } from '../../services/PeriodContext';
import { TrainingAdapterRegistry } from './TrainingAdapterRegistry';
import { GlobalExperimentRegistry } from './GlobalExperimentRegistry';
import { OfflineTrainingExecutor, OfflineTrainingRunReport, OfflineProbabilityCalibrationOptions } from './OfflineTrainingExecutor';
import { EnginePeriodCandidateArtifactStore } from './EnginePeriodCandidateArtifactStore';
import { TrainingDatasetLoader } from './TrainingDatasetFactory';
import { OperationalPreflightReport } from './OperationalTrainingCampaignPreflight';
import { PILOT_ENGINES, PILOT_LOTTERIES } from './TrainingCampaignMatrixPreflight';

export interface ControlledTrainingCampaignScope {
    lotteries: readonly string[];
    periods: readonly (string | number)[];
    engines: readonly string[];
}

export interface ControlledTrainingCampaignOptions {
    preflight: OperationalPreflightReport;
    registry: TrainingAdapterRegistry;
    scope: ControlledTrainingCampaignScope;
    referenceDate: Date;
    experimentRegistry: GlobalExperimentRegistry;
    experimentId: string;
    reviewer: string;
    rationale: string;
    hypothesis: string;
    algorithmFingerprint: string;
    configurationFingerprint: string;
    probabilityCalibrationByKey: Readonly<Record<string, OfflineProbabilityCalibrationOptions>>;
    profileFingerprints: Readonly<Record<string, string>>;
    /** Persistência versionada opcional; reutiliza o store CP-19C sem publicar pesos. */
    candidateArtifactStore?: EnginePeriodCandidateArtifactStore;
    loader?: TrainingDatasetLoader;
    artifactRoot?: string;
    now?: () => Date;
}

export interface ControlledTrainingCampaignReport {
    schemaVersion: '1.0.0';
    reportType: 'cp10-controlled-training-campaign';
    generatedAt: string;
    referenceDate: string;
    scope: { lotteries: string[]; periods: string[]; engines: string[]; keys: string[] };
    preflightFingerprint: string;
    algorithmFingerprint: string;
    configurationFingerprint: string;
    profileFingerprints: Record<string, string>;
    datasetFingerprints: Record<string, string>;
    reviewer: string;
    rationale: string;
    hypothesis: string;
    executionStarted: true;
    holdoutOpened: boolean;
    profilesApproved: false;
    weightsPublished: false;
    offlineRun: OfflineTrainingRunReport;
}

const HASH = /^[a-f0-9]{64}$/i;

function uniqueCanonical(values: readonly string[], label: string, allowed: readonly string[], normalize: (value: string) => string): string[] {
    if (!Array.isArray(values) || values.length === 0) throw new Error(`[CP-10] Escopo ${label} vazio; informe valores explicitamente.`);
    const normalized = values.map(value => normalize(value));
    if (normalized.some(value => !allowed.includes(value))) throw new Error(`[CP-10] Escopo ${label} contém valor fora do piloto: ${normalized.filter(value => !allowed.includes(value)).join(', ')}.`);
    if (new Set(normalized).size !== normalized.length) throw new Error(`[CP-10] Escopo ${label} contém duplicidades após normalização.`);
    return normalized.sort();
}

function sha256(value: unknown): string {
    return fingerprintDataset(value);
}

export class ControlledTrainingCampaignRunner {
    static executar(options: ControlledTrainingCampaignOptions): ControlledTrainingCampaignReport {
        if (!options || !(options.registry instanceof TrainingAdapterRegistry) ||
            !(options.experimentRegistry instanceof GlobalExperimentRegistry)) {
            throw new Error('[CP-10] TrainingAdapterRegistry e GlobalExperimentRegistry são obrigatórios.');
        }
        if (!(options.referenceDate instanceof Date) || Number.isNaN(options.referenceDate.getTime())) {
            throw new Error('[CP-10] referenceDate inválida.');
        }
        if (process.env.LOTTERY_PERIOD_WEIGHTS_ENABLED === 'true') {
            throw new Error('[CP-10] Execução bloqueada: LOTTERY_PERIOD_WEIGHTS_ENABLED=true poderia contaminar os pesos-base com pesos publicados.');
        }
        const lotteries = uniqueCanonical(options.scope?.lotteries, 'lotteries', PILOT_LOTTERIES, value => CsvLoader.normalizeLotteryType(value));
        const periods = uniqueCanonical((options.scope?.periods ?? []).map(String), 'periods', PERIOD_KEYS, value => normalizePeriod(value));
        const engines = uniqueCanonical(options.scope?.engines, 'engines', PILOT_ENGINES, value => value.trim().toLowerCase());
        const referenceDate = PeriodContext.formatDate(PeriodContext.normalizeReferenceDate(options.referenceDate));
        const preflight = options.preflight;
        if (!preflight || preflight.reportType !== 'cp7-operational-preflight' ||
            preflight.executionStarted !== false || preflight.holdoutOpened !== false ||
            preflight.profilesApproved !== false || preflight.weightsPublished !== false ||
            preflight.inputs?.campaignProfilesPresent !== true) {
            throw new Error('[CP-10] Relatório CP-7 ausente, incompatível ou com efeitos proibidos; preflight deve ser somente-leitura.');
        }
        if (preflight.baseReport?.reportType !== 'engine-campaign-matrix-preflight' || preflight.baseReport.scope?.requested !== 144 || preflight.baseReport.rows?.length !== 144 ||
            preflight.integratedReport?.scope?.campaignCombinations !== 144 || preflight.integratedReport.campaignRows?.length !== 144 ||
            preflight.referenceDate !== referenceDate || preflight.integratedReport?.reportType !== 'cp7-integrated-preflight' ||
            preflight.integratedReport.executionStarted !== false || preflight.integratedReport.holdoutOpened !== false ||
            preflight.integratedReport.profilesApproved !== false || preflight.integratedReport.weightsPublished !== false ||
            preflight.integratedReport.summary.datasetIntegrityErrors !== 0) {
            throw new Error('[CP-10] Preflight não corresponde à data de referência ou contém falhas de integridade/efeitos laterais.');
        }
        if (!options.experimentId || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,127}$/.test(options.experimentId) ||
            !options.reviewer?.trim() || !options.rationale?.trim() || !options.hypothesis?.trim()) {
            throw new Error('[CP-10] experimentId, reviewer, rationale e hipótese pré-registrada são obrigatórios.');
        }
        if (!HASH.test(options.algorithmFingerprint) || !HASH.test(options.configurationFingerprint)) {
            throw new Error('[CP-10] Fingerprints do algoritmo e da configuração devem ser SHA-256.');
        }

        const baseRows = new Map(preflight.baseReport.rows.map(row => [row.key, row]));
        const integratedRows = new Map(preflight.integratedReport.campaignRows.map(row => [row.key, row]));
        const datasetRows = new Map(preflight.baseReport.datasets.map(row => [`${row.lottery}|${row.period}`, row]));
        if (baseRows.size !== 144 || integratedRows.size !== 144 || datasetRows.size !== preflight.baseReport.datasets.length) {
            throw new Error('[CP-10] Preflight contém chaves duplicadas ou cobertura incompleta.');
        }
        const recheckErrorKeys = new Set(preflight.datasetRecheck.errors.map(item => `${item.lottery}|${item.period}`));
        const selectedKeys: string[] = [];
        const datasetFingerprints: Record<string, string> = {};
        for (const lottery of lotteries) for (const period of periods) for (const engine of engines) {
            const key = `${lottery}|${period}|${engine}`;
            const base = baseRows.get(key);
            const integrated = integratedRows.get(key);
            if (!base || base.status !== 'ready' || !integrated || integrated.status !== 'ready-for-human-review') {
                throw new Error(`[CP-10] Campanha bloqueada para ${key}: perfil aprovado/completo, dados ou capacidade não passaram pelo preflight.`);
            }
            const datasetKey = `${lottery}|${period}`;
            const dataset = datasetRows.get(datasetKey);
            if (!dataset || !HASH.test(dataset.datasetHash) || recheckErrorKeys.has(datasetKey) || integrated.datasetHash?.toLowerCase() !== dataset.datasetHash.toLowerCase()) throw new Error(`[CP-10] Fingerprint do dataset ausente, divergente ou com rechecagem falha para ${datasetKey}.`);
            datasetFingerprints[datasetKey] = dataset.datasetHash.toLowerCase();
            if (!options.probabilityCalibrationByKey[key]) throw new Error(`[CP-10] Política de calibração probabilística ausente para ${key}.`);
            selectedKeys.push(key);
        }
        const expectedPolicyKeys = Object.keys(options.probabilityCalibrationByKey).sort();
        if (expectedPolicyKeys.length !== selectedKeys.length || selectedKeys.slice().sort().some((key, index) => key !== expectedPolicyKeys[index])) {
            throw new Error('[CP-10] Políticas de calibração contêm chaves ausentes ou fora do escopo selecionado.');
        }
        const selectedProfileFingerprints = Object.fromEntries(selectedKeys.map(key => [key, options.profileFingerprints?.[key]]));
        if (Object.keys(options.profileFingerprints ?? {}).length !== selectedKeys.length ||
            selectedKeys.some(key => !HASH.test(selectedProfileFingerprints[key] ?? ''))) {
            throw new Error('[CP-10] Fingerprints dos perfis aprovados ausentes, inválidos ou fora do escopo.');
        }

        const preRegistration = [
            'CP-10 controlled local campaign',
            `experimentId=${options.experimentId}`,
            `reviewer=${options.reviewer.trim()}`,
            `rationale=${options.rationale.trim()}`,
            `hypothesis=${options.hypothesis.trim()}`,
            `referenceDate=${referenceDate}`,
            `scope=${selectedKeys.slice().sort().join(';')}`,
            'protocol=expanding-window',
            'metric=mean-hits-per-game-per-draw',
            'comparator=hypergeometric-chance-baseline',
            'neutral-weights=diagnostic-only',
            'split=training+campaign-evaluation+calibration+final-holdout',
            'publication=disabled',
            'holdout=tune-prohibited'
        ].join('\n');

        const offlineRun = OfflineTrainingExecutor.executar({
            registry: options.registry,
            referenceDate: options.referenceDate,
            lotteries,
            periods,
            engines,
            artifactRoot: options.artifactRoot,
            loader: options.loader,
            publishApprovedModels: false,
            experimentRegistry: options.experimentRegistry,
            experimentId: options.experimentId,
            algorithmFingerprint: options.algorithmFingerprint,
            configurationFingerprint: options.configurationFingerprint,
            preRegistration,
            probabilityCalibrationByKey: options.probabilityCalibrationByKey,
            expectedDatasetFingerprints: datasetFingerprints,
            requireCompleteCoverage: true,
            candidateArtifactStore: options.candidateArtifactStore,
            ...(options.candidateArtifactStore ? { candidateArtifactMetadata: {
                algorithmFingerprint: options.algorithmFingerprint,
                configurationFingerprint: options.configurationFingerprint,
                profileFingerprintByKey: selectedProfileFingerprints as Record<string, string>
            } } : {}),
            now: options.now
        });
        if (offlineRun.publications.some(item => item.status === 'published')) {
            throw new Error('[CP-10] Invariante violada: execução de campanha não pode publicar pesos.');
        }
        return {
            schemaVersion: '1.0.0',
            reportType: 'cp10-controlled-training-campaign',
            generatedAt: (options.now ?? (() => new Date()))().toISOString(),
            referenceDate,
            scope: { lotteries, periods, engines, keys: selectedKeys.sort() },
            preflightFingerprint: sha256(preflight.integratedReport),
            algorithmFingerprint: options.algorithmFingerprint,
            configurationFingerprint: options.configurationFingerprint,
            profileFingerprints: selectedProfileFingerprints as Record<string, string>,
            datasetFingerprints,
            reviewer: options.reviewer.trim(),
            rationale: options.rationale.trim(),
            hypothesis: options.hypothesis.trim(),
            executionStarted: true,
            holdoutOpened: offlineRun.probabilityCalibrations.some(item => item.holdoutDraws > 0),
            profilesApproved: false,
            weightsPublished: false,
            offlineRun
        };
    }
}
