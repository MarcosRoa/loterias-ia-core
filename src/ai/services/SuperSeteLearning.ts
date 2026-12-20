/**
 * CP-21 — runtime posicional do Super Sete usando o mesmo contrato de features
 * e scoring utilizado pela calibração independente. Mantém C1..C7 isoladas,
 * recebe os 12 coeficientes nativos por coluna e não gera jogos nem publica pesos.
 */
// CAMINHO: src/ai/services/SuperSeteLearning.ts
// CONTRATO: 7 colunas independentes × 10 dígitos × 12 features compartilhadas.
// COMPATIBILIDADE: mantém a assinatura pública e os perfis posicionais existentes.

import { PredictiveScoringWeights } from './PredictiveScoring';
import type { SuperSeteEngineStrategy } from './SuperSeteColumnAnalytics';
import { extractSuperSeteNextFeatures, scoreSuperSeteFeatureVector, SUPERSETE_FEATURE_CONTRACT_VERSION } from './SuperSeteFeatureContract';
import { SUPERSETE_FEATURE_KEYS } from './SuperSeteFeatureContract';
import { baselineSuperSeteEngineParameters, validateSuperSeteEngineParameters, type SuperSeteEngineParameters } from './SuperSeteEngineParameters';

// ============================================================
// TIPOS
// ============================================================

export interface SuperSeteLearningConfig {
    maxNumero?: number;
    incluirZero?: boolean;
    topPatternsCount?: number;
    numbersPerPattern?: number;
    recentWindow?: number;
    /** Estratégia do motor que deve governar os filtros históricos posicionais. */
    engineStrategy?: SuperSeteEngineStrategy;
    /** Perfis calibrados individualmente para cada coluna; no runtime são resolvidos pelo registro. */
    engineParametersByPosition?: readonly SuperSeteEngineParameters[];
}

export interface SuperSetePositionalScore {
    numero: number;
    score: number;
}

export interface SuperSeteLearningResult {
    posicoes: number;
    digitosPorPosicao: number;
    scoresPorPosicao: SuperSetePositionalScore[][];
    engineStrategy: SuperSeteEngineStrategy;
    engineParametersByPosition: SuperSeteEngineParameters[];
    featureContractVersion: string;
}

// ============================================================
// SERVIÇO
// ============================================================

export class SuperSeteLearning {

    private readonly config: Required<Omit<SuperSeteLearningConfig, 'engineParametersByPosition'>> & { engineParametersByPosition: SuperSeteEngineParameters[] };

    constructor(
        config: SuperSeteLearningConfig = {}
    ) {
        this.config = {
            maxNumero: config.maxNumero ?? 9,
            incluirZero: config.incluirZero ?? true,
            topPatternsCount: config.topPatternsCount ?? 10,
            numbersPerPattern: config.numbersPerPattern ?? 5,
            recentWindow: config.recentWindow ?? 20,
            engineStrategy: config.engineStrategy ?? 'balanced',
            engineParametersByPosition: config.engineParametersByPosition
                ? config.engineParametersByPosition.map(validateSuperSeteEngineParameters)
                : Array.from({ length: 7 }, () => baselineSuperSeteEngineParameters((config.engineStrategy ?? 'balanced') as any))
        };
        if (this.config.engineParametersByPosition.length !== 7) {
            throw new Error('[SuperSeteLearning] Exige exatamente sete perfis de parâmetros internos.');
        }

        this.validarConfig();
    }

    // ========================================================
    // APRENDIZADO POSICIONAL
    // ========================================================

    /** Calcula os scores de C1..C7 com o contrato matemático compartilhado. */
    calcularScores(
        dados: number[][],
        pesos: PredictiveScoringWeights | readonly PredictiveScoringWeights[]
    ): SuperSeteLearningResult {

        this.validarDados(dados);
        const pesosPorPosicao = Array.isArray(pesos)
            ? [...pesos]
            : Array.from({ length: 7 }, () => pesos as PredictiveScoringWeights);
        if (pesosPorPosicao.length !== 7) {
            throw new Error('[SuperSeteLearning] Informe exatamente sete conjuntos de pesos ou um conjunto compartilhado.');
        }
        pesosPorPosicao.forEach((item, index) => this.validarPesos(item, index));

        const scoresPorPosicao: SuperSetePositionalScore[][] = [];
        for (let posicao = 0; posicao < 7; posicao++) {
            const profile = this.config.engineParametersByPosition[posicao];
            const latestFeatures = extractSuperSeteNextFeatures(dados.map(digits => ({digits})), posicao, profile.recentWindow);
            const nativeWeights = SUPERSETE_FEATURE_KEYS.map(key => pesosPorPosicao[posicao][key]);
            const scored = scoreSuperSeteFeatureVector(latestFeatures, nativeWeights, profile);
            if (scored.length !== 10 || scored.some(item => !Number.isFinite(item.score) || item.score < 0)) {
                throw new Error(`[SuperSeteLearning] Scoring compartilhado inválido na coluna ${posicao + 1}.`);
            }
            scoresPorPosicao.push(scored.map(item => ({numero:item.numero,score:item.score})));
        }

        return {
            posicoes: 7,
            digitosPorPosicao: 10,
            scoresPorPosicao,
            engineStrategy: this.config.engineStrategy,
            engineParametersByPosition: this.config.engineParametersByPosition.map(profile => JSON.parse(JSON.stringify(profile))),
            featureContractVersion: SUPERSETE_FEATURE_CONTRACT_VERSION
        };
    }

    // ========================================================
    // VALIDAÇÃO DE DADOS
    // ========================================================

    private validarDados(
        dados: number[][]
    ): void {

        if (!Array.isArray(dados)) {
            throw new Error(
                '[SuperSeteLearning] Dados históricos devem ser um array.'
            );
        }

        if (dados.length === 0) {
            throw new Error(
                '[SuperSeteLearning] Dados históricos vazios.'
            );
        }

        for (let i = 0; i < dados.length; i++) {

            const concurso = dados[i];

            if (!Array.isArray(concurso)) {
                throw new Error(
                    `[SuperSeteLearning] Concurso ${i} não é um array.`
                );
            }

            if (concurso.length !== 7) {
                throw new Error(
                    `[SuperSeteLearning] Concurso ${i} possui ` +
                    `${concurso.length} posições. Esperado: 7.`
                );
            }
        }
    }

    // ========================================================
    // VALIDAÇÃO DE CONFIGURAÇÃO
    // ========================================================

    private validarConfig(): void {

        if (
            this.config.maxNumero !== 9
        ) {
            throw new Error(
                `[SuperSeteLearning] maxNumero inválido: ` +
                `${this.config.maxNumero}. O Super Sete utiliza 0..9.`
            );
        }

        if (
            this.config.incluirZero !== true
        ) {
            throw new Error(
                '[SuperSeteLearning] incluirZero deve ser true.'
            );
        }

        if (
            !Number.isInteger(this.config.topPatternsCount) ||
            this.config.topPatternsCount < 1
        ) {
            throw new Error(
                `[SuperSeteLearning] topPatternsCount inválido: ` +
                `${this.config.topPatternsCount}.`
            );
        }

        if (
            !Number.isInteger(this.config.numbersPerPattern) ||
            this.config.numbersPerPattern < 1
        ) {
            throw new Error(
                `[SuperSeteLearning] numbersPerPattern inválido: ` +
                `${this.config.numbersPerPattern}.`
            );
        }

        if (
            !Number.isInteger(this.config.recentWindow) ||
            this.config.recentWindow < 1
        ) {
            throw new Error(
                `[SuperSeteLearning] recentWindow inválido: ` +
                `${this.config.recentWindow}.`
            );
        }
    }

    // ========================================================
    // VALIDAÇÃO DOS PESOS
    // ========================================================

    private validarPesos(
        pesos: PredictiveScoringWeights,
        posicao?: number
    ): void {

        if (!pesos || typeof pesos !== 'object') {
            throw new Error(
                `[SuperSeteLearning] Pesos adaptativos ausentes${posicao === undefined ? '' : ` na posição ${posicao + 1}`}.`
            );
        }

        const entradas = Object.entries(pesos);

        if (entradas.length === 0) {
            throw new Error(
                `[SuperSeteLearning] Nenhum peso adaptativo foi fornecido${posicao === undefined ? '' : ` na posição ${posicao + 1}`}.`
            );
        }

        for (const [nome, valor] of entradas) {

            if (
                typeof valor !== 'number' ||
                !Number.isFinite(valor) ||
                valor < 0
            ) {
                throw new Error(
                    `[SuperSeteLearning] Peso inválido${posicao === undefined ? '' : ` na posição ${posicao + 1}`}: ${nome}=${valor}.`
                );
            }
        }
    }

    // ========================================================
    // VALIDAÇÃO DOS SCORES
    // ========================================================

    private validarScores(
        scores: Array<{ numero: number; score: number }>,
        posicao: number
    ): void {

        if (!Array.isArray(scores)) {
            throw new Error(
                `[SuperSeteLearning] AdaptiveBrain não retornou ` +
                `array na posição ${posicao + 1}.`
            );
        }

        if (scores.length !== 10) {
            throw new Error(
                `[SuperSeteLearning] AdaptiveBrain retornou ` +
                `${scores.length} scores na posição ${posicao + 1}. ` +
                `Esperado: 10.`
            );
        }

        const numeros = new Set<number>();

        for (const item of scores) {

            if (
                !item ||
                !Number.isInteger(item.numero) ||
                item.numero < 0 ||
                item.numero > 9
            ) {
                throw new Error(
                    `[SuperSeteLearning] Score inválido na posição ` +
                    `${posicao + 1}.`
                );
            }

            if (
                !Number.isFinite(item.score)
            ) {
                throw new Error(
                    `[SuperSeteLearning] Score não finito para o dígito ` +
                    `${item.numero} na posição ${posicao + 1}.`
                );
            }

            if (numeros.has(item.numero)) {
                throw new Error(
                    `[SuperSeteLearning] Dígito duplicado no resultado ` +
                    `do AdaptiveBrain: ${item.numero}, posição ${posicao + 1}.`
                );
            }

            numeros.add(item.numero);
        }

        for (let digito = 0; digito <= 9; digito++) {

            if (!numeros.has(digito)) {
                throw new Error(
                    `[SuperSeteLearning] Dígito ${digito} ausente ` +
                    `na posição ${posicao + 1}.`
                );
            }
        }
    }
}

export default SuperSeteLearning;
