// ============================================
// CAMINHO: src/services/PeriodContext.ts
// DATA: 08/11/2026
// MOTIVO: Centralizar o recorte temporal e preservar a mesma referência em todos os módulos.
// ============================================
// IMPLEMENTA:
// - Conversão estrita das datas dos CSVs.
// - Normalização da data de referência para o dia civil.
// - Seleção inclusiva dos concursos dentro do período canônico.
// - Preservação dos índices originais dos registros.
// - Cálculo correto da primeira e da última data, mesmo com entrada fora de ordem.
// ============================================

import {
    normalizePeriod,
    getPeriodStartDate,
    PeriodKey
} from '../ai/config/periods';

export interface PeriodContextResult {
    period: PeriodKey;
    referenceDate: Date;
    startDate: Date | null;
    endDate: Date;
    totalAvailable: number;
    totalSelected: number;
    /** Elegibilidade temporal: distingue idade do histórico de ausência de registros. */
    eligibility: 'eligible' | 'insufficient-history' | 'insufficient-data';
    historyFirstDate: string | null;
    historyLastDate: string | null;
    /** Primeira data em que a janela integral poderá ser atendida, calculada do início real do CSV. */
    minimumAvailableDate: string | null;
    selectedIndexes: number[];
    firstDate: string | null;
    lastDate: string | null;
}

export class PeriodContext {
    /**
     * Converte uma data do CSV para Date local à meia-noite.
     * Formatos aceitos: DD/MM/AAAA e AAAA-MM-DD.
     */
    static parseDate(value: string): Date {
        const text = String(value ?? '').trim();
        const br = text.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
        const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);

        let day: number;
        let month: number;
        let year: number;

        if (br) {
            day = Number(br[1]);
            month = Number(br[2]);
            year = Number(br[3]);
        } else if (iso) {
            year = Number(iso[1]);
            month = Number(iso[2]);
            day = Number(iso[3]);
        } else {
            throw new Error(`[PeriodContext] Formato de data inválido: "${text}".`);
        }

        const date = new Date(year, month - 1, day, 0, 0, 0, 0);

        if (
            date.getFullYear() !== year ||
            date.getMonth() !== month - 1 ||
            date.getDate() !== day
        ) {
            throw new Error(`[PeriodContext] Data inexistente: "${text}".`);
        }

        return date;
    }

    /** Normaliza um Date válido para o dia civil local, sem manter horário. */
    static normalizeReferenceDate(value: Date): Date {
        if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
            throw new Error('[PeriodContext] Data de referência inválida.');
        }

        return new Date(
            value.getFullYear(),
            value.getMonth(),
            value.getDate(),
            0, 0, 0, 0
        );
    }

    /** Converte Date para YYYY-MM-DD sem conversão UTC. */
    static formatDate(date: Date): string {
        if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
            throw new Error('[PeriodContext] Não é possível formatar uma data inválida.');
        }

        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    }

    /**
     * Resolve a data de referência.
     * Se fornecida, ela prevalece sobre as datas do histórico.
     * Sem referência explícita, utiliza a maior data válida disponível.
     * Um histórico vazio somente é aceito quando a referência é explícita.
     */
    static resolveReferenceDate(
        dates: string[],
        referenceDate?: Date
    ): Date {
        if (referenceDate !== undefined) {
            return this.normalizeReferenceDate(referenceDate);
        }

        if (!Array.isArray(dates) || dates.length === 0) {
            throw new Error(
                '[PeriodContext] Histórico vazio: informe uma data de referência explícita.'
            );
        }

        let latest: Date | null = null;

        for (const value of dates) {
            const parsed = this.parseDate(value);
            if (!latest || parsed.getTime() > latest.getTime()) {
                latest = parsed;
            }
        }

        if (!latest) {
            throw new Error('[PeriodContext] Não foi possível determinar a última data.');
        }

        return latest;
    }

    /**
     * Calcula os índices dos concursos pertencentes ao período.
     * Por padrão exige cobertura integral da janela; somente fixtures/fluxos
     * legados explicitamente controlados podem desabilitar essa exigência.
     * Os limites inicial e final são inclusivos. Os índices mantêm a ordem
     * original dos arrays para que concursos, datas, números e extras continuem alinhados.
     */
    static build(
        dates: string[],
        periodValue: unknown,
        referenceDate?: Date,
        enforceHistoryCoverage = true
    ): PeriodContextResult {
        if (!Array.isArray(dates)) {
            throw new Error('[PeriodContext] O histórico de datas precisa ser um array.');
        }

        const period = normalizePeriod(periodValue);
        const resolvedReference = this.resolveReferenceDate(dates, referenceDate);
        const startDate = getPeriodStartDate(period, resolvedReference);
        const endDate = resolvedReference;
        const parsedDates = dates.map((value, index) => {
            try {
                return this.parseDate(value);
            } catch (error) {
                throw new Error(
                    `[PeriodContext] Data inválida no índice ${index}: ${String(value)}. ` +
                    `${error instanceof Error ? error.message : String(error)}`
                );
            }
        });

        const chronologicalDates = [...parsedDates].sort((a, b) => a.getTime() - b.getTime());
        const historyFirst = chronologicalDates[0] ?? null;
        const historyLast = chronologicalDates[chronologicalDates.length - 1] ?? null;
        const years = period === 'all' ? null : Number(period.slice(0, -1));
        let minimumAvailableDate: Date | null = null;
        if (historyFirst && years !== null) {
            const targetYear = historyFirst.getFullYear() + years;
            const targetMonth = historyFirst.getMonth();
            const targetDay = Math.min(historyFirst.getDate(), new Date(targetYear, targetMonth + 1, 0).getDate());
            minimumAvailableDate = new Date(targetYear, targetMonth, targetDay, 0, 0, 0, 0);
        }
        const windowStartsTooEarly = startDate !== null && historyFirst !== null && historyFirst.getTime() > startDate.getTime();
        const eligibility: PeriodContextResult['eligibility'] = parsedDates.length === 0
            ? 'insufficient-data'
            : enforceHistoryCoverage && windowStartsTooEarly
                ? 'insufficient-history'
                : 'eligible';
        const selectedIndexes: number[] = [];
        let firstSelected: Date | null = null;
        let lastSelected: Date | null = null;

        // Não transformar um histórico mais curto que a janela solicitada em um
        // período aparentemente completo contendo apenas todos os concursos existentes.
        if (eligibility === 'eligible') {
            parsedDates.forEach((date, index) => {
                const afterStart = startDate === null || date.getTime() >= startDate.getTime();
                const beforeEnd = date.getTime() <= endDate.getTime();
                if (!afterStart || !beforeEnd) return;
                selectedIndexes.push(index);
                if (!firstSelected || date.getTime() < firstSelected.getTime()) firstSelected = date;
                if (!lastSelected || date.getTime() > lastSelected.getTime()) lastSelected = date;
            });
        }

        return {
            period, referenceDate: resolvedReference, startDate, endDate,
            totalAvailable: dates.length, totalSelected: selectedIndexes.length,
            eligibility,
            historyFirstDate: historyFirst ? this.formatDate(historyFirst) : null,
            historyLastDate: historyLast ? this.formatDate(historyLast) : null,
            minimumAvailableDate: minimumAvailableDate ? this.formatDate(minimumAvailableDate) : null,
            selectedIndexes,
            firstDate: firstSelected ? this.formatDate(firstSelected) : null,
            lastDate: lastSelected ? this.formatDate(lastSelected) : null
        };
    }
}
