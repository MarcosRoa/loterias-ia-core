// ============================================
// CAMINHO: src/statistics/utils/Normalizer.ts
// DATA: 08/11/2026
// MOTIVO: Remover o recorte temporal paralelo e utilizar o contexto central também para históricos vazios.
// ============================================
// IMPLEMENTA:
// - Validação do alinhamento entre dados e datas.
// - Aplicação dos seis períodos canônicos pelo PeriodContext.
// - Preservação dos índices originais e metadados do recorte.
// - Tratamento consistente de histórico vazio quando há referência explícita.
// ============================================

import { PeriodContext } from '../../services/PeriodContext';
import { PeriodKey } from '../../ai/config/periods';

export interface NormalizedPeriodData {
    dadosFiltrados: number[][];
    datasFiltradas: string[];
    indicesSelecionados: number[];
    period: PeriodKey;
    referenceDate: Date;
    dataInicio: string | null;
    dataFim: string | null;
    totalDisponivel: number;
    totalFiltrado: number;
    eligibility: 'eligible' | 'insufficient-history' | 'insufficient-data';
    historyFirstDate: string | null;
    historyLastDate: string | null;
    requestedStartDate: string | null;
    minimumAvailableDate: string | null;
}

export class Normalizer {
    filterByPeriod(
        dados: number[][],
        datas: string[],
        period: string | number,
        referenceDate?: Date
    ): NormalizedPeriodData {
        if (!Array.isArray(dados) || !Array.isArray(datas)) {
            throw new Error('[Normalizer] Dados e datas precisam ser arrays.');
        }

        if (dados.length !== datas.length) {
            throw new Error(
                `[Normalizer] Histórico desalinhado: dados=${dados.length}, datas=${datas.length}.`
            );
        }

        // Estatísticas devem obedecer ao mesmo contrato estrito do CSV/runtime:
        // não tratar uma janela parcial como se cobrisse integralmente o período solicitado.
        const context = PeriodContext.build(datas, period, referenceDate, true);
        const indexes = context.selectedIndexes;

        return {
            dadosFiltrados: indexes.map(index => dados[index]),
            datasFiltradas: indexes.map(index => datas[index]),
            indicesSelecionados: [...indexes],
            period: context.period,
            referenceDate: context.referenceDate,
            dataInicio: context.firstDate,
            dataFim: context.lastDate,
            totalDisponivel: context.totalAvailable,
            totalFiltrado: context.totalSelected,
            eligibility: context.eligibility,
            historyFirstDate: context.historyFirstDate,
            historyLastDate: context.historyLastDate,
            requestedStartDate: context.startDate ? PeriodContext.formatDate(context.startDate) : null,
            minimumAvailableDate: context.minimumAvailableDate
        };
    }
}
