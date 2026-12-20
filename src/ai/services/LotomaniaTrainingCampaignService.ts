/**
 * CP-15C — integração do treinamento local da Lotomania.
 *
 * Reutiliza os nove adaptadores nativos e a infraestrutura compartilhada:
 * TrainingAdapterRegistry → TrainingJobFactory → TrainingPipeline.
 * Não define hiperparâmetros, não publica pesos e não promove candidatos.
 */
import fs from 'node:fs';
import path from 'node:path';
import { CsvLoader } from '../../services/CsvLoader';
import { PeriodContext } from '../../services/PeriodContext';
import { PERIOD_KEYS, PeriodKey } from '../config/periods';
import { EngineFactory } from '../factory/EngineFactory';
import {
    PredictiveCalibrationAdapter,
    PredictiveCalibrationAdapterOptions
} from './PredictiveCalibrationAdapter';
import {
    AllEngineCalibrationAdapterRegistryOptions,
    createAllEngineCalibrationAdapterRegistry
} from './AllEngineCalibrationAdapterRegistry';
import { TrainingAdapterRegistry, TRAINING_ENGINE_IDS } from './TrainingAdapterRegistry';
import { TrainingDatasetLoader } from './TrainingDatasetFactory';
import { PreparedTrainingJobs } from './TrainingJobFactory';
import { TrainingPipeline } from './TrainingPipeline';
import type { TrainingPipelineReport } from './TrainingPipeline';
import { LotomaniaCandidateArtifactStore, LotomaniaCandidatePersistenceReport } from './LotomaniaCandidateArtifactStore';

export const LOTOMANIA_TRAINING_ENGINE_IDS = [
    'predictive',
    'probability',
    'statistical',
    'hybrid',
    'specialist',
    'smartrandom',
    'conservative',
    'balanced',
    'aggressive'
] as const;

export interface LotomaniaTrainingAdapterOptions {
    predictive: PredictiveCalibrationAdapterOptions;
    engines: AllEngineCalibrationAdapterRegistryOptions;
}

export interface LotomaniaTrainingPreparationOptions {
    registry: TrainingAdapterRegistry;
    /** Se omitida, a referência é derivada da data mais recente no CSV completo. */
    referenceDate?: Date;
    loader?: TrainingDatasetLoader;
}

export interface LotomaniaTrainingPreparationReport {
    lottery: 'lotomania';
    referenceDate: string;
    periods: readonly PeriodKey[];
    engines: readonly string[];
    expectedCombinations: 54;
    prepared: PreparedTrainingJobs<unknown>;
    ready: boolean;
}

export interface LotomaniaTrainingExecutionOptions extends LotomaniaTrainingPreparationOptions {
    /** Diretório dos dois manifestos isolados; padrão artifacts/lotomania. */
    profileDirectory?: string;
    /** Deve ser true para deixar explícito que a execução é local/exploratória. */
    executionMode: 'local-exploratory';
    now?: () => Date;
    /** Store injetável para testes/ambientes controlados; por padrão usa artifacts/training/lotomania/candidates. */
    candidateStore?: LotomaniaCandidateArtifactStore;
}

export interface LotomaniaTrainingExecutionReport {
    lottery: 'lotomania';
    referenceDate: string;
    executionMode: 'local-exploratory';
    publicationPerformed: false;
    activationPerformed: false;
    training: TrainingPipelineReport<unknown>;
    coverage: PreparedTrainingJobs<unknown>['coverage'];
    coverageSummary: PreparedTrainingJobs<unknown>['coverageSummary'];
    persistence: LotomaniaCandidatePersistenceReport;
}

function assertNineEngines(registry: TrainingAdapterRegistry): void {
    const expected = [...LOTOMANIA_TRAINING_ENGINE_IDS].sort();
    const registered = registry.getRegisteredEngines().sort();
    if (registered.length !== expected.length ||
        registered.some((engine, index) => engine !== expected[index])) {
        throw new Error(
            `[LotomaniaTrainingCampaignService] Registro deve conter exatamente os nove motores. ` +
            `Esperado=${expected.join(',')}; recebido=${registered.join(',')}.`
        );
    }
    const factoryIds = EngineFactory.listarEngines(true).map(engine => engine.id).sort();
    if (expected.some(engine => !factoryIds.includes(engine))) {
        throw new Error('[LotomaniaTrainingCampaignService] Divergência entre motores de treinamento e EngineFactory.');
    }
    if (TRAINING_ENGINE_IDS.length !== expected.length) {
        throw new Error('[LotomaniaTrainingCampaignService] Catálogo compartilhado de motores inesperado.');
    }
}

export function createLotomaniaTrainingAdapterRegistry(
    options: LotomaniaTrainingAdapterOptions
): TrainingAdapterRegistry {
    if (!options?.predictive || !options?.engines) {
        throw new Error('[LotomaniaTrainingCampaignService] Configurações explícitas dos nove adaptadores são obrigatórias.');
    }

    const registry = createAllEngineCalibrationAdapterRegistry(options.engines)
        .register(new PredictiveCalibrationAdapter(options.predictive));
    assertNineEngines(registry);
    return registry;
}

function resolveCsvReferenceDate(loader: TrainingDatasetLoader = CsvLoader): Date {
    const complete = loader.load('lotomania', 'all');
    if (!complete || !Array.isArray(complete.datas) || complete.datas.length === 0) {
        throw new Error('[LotomaniaTrainingCampaignService] CSV completo da Lotomania está vazio.');
    }
    return PeriodContext.resolveReferenceDate(complete.datas);
}


function assertApprovedLotomaniaProfiles(profileDirectory = path.join(process.cwd(), 'artifacts', 'lotomania')): void {
    const campaignPath = path.join(profileDirectory, 'campaign', 'engine-campaign-profiles.json');
    const predictivePath = path.join(profileDirectory, 'predictive-training-profiles.json');
    const read = (file: string): any[] => {
        if (!fs.existsSync(file)) throw new Error(`[LotomaniaTrainingCampaignService] Manifesto metodológico ausente: ${file}`);
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!Array.isArray(parsed.profiles)) throw new Error(`[LotomaniaTrainingCampaignService] Manifesto sem profiles: ${file}`);
        return parsed.profiles;
    };
    const campaign = read(campaignPath);
    const predictive = read(predictivePath);
    const expectedCampaign = LOTOMANIA_TRAINING_ENGINE_IDS.filter(engine => engine !== 'predictive')
        .flatMap(engine => PERIOD_KEYS.map(period => `${engine}:lotomania:${period}`));
    const expectedPredictive = PERIOD_KEYS.map(period => `predictive:lotomania:${period}`);
    const validate = (profiles: any[], expected: string[], kind: string): void => {
        if (profiles.length !== expected.length || new Set(profiles.map(p => p.profileId)).size !== expected.length ||
            expected.some(id => !profiles.some(p => p.profileId === id))) {
            throw new Error(`[LotomaniaTrainingCampaignService] Cobertura ${kind} incompleta; treinamento bloqueado.`);
        }
        const notApproved = profiles.filter(profile => {
            const approval = profile.approval;
            const approvalComplete = !!approval &&
                ['reviewedBy', 'reviewedAt', 'rationale', 'calibrationMethodVersion', 'campaignMethodVersion'].every(key => typeof approval[key] === 'string' && approval[key].trim()) &&
                Array.isArray(approval.evidenceReferences) && approval.evidenceReferences.length > 0;
            const identityComplete = profile.lottery === 'lotomania' &&
                typeof profile.period === 'string' && PERIOD_KEYS.includes(profile.period) &&
                (kind === 'Predictive' ? profile.engine === 'predictive' : typeof profile.engine === 'string');
            return profile.status !== 'approved' || !approvalComplete || !identityComplete ||
                !profile.calibrationConfig || !profile.campaignConfig || !profile.chanceBaseline ||
                (kind === 'campanha' && !profile.probabilityCalibrationConfig) ||
                (kind === 'Predictive' && !profile.preRegistration);
        });
        if (notApproved.length) {
            throw new Error(`[LotomaniaTrainingCampaignService] ${notApproved.length}/${expected.length} perfis ${kind} não aprovados/completos; treinamento bloqueado.`);
        }
    };
    validate(campaign, expectedCampaign, 'campanha');
    validate(predictive, expectedPredictive, 'Predictive');
}

export class LotomaniaTrainingCampaignService {
    static preparar(options: LotomaniaTrainingPreparationOptions): LotomaniaTrainingPreparationReport {
        if (!options?.registry) {
            throw new Error('[LotomaniaTrainingCampaignService] TrainingAdapterRegistry é obrigatório.');
        }
        assertNineEngines(options.registry);

        const loader = options.loader ?? CsvLoader;
        const csvReference = resolveCsvReferenceDate(loader);
        const referenceDate = options.referenceDate
            ? PeriodContext.normalizeReferenceDate(options.referenceDate)
            : csvReference;

        if (PeriodContext.formatDate(referenceDate) !== PeriodContext.formatDate(csvReference)) {
            throw new Error(
                '[LotomaniaTrainingCampaignService] A referência precisa ser a data do último concurso do CSV.'
            );
        }

        const prepared = options.registry.preparar({
            lotteries: ['lotomania'],
            periods: [...PERIOD_KEYS],
            engines: [...LOTOMANIA_TRAINING_ENGINE_IDS],
            referenceDate,
            loader
        });

        const expectedKeys = new Set(
            LOTOMANIA_TRAINING_ENGINE_IDS.flatMap(engine =>
                PERIOD_KEYS.map(period => `lotomania|${period}|${engine}`)
            )
        );
        const actualKeys = new Set(prepared.coverage.map(item =>
            `lotomania|${item.period}|${item.engine}`
        ));
        if (prepared.coverage.length !== 54 || actualKeys.size !== 54 ||
            [...expectedKeys].some(key => !actualKeys.has(key))) {
            throw new Error('[LotomaniaTrainingCampaignService] Matriz de cobertura não corresponde às 54 combinações esperadas.');
        }

        return {
            lottery: 'lotomania',
            referenceDate: PeriodContext.formatDate(referenceDate),
            periods: [...PERIOD_KEYS],
            engines: [...LOTOMANIA_TRAINING_ENGINE_IDS],
            expectedCombinations: 54,
            prepared,
            ready: prepared.coverageSummary.prepared === 54 &&
                prepared.coverageSummary.requested === 54
        };
    }

    /**
     * Executa apenas campanhas locais exploratórias, após comprovar 54/54 jobs preparados.
     * O TrainingPipeline retorna candidatos em memória; não publica nem ativa pesos.
     */
    static executarLocal(options: LotomaniaTrainingExecutionOptions): LotomaniaTrainingExecutionReport {
        if (options.executionMode !== 'local-exploratory') {
            throw new Error('[LotomaniaTrainingCampaignService] executionMode deve ser local-exploratory.');
        }
        const preparation = this.preparar(options);
        if (!preparation.ready) {
            const blocked = preparation.prepared.coverage
                .filter(item => item.status !== 'prepared')
                .map(item => `${item.period}/${item.engine}: ${item.reason ?? item.status}`);
            throw new Error(
                `[LotomaniaTrainingCampaignService] Execução bloqueada: ${preparation.prepared.coverageSummary.prepared}/54 ` +
                `combinações preparadas. ${blocked.join('; ')}`
            );
        }

        // Gate obrigatório: a preparação pode ocorrer com perfis draft, mas execução real não.
        assertApprovedLotomaniaProfiles(options.profileDirectory);
        const training = TrainingPipeline.executar(
            preparation.prepared.jobs,
            options.now
        );

        // Persistência obrigatória no mesmo fluxo: falha de gravação interrompe a execução.
        // Usa o completedAt do pipeline para manter a versão vinculada à execução real.
        const candidateStore = options.candidateStore ?? new LotomaniaCandidateArtifactStore();
        const persistence = candidateStore.persistir(training, training.completedAt);

        return {
            lottery: 'lotomania',
            referenceDate: preparation.referenceDate,
            executionMode: 'local-exploratory',
            publicationPerformed: false,
            activationPerformed: false,
            training,
            coverage: preparation.prepared.coverage,
            coverageSummary: preparation.prepared.coverageSummary,
            persistence
        };
    }
}
