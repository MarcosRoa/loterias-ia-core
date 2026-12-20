// ============================================
// CAMINHO: src/ai/evaluation/PredictionEvidence.ts
// DATA: 11/11/2026
// MOTIVO: Substituir percentuais artificiais por um estado explícito de evidência preditiva validada.
// ============================================
// IMPLEMENTA:
// - Contrato de evidência preditiva proveniente de avaliação fora da amostra.
// - Estado inicial seguro quando ainda não existe avaliação confirmatória.
// - Campos de desempenho permanecem nulos até serem produzidos pelo monitor Walk-Forward.
// - Não calcula probabilidades nem presume vantagem sobre o acaso.
// ============================================

export type PredictionEvidenceStatus =
    | 'not_evaluated'
    | 'no_advantage_demonstrated'
    | 'advantage_demonstrated';

export interface PredictionEvidence {
    status: PredictionEvidenceStatus;
    evaluationMethod: 'none' | 'walk_forward';
    evaluatedForecasts: number;
    baselineId: string | null;
    meanHits: number | null;
    baselineMeanHits: number | null;
    lift: number | null;
    confidenceInterval95: { lower: number; upper: number } | null;
    adjustedPValue: number | null;
    reportId: string | null;
    message: string;
}

export const PREDICTION_NOT_EVALUATED_MESSAGE =
    'Desempenho preditivo ainda não medido fora da amostra.';

/**
 * Cria o único estado que um motor de geração pode declarar por conta própria.
 * Estados de vantagem exigem um relatório validado pelo processo de avaliação.
 */
export function createNotEvaluatedPredictionEvidence(): PredictionEvidence {
    return {
        status: 'not_evaluated',
        evaluationMethod: 'none',
        evaluatedForecasts: 0,
        baselineId: null,
        meanHits: null,
        baselineMeanHits: null,
        lift: null,
        confidenceInterval95: null,
        adjustedPValue: null,
        reportId: null,
        message: PREDICTION_NOT_EVALUATED_MESSAGE,
    };
}
