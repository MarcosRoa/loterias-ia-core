// CP-13 — INTEGRAÇÃO DAS DIMENSÕES AUXILIARES COMPARTILHADAS
// CAMINHO: src/ai/services/NumericalAuxiliaryDimensionEvaluator.ts
// DATA: 18/11/2026
// MOTIVO: Avaliar Time do Coração, trevos e Mês da Sorte sem misturá-los à métrica principal de dezenas.
// RESPONSABILIDADE: Reproduzir o serviço GameExtras em expanding-window, usando somente extras anteriores ao alvo.
// INTEGRAÇÕES: TrainingJobFactory; TrainingCampaign.EvaluationResult; GameExtras; RandomGenerator.
// CONTRATOS: A evidência auxiliar é independente e diagnóstica; nenhum score composto é criado.
// DEPENDÊNCIAS FUTURAS: Ratificação humana de eventual métrica auxiliar e integração com bundles por dimensão.
// RESTRIÇÕES: Não abre holdout, não treina pesos principais, não aprova campanhas e não publica artefatos.
// ============================================================

import { GameExtras } from './GameExtras';
import { EngineLearningBridge } from './EngineLearningBridge';
import { RandomGenerator } from './RandomGenerator';
import { TrainingDraw } from './TrainingDatasetFactory';
import { TrainingContext } from './TrainingCampaign';
import { getNumericalLotteryContract } from './NumericalLotteryContracts';

export interface AuxiliaryDimensionEvidence {
    contest: number;
    date: string;
    dimension: 'timeCoracao' | 'trevos' | 'mesSorte';
    predicted: string | number | readonly number[];
    actual: string | number | readonly number[];
    hits: number;
}

function stableSeed(context: TrainingContext, target: TrainingDraw): number {
    const input = `${context.engine}|${context.lottery}|${context.period}|${target.contest}|${target.date}`;
    let hash = 2166136261;
    for (let index = 0; index < input.length; index += 1) {
        hash ^= input.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
}

/**
 * Calcula previsões auxiliares com a mesma implementação usada por BaseEngine.adicionarExtras.
 * O resultado-alvo só é acrescentado ao histórico depois de todas as dimensões daquele alvo serem previstas.
 */
export function evaluateAuxiliaryDimensions(
    context: TrainingContext,
    trainingDraws: readonly TrainingDraw[],
    validationDraws: readonly TrainingDraw[]
): AuxiliaryDimensionEvidence[] {
    const contract = getNumericalLotteryContract(context.lottery);
    if (!Array.isArray(trainingDraws) || !Array.isArray(validationDraws) || validationDraws.length === 0) {
        throw new Error('[NumericalAuxiliaryDimensionEvaluator] Segmentos inválidos ou validação vazia.');
    }
    if (contract.auxiliaryDimensions.length === 0) return [];

    const history = trainingDraws.map(draw => ({ ...draw, numbers: [...draw.numbers] }));
    const evidence: AuxiliaryDimensionEvidence[] = [];

    for (const target of validationDraws) {
        const seed = stableSeed(context, target);
        const extras = new GameExtras(new RandomGenerator(seed));

        if (contract.auxiliaryDimensions.includes('timeCoracao')) {
            const actual = target.extras;
            if (typeof actual !== 'string' || !actual.trim()) {
                throw new Error(`[NumericalAuxiliaryDimensionEvaluator] Time do Coração inválido no concurso ${target.contest}.`);
            }
            const times = history.map(item => item.extras).filter((value): value is string => typeof value === 'string' && Boolean(value.trim()));
            if (times.length === 0) throw new Error('[NumericalAuxiliaryDimensionEvaluator] Histórico de Time do Coração vazio.');
            const predicted = extras.gerarTime(seed, times);
            if (!predicted) throw new Error(`[NumericalAuxiliaryDimensionEvaluator] Não foi possível prever Time do Coração para ${target.contest}.`);
            evidence.push({ contest: target.contest, date: target.date, dimension: 'timeCoracao', predicted, actual, hits: predicted === actual ? 1 : 0 });
        }

        if (contract.auxiliaryDimensions.includes('trevos')) {
            const actualTrevos = (target.extras as { trevos?: unknown } | null)?.trevos;
            if (!Array.isArray(actualTrevos) || actualTrevos.length !== 2 || actualTrevos.some(value => !Number.isInteger(value) || value < 1 || value > 6)) {
                throw new Error(`[NumericalAuxiliaryDimensionEvaluator] Trevos inválidos no concurso ${target.contest}.`);
            }
            const historyTrevos = history.map(item => item.extras).filter((value): value is { trevos: number[] } => Boolean(value && typeof value === 'object' && Array.isArray((value as { trevos?: unknown }).trevos)));
            if (historyTrevos.length === 0) throw new Error('[NumericalAuxiliaryDimensionEvaluator] Histórico de trevos vazio.');
            const predicted = new EngineLearningBridge().selecionarTrevosMilionaria(
                historyTrevos,
                seed,
                { loteria: 'milionaria', period: context.period, engine: context.engine }
            );
            if (predicted.length !== 2) throw new Error(`[NumericalAuxiliaryDimensionEvaluator] Previsão de trevos incompleta para ${target.contest}.`);
            const actual = [...actualTrevos] as number[];
            const hits = predicted.filter(value => actual.includes(value)).length;
            evidence.push({ contest: target.contest, date: target.date, dimension: 'trevos', predicted, actual, hits });
        }

        if (contract.auxiliaryDimensions.includes('mesSorte')) {
            const actual = target.extras;
            if (!Number.isInteger(actual) || (actual as number) < 1 || (actual as number) > 12) {
                throw new Error(`[NumericalAuxiliaryDimensionEvaluator] Mês da Sorte inválido no concurso ${target.contest}.`);
            }
            const months = history.map(item => item.extras).filter((value): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 12);
            if (months.length === 0) throw new Error('[NumericalAuxiliaryDimensionEvaluator] Histórico de Mês da Sorte vazio.');
            const predicted = extras.gerarMes(seed, months);
            if (predicted === null) throw new Error(`[NumericalAuxiliaryDimensionEvaluator] Não foi possível prever Mês da Sorte para ${target.contest}.`);
            evidence.push({ contest: target.contest, date: target.date, dimension: 'mesSorte', predicted, actual: actual as number, hits: predicted === actual ? 1 : 0 });
        }

        history.push({ ...target, numbers: [...target.numbers] });
    }

    return evidence;
}
