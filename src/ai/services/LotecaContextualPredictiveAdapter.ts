// CAMINHO: src/ai/services/LotecaContextualPredictiveAdapter.ts
// DATA: 18/11/2026
// MOTIVO: Conectar a Loteca contextual ao walk-forward especializado com um baseline empírico reproduzível.
// RESPONSABILIDADE: Ajustar distribuições 1/X/2 usando exclusivamente rodadas anteriores, com contexto de competição/temporada e desempenho mandante/visitante.
// INTEGRAÇÕES: LotecaContextualAnalytics; SpecializedLotteryContracts; walk-forward contextual da Loteca.
// CONTRATOS: 14 partidas ordenadas; 1=vitória do mandante, 0=empate, 2=vitória do visitante; alvo contém metadados, nunca resultados.
// LIMITAÇÕES: É um baseline contextual empírico, não um modelo esportivo completo nem probabilidade calibrada; não usa odds, escalações, lesões ou dados externos.
// RESTRIÇÕES: Não registra suporte no TrainingAdapterRegistry; não cria perfil/campanha; não abre holdout; não aprova, publica ou ativa pesos.

import { createHash } from 'node:crypto';
import {
    LotecaContextWalkForwardOptions,
    LotecaHistoricalRound,
    LotecaOutcome,
    LotecaRoundMetadata,
    LotecaWalkForwardContext
} from './LotecaContextualAnalytics';

export interface LotecaContextualPredictiveConfig {
    /** Quantidade mínima de rodadas anteriores exigida pelo walk-forward. */
    minTrainingRounds: number;
    /** Suavização aditiva aplicada separadamente às três classes 1/X/2. */
    smoothingAlpha: number;
    /** Pesos explícitos das fontes; fontes sem histórico são omitidas e os pesos restantes são renormalizados. */
    sourceWeights: {
        global: number;
        competitionSeason: number;
        homeParticipant: number;
        awayParticipant: number;
    };
}

export type LotecaOutcomeCounts = [number, number, number];

export interface LotecaContextualPredictiveModel {
    schemaVersion: 'loteca-contextual-empirical-v1';
    trainedRoundCount: number;
    trainedMatchCount: number;
    global: LotecaOutcomeCounts;
    byCompetitionSeason: Record<string, LotecaOutcomeCounts>;
    byHomeParticipant: Record<string, LotecaOutcomeCounts>;
    byAwayParticipant: Record<string, LotecaOutcomeCounts>;
}

const OUTCOMES: readonly LotecaOutcome[] = [0, 1, 2];

function assertPositiveInteger(value: number, label: string): void {
    if (!Number.isInteger(value) || value < 1) throw new Error(`[LotecaContextualPredictiveAdapter] ${label} deve ser inteiro positivo.`);
}

function assertConfig(config: LotecaContextualPredictiveConfig): void {
    assertPositiveInteger(config?.minTrainingRounds, 'minTrainingRounds');
    if (!Number.isFinite(config.smoothingAlpha) || config.smoothingAlpha <= 0) {
        throw new Error('[LotecaContextualPredictiveAdapter] smoothingAlpha deve ser finito e maior que zero.');
    }
    const weights = config.sourceWeights;
    const keys: Array<keyof LotecaContextualPredictiveConfig['sourceWeights']> = [
        'global', 'competitionSeason', 'homeParticipant', 'awayParticipant'
    ];
    if (!weights || keys.some(key => !Number.isFinite(weights[key]) || weights[key] < 0) ||
        keys.every(key => weights[key] === 0)) {
        throw new Error('[LotecaContextualPredictiveAdapter] Os quatro pesos de fonte devem ser explícitos, finitos, não negativos e com soma positiva.');
    }
}

function competitionKey(competitionId: string, season: string): string {
    return JSON.stringify([competitionId, season]);
}

function participantKey(competitionId: string, season: string, participantId: string): string {
    return JSON.stringify([competitionId, season, participantId]);
}

function add(counts: LotecaOutcomeCounts, outcome: number): void {
    if (!OUTCOMES.includes(outcome as LotecaOutcome)) throw new Error('[LotecaContextualPredictiveAdapter] Resultado histórico fora de 1/X/2.');
    counts[outcome] += 1;
}

function validateHistoricalRound(round: LotecaHistoricalRound, index: number): void {
    if (!round || !Number.isInteger(round.contest) || round.contest < 1 ||
        typeof round.date !== 'string' || !round.date || !Number.isFinite(round.timestamp) ||
        !Array.isArray(round.matches) || round.matches.length !== 14) {
        throw new Error(`[LotecaContextualPredictiveAdapter] Rodada histórica inválida no índice ${index}.`);
    }
    round.matches.forEach((match, matchIndex) => {
        if (!match || match.contest !== round.contest || match.roundDate !== round.date ||
            match.position !== matchIndex + 1 || !OUTCOMES.includes(match.outcome) ||
            !match.competitionId || !match.season || !match.homeParticipantId || !match.awayParticipantId ||
            match.homeParticipantId === match.awayParticipantId) {
            throw new Error(`[LotecaContextualPredictiveAdapter] Partida inválida na rodada ${round.contest}, posição ${matchIndex + 1}.`);
        }
    });
}

function validateTarget(target: LotecaRoundMetadata, context: LotecaWalkForwardContext): void {
    if (!target || target.contest !== context.contest || target.date !== context.date ||
        !Array.isArray(target.fixtures) || target.fixtures.length !== 14) {
        throw new Error('[LotecaContextualPredictiveAdapter] Metadados do alvo divergem do contexto ou não contêm 14 partidas.');
    }
    target.fixtures.forEach((fixture, index) => {
        if (!fixture || fixture.position !== index + 1 || !fixture.competitionId || !fixture.season ||
            !fixture.homeParticipantId || !fixture.awayParticipantId ||
            fixture.homeParticipantId === fixture.awayParticipantId || 'outcome' in fixture) {
            throw new Error(`[LotecaContextualPredictiveAdapter] Metadado inválido ou com resultado na partida ${index + 1}.`);
        }
    });
}

function smoothed(counts: LotecaOutcomeCounts, alpha: number): [number, number, number] {
    const total = counts[0] + counts[1] + counts[2] + 3 * alpha;
    return [
        (counts[0] + alpha) / total,
        (counts[1] + alpha) / total,
        (counts[2] + alpha) / total
    ];
}

function fingerprint(model: LotecaContextualPredictiveModel): string {
    const canonical = {
        schemaVersion: model.schemaVersion,
        trainedRoundCount: model.trainedRoundCount,
        trainedMatchCount: model.trainedMatchCount,
        global: model.global,
        byCompetitionSeason: Object.fromEntries(Object.entries(model.byCompetitionSeason).sort(([a], [b]) => a.localeCompare(b))),
        byHomeParticipant: Object.fromEntries(Object.entries(model.byHomeParticipant).sort(([a], [b]) => a.localeCompare(b))),
        byAwayParticipant: Object.fromEntries(Object.entries(model.byAwayParticipant).sort(([a], [b]) => a.localeCompare(b)))
    };
    return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/** Cria callbacks plugáveis no walk-forward contextual existente; não registra suporte de engine. */
export function createLotecaContextualPredictiveOptions(
    config: LotecaContextualPredictiveConfig
): LotecaContextWalkForwardOptions<LotecaContextualPredictiveModel> {
    assertConfig(config);
    const minTrainingRounds = config.minTrainingRounds;
    const smoothingAlpha = config.smoothingAlpha;
    const weights = Object.freeze({ ...config.sourceWeights });

    return {
        minTrainingRounds,
        fit: (history, _context) => {
            if (history.length < minTrainingRounds) {
                throw new Error(`[LotecaContextualPredictiveAdapter] Histórico insuficiente: ${history.length}; mínimo ${minTrainingRounds}.`);
            }
            const model: LotecaContextualPredictiveModel = {
                schemaVersion: 'loteca-contextual-empirical-v1',
                trainedRoundCount: history.length,
                trainedMatchCount: 0,
                global: [0, 0, 0],
                byCompetitionSeason: {},
                byHomeParticipant: {},
                byAwayParticipant: {}
            };

            history.forEach((round, index) => {
                validateHistoricalRound(round, index);
                for (const match of round.matches) {
                    add(model.global, match.outcome);
                    const compKey = competitionKey(match.competitionId, match.season);
                    const homeKey = participantKey(match.competitionId, match.season, match.homeParticipantId);
                    const awayKey = participantKey(match.competitionId, match.season, match.awayParticipantId);
                    model.byCompetitionSeason[compKey] ??= [0, 0, 0];
                    model.byHomeParticipant[homeKey] ??= [0, 0, 0];
                    model.byAwayParticipant[awayKey] ??= [0, 0, 0];
                    add(model.byCompetitionSeason[compKey], match.outcome);
                    // O resultado 1/X/2 mantém a orientação da partida, inclusive para o histórico do visitante.
                    add(model.byHomeParticipant[homeKey], match.outcome);
                    add(model.byAwayParticipant[awayKey], match.outcome);
                    model.trainedMatchCount += 1;
                }
            });
            if (model.trainedMatchCount !== history.length * 14) {
                throw new Error('[LotecaContextualPredictiveAdapter] Contagem de partidas treinadas inconsistente.');
            }
            return model;
        },
        predict: (history, target, model, context) => {
            if (model.schemaVersion !== 'loteca-contextual-empirical-v1' ||
                model.trainedRoundCount !== history.length || model.trainedMatchCount !== history.length * 14) {
                throw new Error('[LotecaContextualPredictiveAdapter] Modelo não corresponde exatamente ao histórico recebido.');
            }
            validateTarget(target, context);
            return target.fixtures.map(fixture => {
                const sources: Array<{ counts: LotecaOutcomeCounts; weight: number }> = [
                    { counts: model.global, weight: weights.global }
                ];
                const comp = model.byCompetitionSeason[competitionKey(fixture.competitionId, fixture.season)];
                const home = model.byHomeParticipant[participantKey(fixture.competitionId, fixture.season, fixture.homeParticipantId)];
                const away = model.byAwayParticipant[participantKey(fixture.competitionId, fixture.season, fixture.awayParticipantId)];
                if (comp && weights.competitionSeason > 0) sources.push({ counts: comp, weight: weights.competitionSeason });
                if (home && weights.homeParticipant > 0) sources.push({ counts: home, weight: weights.homeParticipant });
                if (away && weights.awayParticipant > 0) sources.push({ counts: away, weight: weights.awayParticipant });
                const totalWeight = sources.reduce((sum, source) => sum + source.weight, 0);
                if (!(totalWeight > 0)) throw new Error('[LotecaContextualPredictiveAdapter] Nenhuma fonte contextual utilizável para a partida.');
                const probabilities: [number, number, number] = [0, 0, 0];
                for (const source of sources) {
                    const distribution = smoothed(source.counts, smoothingAlpha);
                    for (let outcome = 0; outcome < 3; outcome += 1) {
                        probabilities[outcome] += distribution[outcome] * source.weight / totalWeight;
                    }
                }
                // Desempate determinístico pela ordem canônica 0, 1, 2.
                return [0, 1, 2].sort((a, b) => probabilities[b] - probabilities[a] || a - b)[0];
            });
        },
        fingerprintModel: fingerprint
    };
}
