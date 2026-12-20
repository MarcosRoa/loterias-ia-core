// ============================================
// CAMINHO: src/ai/services/OperationalTrainingCampaignPreflight.ts
// DATA: 16/11/2026
// MOTIVO: Integrar o CP-7 ao fluxo operacional somente-leitura, com duas leituras independentes dos CSVs e contratos reais dos adaptadores.
// RESPONSABILIDADE: Orquestrar snapshots, rechecagem de fingerprints, matriz de capacidade e Registry preditivo antes do gate CP-7.
// INTEGRAÇÕES: CsvLoader; TrainingDatasetFactory; TrainingCampaignMatrixPreflight; TrainingCampaignPreflightGate; TrainingAdapterRegistry; AllEngineCalibrationAdapterRegistry; TrainingProfileRegistry.
// CONTRATOS: Exige data de referência explícita e manifesto preditivo válido com 18 perfis; manifesto de campanha ausente resulta em 144 combinações bloqueadas, nunca em aprovação.
// DEPENDÊNCIAS FUTURAS: Decisões metodológicas humanas e aprovação dos perfis continuam externas a este preflight.
// RESTRIÇÕES: Não executa treinamento, não prepara jobs, não abre holdout, não altera perfis, não publica pesos e não acessa runtime/serviços externos.
// ============================================

import fs from 'node:fs';
import path from 'node:path';
import { CsvLoader } from '../../services/CsvLoader';
import { PERIOD_KEYS, PeriodKey } from '../config/periods';
import { TrainingContext } from './TrainingCampaign';
import { TrainingDatasetFactory } from './TrainingDatasetFactory';
import { TrainingCampaignMatrixPreflight, EngineCampaignProfile, PILOT_ENGINES, PILOT_LOTTERIES } from './TrainingCampaignMatrixPreflight';
import { TrainingCampaignPreflightGate, Cp7PreflightReport } from './TrainingCampaignPreflightGate';
import { TrainingProfileRegistry } from './TrainingProfileRegistry';
import { createAllEngineCalibrationAdapterRegistry } from './AllEngineCalibrationAdapterRegistry';

export interface OperationalPreflightOptions {
    rootDirectory: string;
    referenceDate: string;
    campaignProfilesPath: string;
    predictiveProfilesPath: string;
    generatedAt?: string;
}

export interface OperationalPreflightReport {
    schemaVersion: '1.0.0';
    reportType: 'cp7-operational-preflight';
    generatedAt: string;
    referenceDate: string;
    inputs: {
        campaignProfilesPath: string;
        campaignProfilesPresent: boolean;
        predictiveProfilesPath: string;
        csvReadPasses: 2;
    };
    datasetRecheck: {
        requested: 18;
        verified: number;
        errors: Array<{ lottery: string; period: PeriodKey; error: string }>;
    };
    capabilityMatrix: {
        requested: number;
        declaredSupported: number;
        unsupportedLottery: number;
        missingAdapter: number;
        requiresRuntimeCheck: number;
    };
    baseReport: ReturnType<typeof TrainingCampaignMatrixPreflight.avaliar>;
    integratedReport: Cp7PreflightReport;
    executionStarted: false;
    holdoutOpened: false;
    profilesApproved: false;
    weightsPublished: false;
}

const CAMPAIGN_LOTTERIES = [...PILOT_LOTTERIES];
const CAMPAIGN_ENGINES = [...PILOT_ENGINES];

function validateReferenceDate(value: string): void {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new Error('[OperationalTrainingCampaignPreflight] referenceDate deve estar no formato YYYY-MM-DD.');
    }
    const parsed = new Date(`${value}T12:00:00.000Z`);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
        throw new Error('[OperationalTrainingCampaignPreflight] referenceDate não representa uma data real.');
    }
}

function readCampaignProfiles(filePath: string): { profiles: EngineCampaignProfile[]; present: boolean } {
    if (!fs.existsSync(filePath)) return { profiles: [], present: false };
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { schemaVersion?: unknown; profiles?: unknown };
    if (!parsed || parsed.schemaVersion !== '1.0.0' || !Array.isArray(parsed.profiles)) {
        throw new Error(`[OperationalTrainingCampaignPreflight] Manifesto de campanha inválido: ${filePath}. Esperado schemaVersion 1.0.0 e profiles[].`);
    }
    return { profiles: parsed.profiles as EngineCampaignProfile[], present: true };
}

/**
 * Instancia as classes concretas dos oito adaptadores apenas para ler seus contratos
 * supportedLotteries. Callbacks de configuração lançam erro deliberadamente: se um
 * caminho futuro tentar treinar/configurar qualquer adaptador neste preflight, falhará.
 * evaluationSeed=0 satisfaz somente o contrato do construtor e nunca é consumida.
 */
function createCapabilityOnlyRegistry() {
    const unavailable = (_context: TrainingContext): never => {
        throw new Error('[OperationalTrainingCampaignPreflight] Callback de configuração não pode ser chamado em modo somente-leitura.');
    };
    const fixedOptions = {
        getCalibrationConfig: unavailable,
        getCampaignConfig: unavailable,
        evaluationSeed: 0
    };
    return createAllEngineCalibrationAdapterRegistry({
        conservative: { ...fixedOptions },
        balanced: { ...fixedOptions },
        aggressive: { ...fixedOptions },
        statistical: { ...fixedOptions },
        specialist: { ...fixedOptions },
        hybrid: { ...fixedOptions },
        probability: { ...fixedOptions },
        smartrandom: { ...fixedOptions }
    });
}

export class OperationalTrainingCampaignPreflight {
    static executar(options: OperationalPreflightOptions): OperationalPreflightReport {
        if (!options || !options.rootDirectory || !options.campaignProfilesPath || !options.predictiveProfilesPath) {
            throw new Error('[OperationalTrainingCampaignPreflight] rootDirectory e os dois manifestos são obrigatórios.');
        }
        if (!fs.existsSync(options.rootDirectory) || !fs.statSync(options.rootDirectory).isDirectory()) {
            throw new Error('[OperationalTrainingCampaignPreflight] rootDirectory deve apontar para a raiz existente do repositório.');
        }
        validateReferenceDate(options.referenceDate);
        const generatedAt = options.generatedAt ?? new Date().toISOString();
        if (!Number.isFinite(Date.parse(generatedAt))) {
            throw new Error('[OperationalTrainingCampaignPreflight] generatedAt inválido.');
        }

        const campaignManifest = readCampaignProfiles(options.campaignProfilesPath);
        const predictiveRegistry = TrainingProfileRegistry.fromFile(options.predictiveProfilesPath);
        const reference = new Date(`${options.referenceDate}T12:00:00.000Z`);
        const datasets: Array<{
            lottery: string; period: PeriodKey; sourceDraws: number; selectedDraws: number;
            firstDate: string | null; lastDate: string | null; datasetHash: string;
        }> = [];
        const datasetErrors: Array<{ lottery: string; period: PeriodKey; error: string }> = [];

        // Primeira leitura: snapshots consumidos pelo preflight-base.
        for (const lottery of CAMPAIGN_LOTTERIES) {
            for (const period of PERIOD_KEYS) {
                try {
                    const snapshot = TrainingDatasetFactory.criar(lottery, period, reference, CsvLoader);
                    datasets.push({
                        lottery: snapshot.lottery,
                        period: snapshot.period,
                        sourceDraws: snapshot.sourceDraws,
                        selectedDraws: snapshot.selectedDraws,
                        firstDate: snapshot.firstDate,
                        lastDate: snapshot.lastDate,
                        datasetHash: snapshot.datasetHash
                    });
                } catch (error) {
                    datasetErrors.push({ lottery, period, error: error instanceof Error ? error.message : String(error) });
                }
            }
        }

        const baseReport = TrainingCampaignMatrixPreflight.avaliar({
            referenceDate: options.referenceDate,
            generatedAt,
            datasets,
            datasetErrors,
            profiles: campaignManifest.profiles
        });

        // Segunda leitura independente: impede que o gate confie apenas no hash copiado do relatório-base.
        const actualDatasetFingerprints: Record<string, string> = {};
        const recheckErrors: Array<{ lottery: string; period: PeriodKey; error: string }> = [];
        for (const lottery of CAMPAIGN_LOTTERIES) {
            for (const period of PERIOD_KEYS) {
                try {
                    const current = TrainingDatasetFactory.criar(lottery, period, reference, CsvLoader);
                    actualDatasetFingerprints[`${lottery}|${period}`] = current.datasetHash;
                } catch (error) {
                    recheckErrors.push({ lottery, period, error: error instanceof Error ? error.message : String(error) });
                }
            }
        }

        const adapterRegistry = createCapabilityOnlyRegistry();
        const capabilityMatrix = adapterRegistry.getCapabilityMatrix(CAMPAIGN_ENGINES, CAMPAIGN_LOTTERIES);
        const integratedReport = TrainingCampaignPreflightGate.avaliar({
            baseReport,
            capabilityMatrix,
            predictiveProfileRegistry: predictiveRegistry,
            actualDatasetFingerprints,
            generatedAt
        });

        return {
            schemaVersion: '1.0.0',
            reportType: 'cp7-operational-preflight',
            generatedAt,
            referenceDate: options.referenceDate,
            inputs: {
                campaignProfilesPath: path.resolve(options.campaignProfilesPath),
                campaignProfilesPresent: campaignManifest.present,
                predictiveProfilesPath: path.resolve(options.predictiveProfilesPath),
                csvReadPasses: 2
            },
            datasetRecheck: {
                requested: 18,
                verified: Object.keys(actualDatasetFingerprints).length,
                errors: recheckErrors
            },
            capabilityMatrix: { ...capabilityMatrix.summary },
            baseReport,
            integratedReport,
            executionStarted: false,
            holdoutOpened: false,
            profilesApproved: false,
            weightsPublished: false
        };
    }
}
