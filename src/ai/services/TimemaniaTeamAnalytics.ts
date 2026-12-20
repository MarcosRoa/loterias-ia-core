/** CAMINHO: src/ai/services/TimemaniaTeamAnalytics.ts | PACOTE: CP30.3-B-REV1 | FINALIDADE: integração empírica descritiva no fluxo nativo. */
/**
 * CAMINHO: src/ai/services/TimemaniaTeamAnalytics.ts
 * DATA: 21/11/2026
 * MOTIVO: Criar inteligência categórica independente para o Time do Coração.
 * RESPONSABILIDADE: Canonicalizar nomes sem inventar aliases, medir frequência/atraso/janelas e selecionar um time sem consultar dezenas.
 * INTEGRAÇÕES: GameExtras e os nove motores via BaseEngine.adicionarExtras.
 * RESTRIÇÕES: Não recebe histórico numérico; não influencia a geração dos sete números; não declara assertividade comprovada.
 */

import { applyEmpiricalScores } from './EmpiricalReferenceRuntime';

export type TimemaniaTeamStrategy = 'statistical' | 'hybrid' | 'specialist' | 'smartRandom' | 'probability' | 'predictive' | 'conservative' | 'balanced' | 'aggressive';

export interface TimemaniaTeamProfile {
    readonly id: string;
    readonly name: string;
    readonly frequency: number;
    readonly relativeFrequency: number;
    readonly delay: number;
    readonly last10: number;
    readonly last20: number;
    readonly last50: number;
    readonly last100: number;
}

export interface TimemaniaTeamAnalysis {
    readonly contests: number;
    readonly distinctTeams: number;
    readonly profiles: readonly TimemaniaTeamProfile[];
    readonly mostFrequent: readonly TimemaniaTeamProfile[];
    readonly leastFrequent: readonly TimemaniaTeamProfile[];
}

/** Canonical ID is a normalized spelling key, not a guessed club identity mapping. */
export function canonicalizeTimemaniaTeam(value: string): string {
    if (typeof value !== 'string' || !value.trim()) {
        throw new Error('[TimemaniaTeamAnalytics] Nome do Time do Coração vazio.');
    }
    return value.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toLocaleUpperCase('pt-BR').replace(/\s+/g, ' ');
}

function normalizedHistory(history: readonly string[]): { id: string; name: string }[] {
    if (!Array.isArray(history) || history.length === 0) {
        throw new Error('[TimemaniaTeamAnalytics] Histórico de times vazio.');
    }
    return history.map((name, index) => {
        if (typeof name !== 'string' || !name.trim()) {
            throw new Error(`[TimemaniaTeamAnalytics] Time inválido no índice ${index}.`);
        }
        return { id: canonicalizeTimemaniaTeam(name), name: name.trim().replace(/\s+/g, ' ') };
    });
}

export function analyzeTimemaniaTeams(history: readonly string[]): TimemaniaTeamAnalysis {
    const rows = normalizedHistory(history);
    const counts = new Map<string, { count: number; names: Map<string, number>; lastIndex: number; windows: number[] }>();
    rows.forEach((row, index) => {
        const item = counts.get(row.id) ?? { count: 0, names: new Map<string, number>(), lastIndex: -1, windows: [0, 0, 0, 0] };
        item.count++;
        item.names.set(row.name, (item.names.get(row.name) ?? 0) + 1);
        item.lastIndex = index;
        for (const [slot, size] of [10, 20, 50, 100].entries()) {
            if (index >= rows.length - size) item.windows[slot]++;
        }
        counts.set(row.id, item);
    });
    const profiles: TimemaniaTeamProfile[] = [...counts.entries()].map(([id, item]) => {
        const displayName = [...item.names.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
        return Object.freeze({
            id, name: displayName, frequency: item.count,
            relativeFrequency: item.count / rows.length,
            delay: rows.length - 1 - item.lastIndex,
            last10: item.windows[0], last20: item.windows[1],
            last50: item.windows[2], last100: item.windows[3]
        });
    }).sort((a, b) => b.frequency - a.frequency || a.id.localeCompare(b.id));
    const byLeast = [...profiles].sort((a, b) => a.frequency - b.frequency || a.id.localeCompare(b.id));
    return Object.freeze({
        contests: rows.length, distinctTeams: profiles.length,
        profiles: Object.freeze(profiles),
        mostFrequent: Object.freeze(profiles.slice(0, Math.min(10, profiles.length))),
        leastFrequent: Object.freeze(byLeast.slice(0, Math.min(10, byLeast.length)))
    });
}

/** Weighted categorical selection using only team history (frequency, recency and delay). */
export function selectTimemaniaTeam(history: readonly string[], seed: number, strategy: TimemaniaTeamStrategy = 'balanced', learnedWeights?: Readonly<Record<string, number>>): string {
    if (!Number.isFinite(seed)) throw new Error('[TimemaniaTeamAnalytics] Seed inválida.');
    const analysis = analyzeTimemaniaTeams(history);
    const rows = normalizedHistory(history);
    const latestName = new Map<string, string>();
    for (const row of rows) latestName.set(row.id, row.name);
    const coefficients: Record<TimemaniaTeamStrategy, [number, number, number]> = {
        statistical: [.65, .25, .10], hybrid: [.40, .40, .20], specialist: [.50, .35, .15],
        smartRandom: [.30, .45, .25], probability: [.60, .30, .10], predictive: [.35, .45, .20],
        conservative: [.70, .20, .10], balanced: [.55, .35, .10], aggressive: [.25, .55, .20]
    };
    const [frequencyWeight, recentWeight, delayWeight] = learnedWeights
        ? (() => {
            const keys = ['frequencia', 'recencia', 'atraso'];
            if (keys.some(key => typeof learnedWeights[key] !== 'number' || !Number.isFinite(learnedWeights[key]) || learnedWeights[key] < 0)) throw new Error('[TimemaniaTeamAnalytics] Pesos categóricos inválidos.');
            const total = keys.reduce((sum, key) => sum + learnedWeights[key], 0);
            if (Math.abs(total - 1) > 1e-9) throw new Error('[TimemaniaTeamAnalytics] Pesos categóricos devem somar 1.');
            return [learnedWeights.frequencia, learnedWeights.recencia, learnedWeights.atraso] as [number, number, number];
        })()
        : coefficients[strategy];
    const native = analysis.profiles.map(profile => {
        const recentRate = (profile.last20 + 0.5) / Math.min(20, analysis.contests);
        const delaySignal = Math.min(profile.delay, 50) / 50;
        const frequencySignal = profile.relativeFrequency;
        return { profile, weight: frequencyWeight * frequencySignal + recentWeight * recentRate + delayWeight * delaySignal + 0.000001 };
    });
    const weights=applyEmpiricalScores('timemania','team',native.map(item=>({value:item.profile.id,score:item.weight,profile:item.profile})),strategy==='smartRandom'?'smartrandom':strategy).map(item=>({profile:item.profile,weight:item.score}));
    const total = weights.reduce((sum, item) => sum + item.weight, 0);
    let cursor = ((Math.imul(Math.trunc(seed) ^ 0x45d9f3b, 0x27d4eb2d) >>> 0) / 4294967296) * total;
    for (const item of weights) {
        cursor -= item.weight;
        if (cursor <= 0) return latestName.get(item.profile.id) ?? item.profile.name;
    }
    return latestName.get(weights[weights.length - 1].profile.id) ?? weights[weights.length - 1].profile.name;
}
