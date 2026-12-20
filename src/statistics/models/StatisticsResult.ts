/** CP31-PROD-02 | Erros de estatísticas identificáveis. */
// ============================================
// CAMINHO: src/statistics/models/StatisticsResult.ts
// ============================================
// TIPOS PARA RESULTADOS DE ESTATÍSTICAS 03/09/2026
// ============================================

export interface StatisticsResult {
    success: boolean;
    totalDraws?: number;
    filteredDraws?: number;
    dataInicio?: string;
    dataFim?: string;
    maisSorteados?: { numero: number; quantidade: number }[];
    menosSorteados?: { numero: number; quantidade: number }[];
    duplas?: { dupla: number[]; quantidade: number }[];
    triplas?: { tripla: number[]; quantidade: number }[];
    atraso?: { numero: number; atraso: number }[];
    tendencia?: { numero: number; quantidade: number }[];
    entropia?: number;
    distribuicao?: { faixa: string; quantidade: number; percentual: number }[];
    grupos?: { grupo: string; quantidade: number; percentual: number }[];
    paridade?: { pares: number; impares: number; quantidade: number }[];
    sequencias?: { inicio: number; fim: number; quantidade: number }[];
    columns?: number[][];
    elementosExtras?: { nome: string; quantidade: number }[];
    nomeElemento?: string;  // ✅ ADICIONAR ESTA LINHA
    timemania?: any;
    trevos?: any;
    error?: string;
    errorCode?: string;
    periodAvailability?: {
        status: 'insufficient-history' | 'insufficient-data';
        period: string;
        requestedStartDate: string | null;
        historyFirstDate: string | null;
        historyLastDate: string | null;
        minimumAvailableDate: string | null;
    };
}

export interface LotteryContext {
    concursos: number[];
    dados: number[][];
    datas: string[];
    dadosExtras?: any[];
    config: {
        maxNumero: number;
        incluirZero: boolean;
        numerosPadrao: number;
    };
}
