/**
 * CP-19B — auditoria ponta a ponta do runtime Mega-Sena.
 * Executa cada motor em cada período e registra a identidade do contexto,
 * a origem/fingerprint do dataset e o resultado real de geração.
 * Não treina, não publica pesos, não aprova perfis e não ativa motores.
 */
import { EngineFactory } from '../factory/EngineFactory';
import { PERIOD_KEYS, PeriodKey } from '../config/periods';
import { fingerprintDataset } from './DatasetFingerprint';
import { EngineRuntimeWeightResolver } from './EngineRuntimeWeightResolver';

export const MEGASENA_RUNTIME_ENGINES = [
    'statistical', 'hybrid', 'specialist', 'smartrandom', 'probability',
    'predictive', 'conservative', 'balanced', 'aggressive'
] as const;

export interface MegaSenaRuntimeDataset {
    draws: readonly (readonly number[])[];
    datasetHash?: string;
    selectedDraws?: number;
}

export interface MegaSenaRuntimeMatrixAuditOptions {
    referenceDate: Date;
    loadDataset: (period: PeriodKey) => MegaSenaRuntimeDataset;
    now?: () => Date;
}

export interface MegaSenaRuntimeMatrixAuditRow {
    key: string;
    lottery: 'megasena';
    dimension: 'main';
    engine: string;
    period: PeriodKey;
    datasetHash: string | null;
    selectedDraws: number;
    status: 'generated' | 'failed';
    generatedGames: number;
    sampleNumbers: number[] | null;
    weightStatus: 'provisional' | 'approved' | 'unverified';
    error?: string;
}

export interface MegaSenaRuntimeMatrixAuditReport {
    schemaVersion: '1.0.0';
    reportType: 'cp19b-megasena-runtime-matrix';
    generatedAt: string;
    referenceDate: string;
    expectedContexts: number;
    executedContexts: number;
    generatedContexts: number;
    failedContexts: number;
    uniqueContextKeys: number;
    trainingExecuted: false;
    weightsPublished: false;
    activationPerformed: false;
    rows: MegaSenaRuntimeMatrixAuditRow[];
}

function validateDraws(draws: readonly (readonly number[])[], period: PeriodKey): void {
    if (!Array.isArray(draws) || draws.length < 30) {
        throw new Error(`[CP-19B] Dataset ${period} precisa conter ao menos 30 concursos; recebido=${draws?.length ?? 0}.`);
    }
    draws.forEach((draw, index) => {
        if (!Array.isArray(draw) || draw.length !== 6 ||
            draw.some(value => !Number.isInteger(value) || value < 1 || value > 60) ||
            new Set(draw).size !== 6) {
            throw new Error(`[CP-19B] Concurso sintético/normalizado inválido em ${period}, índice ${index}.`);
        }
    });
}

export class MegaSenaEngineRuntimeMatrixAudit {
    static executar(options: MegaSenaRuntimeMatrixAuditOptions): MegaSenaRuntimeMatrixAuditReport {
        if (!options || !(options.referenceDate instanceof Date) || Number.isNaN(options.referenceDate.getTime())) {
            throw new Error('[CP-19B] referenceDate válida é obrigatória.');
        }
        if (typeof options.loadDataset !== 'function') {
            throw new Error('[CP-19B] loadDataset é obrigatório; não será usado dataset implícito.');
        }
        const now = options.now ?? (() => new Date());
        const engines = [...MEGASENA_RUNTIME_ENGINES].sort();
        const periods = [...PERIOD_KEYS];
        const rows: MegaSenaRuntimeMatrixAuditRow[] = [];
        const datasets = new Map<PeriodKey, MegaSenaRuntimeDataset | Error>();

        for (const period of periods) {
            try {
                const dataset = options.loadDataset(period);
                validateDraws(dataset.draws, period);
                datasets.set(period, {
                    ...dataset,
                    draws: dataset.draws.map(draw => [...draw]),
                    datasetHash: dataset.datasetHash ?? fingerprintDataset(dataset.draws),
                    selectedDraws: dataset.selectedDraws ?? dataset.draws.length
                });
            } catch (error) {
                datasets.set(period, error instanceof Error ? error : new Error(String(error)));
            }
        }

        for (const period of periods) {
            const loaded = datasets.get(period)!;
            for (const engine of engines) {
                const key = `megasena|main|${engine}|${period}`;
                const base: MegaSenaRuntimeMatrixAuditRow = {
                    key, lottery: 'megasena', dimension: 'main', engine, period,
                    datasetHash: loaded instanceof Error ? null : loaded.datasetHash!,
                    selectedDraws: loaded instanceof Error ? 0 : loaded.selectedDraws!,
                    status: 'failed', generatedGames: 0, sampleNumbers: null,
                    weightStatus: 'unverified'
                };
                try {
                    if (loaded instanceof Error) throw new Error(`Falha de dataset do período ${period}: ${loaded.message}`);
                    const instance = EngineFactory.criarEngine(engine, loaded.draws.map(draw => [...draw]), {
                        lotteryType: 'megasena', maxNumero: 60, numerosPadrao: 6,
                        incluirZero: false, temDispersao: true, period
                    }, true);
                    const result = instance.gerarJogos(1, 190000 + periods.indexOf(period) * 100 + engines.indexOf(engine));
                    const games = result?.games;
                    if (!Array.isArray(games) || games.length !== 1 || !Array.isArray(games[0]?.numeros) || games[0].numeros.length !== 6) {
                        throw new Error('Motor não retornou exatamente um jogo Mega-Sena válido.');
                    }
                    const numbers = [...games[0].numeros];
                    if (numbers.some(value => !Number.isInteger(value) || value < 1 || value > 60) || new Set(numbers).size !== 6) {
                        throw new Error('Motor retornou dezenas inválidas ou repetidas.');
                    }
                    const resolved = new EngineRuntimeWeightResolver().resolve('megasena', period, engine, undefined, 'main');
                    base.status = 'generated';
                    base.generatedGames = 1;
                    base.sampleNumbers = numbers;
                    base.weightStatus = resolved.status;
                } catch (error) {
                    base.error = error instanceof Error ? error.message : String(error);
                }
                rows.push(base);
            }
        }

        const keys = rows.map(row => row.key);
        const generatedAt = now();
        if (!(generatedAt instanceof Date) || Number.isNaN(generatedAt.getTime())) {
            throw new Error('[CP-19B] now() retornou data inválida.');
        }
        const generatedContexts = rows.filter(row => row.status === 'generated').length;
        return {
            schemaVersion: '1.0.0', reportType: 'cp19b-megasena-runtime-matrix',
            generatedAt: generatedAt.toISOString(), referenceDate: options.referenceDate.toISOString(),
            expectedContexts: engines.length * periods.length,
            executedContexts: rows.length, generatedContexts,
            failedContexts: rows.length - generatedContexts,
            uniqueContextKeys: new Set(keys).size,
            trainingExecuted: false, weightsPublished: false, activationPerformed: false,
            rows
        };
    }
}
