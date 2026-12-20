/** CP31-PROD-02 | Mesmo diretório ativo e versão canônica do parser. */
/** CP31-PROD-01 | Versionamento do parser canônico no detector de atualização. */
// ============================================
// CAMINHO: src/ai/services/CsvTrainingUpdateDetector.ts
// DATA: 12/11/2026
// MOTIVO: Detectar alterações reais nos históricos CSV e coordenar retreinamento sem publicar pesos automaticamente.
// ============================================
// IMPLEMENTA:
// - Fingerprint SHA-256 do arquivo CSV e do dataset normalizado utilizado pelo treinamento.
// - Classificação entre novo concurso, correção histórica, alteração apenas textual e ausência de mudança.
// - Validação dos dez arquivos históricos esperados, sem modificar os CSVs de origem.
// - Execução do retreinamento somente por callback explícito fornecido pelo chamador.
// - Persistência do snapshot aceito somente após execução de treinamento concluída sem jobs com falha.
// - Escrita atômica do manifesto de snapshot e bloqueio de publicação automática de pesos.
// ============================================

import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { CsvLoader } from '../../services/CsvLoader';
import { operationalCsvDirectory } from './OperationalPaths';
import { REFERENCE_PARSER_VERSION } from './EmpiricalReferenceSnapshot';
import {
    TrainingDatasetFactory,
    TrainingDatasetLoader,
    TrainingDatasetReport
} from './TrainingDatasetFactory';
import { fingerprintDataset } from './DatasetFingerprint';

export const DEFAULT_TRAINING_CSV_LOTTERIES = [
    'megasena', 'quina', 'lotofacil', 'lotomania', 'duplasena',
    'timemania', 'milionaria', 'loteca', 'diadesorte', 'supersete'
] as const;

export type CsvTrainingChangeType =
    | 'new-file'
    | 'new-draws'
    | 'historical-correction'
    | 'content-only'
    | 'training-recipe-updated'
    | 'unchanged'
    | 'missing'
    | 'invalid';

export interface CsvTrainingSnapshotFile {
    lottery: string;
    fileName: string;
    fileSha256: string;
    fileBytes: number;
    datasetHash: string;
    drawCount: number;
    drawKeys: string[];
    firstDate: string | null;
    lastDate: string | null;
    highestContest: number | null;
}

export interface CsvTrainingSnapshot {
    schemaVersion: '1.0.0';
    createdAt: string;
    trainingRecipeVersion?: string;
    parserVersion?: string;
    files: CsvTrainingSnapshotFile[];
}

export interface CsvTrainingChange {
    lottery: string;
    type: CsvTrainingChangeType;
    requiresTraining: boolean;
    previousDrawCount: number | null;
    currentDrawCount: number | null;
    previousDatasetHash: string | null;
    currentDatasetHash: string | null;
    reason: string;
}

export interface CsvTrainingInspection {
    status: 'ready' | 'blocked-invalid-history';
    baselineFound: boolean;
    snapshot: CsvTrainingSnapshot;
    changes: CsvTrainingChange[];
    requiresTraining: boolean;
}

export interface CsvTrainingCommittedState {
    schemaVersion: '1.0.0';
    committedAt: string;
    trainingRunId: string;
    snapshot: CsvTrainingSnapshot;
}

export interface CsvTrainingUpdateDetectorOptions {
    csvDirectory?: string;
    stateFilePath?: string;
    lotteries?: readonly string[];
    loader?: TrainingDatasetLoader;
    referenceDate?: Date;
    now?: () => Date;
    trainingRecipeVersion?: string;
    /** Versão explícita dos parsers/normalizadores usada para construir o fingerprint. */
    parserVersion?: string;
}

export interface CsvTrainingExecutionResult {
    runId: string;
    status: 'completed' | 'completed-with-errors' | 'blocked-no-jobs' | 'blocked-no-baseline';
    failedJobs: number;
}

export interface CsvTrainingCommitHooks {
    /** Executado após confirmar que o CSV permaneceu estável; antes de confirmar o snapshot. */
    beforeCommit?: (input: { snapshot: CsvTrainingSnapshot; changes: CsvTrainingChange[]; training: CsvTrainingExecutionResult }) => void | Promise<void>;
    /** Reverte efeitos locais de beforeCommit se o CSV mudar ou o snapshot não puder ser gravado. */
    onCommitAborted?: (input: { reason: string; snapshot: CsvTrainingSnapshot; changes: CsvTrainingChange[]; training: CsvTrainingExecutionResult }) => void | Promise<void>;
}

export interface CsvTrainingUpdateRunResult {
    status: 'unchanged' | 'blocked-invalid-history' | 'training-not-committed' | 'training-committed';
    inspection: CsvTrainingInspection;
    training: CsvTrainingExecutionResult | null;
    committedStatePath: string | null;
    commitBlockReason?: string;
}

function sha256(content: Buffer): string {
    return createHash('sha256').update(content).digest('hex');
}

function isValidDate(value: Date | undefined): boolean {
    return value === undefined || (value instanceof Date && !Number.isNaN(value.getTime()));
}

function atomicWriteJson(filePath: string, value: unknown): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    let descriptor: number | undefined;
    try {
        descriptor = fs.openSync(temporaryPath, 'wx', 0o600);
        fs.writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
        fs.fsyncSync(descriptor);
        fs.closeSync(descriptor);
        descriptor = undefined;
        fs.renameSync(temporaryPath, filePath);
    } catch (error) {
        if (descriptor !== undefined) fs.closeSync(descriptor);
        try { fs.unlinkSync(temporaryPath); } catch { /* limpeza best effort */ }
        throw error;
    }
}

function readCommittedState(filePath: string): CsvTrainingCommittedState | null {
    if (!fs.existsSync(filePath)) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) {
        throw new Error(`[CsvTrainingUpdateDetector] Manifesto de snapshot inválido: ${error instanceof Error ? error.message : String(error)}.`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('[CsvTrainingUpdateDetector] Manifesto de snapshot deve ser um objeto.');
    }
    const state = parsed as Partial<CsvTrainingCommittedState>;
    if (
        state.schemaVersion !== '1.0.0' ||
        typeof state.committedAt !== 'string' || Number.isNaN(Date.parse(state.committedAt)) ||
        typeof state.trainingRunId !== 'string' || !state.trainingRunId.trim() ||
        !state.snapshot || state.snapshot.schemaVersion !== '1.0.0' ||
        typeof state.snapshot.createdAt !== 'string' || Number.isNaN(Date.parse(state.snapshot.createdAt)) ||
        !Array.isArray(state.snapshot.files) ||
        (state.snapshot.trainingRecipeVersion!==undefined&&(typeof state.snapshot.trainingRecipeVersion!=='string'||!state.snapshot.trainingRecipeVersion.trim())) ||
        (state.snapshot.parserVersion!==undefined&&(typeof state.snapshot.parserVersion!=='string'||!state.snapshot.parserVersion.trim()))
    ) {
        throw new Error('[CsvTrainingUpdateDetector] Estrutura do manifesto de snapshot incompatível.');
    }
    const seenLotteries = new Set<string>();
    for (const file of state.snapshot.files) {
        if (
            !file || typeof file.lottery !== 'string' || !file.lottery.trim() ||
            seenLotteries.has(file.lottery) ||
            typeof file.fileName !== 'string' || !file.fileName.trim() ||
            !/^[a-f0-9]{64}$/i.test(file.fileSha256) ||
            !Number.isInteger(file.fileBytes) || file.fileBytes < 0 ||
            !/^[a-f0-9]{64}$/i.test(file.datasetHash) ||
            !Number.isInteger(file.drawCount) || file.drawCount < 0 ||
            !Array.isArray(file.drawKeys) || file.drawKeys.length !== file.drawCount ||
            !(file.firstDate === null || (typeof file.firstDate === 'string' && !Number.isNaN(Date.parse(file.firstDate)))) ||
            !(file.lastDate === null || (typeof file.lastDate === 'string' && !Number.isNaN(Date.parse(file.lastDate)))) ||
            !(file.highestContest === null || (Number.isInteger(file.highestContest) && file.highestContest > 0))
        ) {
            throw new Error('[CsvTrainingUpdateDetector] Registro de arquivo inválido no manifesto de snapshot.');
        }
        seenLotteries.add(file.lottery);
    }
    return state as CsvTrainingCommittedState;
}

function drawKey(draw: TrainingDatasetReport['draws'][number]): string {
    return `${draw.contest}|${draw.date}|${draw.drawNumber ?? 1}`;
}

function sameSnapshotContent(left: CsvTrainingSnapshot, right: CsvTrainingSnapshot): boolean {
    if (left.trainingRecipeVersion !== right.trainingRecipeVersion || left.parserVersion !== right.parserVersion || left.files.length !== right.files.length) return false;
    const rightByLottery = new Map(right.files.map(file => [file.lottery, file]));
    return left.files.every(file => {
        const other = rightByLottery.get(file.lottery);
        return Boolean(other) &&
            file.fileSha256 === other!.fileSha256 &&
            file.fileBytes === other!.fileBytes &&
            file.datasetHash === other!.datasetHash &&
            file.drawCount === other!.drawCount &&
            file.firstDate === other!.firstDate &&
            file.lastDate === other!.lastDate &&
            file.highestContest === other!.highestContest &&
            JSON.stringify(file.drawKeys) === JSON.stringify(other!.drawKeys);
    });
}

function classifyChange(
    current: CsvTrainingSnapshotFile,
    previous: CsvTrainingSnapshotFile | undefined
): CsvTrainingChange {
    if (!previous) {
        return {
            lottery: current.lottery,
            type: 'new-file',
            requiresTraining: true,
            previousDrawCount: null,
            currentDrawCount: current.drawCount,
            previousDatasetHash: null,
            currentDatasetHash: current.datasetHash,
            reason: 'Não existe snapshot aceito para esta modalidade; o histórico precisa de treinamento inicial.'
        };
    }

    if (current.datasetHash === previous.datasetHash) {
        const contentChanged = current.fileSha256 !== previous.fileSha256;
        return {
            lottery: current.lottery,
            type: contentChanged ? 'content-only' : 'unchanged',
            requiresTraining: false,
            previousDrawCount: previous.drawCount,
            currentDrawCount: current.drawCount,
            previousDatasetHash: previous.datasetHash,
            currentDatasetHash: current.datasetHash,
            reason: contentChanged
                ? 'O arquivo mudou, mas o dataset normalizado permaneceu idêntico; não é necessário retreinar.'
                : 'O arquivo e o dataset normalizado permanecem idênticos ao snapshot aceito.'
        };
    }

    const oldKeys = previous.drawKeys;
    const newKeys = current.drawKeys;
    const oldIsPrefix = oldKeys.length < newKeys.length && oldKeys.every((key, index) => key === newKeys[index]);
    const isAppend = oldIsPrefix && current.drawCount > previous.drawCount;

    return {
        lottery: current.lottery,
        type: isAppend ? 'new-draws' : 'historical-correction',
        requiresTraining: true,
        previousDrawCount: previous.drawCount,
        currentDrawCount: current.drawCount,
        previousDatasetHash: previous.datasetHash,
        currentDatasetHash: current.datasetHash,
        reason: isAppend
            ? 'Um ou mais concursos foram acrescentados ao final do histórico.'
            : 'O conteúdo normalizado mudou sem ser apenas um acréscimo ao final; pode haver correção ou inserção histórica.'
    };
}

export class CsvTrainingUpdateDetector {
    private readonly csvDirectory: string;
    private readonly stateFilePath: string;
    private readonly lotteries: string[];
    private readonly loader: TrainingDatasetLoader;
    private readonly referenceDate?: Date;
    private readonly now: () => Date;
    private readonly trainingRecipeVersion?: string;
    private readonly parserVersion?: string;

    constructor(options: CsvTrainingUpdateDetectorOptions = {}) {
        this.csvDirectory = path.resolve(options.csvDirectory ?? operationalCsvDirectory());
        this.lotteries = [...new Set((options.lotteries ?? DEFAULT_TRAINING_CSV_LOTTERIES).map(value =>
            CsvLoader.normalizeLotteryType(value)
        ))].sort();
        if (this.lotteries.length === 0) {
            throw new Error('[CsvTrainingUpdateDetector] Informe ao menos uma modalidade.');
        }
        // Um coordenador de modalidade única recebe estado isolado por padrão.
        // O fluxo geral (várias modalidades) mantém um manifesto agregado único.
        // Um stateFilePath explícito sempre prevalece para compatibilidade e testes.
        const defaultStateFile = this.lotteries.length === 1
            ? `${this.lotteries[0]}-snapshot.json`
            : 'csv-training-snapshot.json';
        this.stateFilePath = path.resolve(options.stateFilePath ?? path.join(
            process.cwd(), 'artifacts', 'training-state', defaultStateFile
        ));
        if (!isValidDate(options.referenceDate)) {
            throw new Error('[CsvTrainingUpdateDetector] referenceDate inválida.');
        }
        this.referenceDate = options.referenceDate;
        this.loader = options.loader ?? CsvLoader;
        this.now = options.now ?? (() => new Date());
        if(options.trainingRecipeVersion!==undefined&&(typeof options.trainingRecipeVersion!=='string'||!options.trainingRecipeVersion.trim()))throw new Error('[CsvTrainingUpdateDetector] trainingRecipeVersion inválida.');
        this.trainingRecipeVersion=options.trainingRecipeVersion;
        if (options.parserVersion !== undefined && (typeof options.parserVersion !== 'string' || !options.parserVersion.trim())) {
            throw new Error('[CsvTrainingUpdateDetector] parserVersion inválida.');
        }
        this.parserVersion = options.parserVersion ?? REFERENCE_PARSER_VERSION;
    }

    /** Lê e compara os históricos; não grava snapshot, não altera CSVs e não publica pesos. */
    inspect(): CsvTrainingInspection {
        const previousState = readCommittedState(this.stateFilePath);
        const previousByLottery = new Map(
            (previousState?.snapshot.files ?? []).map(file => [file.lottery, file])
        );
        const snapshotFiles: CsvTrainingSnapshotFile[] = [];
        const changes: CsvTrainingChange[] = [];

        for (const lottery of this.lotteries) {
            const fileName = `${lottery}.csv`;
            const filePath = path.resolve(this.csvDirectory, fileName);
            if (path.dirname(filePath) !== this.csvDirectory) {
                throw new Error(`[CsvTrainingUpdateDetector] Caminho CSV fora do diretório permitido: ${fileName}.`);
            }

            if (!fs.existsSync(filePath)) {
                changes.push({
                    lottery, type: 'missing', requiresTraining: false,
                    previousDrawCount: previousByLottery.get(lottery)?.drawCount ?? null,
                    currentDrawCount: null,
                    previousDatasetHash: previousByLottery.get(lottery)?.datasetHash ?? null,
                    currentDatasetHash: null,
                    reason: `Arquivo obrigatório ausente: public/csv/${fileName}.`
                });
                continue;
            }

            try {
                const stat = fs.lstatSync(filePath);
                if (!stat.isFile() || stat.isSymbolicLink()) {
                    throw new Error('O caminho não é um arquivo regular ou é um link simbólico.');
                }
                const raw = fs.readFileSync(filePath);
                if(this.loader===CsvLoader&&!CsvLoader.readSourceBytes(lottery).equals(raw))throw Error('Diretório CSV explícito diverge dos bytes canônicos; configure a raiz/volume correto.');
                const dataset = TrainingDatasetFactory.criar(
                    lottery, 'all', this.referenceDate, this.loader
                );
                if(!fs.readFileSync(filePath).equals(raw)||(this.loader===CsvLoader&&!CsvLoader.readSourceBytes(lottery).equals(raw)))throw Error('CSV mudou durante a inspeção.');
                const current: CsvTrainingSnapshotFile = {
                    lottery,
                    fileName,
                    fileSha256: sha256(raw),
                    fileBytes: raw.length,
                    // O fingerprint do snapshot representa o conteúdo histórico, não o relógio da execução.
                    // Assim, uma nova data de referência sem alteração do CSV não dispara retreinamento artificial.
                    datasetHash: fingerprintDataset({ lottery, draws: dataset.draws }),
                    drawCount: dataset.selectedDraws,
                    drawKeys: dataset.draws.map(drawKey),
                    firstDate: dataset.firstDate,
                    lastDate: dataset.lastDate,
                    highestContest: dataset.draws.reduce<number | null>(
                        (highest, draw) => highest === null ? draw.contest : Math.max(highest, draw.contest), null
                    )
                };
                snapshotFiles.push(current);
                changes.push(classifyChange(current, previousByLottery.get(lottery)));
            } catch (error) {
                changes.push({
                    lottery, type: 'invalid', requiresTraining: false,
                    previousDrawCount: previousByLottery.get(lottery)?.drawCount ?? null,
                    currentDrawCount: null,
                    previousDatasetHash: previousByLottery.get(lottery)?.datasetHash ?? null,
                    currentDatasetHash: null,
                    reason: error instanceof Error ? error.message : String(error)
                });
            }
        }

        const snapshot: CsvTrainingSnapshot = {
            schemaVersion: '1.0.0',
            createdAt: this.now().toISOString(),
            ...(this.trainingRecipeVersion ? { trainingRecipeVersion: this.trainingRecipeVersion } : {}),
            ...(this.parserVersion ? { parserVersion: this.parserVersion } : {}),
            files: snapshotFiles.sort((a, b) => a.lottery.localeCompare(b.lottery))
        };
        const recipeChanged=Boolean(previousState && (
            (this.trainingRecipeVersion && previousState.snapshot.trainingRecipeVersion !== this.trainingRecipeVersion) ||
            (this.parserVersion && previousState.snapshot.parserVersion !== this.parserVersion)
        ));
        if(recipeChanged){
            for(let index=0;index<changes.length;index++){
                const change=changes[index];
                if(change.type==='unchanged'||change.type==='content-only'){
                    changes[index]={...change,type:'training-recipe-updated',requiresTraining:true,
                        reason:`A receita/parser mudou (treinamento ${previousState!.snapshot.trainingRecipeVersion??'não registrado'} → ${this.trainingRecipeVersion??previousState!.snapshot.trainingRecipeVersion??'não informado'}; parser ${previousState!.snapshot.parserVersion??'não registrado'} → ${this.parserVersion??previousState!.snapshot.parserVersion??'não informado'}); é necessário recalibrar mesmo sem alteração do CSV.`};
                }
            }
        }
        const blocked = changes.some(change => change.type === 'missing' || change.type === 'invalid');
        return {
            status: blocked ? 'blocked-invalid-history' : 'ready',
            baselineFound: previousState !== null,
            snapshot,
            changes,
            requiresTraining: !blocked && changes.some(change => change.requiresTraining)
        };
    }

    /**
     * Executa treinamento por callback explícito. O snapshot só é aceito após conclusão
     * integral; publicação de pesos permanece sob controle do OfflineTrainingExecutor.
     */
    async runIfChanged(
        runTraining: (input: { snapshot: CsvTrainingSnapshot; changes: CsvTrainingChange[] }) =>
            CsvTrainingExecutionResult | Promise<CsvTrainingExecutionResult>,
        hooks: CsvTrainingCommitHooks = {}
    ): Promise<CsvTrainingUpdateRunResult> {
        const inspection = this.inspect();
        if (inspection.status === 'blocked-invalid-history') {
            return { status: 'blocked-invalid-history', inspection, training: null, committedStatePath: null };
        }
        if (!inspection.requiresTraining) {
            return { status: 'unchanged', inspection, training: null, committedStatePath: null };
        }

        const training = await runTraining({ snapshot: inspection.snapshot, changes: inspection.changes });
        const completed = training.status === 'completed' && training.failedJobs === 0;
        if (!completed) {
            return { status: 'training-not-committed', inspection, training, committedStatePath: null };
        }

        // Confirma que nenhum CSV/dataset mudou enquanto o treinamento estava em execução.
        const afterTraining = this.inspect();
        if (afterTraining.status !== 'ready') {
            return {
                status: 'training-not-committed', inspection, training, committedStatePath: null,
                commitBlockReason: 'O histórico ficou inválido durante o treinamento; o snapshot não foi confirmado.'
            };
        }
        if (!sameSnapshotContent(inspection.snapshot, afterTraining.snapshot)) {
            return {
                status: 'training-not-committed', inspection, training, committedStatePath: null,
                commitBlockReason: 'Um ou mais CSVs/datasets mudaram durante o treinamento; execute novamente com o histórico estável.'
            };
        }

        let beforeCommitStarted = false;
        const abortCommit = async (reason: string): Promise<void> => {
            if (beforeCommitStarted && hooks.onCommitAborted) {
                await hooks.onCommitAborted({ reason, snapshot: inspection.snapshot, changes: inspection.changes, training });
            }
        };
        try {
            if (hooks.beforeCommit) {
                beforeCommitStarted = true;
                await hooks.beforeCommit({ snapshot: inspection.snapshot, changes: inspection.changes, training });
                // A publicação pode levar tempo. Revalida o CSV depois dela para não
                // deixar pesos publicados a partir de um histórico que mudou no processo.
                const afterGovernance = this.inspect();
                if (afterGovernance.status !== 'ready' || !sameSnapshotContent(inspection.snapshot, afterGovernance.snapshot)) {
                    const reason = 'O histórico mudou durante a validação/publicação; o snapshot não foi confirmado.';
                    await abortCommit(reason);
                    return { status: 'training-not-committed', inspection, training, committedStatePath: null, commitBlockReason: reason };
                }
            }
            const state: CsvTrainingCommittedState = {
                schemaVersion: '1.0.0',
                committedAt: this.now().toISOString(),
                trainingRunId: training.runId,
                snapshot: inspection.snapshot
            };
            atomicWriteJson(this.stateFilePath, state);
            return { status: 'training-committed', inspection, training, committedStatePath: this.stateFilePath };
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            try { await abortCommit(reason); }
            catch (rollbackError) {
                const rollbackReason = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
                return { status: 'training-not-committed', inspection, training, committedStatePath: null, commitBlockReason: `${reason}; falha na reversão: ${rollbackReason}` };
            }
            return { status: 'training-not-committed', inspection, training, committedStatePath: null, commitBlockReason: reason };
        }
    }
}

export default CsvTrainingUpdateDetector;
