// ============================================
// CAMINHO: src/ai/services/TrainingDatasetFactory.ts
// DATA: 08/11/2026
// MOTIVO: Entregar ao treinamento o dataset e a janela temporal exata produzidos pelo CsvLoader.
// ============================================
// IMPLEMENTA:
// - Preparação determinística de registros de treinamento.
// - Verificação de período, data de referência e alinhamento.
// - Preservação da quantidade original e da quantidade selecionada.
// - Ordenação cronológica sem reordenar os números dentro de cada sorteio.
// - Tratamento dos dois sorteios da Dupla Sena.
// - Metadados de janela para o TrainingJobFactory e o TrainingPipeline.
// ============================================

import { CsvLoader, LotteryDataset } from '../../services/CsvLoader';
import { PeriodContext } from '../../services/PeriodContext';
import { normalizePeriod, PeriodKey } from '../config/periods';
import { fingerprintDataset } from './DatasetFingerprint';
import { validateSpecializedTrainingDraw } from './SpecializedLotteryContracts';
import { validateTrainingDatasetForLottery } from './NumericalLotteryContracts';

export interface TrainingDraw {
    contest: number;
    date: string;
    timestamp: number;
    /** A ordem interna é preservada; na Super Sete representa C1 até C7. */
    numbers: number[];
    extras: unknown;
    sourceIndex: number;
    /** 1 = primeiro sorteio; 2 = segundo sorteio da Dupla Sena. */
    drawNumber?: 1 | 2;
}

export interface TrainingDatasetReport {
    lottery: string;
    period: PeriodKey;
    referenceDate: string;
    startDate: string | null;
    endDate: string;
    sourceDraws: number;
    selectedDraws: number;
    eligibility?: 'eligible' | 'insufficient-history' | 'insufficient-data';
    historyFirstDate?: string | null;
    historyLastDate?: string | null;
    minimumAvailableDate?: string | null;
    firstDate: string | null;
    lastDate: string | null;
    /** SHA-256 do conteúdo normalizado dos concursos selecionados; preserva a ordem posicional. */
    datasetHash: string;
    /** Lacunas internas da numeração de concursos no recorte; não são preenchidas nem mascaradas. */
    contestGaps?: { from: number; to: number; missingCount: number }[];
    missingContestCount?: number;
    /** Diagnóstico do CSV completo, inclusive quando o período solicitado está indisponível. */
    sourceContestGaps?: { from: number; to: number; missingCount: number }[];
    sourceMissingContestCount?: number;
    sourceUniqueContests?: number;
    draws: TrainingDraw[];
}

export interface TrainingDatasetLoader {
    load(
        lottery: string,
        period: string | number,
        referenceDate?: Date
    ): LotteryDataset;
}

export class TrainingDatasetFactory {
    /** Prepara o dataset e verifica que o loader respeitou o período solicitado. */
    static criar(
        lottery: string,
        period: string | number = 'all',
        referenceDate?: Date,
        loader: TrainingDatasetLoader = CsvLoader
    ): TrainingDatasetReport {
        if (
            referenceDate !== undefined &&
            (!(referenceDate instanceof Date) || Number.isNaN(referenceDate.getTime()))
        ) {
            throw new Error('[TrainingDatasetFactory] referenceDate inválida.');
        }

        const canonicalPeriod = normalizePeriod(period);
        const canonicalLottery = CsvLoader.normalizeLotteryType(lottery);
        const dataset = loader.load(canonicalLottery, canonicalPeriod, referenceDate);

        if (
            !dataset ||
            !Array.isArray(dataset.concursos) ||
            !Array.isArray(dataset.dados) ||
            !Array.isArray(dataset.datas) ||
            !Array.isArray(dataset.dadosExtras)
        ) {
            throw new Error('[TrainingDatasetFactory] O loader retornou um dataset inválido.');
        }

        const n = dataset.dados.length;
        if (dataset.concursos.length !== n || dataset.datas.length !== n) {
            throw new Error(
                '[TrainingDatasetFactory] concursos, dados e datas estão desalinhados.'
            );
        }
        if (dataset.dadosExtras.length !== 0 && dataset.dadosExtras.length !== n) {
            throw new Error('[TrainingDatasetFactory] dadosExtras estão desalinhados.');
        }
        if (dataset.totalDraws !== n) {
            throw new Error(
                `[TrainingDatasetFactory] totalDraws=${dataset.totalDraws} não corresponde ` +
                `à quantidade selecionada (${n}).`
            );
        }

        if (dataset.period !== undefined && normalizePeriod(dataset.period) !== canonicalPeriod) {
            throw new Error(
                `[TrainingDatasetFactory] O loader retornou período "${dataset.period}" ` +
                `diferente do solicitado ("${canonicalPeriod}").`
            );
        }

        const explicitReference = referenceDate === undefined
            ? undefined
            : PeriodContext.normalizeReferenceDate(referenceDate);
        const loaderReference = dataset.periodContext?.referenceDate ?? dataset.referenceDate;

        if (explicitReference && loaderReference) {
            const supplied = PeriodContext.normalizeReferenceDate(loaderReference);
            if (PeriodContext.formatDate(supplied) !== PeriodContext.formatDate(explicitReference)) {
                throw new Error(
                    '[TrainingDatasetFactory] O loader utilizou uma data de referência diferente da solicitada.'
                );
            }
        }

        const resolvedReference = explicitReference ??
            (loaderReference
                ? PeriodContext.normalizeReferenceDate(loaderReference)
                : PeriodContext.resolveReferenceDate(dataset.datas));

        const calculatedContext = dataset.periodContext ?? PeriodContext.build(
            dataset.datas, canonicalPeriod, resolvedReference, loader === CsvLoader
        );

        if (calculatedContext.totalSelected !== n) {
            throw new Error(
                `[TrainingDatasetFactory] O loader retornou ${n} registros, mas somente ` +
                `${calculatedContext.totalSelected} pertencem ao período ${canonicalPeriod}.`
            );
        }

        const sourceDraws = dataset.sourceTotalDraws ?? n;
        if (!Number.isInteger(sourceDraws) || sourceDraws < n) {
            throw new Error(
                `[TrainingDatasetFactory] sourceTotalDraws inválido: ${sourceDraws}.`
            );
        }

        if (dataset.periodContext) {
            const context = dataset.periodContext;
            if (
                context.period !== canonicalPeriod ||
                context.totalAvailable !== sourceDraws ||
                context.totalSelected !== n ||
                context.selectedIndexes.length !== n ||
                context.referenceDate.getTime() !== resolvedReference.getTime() ||
                PeriodContext.formatDate(context.endDate) !== PeriodContext.formatDate(resolvedReference) ||
                context.firstDate !== calculatedContext.firstDate ||
                context.lastDate !== calculatedContext.lastDate ||
                context.eligibility !== calculatedContext.eligibility
            ) {
                throw new Error(
                    '[TrainingDatasetFactory] Os metadados do PeriodContext não correspondem ao dataset.'
                );
            }
        }

        const isDuplaSena = canonicalLottery === 'duplasena';
        const duplaSenaOccurrence = new Map<string, number>();

        const draws: TrainingDraw[] = dataset.dados.map((numbers, index) => {
            if (
                !Array.isArray(numbers) ||
                numbers.length === 0 ||
                numbers.some(number => !Number.isInteger(number) || number < 0)
            ) {
                throw new Error(`[TrainingDatasetFactory] Números inválidos no índice ${index}.`);
            }

            const date = PeriodContext.parseDate(dataset.datas[index]);
            if (date.getTime() > resolvedReference.getTime()) {
                throw new Error(
                    `[TrainingDatasetFactory] Concurso futuro detectado: ${dataset.datas[index]}.`
                );
            }

            const contest = dataset.concursos[index];
            if (!Number.isInteger(contest) || contest <= 0) {
                throw new Error(
                    `[TrainingDatasetFactory] Número de concurso inválido no índice ${index}.`
                );
            }

            const normalizedDate = PeriodContext.formatDate(date);
            let drawNumber: 1 | 2 | undefined;

            if (isDuplaSena) {
                const key = `${contest}|${normalizedDate}`;
                const occurrence = (duplaSenaOccurrence.get(key) ?? 0) + 1;
                if (occurrence > 2) {
                    throw new Error(
                        `[TrainingDatasetFactory] Mais de dois sorteios para o concurso ${contest}.`
                    );
                }
                duplaSenaOccurrence.set(key, occurrence);
                drawNumber = occurrence as 1 | 2;
            }

            return {
                contest,
                date: normalizedDate,
                timestamp: date.getTime(),
                numbers: [...numbers],
                extras: dataset.dadosExtras.length ? dataset.dadosExtras[index] : null,
                sourceIndex: index,
                drawNumber
            };
        });

        draws.sort((a, b) =>
            a.timestamp - b.timestamp ||
            a.contest - b.contest ||
            (a.drawNumber ?? 0) - (b.drawNumber ?? 0)
        );

        const contestGroups = new Map<string, TrainingDraw[]>();
        for (const draw of draws) {
            const key = `${draw.contest}|${draw.date}`;
            const group = contestGroups.get(key) ?? [];
            group.push(draw);
            contestGroups.set(key, group);
        }

        for (const group of contestGroups.values()) {
            if (group.length === 1 && !isDuplaSena) continue;
            if (
                !isDuplaSena ||
                group.length !== 2 ||
                group[0].drawNumber !== 1 ||
                group[1].drawNumber !== 2
            ) {
                throw new Error(
                    `[TrainingDatasetFactory] Concurso duplicado ou sorteios incompletos: ${group[0].contest}.`
                );
            }
        }

        const sourceContext = dataset.periodContext ?? calculatedContext;
        const sourceDataQuality = dataset.dataQuality ?? CsvLoader.inspectContestSequence(dataset.concursos);
        const selectedContestIds = [...new Set(draws.map(draw => draw.contest))].sort((a, b) => a - b);
        const contestGaps: { from: number; to: number; missingCount: number }[] = [];
        for (let index = 1; index < selectedContestIds.length; index += 1) {
            const previous = selectedContestIds[index - 1];
            const current = selectedContestIds[index];
            if (current > previous + 1) contestGaps.push({ from: previous + 1, to: current - 1, missingCount: current - previous - 1 });
        }
        const missingContestCount = contestGaps.reduce((sum, gap) => sum + gap.missingCount, 0);
        const firstDate = draws[0]?.date ?? null;
        const lastDate = draws[draws.length - 1]?.date ?? null;

        // A validação de domínio oficial é aplicada ao loader de produção (CSV). Loaders
        // injetados de teste permanecem livres para fixtures reduzidas de infraestrutura;
        // os contratos de domínio são exercitados em testes próprios.
        if (loader === CsvLoader && sourceContext.eligibility === 'eligible') {
            if (canonicalLottery === 'loteca') {
                draws.forEach((draw, index) => validateSpecializedTrainingDraw(canonicalLottery, draw, index));
            } else {
                validateTrainingDatasetForLottery(canonicalLottery, draws);
            }
        }

        return {
            lottery: canonicalLottery,
            period: canonicalPeriod,
            referenceDate: PeriodContext.formatDate(resolvedReference),
            startDate: sourceContext.startDate
                ? PeriodContext.formatDate(sourceContext.startDate)
                : null,
            endDate: PeriodContext.formatDate(resolvedReference),
            sourceDraws,
            selectedDraws: draws.length,
            eligibility: sourceContext.eligibility,
            historyFirstDate: sourceContext.historyFirstDate,
            historyLastDate: sourceContext.historyLastDate,
            minimumAvailableDate: sourceContext.minimumAvailableDate,
            firstDate,
            lastDate,
            datasetHash: fingerprintDataset({ lottery: canonicalLottery, period: canonicalPeriod, referenceDate: PeriodContext.formatDate(resolvedReference), draws }),
            contestGaps,
            missingContestCount,
            sourceContestGaps: sourceDataQuality.missingContestRanges,
            sourceMissingContestCount: sourceDataQuality.missingContestCount,
            sourceUniqueContests: sourceDataQuality.uniqueContests,
            draws
        };
    }
}
