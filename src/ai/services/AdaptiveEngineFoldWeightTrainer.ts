// CP-13 — INTEGRAÇÃO DE CONTRATOS ENTRE MOTORES E DOMÍNIOS NUMÉRICOS
// CAMINHO: src/ai/services/AdaptiveEngineFoldWeightTrainer.ts
// DATA: 18/11/2026
// MOTIVO: Aceitar contratos em que a quantidade do resultado histórico difere da aposta final.
// RESPONSABILIDADE: Treinar AdaptiveCalibration com a cardinalidade do resultado sorteado, mantendo a cardinalidade de aposta fora do fold trainer.
// INTEGRAÇÕES: AdaptiveEngineCalibrationSupport; AdaptiveCalibration; testes de fold.
// CONTRATOS: O fold recebe somente histórico; quantidade histórica explícita prevalece sobre quantidade de aposta.
// DEPENDÊNCIAS FUTURAS: Agrupamento temporal Dupla Sena e treino posicional Super Sete permanecem pendentes.
// RESTRIÇÕES: Não abre holdout, não publica pesos e não executa campanhas.
// ============================================================
// ============================================
// CAMINHO: src/ai/services/AdaptiveEngineFoldWeightTrainer.ts
// DATA: 12/11/2026
// MOTIVO: Conectar os motores adaptativos ao treinamento walk-forward real por fold, usando somente o segmento de treinamento recebido.
// PACOTE: 017-I-D — Integração do treinamento adaptativo real.
// ============================================
// IMPLEMENTA:
// - Treina pesos com AdaptiveCalibration, FactorEvaluation e AdaptiveLearning reais.
// - Cria uma instância nova por chamada, sem estado global compartilhado.
// - Exige configuração adaptativa explícita e histórico cronológico.
// - Retorna somente pesos aprendidos dentro do fold recebido.
// - Não lê AdaptiveWeights, EngineLearningBridge, arquivos globais ou artefatos do runtime.
// ============================================

import { CsvLoader } from '../../services/CsvLoader';
import { AdaptiveCalibration } from './AdaptiveCalibration';
import { AdaptiveLearningConfig } from './AdaptiveLearning';
import { PredictiveScoring, PredictiveScoringWeights, validarPredictiveScoringWeights } from './PredictiveScoring';
import { TrainingDraw } from './TrainingDatasetFactory';
import { TrainingContext } from './TrainingCampaign';

export interface AdaptiveEngineFoldTrainingConfig {
    maxNumero: number;
    incluirZero: boolean;
    /** Quantidade do jogo-alvo usada na calibração interna. */
    quantidadeNumeros: number;
    /** Quantidade de números por resultado histórico; default mantém compatibilidade legada. */
    quantidadeNumerosSorteadas?: number;
    minTreino: number;
    /** Quantos alvos históricos são processados por ciclo; deve ser pré-configurado. */
    passo: number;
    /** Configuração explícita; defaults implícitos não são aceitos nesta etapa. */
    adaptiveLearning: AdaptiveLearningConfig;
    topPatternsCount?: number;
    numbersPerPattern?: number;
    recentWindow?: number;
}

function compareDraws(a: TrainingDraw, b: TrainingDraw): number {
    return a.timestamp - b.timestamp || a.contest - b.contest || (a.drawNumber ?? 1) - (b.drawNumber ?? 1);
}

function validateTrainingDraws(
    draws: readonly TrainingDraw[],
    config: AdaptiveEngineFoldTrainingConfig,
    engine: string
): void {
    if (!Array.isArray(draws) || draws.length < config.minTreino + 1) {
        throw new Error(`[${engine}] AdaptiveCalibration precisa de pelo menos ${config.minTreino + 1} concursos no fold; recebidos ${draws?.length ?? 0}.`);
    }
    const seen = new Set<string>();
    let previous: TrainingDraw | null = null;
    const min = config.incluirZero ? 0 : 1;
    for (let index = 0; index < draws.length; index += 1) {
        const draw = draws[index];
        if (!draw || !Number.isInteger(draw.contest) || draw.contest < 1 ||
            typeof draw.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(draw.date) ||
            !Number.isFinite(draw.timestamp) || !Array.isArray(draw.numbers) ||
            draw.numbers.length !== (config.quantidadeNumerosSorteadas ?? config.quantidadeNumeros)) {
            throw new Error(`[${engine}] Concurso inválido no fold em training[${index}].`);
        }
        const parsedDate = Date.parse(`${draw.date}T12:00:00.000Z`);
        if (!Number.isFinite(parsedDate)) throw new Error(`[${engine}] Data inválida em training[${index}].`);
        const key = `${draw.contest}|${draw.date}`;
        if (seen.has(key)) throw new Error(`[${engine}] Concurso duplicado no fold: ${key}.`);
        seen.add(key);
        if (previous && compareDraws(draw, previous) <= 0) {
            throw new Error(`[${engine}] Histórico do fold fora da ordem cronológica em training[${index}].`);
        }
        const unique = new Set(draw.numbers);
        if (unique.size !== draw.numbers.length || draw.numbers.some((number: number) =>
            !Number.isInteger(number) || number < min || number > config.maxNumero
        )) {
            throw new Error(`[${engine}] Dezenas inválidas ou duplicadas em training[${index}].`);
        }
        previous = draw;
    }
}

function validateConfig(config: AdaptiveEngineFoldTrainingConfig, engine: string): void {
    if (!config || !Number.isInteger(config.maxNumero) || config.maxNumero < 1 ||
        typeof config.incluirZero !== 'boolean' ||
        !Number.isInteger(config.quantidadeNumeros) || config.quantidadeNumeros < 1 ||
        config.quantidadeNumeros > config.maxNumero + (config.incluirZero ? 1 : 0) ||
        (config.quantidadeNumerosSorteadas !== undefined &&
            (!Number.isInteger(config.quantidadeNumerosSorteadas) || config.quantidadeNumerosSorteadas < 1 ||
             config.quantidadeNumerosSorteadas > config.maxNumero + (config.incluirZero ? 1 : 0))) ||
        !Number.isInteger(config.minTreino) || config.minTreino < 1 ||
        !Number.isInteger(config.passo) || config.passo < 1) {
        throw new Error(`[${engine}] Configuração do treinamento adaptativo por fold inválida.`);
    }
    const adaptive = config.adaptiveLearning;
    const required: Array<keyof AdaptiveLearningConfig> = [
        'pesoMinimo', 'pesoMaximo', 'alteracaoMaxima', 'amostrasMinimas',
        'concursosMinimos', 'sensibilidade', 'suavizacao'
    ];
    if (!adaptive || required.some(key => typeof adaptive[key] !== 'number' || !Number.isFinite(adaptive[key]))) {
        throw new Error(`[${engine}] adaptiveLearning precisa informar explicitamente os sete parâmetros.`);
    }
}

/** Treinador stateless: cada chamada inicia um AdaptiveCalibration novo e isolado. */
export class AdaptiveEngineFoldWeightTrainer {
    static baseline(): PredictiveScoringWeights {
        const weights = new PredictiveScoring().getWeights();
        validarPredictiveScoringWeights(weights);
        return { ...weights };
    }

    static train(
        draws: readonly TrainingDraw[],
        context: TrainingContext,
        config: AdaptiveEngineFoldTrainingConfig
    ): PredictiveScoringWeights {
        const engine = context?.engine?.trim().toLowerCase() || 'adaptive-engine';
        validateConfig(config, engine);
        const lottery = CsvLoader.normalizeLotteryType(context.lottery);
        validateTrainingDraws(draws, config, engine);

        // Snapshot defensivo: AdaptiveCalibration recebe somente o fold fornecido.
        const trainingSnapshot = draws.map(draw => [...draw.numbers]);
        const calibration = new AdaptiveCalibration({
            loteria: lottery,
            maxNumero: config.maxNumero,
            incluirZero: config.incluirZero,
            quantidadeNumeros: config.quantidadeNumerosSorteadas ?? config.quantidadeNumeros,
            minTreino: config.minTreino,
            passo: config.passo,
            topPatternsCount: config.topPatternsCount,
            numbersPerPattern: config.numbersPerPattern,
            recentWindow: config.recentWindow,
            adaptiveLearning: { ...config.adaptiveLearning }
        });
        const result = calibration.executar(trainingSnapshot);
        const weights = { ...result.pesosFinais };
        validarPredictiveScoringWeights(weights);
        return weights;
    }
}
