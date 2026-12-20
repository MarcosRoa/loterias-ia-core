// CAMINHO: src/ai/services/DuplaSenaIndependentTrainingPlan.ts
// DATA: 26/11/2026
// MOTIVO: Preparar a matriz completa de treinamento da Dupla Sena sem misturar os dois sorteios.
// RESPONSABILIDADE: Produzir 108 unidades isoladas (9 motores × 6 períodos × 2 sorteios), com hashes próprios e cobertura explícita de adaptadores.
// INTEGRAÇÕES: TrainingDatasetFactory; DuplaSenaIndependentDataset; periods.
// CONTRATOS: Cada unidade contém exclusivamente um sorteio; ausência de adaptador é registrada como missing-adapter; nenhum peso é publicado ou ativado.
// RESTRIÇÕES: Esta etapa prepara jobs e cobertura; não inventa pesos, não executa treinamento nem declara eficácia preditiva.

import { TrainingDatasetFactory, TrainingDatasetLoader, TrainingDatasetReport, TrainingDraw } from './TrainingDatasetFactory';
import { splitDuplaSenaDrawDatasets } from './DuplaSenaIndependentDataset';
import { PERIOD_KEYS, PeriodKey, normalizePeriod } from '../config/periods';

export const DUPLA_SENA_ENGINE_IDS = [
    'predictive', 'probability', 'statistical', 'hybrid', 'specialist',
    'smartrandom', 'conservative', 'balanced', 'aggressive'
] as const;

export type DuplaSenaEngineId = typeof DUPLA_SENA_ENGINE_IDS[number];
export type DuplaSenaDrawNumber = 1 | 2;

export interface DuplaSenaIndependentTrainingJob {
    lottery: 'duplasena';
    engine: DuplaSenaEngineId;
    period: PeriodKey;
    drawNumber: DuplaSenaDrawNumber;
    draws: readonly TrainingDraw[];
    datasetHash: string;
    contestCount: number;
    status: 'dataset-prepared' | 'missing-adapter';
    reason?: string;
}

export interface DuplaSenaTrainingPlan {
    requested: 108;
    datasetPrepared: number;
    missingAdapter: number;
    jobs: DuplaSenaIndependentTrainingJob[];
    periodReports: Array<{
        period: PeriodKey;
        contestCount: number;
        firstDatasetHash: string;
        secondDatasetHash: string;
        sourceDraws: number;
        selectedDraws: number;
    }>;
}

function canonicalEngines(values: readonly string[]): DuplaSenaEngineId[] {
    if (!Array.isArray(values)) throw new Error('[DuplaSenaIndependentTrainingPlan] engines deve ser uma lista.');
    const normalized = values.map(value => {
        if (typeof value !== 'string') throw new Error('[DuplaSenaIndependentTrainingPlan] engine inválido.');
        const id = value.trim().toLowerCase();
        if (!(DUPLA_SENA_ENGINE_IDS as readonly string[]).includes(id)) {
            throw new Error(`[DuplaSenaIndependentTrainingPlan] Motor não reconhecido: ${value}.`);
        }
        return id as DuplaSenaEngineId;
    });
    if (new Set(normalized).size !== normalized.length) {
        throw new Error('[DuplaSenaIndependentTrainingPlan] Motores duplicados.');
    }
    return normalized;
}

/** Constrói as duas séries independentes para um período e cruza-as com os nove motores. */
export function buildDuplaSenaPeriodJobs(
    report: TrainingDatasetReport,
    availableEngineIds: readonly string[]
): DuplaSenaIndependentTrainingJob[] {
    if (!report || report.lottery !== 'duplasena' || !Array.isArray(report.draws)) {
        throw new Error('[DuplaSenaIndependentTrainingPlan] Relatório Dupla Sena inválido.');
    }
    const engines = canonicalEngines(availableEngineIds);
    const period = normalizePeriod(report.period);
    const separated = splitDuplaSenaDrawDatasets(report.draws);
    const engineSet = new Set(engines);
    const output: DuplaSenaIndependentTrainingJob[] = [];

    for (const engine of DUPLA_SENA_ENGINE_IDS) {
        for (const [drawNumber, draws, datasetHash] of [
            [1, separated.first, separated.firstDatasetHash],
            [2, separated.second, separated.secondDatasetHash]
        ] as const) {
            const registered = engineSet.has(engine);
            output.push({
                lottery: 'duplasena', engine, period, drawNumber,
                draws: draws.map(draw => ({ ...draw, numbers: [...draw.numbers] })),
                datasetHash,
                contestCount: separated.contestCount,
                status: registered ? 'dataset-prepared' : 'missing-adapter',
                ...(registered ? {} : { reason: `Nenhum identificador de adaptador informado para ${engine}.` })
            });
        }
    }
    return output;
}

/** Carrega os seis períodos pelo loader oficial e prepara a matriz fixa de 108 unidades. */
export function createDuplaSenaIndependentTrainingPlan(options: {
    referenceDate: Date;
    availableEngineIds: readonly string[];
    periods?: readonly (string | number)[];
    loader?: TrainingDatasetLoader;
}): DuplaSenaTrainingPlan {
    if (!options || !(options.referenceDate instanceof Date) || Number.isNaN(options.referenceDate.getTime())) {
        throw new Error('[DuplaSenaIndependentTrainingPlan] referenceDate válida é obrigatória.');
    }
    const engines = canonicalEngines(options.availableEngineIds);
    const periods = (options.periods ?? [...PERIOD_KEYS]).map(normalizePeriod);
    if (new Set(periods).size !== periods.length) {
        throw new Error('[DuplaSenaIndependentTrainingPlan] Períodos duplicados.');
    }
    if (periods.length !== PERIOD_KEYS.length || PERIOD_KEYS.some(period => !periods.includes(period))) {
        throw new Error('[DuplaSenaIndependentTrainingPlan] A matriz completa exige os seis períodos oficiais.');
    }

    const jobs: DuplaSenaIndependentTrainingJob[] = [];
    const periodReports: DuplaSenaTrainingPlan['periodReports'] = [];
    for (const period of PERIOD_KEYS) {
        const report = TrainingDatasetFactory.criar('duplasena', period, options.referenceDate, options.loader);
        const periodJobs = buildDuplaSenaPeriodJobs(report, engines);
        jobs.push(...periodJobs);
        const first = periodJobs.find(job => job.drawNumber === 1)!;
        const second = periodJobs.find(job => job.drawNumber === 2)!;
        periodReports.push({
            period, contestCount: first.contestCount,
            firstDatasetHash: first.datasetHash,
            secondDatasetHash: second.datasetHash,
            sourceDraws: report.sourceDraws,
            selectedDraws: report.selectedDraws
        });
    }
    const prepared = jobs.filter(job => job.status === 'dataset-prepared').length;
    return {
        requested: 108,
        datasetPrepared: prepared,
        missingAdapter: jobs.length - prepared,
        jobs,
        periodReports
    };
}
