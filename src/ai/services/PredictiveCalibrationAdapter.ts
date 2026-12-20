// CP-13 — INTEGRAÇÃO DE CONTRATOS ENTRE MOTORES E DOMÍNIOS NUMÉRICOS
// CAMINHO: src/ai/services/PredictiveCalibrationAdapter.ts
// DATA: 18/11/2026
// MOTIVO: Preparar o contrato preditivo para distinguir tamanho do resultado histórico e tamanho da aposta.
// RESPONSABILIDADE: Validar histórico e baseline com a cardinalidade correta, mantendo a seleção final no tamanho da aposta.
// INTEGRAÇÕES: AdaptiveCalibration; NumericalLotteryContracts; WalkForwardTrainer; EngineProbabilityCalibrationRunner.
// CONTRATOS: quantidadeNumeros é a cardinalidade da aposta no contrato externo; quantidadeNumerosSorteadas, quando necessária, descreve o histórico.
// DEPENDÊNCIAS FUTURAS: Dupla Sena agrupada, dimensões auxiliares e Super Sete posicional continuam gates independentes.
// RESTRIÇÕES: Declara sete modalidades numéricas não posicionais; não executa holdout/campanhas confirmatórias.
// ============================================================
// ============================================
// CP-13 — CATÁLOGO EXPLÍCITO DE COBERTURA
// CAMINHO: src/ai/services/PredictiveCalibrationAdapter.ts
// DATA: 18/11/2026
// MOTIVO: Expor a declaração de suporte do adaptador preditivo como fonte única da auditoria.
// RESPONSABILIDADE: Preservar a lista efetivamente aceita por supports().
// INTEGRAÇÕES: ProjectReadinessAudit; TrainingAdapterRegistry.
// CONTRATOS: Sete modalidades numéricas não posicionais permanecem declaradas; extras são avaliados pelo wrapper compartilhado do TrainingJobFactory.
// DEPENDÊNCIAS FUTURAS: CP-14 poderá consultar a cobertura sem instanciar ou executar o adaptador.
// RESTRIÇÕES: Não habilita modalidades especiais, não treina, não publica e não ativa engines.
// ============================================
// ============================================
// CAMINHO: src/ai/services/PredictiveCalibrationAdapter.ts
// DATA: 15/11/2026
// MOTIVO: Emitir evidência OOS explícita por concurso a partir dos passos reais do WalkForwardTrainer, sem perder a identidade do alvo.
// ============================================
// IMPLEMENTA:
// - Mantém o treinamento e avaliação preditiva existentes.
// - Expõe a configuração de calibração após validar a modalidade suportada.
// - Continua bloqueando modalidades especiais e Super Sete neste adaptador global.
// ============================================
import { AdaptiveCalibration, AdaptiveCalibrationConfig } from './AdaptiveCalibration';
import { CsvLoader } from '../../services/CsvLoader';
import { validateNumericalLotteryEngineConfiguration } from './NumericalLotteryContracts';
import { AdaptiveBrain } from './AdaptiveBrain';
import {
  PredictiveScoring,
  PredictiveScoringWeights
} from './PredictiveScoring';
import { NativeTrainingAdapter } from './TrainingJobFactory';
import { TrainingDraw } from './TrainingDatasetFactory';
import { TrainingContext, TrainingCampaignConfig, EvaluationResult } from './TrainingCampaign';
import { WalkForwardTrainer } from './WalkForwardTrainer';
import { HypergeometricBaselineConfig } from './HypergeometricBaseline';
import { LearningCurveEvaluator, LearningCurveReport } from './LearningCurveEvaluator';

export const PREDICTIVE_SUPPORTED_LOTTERIES = ['megasena', 'quina', 'lotofacil', 'lotomania', 'timemania', 'milionaria', 'diadesorte'] as const;

export interface PredictiveCalibrationAdapterConfig extends Omit<AdaptiveCalibrationConfig, 'loteria'> {
  /** Quantidade selecionada no jogo final. */
  quantidadeNumeros: number;
  /** Quantidade em cada resultado histórico; obrigatória quando difere da aposta. */
  quantidadeNumerosSorteadas?: number;
}

export interface PredictiveCalibrationAdapterOptions {
  /** Configuração real da modalidade, incluindo domínio, tamanho da aposta e tamanho do sorteio. */
  getCalibrationConfig(context: TrainingContext): PredictiveCalibrationAdapterConfig;
  getCampaignConfig(context: TrainingContext): TrainingCampaignConfig;
  /** Baseline independente dos parâmetros de calibração; permite registrar regras mesmo em perfis ainda draft. */
  getChanceBaselineConfig?(context: TrainingContext): HypergeometricBaselineConfig;
}

function asNumberHistory(draws: readonly TrainingDraw[]): number[][] {
  return draws.map(draw => [...draw.numbers]);
}

export class PredictiveCalibrationAdapter implements NativeTrainingAdapter<PredictiveScoringWeights> {
  readonly engine = 'predictive';
  /** Validação expanding-window via WalkForwardTrainer, com pesos congelados no holdout. */
  readonly evaluationProtocol = 'expanding-window' as const;

  /**
   * Este adaptador pontua as dezenas principais nas modalidades não posicionais declaradas.
   * TrainingJobFactory acrescenta avaliação independente de dimensões auxiliares e zero acertos.
   * Dupla Sena, Super Sete e Loteca permanecem fora deste contrato.
   */
  readonly supportedLotteries = PREDICTIVE_SUPPORTED_LOTTERIES;

  supports(context: TrainingContext): boolean {
    try {
      const lottery = CsvLoader.normalizeLotteryType(context.lottery);
      if (lottery === 'duplasena') return context.drawNumber === 1 || context.drawNumber === 2;
      return this.supportedLotteries.includes(lottery as typeof this.supportedLotteries[number]);
    } catch {
      return false;
    }
  }

  getUnsupportedReason(context: TrainingContext): string {
    let lottery = context.lottery;
    try { lottery = CsvLoader.normalizeLotteryType(context.lottery); } catch { /* mantém o valor recebido */ }

    const reasons: Readonly<Record<string, string>> = {
      duplasena: 'a calibração atual ainda não agrupa os dois sorteios do mesmo concurso durante o treinamento',
      
      
      
      
      supersete: 'a modalidade exige treinamento e avaliação posicionais separados por coluna',
      loteca: 'a modalidade exige prognóstico esportivo posicional por partida'
    };
    const detail = reasons[lottery] ?? 'não existe implementação de treinamento validada para essa modalidade';
    return `[PredictiveCalibrationAdapter] A modalidade "${context.lottery}" não é suportada: ${detail}.`;
  }

  private assertSupported(context: TrainingContext): void {
    if (!this.supports(context)) {
      throw new Error(this.getUnsupportedReason(context));
    }
  }

  constructor(private readonly options: PredictiveCalibrationAdapterOptions) {
    if (!options || typeof options.getCalibrationConfig !== 'function' ||
        typeof options.getCampaignConfig !== 'function') {
      throw new Error('[PredictiveCalibrationAdapter] Configurações obrigatórias ausentes.');
    }
  }

  /** Expõe a configuração posicional/numérica usada pelo mesmo adaptador para calibração OOS. */
  getProbabilityCalibrationConfig(context: TrainingContext): Omit<AdaptiveCalibrationConfig, 'loteria'> {
    this.assertSupported(context);
    const config = this.options.getCalibrationConfig(context);
    const { quantidadeNumerosSorteadas, ...adaptiveConfig } = config;
    return {
      ...adaptiveConfig,
      quantidadeNumeros: quantidadeNumerosSorteadas ?? config.quantidadeNumeros
    };
  }

  getBaseline(context: TrainingContext): PredictiveScoringWeights {
    this.assertSupported(context);
    return new PredictiveScoring().getWeights();
  }

  train(draws: readonly TrainingDraw[], context: TrainingContext): PredictiveScoringWeights {
    this.assertSupported(context);
    const config = this.options.getCalibrationConfig(context);
    this.validateCalibrationConfig(config, context);
    const { quantidadeNumerosSorteadas, ...adaptiveConfig } = config;
    const calibration = new AdaptiveCalibration({
      ...adaptiveConfig,
      quantidadeNumeros: quantidadeNumerosSorteadas ?? config.quantidadeNumeros,
      loteria: context.lottery
    });
    const result = calibration.executar(asNumberHistory(draws));
    return result.pesosFinais;
  }

  
  evaluate(
    validationDraws: readonly TrainingDraw[],
    weights: PredictiveScoringWeights,
    context: TrainingContext,
    trainingDraws: readonly TrainingDraw[] = []
  ): EvaluationResult {
    this.assertSupported(context);
    this.validateWeights(weights, context);
    if (trainingDraws.length === 0) {
      throw new Error('[PredictiveCalibrationAdapter] Histórico de treinamento ausente para validação.');
    }

    const config = this.options.getCalibrationConfig(context);
    this.validateCalibrationConfig(config, context);
    if (trainingDraws.length < config.minTreino) {
      throw new Error(
        `[PredictiveCalibrationAdapter] Histórico insuficiente para avaliar: ${trainingDraws.length}; mínimo ${config.minTreino}.`
      );
    }
    if (validationDraws.length === 0) {
      throw new Error('[PredictiveCalibrationAdapter] Segmento de validação vazio.');
    }

    const initialHistory = asNumberHistory(trainingDraws);
    initialHistory.forEach((draw, index) =>
      this.validateDraw(draw, config, `training[${index}]`)
    );
    validationDraws.forEach((draw, index) =>
      this.validateDraw(draw.numbers, config, `validation[${index}]`)
    );

    // A campanha é treinada offline antes deste método. Durante o holdout os pesos
    // permanecem congelados: apenas o histórico observável cresce após cada resultado.
    // Isso avalia a versão candidata realmente treinada, sem atualizá-la com o próprio
    // segmento que está sendo usado para medir seu desempenho.
    const orderedDraws = [...trainingDraws, ...validationDraws];
    const report = WalkForwardTrainer.executar(
      orderedDraws,
      weights,
      {
        initialWindow: trainingDraws.length,
        maxEvaluations: validationDraws.length
      },
      {
        fit: (_history, previousWeights) => previousWeights,
        predict: (history, currentWeights, targetIndex) => {
          const numberHistory = asNumberHistory(history);
          if (numberHistory.length < config.minTreino) {
            throw new Error(
              `[PredictiveCalibrationAdapter] Histórico insuficiente no alvo ${targetIndex}: ${numberHistory.length}.`
            );
          }
          const brain = new AdaptiveBrain(
            numberHistory,
            {
              maxNumero: config.maxNumero,
              incluirZero: config.incluirZero,
              topPatternsCount: config.topPatternsCount ?? 10,
              numbersPerPattern: config.numbersPerPattern ?? 5,
              recentWindow: config.recentWindow ?? 20
            },
            currentWeights
          );

          return brain.calcularScores()
            .sort((a, b) => b.score - a.score || a.numero - b.numero)
            .slice(0, config.quantidadeNumeros)
            .map(item => item.numero);
        },
        score: (prediction, actual, targetIndex) => {
          this.validateDraw(actual.numbers, config, `actual[${targetIndex}]`);
          return prediction.filter(number => actual.numbers.includes(number)).length;
        }
      }
    );

    return {
      evaluatedDraws: report.evaluatedDraws,
      meanHits: report.scoreMean,
      scores: report.scores,
      drawEvidence: report.steps.map(step => ({
        contest: step.actual.contest,
        date: step.actual.date,
        ...(step.actual.drawNumber !== undefined ? { drawNumber: step.actual.drawNumber } : {}),
        hits: step.score
      }))
    };
  }

  validateWeights(weights: PredictiveScoringWeights, _context: TrainingContext): void {
    const expected = Object.keys(new PredictiveScoring().getWeights()).sort();
    if (!weights || typeof weights !== 'object' || Array.isArray(weights)) {
      throw new Error('[PredictiveCalibrationAdapter] Pesos devem ser um objeto.');
    }
    const actual = Object.keys(weights).sort();
    if (actual.length !== expected.length || actual.some((key, i) => key !== expected[i])) {
      throw new Error('[PredictiveCalibrationAdapter] Campos de pesos incompatíveis com PredictiveScoring.');
    }
    if (Object.values(weights).some(value => !Number.isFinite(value) || value < 0)) {
      throw new Error('[PredictiveCalibrationAdapter] Peso não finito ou negativo.');
    }
    if (Object.values(weights).reduce((sum, value) => sum + value, 0) <= 0) {
      throw new Error('[PredictiveCalibrationAdapter] A soma dos pesos deve ser maior que zero.');
    }
  }

  /**
   * Executa uma curva exploratória com amostras crescentes e uma validação futura comum.
   * O resultado é inelegível para publicação; serve somente para selecionar parâmetros
   * no bloco de desenvolvimento antes de abrir um holdout confirmatório intocado.
   */
  avaliarCurvaAprendizado(
    input: {
      analysisId: string;
      createdAt: string;
      preRegistration: string;
      algorithmFingerprint: string;
      configurationFingerprint: string;
      developmentDraws: readonly TrainingDraw[];
      exploratoryValidationDraws: readonly TrainingDraw[];
      trainingSizes: readonly number[];
    },
    context: TrainingContext
  ): LearningCurveReport {
    this.assertSupported(context);
    const config = this.options.getCalibrationConfig(context);
    this.validateCalibrationConfig(config, context);
    if (input.trainingSizes.some(size => size < config.minTreino)) {
      throw new Error(
        `[PredictiveCalibrationAdapter] Curva solicitou tamanho abaixo de minTreino=${config.minTreino}.`
      );
    }

    return LearningCurveEvaluator.avaliar({
      analysisId: input.analysisId,
      profileKey: `${CsvLoader.normalizeLotteryType(context.lottery)}|${context.period}|${this.engine}`,
      createdAt: input.createdAt,
      preRegistration: input.preRegistration,
      algorithmFingerprint: input.algorithmFingerprint,
      configurationFingerprint: input.configurationFingerprint,
      context,
      developmentDraws: input.developmentDraws,
      exploratoryValidationDraws: input.exploratoryValidationDraws,
      trainingSizes: input.trainingSizes,
      chanceBaseline: this.getChanceBaselineConfig(context),
      getDate: draw => draw.date,
      getUnitKey: draw => `${draw.contest}|${draw.date}`,
      callbacks: {
        evaluationProtocol: this.evaluationProtocol,
        train: (draws, currentContext) => this.train(draws, currentContext),
        evaluate: (validation, weights, currentContext, training) =>
          this.evaluate(validation, weights, currentContext, training),
        validateWeights: (weights, currentContext) => this.validateWeights(weights, currentContext)
      }
    });
  }

  getCampaignConfig(context: TrainingContext): TrainingCampaignConfig {
    this.assertSupported(context);
    return this.options.getCampaignConfig(context);
  }

  /** Baseline hipergeométrico para as sete modalidades numéricas não posicionais declaradas. */
  getChanceBaselineConfig(context: TrainingContext): HypergeometricBaselineConfig {
    this.assertSupported(context);
    if (this.options.getChanceBaselineConfig) {
      return { ...this.options.getChanceBaselineConfig(context) };
    }
    const config = this.options.getCalibrationConfig(context);
    const lottery = CsvLoader.normalizeLotteryType(context.lottery);
    const drawnNumbersByLottery: Readonly<Record<string, number>> = {
      megasena: 6,
      quina: 5,
      lotofacil: 15,
      duplasena: 6,
      lotomania: 20,
      timemania: 7,
      milionaria: 6,
      diadesorte: 7
    };
    const drawnNumbers = drawnNumbersByLottery[lottery];
    const populationSize = config.maxNumero + (config.incluirZero ? 1 : 0);
    if (!drawnNumbers || !Number.isInteger(populationSize) || populationSize < drawnNumbers) {
      throw new Error(`[PredictiveCalibrationAdapter] Não há baseline hipergeométrico configurado para ${lottery}.`);
    }
    return {
      populationSize,
      drawnNumbers,
      selectedNumbers: config.quantidadeNumeros
    };
  }

  private validateCalibrationConfig(
    config: PredictiveCalibrationAdapterConfig,
    context: TrainingContext
  ): void {
    if (!config || !Number.isInteger(config.maxNumero) || config.maxNumero < 1) {
      throw new Error(`[PredictiveCalibrationAdapter] maxNumero inválido para ${context.lottery}.`);
    }
    validateNumericalLotteryEngineConfiguration(context.lottery, {
      maxNumero: config.maxNumero,
      incluirZero: config.incluirZero,
      quantidadeNumeros: config.quantidadeNumeros,
      quantidadeNumerosSorteadas: config.quantidadeNumerosSorteadas
    }, this.engine);
    if (!Number.isInteger(config.quantidadeNumeros) || config.quantidadeNumeros < 1 ||
        config.quantidadeNumeros > config.maxNumero + (config.incluirZero ? 1 : 0)) {
      throw new Error(`[PredictiveCalibrationAdapter] quantidadeNumeros inválida para ${context.lottery}.`);
    }
    if (!Number.isInteger(config.minTreino) || config.minTreino < 1) {
      throw new Error(`[PredictiveCalibrationAdapter] minTreino inválido para ${context.lottery}.`);
    }
    if (!Number.isInteger(config.passo) || config.passo < 1) {
      throw new Error(`[PredictiveCalibrationAdapter] passo inválido para ${context.lottery}.`);
    }
  }

  private validateDraw(numbers: readonly number[], config: PredictiveCalibrationAdapterConfig, label: string): void {
    const expected = config.quantidadeNumerosSorteadas ?? config.quantidadeNumeros;
    if (!Array.isArray(numbers) || numbers.length !== expected) {
      throw new Error(`[PredictiveCalibrationAdapter] Quantidade histórica inválida em ${label}; esperado ${expected}, recebido ${numbers?.length ?? 0}.`);
    }
    const seen = new Set<number>();
    for (const number of numbers) {
      if (!Number.isInteger(number) || number < 0 || number > config.maxNumero ||
          (number === 0 && !config.incluirZero)) {
        throw new Error(`[PredictiveCalibrationAdapter] Número fora do domínio em ${label}: ${number}.`);
      }
      if (seen.has(number)) {
        throw new Error(`[PredictiveCalibrationAdapter] Número duplicado em ${label}: ${number}.`);
      }
      seen.add(number);
    }
  }
}
