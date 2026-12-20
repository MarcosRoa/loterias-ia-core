/** CP31-PROD-03-INTEGRADO | Coeficientes diagnósticos injetáveis apenas por chamada explícita de treinamento. */
/** CAMINHO: src/ai/services/LotecaColumnAnalytics.ts | PACOTE: CP30.3-B-REV1 | FINALIDADE: integração empírica descritiva no fluxo nativo. */
/**
 * CAMINHO: src/ai/services/LotecaColumnAnalytics.ts
 * DATA: 19/11/2026
 * MOTIVO: Implementar inteligência estatística da Loteca por colunas 1, X e 2, sem contexto de clubes.
 * RESPONSABILIDADE: Medir frequências globais e posicionais, distribuição por concurso e gerar 14 prognósticos válidos.
 * INTEGRAÇÕES: BaseEngine e os nove motores registrados na EngineFactory.
 * CONTRATOS: Cada concurso contém exatamente 14 posições; 0=X, 1=coluna 1 e 2=coluna 2.
 * RESTRIÇÕES: Não infere times, partidas, campeonatos, mando ou contexto esportivo; não usa dados externos.
 */

import { applyEmpiricalScores } from './EmpiricalReferenceRuntime';

export type LotecaColumnOutcome = 0 | 1 | 2;
export type LotecaEngineStrategy =
    | 'aggressive' | 'balanced' | 'conservative' | 'hybrid'
    | 'predictive' | 'probability' | 'smartRandom' | 'specialist' | 'statistical';

export interface LotecaColumnCounts {
    column1: number;
    draw: number;
    column2: number;
    total: number;
}

export interface LotecaColumnAnalyticsReport {
    contests: number;
    matches: number;
    columns: LotecaColumnCounts & { column1Rate: number; drawRate: number; column2Rate: number };
    byPosition: Array<{ position: number; counts: LotecaColumnCounts; rates: { column1: number; draw: number; column2: number } }>;
    contestComposition: Array<{ column1: number; draw: number; column2: number; occurrences: number; rate: number }>;
}

export interface LotecaDiagnosticCoefficients {
    positionWeight:number;globalWeight:number;compositionWeight:number;
}
interface StrategyProfile {
    positionWeight: number;
    globalWeight: number;
    recencyDecay: number;
    compositionWeight: number;
    smoothing: number;
    diversityPenalty: number;
}

const PROFILES: Readonly<Record<LotecaEngineStrategy, StrategyProfile>> = {
    aggressive:   { positionWeight: .48, globalWeight: .12, recencyDecay: .992, compositionWeight: .40, smoothing: .015, diversityPenalty: .02 },
    balanced:     { positionWeight: .42, globalWeight: .28, recencyDecay: .985, compositionWeight: .30, smoothing: .035, diversityPenalty: .06 },
    conservative: { positionWeight: .32, globalWeight: .48, recencyDecay: .997, compositionWeight: .20, smoothing: .055, diversityPenalty: .03 },
    hybrid:       { positionWeight: .38, globalWeight: .27, recencyDecay: .990, compositionWeight: .35, smoothing: .035, diversityPenalty: .08 },
    predictive:   { positionWeight: .55, globalWeight: .15, recencyDecay: .975, compositionWeight: .30, smoothing: .025, diversityPenalty: .05 },
    probability:  { positionWeight: .35, globalWeight: .35, recencyDecay: .988, compositionWeight: .30, smoothing: .08, diversityPenalty: .04 },
    smartRandom:  { positionWeight: .30, globalWeight: .30, recencyDecay: .990, compositionWeight: .40, smoothing: .12, diversityPenalty: .15 },
    specialist:   { positionWeight: .45, globalWeight: .15, recencyDecay: .982, compositionWeight: .40, smoothing: .02, diversityPenalty: .10 },
    statistical:  { positionWeight: .40, globalWeight: .40, recencyDecay: .995, compositionWeight: .20, smoothing: .03, diversityPenalty: .04 }
};

function validateHistory(history: readonly (readonly number[])[]): void {
    if (!Array.isArray(history) || history.length < 10) {
        throw new Error(`[LotecaColumnAnalytics] Histórico insuficiente: são necessários ao menos 10 concursos; recebido ${history?.length ?? 0}.`);
    }
    history.forEach((row, index) => {
        if (!Array.isArray(row) || row.length !== 14 || row.some(value => !Number.isInteger(value) || value < 0 || value > 2)) {
            throw new Error(`[LotecaColumnAnalytics] Concurso na posição ${index} inválido: esperado 14 resultados inteiros em {0,1,2}.`);
        }
    });
}

function rates(counts: number[]): number[] {
    const total = counts.reduce((sum, value) => sum + value, 0);
    return total === 0 ? [1/3, 1/3, 1/3] : counts.map(value => value / total);
}

function seededRandom(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6D2B79F5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function weightedIndex(weights: readonly number[], random: () => number): number {
    const safe = weights.map(value => Number.isFinite(value) && value > 0 ? value : 0);
    const total = safe.reduce((sum, value) => sum + value, 0);
    if (total <= 0) throw new Error('[LotecaColumnAnalytics] Distribuição sem massa probabilística positiva.');
    const target = random() * total;
    let cumulative = 0;
    for (let index = 0; index < safe.length; index++) {
        cumulative += safe[index];
        if (target < cumulative) return index;
    }
    return safe.length - 1;
}

export interface LotecaColumnModel {
    schemaVersion: 'loteca-column-model-v1';
    strategy: LotecaEngineStrategy;
    trainedContests: number;
    globalCounts: [number, number, number];
    positionCounts: Array<[number, number, number]>;
    compositionCounts: Array<{ counts: [number, number, number]; weight: number }>;
}

export class LotecaColumnAnalytics {
    static analyze(history: readonly (readonly number[])[]): LotecaColumnAnalyticsReport {
        validateHistory(history);
        const global = [0, 0, 0];
        const positions = Array.from({ length: 14 }, () => [0, 0, 0]);
        const compositions = new Map<string, { column1: number; draw: number; column2: number; occurrences: number }>();
        for (const row of history) {
            const composition = { column1: 0, draw: 0, column2: 0, occurrences: 0 };
            for (let position = 0; position < 14; position++) {
                const outcome = row[position];
                global[outcome]++;
                positions[position][outcome]++;
                if (outcome === 1) composition.column1++;
                else if (outcome === 0) composition.draw++;
                else composition.column2++;
            }
            const key = `${composition.column1}|${composition.draw}|${composition.column2}`;
            const current = compositions.get(key) ?? { ...composition };
            current.occurrences++;
            compositions.set(key, current);
        }
        const total = global.reduce((sum, value) => sum + value, 0);
        const comp = [...compositions.values()].sort((a, b) => b.occurrences - a.occurrences || a.column1 - b.column1);
        return {
            contests: history.length,
            matches: total,
            columns: {
                column1: global[1], draw: global[0], column2: global[2], total,
                column1Rate: global[1] / total, drawRate: global[0] / total, column2Rate: global[2] / total
            },
            byPosition: positions.map((counts, index) => {
                const sum = counts.reduce((a, b) => a + b, 0);
                return { position: index + 1, counts: { column1: counts[1], draw: counts[0], column2: counts[2], total: sum }, rates: { column1: counts[1]/sum, draw: counts[0]/sum, column2: counts[2]/sum } };
            }),
            contestComposition: comp.map(item => ({ ...item, rate: item.occurrences / history.length }))
        };
    }

    /** Ajusta um modelo próprio por estratégia usando somente o histórico recebido. */
    static fit(history: readonly (readonly number[])[], strategy: LotecaEngineStrategy): LotecaColumnModel {
        validateHistory(history);
        const profile = PROFILES[strategy];
        if (!profile) throw new Error(`[LotecaColumnAnalytics] Estratégia desconhecida: ${strategy}.`);
        const global: [number, number, number] = [0, 0, 0];
        const positions = Array.from({ length: 14 }, () => [0, 0, 0] as [number, number, number]);
        const compositions = new Map<string, { counts: [number, number, number]; weight: number }>();
        history.forEach((row, index) => {
            const age = history.length - 1 - index;
            const weight = Math.pow(profile.recencyDecay, age);
            const composition: [number, number, number] = [0, 0, 0];
            row.forEach((outcome, position) => {
                global[outcome] += weight;
                positions[position][outcome] += weight;
                composition[outcome] += 1;
            });
            const key = composition.join('|');
            const current = compositions.get(key) ?? { counts: composition, weight: 0 };
            current.weight += weight;
            compositions.set(key, current);
        });
        if (compositions.size === 0 || global.every(value => value <= 0)) {
            throw new Error('[LotecaColumnAnalytics] O ajuste não produziu massa estatística utilizável.');
        }
        return {
            schemaVersion: 'loteca-column-model-v1', strategy, trainedContests: history.length,
            globalCounts: global, positionCounts: positions,
            compositionCounts: [...compositions.values()].sort((a, b) => a.counts.join('|').localeCompare(b.counts.join('|')))
        };
    }

    static diagnosticCoefficients(strategy: LotecaEngineStrategy): LotecaDiagnosticCoefficients {
        const p=PROFILES[strategy];if(!p)throw Error('[LotecaColumnAnalytics] Estratégia inválida.');
        return {positionWeight:p.positionWeight,globalWeight:p.globalWeight,compositionWeight:p.compositionWeight};
    }
    /** Exclusivo para avaliação local; não habilita geração pública da Loteca. */
    static predictDiagnostic(model: LotecaColumnModel,seed:number,positions:readonly LotecaDiagnosticCoefficients[]):number[]{
        if(process.env.NODE_ENV==='production'||process.env.RAILWAY_PROJECT_ID||process.env.RAILWAY_ENVIRONMENT_ID)throw Error('[LotecaColumnAnalytics] Treinamento exclusivamente local.');
        if(positions.length!==14||positions.some(p=>!p||Object.keys(p).sort().join(',')!=='compositionWeight,globalWeight,positionWeight'||Object.values(p).some(v=>!Number.isFinite(v)||v<0)||Math.abs(Object.values(p).reduce((a,b)=>a+b,0)-1)>1e-6))throw Error('[LotecaColumnAnalytics] Coeficientes posicionais inválidos.');
        return this.predictInternal(model,seed,[],positions);
    }
    /** Gera a previsão exclusivamente a partir do modelo ajustado; não relê o histórico. */
    static predict(model: LotecaColumnModel, seed: number, previousGames: readonly (readonly number[])[] = []): number[] {
        return this.predictInternal(model,seed,previousGames);
    }
    private static predictInternal(model: LotecaColumnModel, seed: number, previousGames: readonly (readonly number[])[],positions?:readonly LotecaDiagnosticCoefficients[]): number[] {
        if (!model || model.schemaVersion !== 'loteca-column-model-v1' || !PROFILES[model.strategy] ||
            !Number.isInteger(model.trainedContests) || model.trainedContests < 10 ||
            !Array.isArray(model.positionCounts) || model.positionCounts.length !== 14 ||
            !Array.isArray(model.compositionCounts) || model.compositionCounts.length === 0 ||
            model.globalCounts.length !== 3 || model.globalCounts.some(value => !Number.isFinite(value) || value < 0)) {
            throw new Error('[LotecaColumnAnalytics] modelo ajustado inválido ou incompatível.');
        }
        if (!Number.isInteger(seed)) throw new Error('[LotecaColumnAnalytics] Seed deve ser inteiro.');
        previousGames.forEach((game, index) => {
            if (!Array.isArray(game) || game.length !== 14 || game.some(value => !Number.isInteger(value) || value < 0 || value > 2)) {
                throw new Error(`[LotecaColumnAnalytics] Jogo anterior inválido no índice ${index}.`);
            }
        });
        const profile = PROFILES[model.strategy];
        const random = seededRandom(seed);
        const globalRates = rates(model.globalCounts);
        const positionRates = model.positionCounts.map(rates);
        const compositionOptions = model.compositionCounts;
        const selectedComposition = compositionOptions[weightedIndex(compositionOptions.map(item => item.weight), random)];
        const remaining = [...selectedComposition.counts];
        const output: number[] = [];
        for (let position = 0; position < 14; position++) {
            const prior = positionRates[position];
            const coefficients=positions?.[position]??profile;
            const weights = [0, 1, 2].map(outcome => {
                const base = prior[outcome] * coefficients.positionWeight + globalRates[outcome] * coefficients.globalWeight;
                const remainingRatio = remaining[outcome] / Math.max(1, 14 - position);
                const compositionPrior = remainingRatio * coefficients.compositionWeight;
                const diversity = previousGames.reduce((count, game) => count + (game[position] === outcome ? 1 : 0), 0);
                const penalty = 1 / (1 + diversity * profile.diversityPenalty);
                return Math.max(profile.smoothing, base + compositionPrior) * penalty;
            });
            const adjusted=applyEmpiricalScores('loteca',`match-${position+1}`,weights.map((score,outcome)=>({value:['X','1','2'][outcome],score})),model.strategy==='smartRandom'?'smartrandom':model.strategy);
            const availableWeights=adjusted.map((item,outcome)=>remaining[outcome]>0?item.score:0);
            const chosen = weightedIndex(availableWeights, random);
            output.push(chosen);
            remaining[chosen]--;
        }
        if (output.length !== 14 || output.some(value => value !== 0 && value !== 1 && value !== 2)) {
            throw new Error('[LotecaColumnAnalytics] Geração produziu prognóstico fora do contrato de 14 posições {0,1,2}.');
        }
        return output;
    }

    static generate(
        history: readonly (readonly number[])[],
        strategy: LotecaEngineStrategy,
        seed: number,
        previousGames: readonly (readonly number[])[] = []
    ): number[] {
        return this.predict(this.fit(history, strategy), seed, previousGames);
    }
}
