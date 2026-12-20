// CAMINHO: src/ai/services/SpecializedLotteryWalkForward.ts
// DATA: 18/11/2026
// MOTIVO: Fornecer protocolos walk-forward sem vazamento para modalidades cuja unidade-alvo não é uma dezena numérica simples.
// RESPONSABILIDADE: Orquestrar treino e previsão por concurso para Dupla Sena, por posição para Super Sete e por partida para Loteca.
// INTEGRAÇÕES: TrainingDraw; SpecializedLotteryContracts; futuros adaptadores nativos específicos; testes CP-13.
// CONTRATOS: Cada alvo é previsto somente com histórico estritamente anterior; resultados simultâneos do mesmo concurso/rodada não entram no histórico uns dos outros.
// DEPENDÊNCIAS FUTURAS: Adaptadores de cada motor devem fornecer fit/predict explícitos e declarar compatibilidade após testes próprios.
// RESTRIÇÕES: Não define algoritmo, hiperparâmetro, baseline, perfil, aprovação ou suporte de motor; não executa holdout, campanha confirmatória, publicação ou ativação.

import { TrainingDraw } from './TrainingDatasetFactory';
import {
    DuplaSenaContest,
    groupDuplaSenaContests,
    validateLotecaOutcomes,
    evaluateLotecaRound,
    evaluateSuperSetePositions
} from './SpecializedLotteryContracts';

export interface SpecializedWalkForwardContext {
    lottery: 'duplasena' | 'supersete' | 'loteca';
    contest: number;
    date: string;
    index: number;
}

export interface LotecaWalkForwardDrawEvidence {
    contest: number;
    date: string;
    modelFingerprint: string;
    prediction: number[];
    actual: number[];
    hits: number;
}

export interface SpecializedWalkForwardSummary<TModel> {
    lottery: SpecializedWalkForwardContext['lottery'];
    evaluatedUnits: number;
    meanHits: number;
    totalHits: number;
    maxHitsPerUnit: number;
    scores: number[];
    modelFingerprints: string[];
    /** Identidades avaliadas, na ordem cronológica efetiva. */
    evaluatedContestIds: string[];
    /** Sempre false: o serviço não abre nem consome holdout. */
    holdoutOpened: false;
    /** O último modelo é devolvido apenas para diagnóstico/instrumentação local. */
    lastModel: TModel | null;
    /** Evidência OOS por concurso, preenchida apenas pelo walk-forward posicional da Loteca. */
    drawEvidence?: LotecaWalkForwardDrawEvidence[];
}

export interface DuplaSenaWalkForwardOptions<TModel> {
    minTrainingContests: number;
    fit(history: readonly DuplaSenaContest[], context: SpecializedWalkForwardContext): TModel;
    predict(
        history: readonly DuplaSenaContest[],
        model: TModel,
        target: DuplaSenaContest,
        drawNumber: 1 | 2,
        context: SpecializedWalkForwardContext
    ): readonly number[];
    fingerprintModel(model: TModel): string;
}

export interface SuperSeteWalkForwardOptions<TModel> {
    minTrainingContests: number;
    fit(
        positionalHistory: readonly (readonly number[])[],
        context: SpecializedWalkForwardContext
    ): TModel;
    predict(
        positionalHistory: readonly (readonly number[])[],
        model: TModel,
        target: TrainingDraw,
        context: SpecializedWalkForwardContext
    ): readonly number[];
    fingerprintModel(model: TModel): string;
}

export interface LotecaWalkForwardOptions<TModel> {
    minTrainingRounds: number;
    fit(
        matchHistory: readonly (readonly number[])[],
        context: SpecializedWalkForwardContext
    ): TModel;
    predict(
        matchHistory: readonly (readonly number[])[],
        model: TModel,
        target: TrainingDraw,
        context: SpecializedWalkForwardContext
    ): readonly number[];
    fingerprintModel(model: TModel): string;
}

function assertMinimum(value: number, label: string): void {
    if (!Number.isInteger(value) || value < 1) throw new Error(`[SpecializedLotteryWalkForward] ${label} deve ser inteiro positivo.`);
}

function assertFingerprint(value: string, label: string): string {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/i.test(value)) {
        throw new Error(`[SpecializedLotteryWalkForward] ${label} deve ser SHA-256 hexadecimal.`);
    }
    return value.toLowerCase();
}

function assertChronological(draws: readonly TrainingDraw[], lottery: string): void {
    if (!Array.isArray(draws) || draws.length === 0) throw new Error(`[${lottery}] Histórico vazio.`);
    const seen = new Set<string>();
    let previousTimestamp = -Infinity;
    for (const [index, draw] of draws.entries()) {
        if (!draw || !Number.isInteger(draw.contest) || draw.contest < 1 ||
            !Number.isFinite(draw.timestamp) || typeof draw.date !== 'string' || !draw.date ||
            !Array.isArray(draw.numbers) || draw.numbers.length === 0) {
            throw new Error(`[${lottery}] Registro inválido no índice ${index}.`);
        }
        if (draw.timestamp < previousTimestamp) throw new Error(`[${lottery}] Histórico fora de ordem cronológica no índice ${index}.`);
        previousTimestamp = draw.timestamp;
        const identity = `${draw.contest}|${draw.date}|${draw.drawNumber ?? 0}`;
        if (seen.has(identity)) throw new Error(`[${lottery}] Identidade duplicada: ${identity}.`);
        seen.add(identity);
    }
}

function assertPredictionNumbers(prediction: readonly number[], expected: number, min: number, max: number, label: string): void {
    if (!Array.isArray(prediction) || prediction.length !== expected ||
        prediction.some(value => !Number.isInteger(value) || value < min || value > max)) {
        throw new Error(`${label}: previsão inválida; esperado ${expected} valores no domínio ${min}..${max}.`);
    }
    if (new Set(prediction).size !== prediction.length) throw new Error(`${label}: previsão contém duplicidade interna.`);
}

function summarize<TModel>(
    lottery: SpecializedWalkForwardContext['lottery'],
    scores: number[],
    maxHitsPerUnit: number,
    fingerprints: string[],
    ids: string[],
    lastModel: TModel | null
): SpecializedWalkForwardSummary<TModel> {
    if (scores.length === 0) throw new Error(`[${lottery}] Nenhuma unidade foi avaliada.`);
    const totalHits = scores.reduce((sum, value) => sum + value, 0);
    return {
        lottery,
        evaluatedUnits: scores.length,
        meanHits: totalHits / scores.length,
        totalHits,
        maxHitsPerUnit,
        scores: [...scores],
        modelFingerprints: [...fingerprints],
        evaluatedContestIds: [...ids],
        holdoutOpened: false,
        lastModel
    };
}

/** Dupla Sena: os dois resultados do mesmo concurso são previstos com o mesmo histórico anterior. */
export function runDuplaSenaWalkForward<TModel>(
    draws: readonly TrainingDraw[],
    options: DuplaSenaWalkForwardOptions<TModel>
): SpecializedWalkForwardSummary<TModel> {
    assertMinimum(options?.minTrainingContests, 'minTrainingContests');
    if (typeof options.fit !== 'function' || typeof options.predict !== 'function' || typeof options.fingerprintModel !== 'function') {
        throw new Error('[DuplaSena] fit, predict e fingerprintModel são obrigatórios.');
    }
    assertChronological(draws, 'DuplaSena');
    const contests = groupDuplaSenaContests(draws);
    const scores: number[] = [];
    const fingerprints: string[] = [];
    const ids: string[] = [];
    let lastModel: TModel | null = null;

    for (let index = options.minTrainingContests; index < contests.length; index += 1) {
        const history = contests.slice(0, index);
        const target = contests[index];
        const context: SpecializedWalkForwardContext = {
            lottery: 'duplasena', contest: target.contest, date: target.date, index
        };
        const model = options.fit(history, context);
        const fingerprint = assertFingerprint(options.fingerprintModel(model), 'fingerprint do modelo');
        // Importante: ambas as previsões recebem a mesma referência de histórico; nenhum resultado
        // do primeiro sorteio é incorporado antes da previsão do segundo sorteio do concurso.
        const firstPrediction = options.predict(history, model, target, 1, context);
        const secondPrediction = options.predict(history, model, target, 2, context);
        assertPredictionNumbers(firstPrediction, 6, 1, 50, '[DuplaSena] primeiro sorteio');
        assertPredictionNumbers(secondPrediction, 6, 1, 50, '[DuplaSena] segundo sorteio');
        const firstHits = firstPrediction.filter(number => target.first.numbers.includes(number)).length;
        const secondHits = secondPrediction.filter(number => target.second.numbers.includes(number)).length;
        scores.push((firstHits + secondHits) / 2);
        fingerprints.push(fingerprint);
        ids.push(`${target.contest}|${target.date}`);
        lastModel = model;
    }
    return summarize('duplasena', scores, 6, fingerprints, ids, lastModel);
}

/** Super Sete: cada alvo mantém C1..C7; treino e previsão recebem as colunas sem achatamento. */
export function runSuperSeteWalkForward<TModel>(
    draws: readonly TrainingDraw[],
    options: SuperSeteWalkForwardOptions<TModel>
): SpecializedWalkForwardSummary<TModel> {
    assertMinimum(options?.minTrainingContests, 'minTrainingContests');
    if (typeof options.fit !== 'function' || typeof options.predict !== 'function' || typeof options.fingerprintModel !== 'function') {
        throw new Error('[SuperSete] fit, predict e fingerprintModel são obrigatórios.');
    }
    assertChronological(draws, 'SuperSete');
    const seenContests = new Set<string>();
    for (const draw of draws) {
        if (draw.drawNumber !== undefined) throw new Error('[SuperSete] drawNumber não pertence ao contrato da modalidade.');
        if (draw.numbers.length !== 7 || draw.numbers.some(value => !Number.isInteger(value) || value < 0 || value > 9)) {
            throw new Error(`[SuperSete] Concurso ${draw.contest} deve conter sete dígitos posicionais de 0 a 9.`);
        }
        const key = `${draw.contest}|${draw.date}`;
        if (seenContests.has(key)) throw new Error(`[SuperSete] Concurso duplicado: ${key}.`);
        seenContests.add(key);
    }
    const scores: number[] = [];
    const fingerprints: string[] = [];
    const ids: string[] = [];
    let lastModel: TModel | null = null;
    for (let index = options.minTrainingContests; index < draws.length; index += 1) {
        const history = draws.slice(0, index).map(draw => [...draw.numbers]);
        const target = draws[index];
        const context: SpecializedWalkForwardContext = { lottery: 'supersete', contest: target.contest, date: target.date, index };
        const model = options.fit(history, context);
        const fingerprint = assertFingerprint(options.fingerprintModel(model), 'fingerprint do modelo');
        const prediction = options.predict(history, model, target, context);
        const result = evaluateSuperSetePositions(prediction, target.numbers);
        scores.push(result.totalPositionHits);
        fingerprints.push(fingerprint);
        ids.push(`${target.contest}|${target.date}`);
        lastModel = model;
    }
    return summarize('supersete', scores, 7, fingerprints, ids, lastModel);
}

/** Loteca: 14 classes 1/X/2 preservadas por posição; nenhuma conversão para dezenas numéricas. */
export function runLotecaWalkForward<TModel>(
    draws: readonly TrainingDraw[],
    options: LotecaWalkForwardOptions<TModel>
): SpecializedWalkForwardSummary<TModel> {
    assertMinimum(options?.minTrainingRounds, 'minTrainingRounds');
    if (typeof options.fit !== 'function' || typeof options.predict !== 'function' || typeof options.fingerprintModel !== 'function') {
        throw new Error('[Loteca] fit, predict e fingerprintModel são obrigatórios.');
    }
    assertChronological(draws, 'Loteca');
    const seenContests = new Set<string>();
    for (const draw of draws) {
        validateLotecaOutcomes(draw.numbers, `[Loteca] concurso ${draw.contest}`);
        if (draw.drawNumber !== undefined) throw new Error('[Loteca] drawNumber não pertence ao contrato da modalidade.');
        const key = `${draw.contest}|${draw.date}`;
        if (seenContests.has(key)) throw new Error(`[Loteca] Concurso duplicado: ${key}.`);
        seenContests.add(key);
    }
    const scores: number[] = [];
    const fingerprints: string[] = [];
    const ids: string[] = [];
    const drawEvidence: LotecaWalkForwardDrawEvidence[] = [];
    let lastModel: TModel | null = null;
    for (let index = options.minTrainingRounds; index < draws.length; index += 1) {
        const history = draws.slice(0, index).map(draw => [...draw.numbers]);
        const target = draws[index];
        const context: SpecializedWalkForwardContext = { lottery: 'loteca', contest: target.contest, date: target.date, index };
        const model = options.fit(history, context);
        const fingerprint = assertFingerprint(options.fingerprintModel(model), 'fingerprint do modelo');
        const prediction = options.predict(history, model, target, context);
        if (!Array.isArray(prediction) || prediction.length !== 14 ||
            prediction.some(value => !Number.isInteger(value) || value < 0 || value > 2)) {
            throw new Error(`[Loteca] prognóstico inválido: exige 14 posições no domínio 0..2 no concurso ${target.contest}|${target.date}.`);
        }
        const result = evaluateLotecaRound(prediction, target.numbers);
        scores.push(result.matchHits);
        fingerprints.push(fingerprint);
        ids.push(`${target.contest}|${target.date}`);
        drawEvidence.push({
            contest: target.contest,
            date: target.date,
            modelFingerprint: fingerprint,
            prediction: [...prediction],
            actual: [...target.numbers],
            hits: result.matchHits
        });
        lastModel = model;
    }
    return {
        ...summarize('loteca', scores, 14, fingerprints, ids, lastModel),
        drawEvidence
    };
}
