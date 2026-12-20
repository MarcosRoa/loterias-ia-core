// CAMINHO: src/ai/services/LotecaContextualAnalytics.ts
// DATA: 18/11/2026
// MOTIVO: Preparar análise estatística e walk-forward da Loteca respeitando variações de competição, temporada e participantes.
// RESPONSABILIDADE: Validar metadados externos por partida, enriquecer resultados históricos, produzir estatísticas descritivas contextuais e oferecer protocolo temporal com callbacks explícitos.
// INTEGRAÇÕES: TrainingDraw; SpecializedLotteryContracts; futura camada esportiva específica e provedores de metadados de partidas.
// CONTRATOS: Cada concurso contém 14 partidas ordenadas; 1=vitória do mandante, 0=empate, 2=vitória do visitante; metadados de alvo nunca incluem resultado.
// DEPENDÊNCIAS FUTURAS: Fonte confiável de calendário, competição, temporada, participantes e mando; modelos esportivos e baselines precisam de especificação e validação próprias.
// RESTRIÇÕES: Não infere competição, clubes, seleções, temporada ou mando a partir do resultado; não usa dados futuros; não cria palpites, perfis, campanhas, aprovação, publicação ou ativação.

import { createHash } from 'node:crypto';
import type { TrainingDraw } from './TrainingDatasetFactory';
import { validateLotecaOutcomes, evaluateLotecaRound } from './SpecializedLotteryContracts';

export type LotecaOutcome = 0 | 1 | 2;
export type LotecaCompetitionKind = 'domestic-club' | 'international-club' | 'national-team' | 'other';
export type LotecaParticipantKind = 'club' | 'national-team';

export interface LotecaFixtureMetadata {
    position: number;
    matchId: string;
    competitionId: string;
    competitionName: string;
    competitionKind: LotecaCompetitionKind;
    season: string;
    matchDate: string;
    homeParticipantId: string;
    homeParticipantName: string;
    homeParticipantKind: LotecaParticipantKind;
    awayParticipantId: string;
    awayParticipantName: string;
    awayParticipantKind: LotecaParticipantKind;
    neutralVenue?: boolean;
    stage?: string;
}

/** Metadados sem resultados; podem ser usados para descrever o concurso-alvo sem vazamento. */
export interface LotecaRoundMetadata {
    contest: number;
    date: string;
    fixtures: readonly LotecaFixtureMetadata[];
}

export interface LotecaHistoricalMatch extends LotecaFixtureMetadata {
    contest: number;
    roundDate: string;
    outcome: LotecaOutcome;
}

export interface LotecaHistoricalRound {
    contest: number;
    date: string;
    timestamp: number;
    matches: readonly LotecaHistoricalMatch[];
}

export interface LotecaOutcomeCounts {
    homeWin: number;
    draw: number;
    awayWin: number;
    total: number;
}

export interface LotecaOutcomeRates extends LotecaOutcomeCounts {
    homeWinRate: number;
    drawRate: number;
    awayWinRate: number;
}

export interface LotecaParticipantStats {
    competitionId: string;
    competitionName: string;
    competitionKind: LotecaCompetitionKind;
    season: string;
    participantId: string;
    participantName: string;
    participantKind: LotecaParticipantKind;
    appearances: number;
    homeAppearances: number;
    awayAppearances: number;
    wins: number;
    draws: number;
    losses: number;
    points: number;
    pointsPerMatch: number;
}

export interface LotecaContextualAnalyticsReport {
    sourceRounds: number;
    sourceMatches: number;
    metadataRounds: number;
    metadataMatches: number;
    metadataCoverageRate: number;
    overall: LotecaOutcomeRates;
    byCompetitionSeason: Array<{
        competitionId: string;
        competitionName: string;
        competitionKind: LotecaCompetitionKind;
        season: string;
        outcomes: LotecaOutcomeRates;
    }>;
    participants: LotecaParticipantStats[];
    limitations: string[];
}

export interface LotecaWalkForwardContext {
    lottery: 'loteca';
    contest: number;
    date: string;
    index: number;
}

export interface LotecaContextWalkForwardOptions<TModel> {
    minTrainingRounds: number;
    fit(history: readonly LotecaHistoricalRound[], context: LotecaWalkForwardContext): TModel;
    predict(
        history: readonly LotecaHistoricalRound[],
        target: LotecaRoundMetadata,
        model: TModel,
        context: LotecaWalkForwardContext
    ): readonly number[];
    fingerprintModel(model: TModel): string;
}

export interface LotecaContextWalkForwardSummary<TModel> {
    lottery: 'loteca';
    evaluatedRounds: number;
    meanHitsPerRound: number;
    meanHitRatePerMatch: number;
    totalHits: number;
    scores: number[];
    modelFingerprints: string[];
    evaluatedContestIds: string[];
    holdoutOpened: false;
    lastModel: TModel | null;
}

const COMPETITION_KINDS: readonly LotecaCompetitionKind[] = [
    'domestic-club', 'international-club', 'national-team', 'other'
];
const PARTICIPANT_KINDS: readonly LotecaParticipantKind[] = ['club', 'national-team'];

function requiredText(value: unknown, label: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`[Loteca] ${label} é obrigatório.`);
    return value.trim();
}

function validDate(value: string, label: string): string {
    const normalized = requiredText(value, label);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) throw new Error(`[Loteca] ${label} deve usar YYYY-MM-DD.`);
    const date = new Date(`${normalized}T00:00:00.000Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== normalized) {
        throw new Error(`[Loteca] ${label} é inválida: ${normalized}.`);
    }
    return normalized;
}

function validateFixture(fixture: LotecaFixtureMetadata, expectedPosition: number, roundDate: string): void {
    if (!fixture || fixture.position !== expectedPosition) {
        throw new Error(`[Loteca] A partida na posição ${expectedPosition} deve preservar essa posição no metadado.`);
    }
    requiredText(fixture.matchId, `matchId da partida ${expectedPosition}`);
    requiredText(fixture.competitionId, `competitionId da partida ${expectedPosition}`);
    requiredText(fixture.competitionName, `competitionName da partida ${expectedPosition}`);
    requiredText(fixture.season, `season da partida ${expectedPosition}`);
    const matchDate = validDate(fixture.matchDate, `matchDate da partida ${expectedPosition}`);
    if (matchDate > roundDate) throw new Error(`[Loteca] Partida ${expectedPosition} posterior à data do concurso.`);
    if (!COMPETITION_KINDS.includes(fixture.competitionKind)) throw new Error(`[Loteca] competitionKind inválido na partida ${expectedPosition}.`);
    if (!PARTICIPANT_KINDS.includes(fixture.homeParticipantKind) || !PARTICIPANT_KINDS.includes(fixture.awayParticipantKind)) {
        throw new Error(`[Loteca] Tipo de participante inválido na partida ${expectedPosition}.`);
    }
    requiredText(fixture.homeParticipantId, `homeParticipantId da partida ${expectedPosition}`);
    requiredText(fixture.homeParticipantName, `homeParticipantName da partida ${expectedPosition}`);
    requiredText(fixture.awayParticipantId, `awayParticipantId da partida ${expectedPosition}`);
    requiredText(fixture.awayParticipantName, `awayParticipantName da partida ${expectedPosition}`);
    if (fixture.homeParticipantId === fixture.awayParticipantId) throw new Error(`[Loteca] Participantes iguais na partida ${expectedPosition}.`);
    if (fixture.neutralVenue !== undefined && typeof fixture.neutralVenue !== 'boolean') throw new Error(`[Loteca] neutralVenue inválido na partida ${expectedPosition}.`);
    if (fixture.stage !== undefined) requiredText(fixture.stage, `stage da partida ${expectedPosition}`);
}

function validateRoundMetadata(metadata: LotecaRoundMetadata): void {
    if (!metadata || !Number.isInteger(metadata.contest) || metadata.contest < 1) throw new Error('[Loteca] Concurso inválido nos metadados.');
    const date = validDate(metadata.date, `data do concurso ${metadata.contest}`);
    if (!Array.isArray(metadata.fixtures) || metadata.fixtures.length !== 14) throw new Error(`[Loteca] Concurso ${metadata.contest} deve ter exatamente 14 partidas nos metadados.`);
    const ids = new Set<string>();
    metadata.fixtures.forEach((fixture, index) => {
        validateFixture(fixture, index + 1, date);
        if (ids.has(fixture.matchId)) throw new Error(`[Loteca] matchId duplicado no concurso ${metadata.contest}: ${fixture.matchId}.`);
        ids.add(fixture.matchId);
    });
}

function emptyCounts(): LotecaOutcomeCounts {
    return { homeWin: 0, draw: 0, awayWin: 0, total: 0 };
}

function addOutcome(counts: LotecaOutcomeCounts, outcome: LotecaOutcome): void {
    if (outcome === 1) counts.homeWin += 1;
    else if (outcome === 0) counts.draw += 1;
    else counts.awayWin += 1;
    counts.total += 1;
}

function rates(counts: LotecaOutcomeCounts): LotecaOutcomeRates {
    const denominator = counts.total || 1;
    return {
        ...counts,
        homeWinRate: counts.homeWin / denominator,
        drawRate: counts.draw / denominator,
        awayWinRate: counts.awayWin / denominator
    };
}

/** Junta o CSV de resultados a um sidecar explícito; nenhuma informação esportiva é inferida. */
export function buildLotecaHistoricalRounds(
    draws: readonly TrainingDraw[],
    metadata: readonly LotecaRoundMetadata[]
): LotecaHistoricalRound[] {
    if (!draws || draws.length === 0) throw new Error('[Loteca] Histórico de resultados vazio.');
    if (!metadata || metadata.length !== draws.length) throw new Error('[Loteca] Deve existir um registro de metadados para cada concurso do histórico.');
    const metadataByKey = new Map<string, LotecaRoundMetadata>();
    for (const item of metadata) {
        validateRoundMetadata(item);
        const key = `${item.contest}|${item.date}`;
        if (metadataByKey.has(key)) throw new Error(`[Loteca] Metadados duplicados para ${key}.`);
        metadataByKey.set(key, item);
    }
    const seen = new Set<string>();
    let previousTimestamp = -Infinity;
    const rounds = draws.map(draw => {
        if (!draw || !Number.isInteger(draw.contest) || draw.contest < 1 || !Number.isFinite(draw.timestamp)) throw new Error('[Loteca] Registro de resultado inválido.');
        if (draw.timestamp < previousTimestamp) throw new Error('[Loteca] Histórico de resultados fora da ordem cronológica.');
        previousTimestamp = draw.timestamp;
        if (draw.drawNumber !== undefined) throw new Error('[Loteca] drawNumber não pertence ao contrato da Loteca.');
        validateLotecaOutcomes(draw.numbers, `[Loteca] concurso ${draw.contest}`);
        const date = validDate(draw.date, `data do concurso ${draw.contest}`);
        const key = `${draw.contest}|${date}`;
        if (seen.has(key)) throw new Error(`[Loteca] Concurso duplicado: ${key}.`);
        seen.add(key);
        const roundMetadata = metadataByKey.get(key);
        if (!roundMetadata) throw new Error(`[Loteca] Metadados ausentes para o concurso ${key}.`);
        return {
            contest: draw.contest,
            date,
            timestamp: draw.timestamp,
            matches: roundMetadata.fixtures.map((fixture, index) => ({
                ...fixture,
                contest: draw.contest,
                roundDate: date,
                outcome: draw.numbers[index] as LotecaOutcome
            }))
        };
    });
    if (metadataByKey.size !== seen.size) throw new Error('[Loteca] Existem metadados sem concurso correspondente no dataset.');
    return rounds;
}

/** Estatística descritiva; quando o sidecar não existe, reporta somente os resultados globais. */
export function analyzeLotecaHistory(
    draws: readonly TrainingDraw[],
    metadata: readonly LotecaRoundMetadata[] = []
): LotecaContextualAnalyticsReport {
    if (!draws || draws.length === 0) throw new Error('[Loteca] Histórico vazio para análise.');
    const overallCounts = emptyCounts();
    let sourceMatches = 0;
    for (const draw of draws) {
        validateLotecaOutcomes(draw.numbers, `[Loteca] concurso ${draw.contest}`);
        draw.numbers.forEach(value => { addOutcome(overallCounts, value as LotecaOutcome); sourceMatches += 1; });
    }
    const rounds = metadata.length ? buildLotecaHistoricalRounds(draws, metadata) : [];
    const competitionMap = new Map<string, { competitionId: string; competitionName: string; competitionKind: LotecaCompetitionKind; season: string; outcomes: LotecaOutcomeCounts }>();
    const participantMap = new Map<string, LotecaParticipantStats>();
    const ensureParticipant = (match: LotecaHistoricalMatch, side: 'home' | 'away'): LotecaParticipantStats => {
        const id = side === 'home' ? match.homeParticipantId : match.awayParticipantId;
        const name = side === 'home' ? match.homeParticipantName : match.awayParticipantName;
        const kind = side === 'home' ? match.homeParticipantKind : match.awayParticipantKind;
        const key = `${match.competitionId}|${match.season}|${id}`;
        const current = participantMap.get(key);
        if (current) {
            if (current.participantName !== name || current.participantKind !== kind) throw new Error(`[Loteca] Identidade de participante divergente para ${id}.`);
            return current;
        }
        const created: LotecaParticipantStats = {
            competitionId: match.competitionId, competitionName: match.competitionName,
            competitionKind: match.competitionKind, season: match.season,
            participantId: id, participantName: name, participantKind: kind,
            appearances: 0, homeAppearances: 0, awayAppearances: 0,
            wins: 0, draws: 0, losses: 0, points: 0, pointsPerMatch: 0
        };
        participantMap.set(key, created);
        return created;
    };
    for (const round of rounds) {
        for (const match of round.matches) {
            const key = `${match.competitionId}|${match.season}`;
            let group = competitionMap.get(key);
            if (!group) {
                group = {
                    competitionId: match.competitionId,
                    competitionName: match.competitionName,
                    competitionKind: match.competitionKind,
                    season: match.season,
                    outcomes: emptyCounts()
                };
                competitionMap.set(key, group);
            } else if (group.competitionName !== match.competitionName || group.competitionKind !== match.competitionKind) {
                throw new Error(`[Loteca] Metadados divergentes para competição ${match.competitionId}.`);
            }
            addOutcome(group.outcomes, match.outcome);
            const home = ensureParticipant(match, 'home');
            const away = ensureParticipant(match, 'away');
            home.appearances += 1; home.homeAppearances += 1;
            away.appearances += 1; away.awayAppearances += 1;
            if (match.outcome === 1) { home.wins += 1; home.points += 3; away.losses += 1; }
            else if (match.outcome === 0) { home.draws += 1; home.points += 1; away.draws += 1; away.points += 1; }
            else { away.wins += 1; away.points += 3; home.losses += 1; }
        }
    }
    const participants = [...participantMap.values()].map(item => ({
        ...item,
        pointsPerMatch: item.appearances ? item.points / item.appearances : 0
    })).sort((a, b) => a.competitionId.localeCompare(b.competitionId) || a.season.localeCompare(b.season) || a.participantId.localeCompare(b.participantId));
    const metadataMatches = rounds.reduce((sum, round) => sum + round.matches.length, 0);
    const coverage = metadataMatches / sourceMatches;
    const limitations: string[] = [];
    if (!metadata.length) limitations.push('O CSV histórico atual contém resultados 1/X/2, mas não fornece competição, temporada, participantes ou metadados das partidas.');
    if (metadata.length && metadata.length !== draws.length) limitations.push('A cobertura contextual parcial não é aceita: o enriquecimento exige sidecar completo para o recorte analisado.');
    limitations.push('As frequências e estatísticas de participantes são descritivas; não constituem probabilidade calibrada nem baseline confirmatório.');
    limitations.push('Nenhuma distinção de competição ou participante é inferida quando os metadados não são fornecidos.');
    return {
        sourceRounds: draws.length,
        sourceMatches,
        metadataRounds: rounds.length,
        metadataMatches,
        metadataCoverageRate: coverage,
        overall: rates(overallCounts),
        byCompetitionSeason: [...competitionMap.values()].map(item => ({ ...item, outcomes: rates(item.outcomes) }))
            .sort((a, b) => a.competitionId.localeCompare(b.competitionId) || a.season.localeCompare(b.season)),
        participants,
        limitations
    };
}

function assertFingerprint(value: string): string {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/i.test(value)) throw new Error('[Loteca] fingerprintModel deve retornar SHA-256 hexadecimal.');
    return value.toLowerCase();
}

/** Walk-forward contextual: o fit recebe somente rodadas anteriores; predict recebe metadados do alvo sem outcomes. */
export function runLotecaContextWalkForward<TModel>(
    rounds: readonly LotecaHistoricalRound[],
    options: LotecaContextWalkForwardOptions<TModel>
): LotecaContextWalkForwardSummary<TModel> {
    if (!Number.isInteger(options?.minTrainingRounds) || options.minTrainingRounds < 1) throw new Error('[Loteca] minTrainingRounds deve ser inteiro positivo.');
    if (typeof options.fit !== 'function' || typeof options.predict !== 'function' || typeof options.fingerprintModel !== 'function') throw new Error('[Loteca] fit, predict e fingerprintModel são obrigatórios.');
    if (!rounds || rounds.length <= options.minTrainingRounds) throw new Error('[Loteca] Histórico insuficiente para walk-forward.');
    let previous = -Infinity;
    const seen = new Set<string>();
    rounds.forEach(round => {
        if (!Number.isFinite(round.timestamp) || round.timestamp < previous) throw new Error('[Loteca] Rodadas fora da ordem cronológica.');
        previous = round.timestamp;
        const key = `${round.contest}|${round.date}`;
        if (seen.has(key)) throw new Error(`[Loteca] Concurso duplicado: ${key}.`);
        seen.add(key);
        if (!Array.isArray(round.matches) || round.matches.length !== 14) throw new Error(`[Loteca] Rodada ${key} não possui 14 partidas.`);
        round.matches.forEach((match, index) => {
            if (match.contest !== round.contest || match.roundDate !== round.date || match.position !== index + 1 || ![0, 1, 2].includes(match.outcome)) throw new Error(`[Loteca] Partida histórica inválida na rodada ${key}, posição ${index + 1}.`);
        });
    });
    const scores: number[] = [];
    const fingerprints: string[] = [];
    const ids: string[] = [];
    let lastModel: TModel | null = null;
    for (let index = options.minTrainingRounds; index < rounds.length; index += 1) {
        const history = rounds.slice(0, index);
        const target = rounds[index];
        const targetMetadata: LotecaRoundMetadata = {
            contest: target.contest,
            date: target.date,
            fixtures: target.matches.map(({ outcome: _outcome, contest: _contest, roundDate: _roundDate, ...fixture }) => fixture)
        };
        const context: LotecaWalkForwardContext = { lottery: 'loteca', contest: target.contest, date: target.date, index };
        const model = options.fit(history, context);
        const fingerprint = assertFingerprint(options.fingerprintModel(model));
        const prediction = options.predict(history, targetMetadata, model, context);
        const result = evaluateLotecaRound(prediction, target.matches.map(match => match.outcome));
        scores.push(result.matchHits);
        fingerprints.push(fingerprint);
        ids.push(`${target.contest}|${target.date}`);
        lastModel = model;
    }
    const totalHits = scores.reduce((sum, value) => sum + value, 0);
    return {
        lottery: 'loteca',
        evaluatedRounds: scores.length,
        meanHitsPerRound: totalHits / scores.length,
        meanHitRatePerMatch: totalHits / (scores.length * 14),
        totalHits,
        scores,
        modelFingerprints: fingerprints,
        evaluatedContestIds: ids,
        holdoutOpened: false,
        lastModel
    };
}

/** Fingerprint canônico para sidecars contextuais e relatórios reproduzíveis. */
export function fingerprintLotecaMetadata(metadata: readonly LotecaRoundMetadata[]): string {
    const canonical = metadata.map(round => ({
        contest: round.contest,
        date: round.date,
        fixtures: round.fixtures.map(fixture => ({ ...fixture }))
    }));
    return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
