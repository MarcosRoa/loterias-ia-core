/** CAMINHO: src/ai/services/EngineLearningBridge.ts | PACOTE: CP30.3-B-REV1 | FINALIDADE: integração empírica descritiva no fluxo nativo. */
// ============================================
// CAMINHO: src/ai/services/EngineLearningBridge.ts
// DATA: 11/11/2026
// MOTIVO: Normalizar e resolver estritamente o período selecionado na ponte de conhecimento.
// PACOTE: 017 — Roteamento de conhecimento por período.
// ============================================
// ============================================================
// CAMINHO: src/ai/services/EngineLearningBridge.ts
// DATA DE CRIAÇÃO/ATUALIZAÇÃO: 2026-10-25
// STATUS: 1.2.0 — seleção por período preparada com ativação controlada
// ============================================================
// PONTE CENTRAL ENTRE O CÉREBRO ADAPTATIVO E AS ENGINES
//
// Responsabilidades:
// - fornecer às engines o conhecimento adaptativo já calibrado;
// - centralizar o acesso aos pesos aprendidos;
// - preparar uma distribuição probabilística adaptativa para a
//   ProbabilityEngine, sem usar o antigo 60/40;
// - manter a lógica específica de cada engine dentro da própria
//   engine;
// - NÃO gerar jogos;
// - NÃO alterar a Preditiva;
// - NÃO alterar BaseEngine;
// - NÃO acessar banco de dados;
// - NÃO criar fallback silencioso.
//
// Arquitetura:
//
// adaptive-weights.json
//          ↓
//   AdaptiveWeights
//          ↓
//   AdaptiveBrain
//          ↓
// EngineLearningBridge
//    ├── Probabilística → distribuição probabilística adaptativa
//    ├── Especialista    → conhecimento adaptativo
//    ├── Híbrida         → conhecimento adaptativo
//    └── Estatística     → conhecimento adaptativo
//          ↓
//      ENGINE ESPECÍFICA
//
// A calibração histórica permanece no pipeline de aprendizagem.
// O runtime utiliza os pesos já calibrados para não executar um
// backtest completo a cada geração de jogo.
// ============================================================

import { applyEmpiricalNumbers } from './EmpiricalReferenceRuntime';
import {validarPredictiveScoringWeights} from './PredictiveScoring';
import { AdaptiveWeights } from './AdaptiveWeights';
import { AdaptiveBrain } from './AdaptiveBrain';
import type { PredictiveScoringWeights } from './PredictiveScoring';
import { ProbabilityAnalyzer } from '../analysis/ProbabilityAnalyzer';
import { SuperSeteLearning } from './SuperSeteLearning';
import { normalizePeriod } from '../config/periods';
import { SuperSetePositionalWeightRegistry } from './SuperSetePositionalWeightRegistry';
import type { SuperSeteEngineParameters } from './SuperSeteEngineParameters';
import { EngineRuntimeWeightResolver } from './EngineRuntimeWeightResolver';
import { selectMilionariaTrevos, type MilionariaTrevoStrategy } from './MilionariaTrevoAnalytics';

// ============================================================
// CONFIGURAÇÃO
// ============================================================

export interface EngineLearningConfig {
    loteria: string;
    maxNumero: number;
    incluirZero: boolean;
    quantidadeNumeros: number;

    minTreino: number;
    passo: number;

    topPatternsCount?: number;
    numbersPerPattern?: number;
    recentWindow?: number;
    /** Período canônico do histórico usado nesta geração. */
    period?: string | number;
    /** Identificador de motor para o registro versionado. */
    engine?: string;
    /** Campo legado mantido apenas para detectar chamadas antigas; qualquer valor é rejeitado. */
    monthlyFilter?: '1m' | '3m' | '6m';
}

// ============================================================
// CONHECIMENTO ADAPTATIVO COMUM
// ============================================================

export interface LearnedEngineKnowledge {
    loteria: string;
    /** Pesos do AdaptiveBrain/scoring compartilhado, resolvidos para o motor e período exatos. */
    pesosAdaptativos: PredictiveScoringWeights;
    /** Esquema nativo do motor (quando distinto do scorer adaptativo). Nunca substitui pesosAdaptativos. */
    pesosNativosMotor?: Record<string, number>;
    versaoPesos: string;
    dataAtualizacaoPesos: string;
    periodoPesos?: string;
    motorPesos?: string;
}

// ============================================================
// CONTEXTO PROBABILÍSTICO
// ============================================================

export interface ProbabilityLearningContext {
    tipo: 'probabilistica';
    conhecimento: LearnedEngineKnowledge;

    /**
     * Probabilidade histórica recalibrada pelo cérebro adaptativo.
     * A soma dos valores é 1.
     */
    probabilidadesAprendidas: Array<{
        numero: number;
        probabilidade: number;
    }>;
}

export interface SpecialistLearningContext {
    tipo: 'especialista';
    conhecimento: LearnedEngineKnowledge;
}

export interface HybridLearningContext {
    tipo: 'hibrida';
    conhecimento: LearnedEngineKnowledge;
}

export interface StatisticalLearningContext {
    tipo: 'estatistica';
    conhecimento: LearnedEngineKnowledge;
}

export interface SmartRandomLearningContext {
    tipo: 'smartRandom';
    conhecimento: LearnedEngineKnowledge;
    scoresAdaptativos: Array<{
        numero: number;
        score: number;
    }>;
}
export interface SuperSeteLearningContext {
    tipo: 'superSete';
    conhecimento: LearnedEngineKnowledge;
    scoresPorPosicao: Array<Array<{
        numero: number;
        score: number;
    }>>;
    engineStrategy: string;
    engineParametersByPosition: SuperSeteEngineParameters[];
    featureContractVersion: string;
}
export type EngineLearningContext =
    | ProbabilityLearningContext
    | SpecialistLearningContext
    | HybridLearningContext
    | StatisticalLearningContext
    | SmartRandomLearningContext
    | SuperSeteLearningContext;

// ============================================================
// PONTE
// ============================================================

export class EngineLearningBridge {

    // ========================================================
    // CONHECIMENTO ADAPTATIVO COMUM
    // ========================================================

    private obterConhecimento(
        config: EngineLearningConfig,
        engineDefault: string
    ): LearnedEngineKnowledge {

        this.validarConfig(config);

        const engineId = config.engine || engineDefault;
        const period = normalizePeriod(config.period ?? 'all');
        const dimension = config.loteria.trim().toLowerCase() === 'milionaria' ? 'numbers' : undefined;
        const contexto = AdaptiveWeights.getContextoPorPeriodo(config.loteria, period, engineId, dimension);
        if (contexto.lottery !== config.loteria.trim().toLowerCase() ||
            contexto.period !== period || contexto.engine !== engineId.trim().toLowerCase()) {
            throw new Error(`[EngineLearningBridge] Identidade de pesos divergente: esperado ${config.loteria}|${period}|${engineId}; recebido ${contexto.lottery}|${contexto.period}|${contexto.engine}.`);
        }
        const pesosAdaptativos = contexto.weights;
        const pesosNativosMotor = contexto.engineWeights ?? contexto.weights;
        validarPredictiveScoringWeights(pesosAdaptativos);
        this.validarPesos(pesosAdaptativos, config.loteria);
        this.validarPesos(pesosNativosMotor, `${config.loteria}/${engineId}`);
        return {
            loteria: config.loteria,
            pesosAdaptativos: { ...pesosAdaptativos },
            pesosNativosMotor: { ...pesosNativosMotor },
            versaoPesos: contexto.source === 'meta-weight-registry' ? contexto.modelVersion! : contexto.status === 'provisional' ? 'provisional-global-catalog' : contexto.metadata!.schemaVersion,
            dataAtualizacaoPesos: contexto.source === 'meta-weight-registry' ? contexto.metaTrainedAt! : contexto.status === 'provisional' ? 'provisional-not-trained' : contexto.metadata!.trainedAt,
            periodoPesos: contexto.period,
            motorPesos: contexto.engine
        };
    }

    // ========================================================
    // PROBABILÍSTICA
    // ========================================================

    /**
     * Prepara uma distribuição probabilística adaptativa.
     *
     * A ProbabilityAnalyzer fornece a distribuição histórica base.
     * O AdaptiveBrain, utilizando os pesos já aprendidos, fornece
     * o fator de calibração por número.
     *
     * Não existe mais combinação fixa 60/40.
     * A distribuição final é normalizada matematicamente para
     * permanecer uma distribuição de probabilidade.
     */
    prepararProbabilistica(
        dados: number[][],
        config: EngineLearningConfig
    ): ProbabilityLearningContext {

        this.validarDados(dados);

        const conhecimento =
            this.obterConhecimento(config, config.engine || 'probability');

        const brain = new AdaptiveBrain(
            dados,
            {
                maxNumero: config.maxNumero,
                incluirZero: config.incluirZero,
                topPatternsCount:
                    config.topPatternsCount ?? 10,
                numbersPerPattern:
                    config.numbersPerPattern ?? 5,
                recentWindow:
                    config.recentWindow ?? 20
            },
            conhecimento.pesosAdaptativos
        );

        const scores = brain.calcularScores();

        if (!Array.isArray(scores) || scores.length === 0) {
            throw new Error(
                `[EngineLearningBridge] O cérebro não retornou scores para "${config.loteria}".`
            );
        }

        const probability = new ProbabilityAnalyzer(dados);

        const valores = scores.map(item => {
            const probabilidadeBase =
                probability.getProbabilidade(item.numero);

            if (!Number.isFinite(probabilidadeBase) || probabilidadeBase < 0) {
                throw new Error(
                    `[EngineLearningBridge] Probabilidade histórica inválida para o número ${item.numero} em "${config.loteria}".`
                );
            }

            if (!Number.isFinite(item.score) || item.score < 0) {
                throw new Error(
                    `[EngineLearningBridge] Score adaptativo inválido para o número ${item.numero} em "${config.loteria}".`
                );
            }

            return {
                numero: item.numero,
                probabilidadeBase,
                scoreAdaptativo: item.score
            };
        });

        const somaScores = valores.reduce(
            (soma, item) => soma + item.scoreAdaptativo,
            0
        );

        if (!Number.isFinite(somaScores) || somaScores <= 0) {
            throw new Error(
                `[EngineLearningBridge] Soma dos scores adaptativos inválida para "${config.loteria}".`
            );
        }

        const mediaScore =
            somaScores / valores.length;

        if (!Number.isFinite(mediaScore) || mediaScore <= 0) {
            throw new Error(
                `[EngineLearningBridge] Média dos scores adaptativos inválida para "${config.loteria}".`
            );
        }

        // Recalibração multiplicativa:
        // - score acima da média aumenta a massa probabilística;
        // - score abaixo da média reduz a massa probabilística;
        // - a distribuição histórica continua sendo a base.
        const calibradas = valores.map(item => ({
            numero: item.numero,
            valor: item.probabilidadeBase *
                (item.scoreAdaptativo / mediaScore)
        }));

        const somaCalibrada = calibradas.reduce(
            (soma, item) => soma + item.valor,
            0
        );

        if (!Number.isFinite(somaCalibrada) || somaCalibrada <= 0) {
            throw new Error(
                `[EngineLearningBridge] Não foi possível normalizar a distribuição probabilística adaptativa de "${config.loteria}".`
            );
        }

        const probabilidadesAprendidas = calibradas.map(item => ({
            numero: item.numero,
            probabilidade: item.valor / somaCalibrada
        }));

        const somaFinal = probabilidadesAprendidas.reduce(
            (soma, item) => soma + item.probabilidade,
            0
        );

        if (Math.abs(somaFinal - 1) > 1e-9) {
            throw new Error(
                `[EngineLearningBridge] Distribuição probabilística adaptativa não normalizada em "${config.loteria}". Soma=${somaFinal}.`
            );
        }

        return {
            tipo: 'probabilistica',
            conhecimento,
            probabilidadesAprendidas
        };
    }

    // ========================================================
    // ESPECIALISTA
    // ========================================================

    prepararEspecialista(
        dados: number[][],
        config: EngineLearningConfig
    ): SpecialistLearningContext {

        this.validarDados(dados);

        return {
            tipo: 'especialista',
            conhecimento: this.obterConhecimento(config, config.engine || 'specialist')
        };
    }

    // ========================================================
    // HÍBRIDA
    // ========================================================

    prepararHibrida(
        dados: number[][],
        config: EngineLearningConfig
    ): HybridLearningContext {

        this.validarDados(dados);

        return {
            tipo: 'hibrida',
            conhecimento: this.obterConhecimento(config, config.engine || 'hybrid')
        };
    }

    // ========================================================
    // ESTATÍSTICA
    // ========================================================

    prepararEstatistica(
        dados: number[][],
        config: EngineLearningConfig
    ): StatisticalLearningContext {

        this.validarDados(dados);

        return {
            tipo: 'estatistica',
            conhecimento: this.obterConhecimento(config, config.engine || 'statistical')
        };
    }

    // ========================================================
    // SMART RANDOM
    // ========================================================

    prepararSmartRandom(
        dados: number[][],
        config: EngineLearningConfig
    ): SmartRandomLearningContext {

        this.validarDados(dados);

        const conhecimento =
            this.obterConhecimento(config, config.engine || 'smartrandom');

        const brain = new AdaptiveBrain(
            dados,
            {
                maxNumero: config.maxNumero,
                incluirZero: config.incluirZero,
                topPatternsCount:
                    config.topPatternsCount ?? 10,
                numbersPerPattern:
                    config.numbersPerPattern ?? 5,
                recentWindow:
                    config.recentWindow ?? 20
            },
            conhecimento.pesosAdaptativos
        );

        const scores = brain.calcularScores();

        if (!Array.isArray(scores) || scores.length === 0) {
            throw new Error(
                `[EngineLearningBridge] O cérebro não retornou scores para "${config.loteria}".`
            );
        }

        for (const item of scores) {
            if (
                !Number.isInteger(item.numero) ||
                !Number.isFinite(item.score) ||
                item.score < 0
            ) {
                throw new Error(
                    `[EngineLearningBridge] Score adaptativo inválido para "${config.loteria}": número=${item.numero}, score=${item.score}.`
                );
            }
        }

        return {
            tipo: 'smartRandom',
            conhecimento,
            scoresAdaptativos: scores.map(item => ({
                numero: item.numero,
                score: item.score
            }))
        };
    }
    // ========================================================
    // SUPER SETE
    // ========================================================

    prepararSuperSete(
        dados: number[][],
        config: EngineLearningConfig
    ): SuperSeteLearningContext {

        this.validarDados(dados);

        if (config.loteria !== 'supersete') {
            throw new Error(
                `[EngineLearningBridge] prepararSuperSete recebeu uma loteria inválida: "${config.loteria}".`
            );
        }

        if (!config.engine || !config.engine.trim()) {
            throw new Error(
                '[EngineLearningBridge] O identificador do motor é obrigatório para o aprendizado posicional do Super Sete.'
            );
        }

        if (config.period === undefined || config.period === null || config.period === '') {
            throw new Error('[EngineLearningBridge] O período selecionado é obrigatório para resolver os pesos posicionais da Super Sete.');
        }

        const period = normalizePeriod(config.period);
        if (config.monthlyFilter !== undefined) throw new Error('[EngineLearningBridge] Filtros mensais foram desativados; use somente os seis períodos canônicos.');
        const engine = config.engine.trim().toLowerCase();
        const positionalRegistry = new SuperSetePositionalWeightRegistry();
        const resolvedByColumn = Array.from({ length: 7 }, (_, index) => positionalRegistry.resolve(period, engine, index + 1));
        const pesosPorPosicao = resolvedByColumn.map(item => item.weights as unknown as PredictiveScoringWeights);
        const engineParametersByPosition = resolvedByColumn.map(item => item.engineParameters);
        pesosPorPosicao.forEach((weights, index) => {
            validarPredictiveScoringWeights(weights);
            this.validarPesos(weights, `supersete:C${index + 1}`);
        });

        // O conhecimento agregado mantém compatibilidade com o contrato legado;
        // o aprendizado posicional recebe os sete objetos independentes abaixo.
        const first = resolvedByColumn[0];
        const conhecimento: LearnedEngineKnowledge = {
            loteria: 'supersete',
            pesosAdaptativos: { ...pesosPorPosicao[0] },
            versaoPesos: first.modelVersion,
            dataAtualizacaoPesos: first.createdAt,
            periodoPesos: period,
            motorPesos: engine
        };

        const learning = new SuperSeteLearning({
            maxNumero: config.maxNumero,
            incluirZero: config.incluirZero,
            topPatternsCount:
                config.topPatternsCount ?? 10,
            numbersPerPattern:
                config.numbersPerPattern ?? 5,
            recentWindow:
                config.recentWindow ?? 20,
            engineStrategy: engine as import('./SuperSeteColumnAnalytics').SuperSeteEngineStrategy,
            engineParametersByPosition
        });

        const resultado =
            learning.calcularScores(
                dados,
                pesosPorPosicao
            );

        if (
            !resultado ||
            !Array.isArray(resultado.scoresPorPosicao)
        ) {
            throw new Error(
                '[EngineLearningBridge] SuperSeteLearning não retornou scores posicionais válidos.'
            );
        }

        if (resultado.scoresPorPosicao.length !== 7) {
            throw new Error(
                `[EngineLearningBridge] Super Sete deve retornar exatamente 7 posições. Recebido: ${resultado.scoresPorPosicao.length}.`
            );
        }

        for (let posicao = 0; posicao < 7; posicao++) {

            const scores =
                resultado.scoresPorPosicao[posicao];

            if (!Array.isArray(scores) || scores.length !== 10) {
                throw new Error(
                    `[EngineLearningBridge] Posição ${posicao + 1} do Super Sete deve conter exatamente 10 dígitos.`
                );
            }

            for (const item of scores) {

                if (
                    !Number.isInteger(item.numero) ||
                    item.numero < 0 ||
                    item.numero > 9 ||
                    !Number.isFinite(item.score) ||
                    item.score < 0
                ) {
                    throw new Error(
                        `[EngineLearningBridge] Score posicional inválido no Super Sete: posição=${posicao + 1}, número=${item.numero}, score=${item.score}.`
                    );
                }
            }
        }

        return {
            tipo: 'superSete',
            conhecimento,
            engineStrategy: resultado.engineStrategy,
            engineParametersByPosition: resultado.engineParametersByPosition,
            featureContractVersion: resultado.featureContractVersion,
            scoresPorPosicao:
                resultado.scoresPorPosicao.map((scores,index) => applyEmpiricalNumbers('supersete',`column-${index+1}`,scores.map(item=>({numero:item.numero,score:item.score})),engine,period))
        };
    }

    // ========================================================
    // VALIDAÇÕES
    // ========================================================

    private validarDados(dados: number[][]): void {
        if (!Array.isArray(dados)) {
            throw new Error(
                '[EngineLearningBridge] Dados históricos devem ser um array.'
            );
        }

        if (dados.length === 0) {
            throw new Error(
                '[EngineLearningBridge] Dados históricos vazios.'
            );
        }

        for (let i = 0; i < dados.length; i++) {
            if (!Array.isArray(dados[i]) || dados[i].length === 0) {
                throw new Error(
                    `[EngineLearningBridge] Concurso inválido no índice ${i}.`
                );
            }
        }
    }

    private validarConfig(config: EngineLearningConfig): void {
        if (
            typeof config.loteria !== 'string' ||
            config.loteria.trim() === ''
        ) {
            throw new Error(
                '[EngineLearningBridge] Loteria inválida.'
            );
        }

        if (
            !Number.isInteger(config.maxNumero) ||
            config.maxNumero < 1
        ) {
            throw new Error(
                `[EngineLearningBridge] maxNumero inválido: ${config.maxNumero}.`
            );
        }

        if (
            !Number.isInteger(config.quantidadeNumeros) ||
            config.quantidadeNumeros < 1
        ) {
            throw new Error(
                `[EngineLearningBridge] quantidadeNumeros inválida: ${config.quantidadeNumeros}.`
            );
        }
    }

    /** Resolve e aplica os dois modelos posicionais da +Milionária sem cruzar trevos, motores ou períodos. */
    selecionarTrevosMilionaria(
        history: readonly { trevos: number[] }[],
        seed: number,
        config: { loteria: string; period?: string | number; engine?: string }
    ): [number, number] {
        if (config.loteria !== 'milionaria') throw new Error(`[EngineLearningBridge] Modalidade inválida para trevos: ${config.loteria}.`);
        if (config.period === undefined || config.period === null || config.period === '') throw new Error('[EngineLearningBridge] Período obrigatório para os pesos dos trevos da +Milionária.');
        if (!config.engine) throw new Error('[EngineLearningBridge] Motor obrigatório para os pesos dos trevos da +Milionária.');
        const period = normalizePeriod(config.period);
        const engine = config.engine.trim().toLowerCase();
        // CP-17B: as três dimensões da +Milionária consultam o catálogo global.
        // Os trevos continuam independentes e não usam o registro legado paralelo.
        const resolver = new EngineRuntimeWeightResolver();
        const first = resolver.resolve('milionaria', period, engine, undefined, 'trevo-1');
        const second = resolver.resolve('milionaria', period, engine, undefined, 'trevo-2');
        if (first.status !== 'provisional' && first.status !== 'approved') {
            throw new Error('[EngineLearningBridge] Estado de pesos inválido para Trevo 1.');
        }
        if (second.status !== 'provisional' && second.status !== 'approved') {
            throw new Error('[EngineLearningBridge] Estado de pesos inválido para Trevo 2.');
        }
        const firstWeights = first.engineWeights ?? first.weights;
        const secondWeights = second.engineWeights ?? second.weights;
        if(first.trevoPolicy!==second.trevoPolicy)throw new Error('[EngineLearningBridge] Composição dos trevos divergente.');
        const strategy = engine as MilionariaTrevoStrategy;
        return selectMilionariaTrevos(history, seed, strategy, [
            firstWeights as unknown as import('./MilionariaTrevoAnalytics').MilionariaTrevoPositionWeights,
            secondWeights as unknown as import('./MilionariaTrevoAnalytics').MilionariaTrevoPositionWeights
        ],first.trevoPolicy);
    }

    private validarPesos(
        pesos: object,
        loteria: string
    ): void {
        const entradas = Object.entries(pesos as Record<string, number>);

        if (entradas.length === 0) {
            throw new Error(
                `[EngineLearningBridge] Nenhum peso adaptativo disponível para "${loteria}".`
            );
        }

        for (const [nome, valor] of entradas) {
            if (!Number.isFinite(valor) || valor < 0) {
                throw new Error(
                    `[EngineLearningBridge] Peso adaptativo inválido para "${loteria}": ${nome}=${valor}.`
                );
            }
        }
    }
}

// ============================================================
// EXPORT DEFAULT
// ============================================================

export default EngineLearningBridge;
