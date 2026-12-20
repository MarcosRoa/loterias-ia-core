// ============================================
// CAMINHO: src/ai/services/LocalCsvTrainingCoordinator.ts
// DATA: 12/11/2026
// MOTIVO: Conectar a detecção de alterações dos CSVs ao executor offline local, treinando somente modalidades alteradas.
// PACOTE: 016-C
// ============================================
// IMPLEMENTA:
// - Usa o mesmo escopo de loterias, data de referência e loader do OfflineTrainingExecutor.
// - Solicita treinamento somente para modalidades cujo dataset normalizado mudou.
// - Exige cobertura preparada para todas as combinações solicitadas antes de aceitar o snapshot.
// - Impede publicação automática de pesos durante a atualização dos CSVs.
// - Delega ao CsvTrainingUpdateDetector a validação dos arquivos e o commit atômico do snapshot.
// ============================================


// PACOTE: CP30.2-A
// DATA: 11/12/2026
// MOTIVO: Isolar o retreinamento por modalidade alterada, evitando mistura de datas de referência, jobs e famílias entre CSVs.
// IMPLEMENTA: Uma execução independente por loteria; relatórios individuais e publicação automática desativada.

import { CsvLoader } from '../../services/CsvLoader';
import { PeriodContext } from '../../services/PeriodContext';
import {
    CsvTrainingUpdateDetector,
    CsvTrainingUpdateDetectorOptions,
    CsvTrainingUpdateRunResult,
    CsvTrainingExecutionResult
} from './CsvTrainingUpdateDetector';
import {
    OfflineTrainingExecutor,
    OfflineTrainingExecutorOptions,
    OfflineTrainingRunReport
} from './OfflineTrainingExecutor';

export interface LocalCsvTrainingCoordinatorOptions {
    training: OfflineTrainingExecutorOptions;
    referenceDateMode?: 'csv-latest' | 'fixed';
    detector?: Pick<CsvTrainingUpdateDetectorOptions, 'csvDirectory' | 'stateFilePath' | 'now'>;
    execute?: (options: OfflineTrainingExecutorOptions) => OfflineTrainingRunReport;
}

export interface LocalCsvTrainingCoordinatorResult extends CsvTrainingUpdateRunResult {
    /** Compatibilidade: preenchido quando apenas uma modalidade foi executada. */
    offlineReport: OfflineTrainingRunReport | null;
    /** Um relatório independente por modalidade alterada, na ordem canônica. */
    offlineReports: OfflineTrainingRunReport[];
}

function normalizeLotteries(values: readonly string[]): string[] {
    return [...new Set(values.map(value => CsvLoader.normalizeLotteryType(value)))].sort();
}

export class LocalCsvTrainingCoordinator {
    private readonly training: OfflineTrainingExecutorOptions;
    private readonly detector: CsvTrainingUpdateDetector;
    private readonly execute: (options: OfflineTrainingExecutorOptions) => OfflineTrainingRunReport;
    private readonly referenceDateMode: 'csv-latest' | 'fixed';

    constructor(options: LocalCsvTrainingCoordinatorOptions) {
        if (!options || !options.training) {
            throw new Error('[LocalCsvTrainingCoordinator] As opções do treinamento são obrigatórias.');
        }
        if (!(options.training.referenceDate instanceof Date) || Number.isNaN(options.training.referenceDate.getTime())) {
            throw new Error('[LocalCsvTrainingCoordinator] referenceDate inválida.');
        }
        if (options.training.publishApprovedModels === true) {
            throw new Error('[LocalCsvTrainingCoordinator] Atualização automática de CSV não pode publicar pesos. Use publishApprovedModels=false.');
        }

        if (!Array.isArray(options.training.lotteries) || options.training.lotteries.length === 0) {
            throw new Error('[LocalCsvTrainingCoordinator] Informe explicitamente as modalidades suportadas que serão monitoradas.');
        }
        const trainingLotteries = normalizeLotteries(options.training.lotteries);

        this.training = { ...options.training, publishApprovedModels: false };
        this.referenceDateMode = options.referenceDateMode ?? 'csv-latest';
        this.detector = new CsvTrainingUpdateDetector({
            ...options.detector,
            lotteries: trainingLotteries,
            loader: options.training.loader,
            referenceDate: this.referenceDateMode === 'fixed' ? options.training.referenceDate : undefined
        });
        this.execute = options.execute ?? OfflineTrainingExecutor.executar;
    }

    async run(): Promise<LocalCsvTrainingCoordinatorResult> {
        const offlineReports: OfflineTrainingRunReport[] = [];
        const result = await this.detector.runIfChanged(({ changes }) => {
            const changedLotteries = normalizeLotteries(
                changes.filter(change => change.requiresTraining).map(change => change.lottery)
            );
            if (changedLotteries.length === 0) {
                throw new Error('[LocalCsvTrainingCoordinator] Detector solicitou treinamento sem modalidade alterada.');
            }

            let totalFailedJobs = 0;
            let aggregateStatus: CsvTrainingExecutionResult['status'] = 'completed';
            const runIds: string[] = [];
            const loader = this.training.loader ?? CsvLoader;

            // Isola cada modalidade: uma atualização de CSV nunca compartilha
            // jobs, referência temporal ou família estatística com outra loteria.
            for (const lottery of changedLotteries) {
                const lotteryReferenceDate = this.referenceDateMode === 'fixed'
                    ? this.training.referenceDate
                    : PeriodContext.resolveReferenceDate(loader.load(lottery, 'all').datas);
                const report = this.execute({
                    ...this.training,
                    referenceDate: lotteryReferenceDate,
                    referenceDates: this.referenceDateMode === 'csv-latest'
                        ? { [lottery]: lotteryReferenceDate }
                        : undefined,
                    lotteries: [lottery],
                    publishApprovedModels: false
                });
                offlineReports.push(report);
                runIds.push(report.runId);

                const uncoveredCombinations = report.coverage.filter(item =>
                    !['prepared', 'insufficient-history', 'insufficient-data'].includes(item.status)
                ).length;
                const failedJobs = (report.pipeline?.failedJobs ?? 0) + uncoveredCombinations;
                totalFailedJobs += failedJobs;
                if (report.status !== 'completed' || failedJobs > 0) {
                    aggregateStatus = report.status === 'blocked-no-jobs' || report.status === 'blocked-no-baseline'
                        ? report.status
                        : 'completed-with-errors';
                }
            }

            return {
                runId: runIds.join('+'),
                status: aggregateStatus,
                failedJobs: totalFailedJobs
            };
        });

        return {
            ...result,
            offlineReport: offlineReports.length === 1 ? offlineReports[0] : null,
            offlineReports
        };
    }
}

export default LocalCsvTrainingCoordinator;
