// ============================================
// CAMINHO: src/ai/services/WalkForwardTrainer.ts
// DATA: 08/11/2026
// MOTIVO: Padronizar a avaliação temporal expanding-window e impedir vazamento do resultado-alvo.
// ============================================
// IMPLEMENTA:
// - Ajuste opcional do modelo usando exclusivamente o histórico anterior ao alvo.
// - Previsão executada antes de disponibilizar o resultado real ao avaliador.
// - Atualização do histórico somente após o encerramento da pontuação do alvo.
// - Janela inicial mínima e limite opcional de avaliações finais.
// - Relatório compacto por padrão, sem copiar todo o histórico em cada etapa.
// - Captura opcional do histórico por etapa para depuração controlada.
// ============================================

export interface WalkForwardStep<TDraw, TPrediction, TWeights> {
  targetIndex: number;
  trainingDrawCount: number;
  /** Incluído somente quando includeTrainingHistory=true. */
  trainingDraws?: readonly TDraw[];
  weights: TWeights;
  prediction: TPrediction;
  /** O resultado real só é anexado ao relatório depois da previsão e pontuação. */
  actual: TDraw;
  score: number;
}

export interface WalkForwardConfig {
  /** Quantidade mínima de concursos anteriores antes da primeira previsão. */
  initialWindow: number;
  /** Avalia apenas os N alvos finais, mantendo todo o passado anterior a cada alvo. */
  maxEvaluations?: number;
  /** Copia o histórico de cada etapa para diagnóstico; desativado por padrão. */
  includeTrainingHistory?: boolean;
}

export interface WalkForwardCallbacks<TDraw, TPrediction, TWeights> {
  /** Ajusta ou mantém pesos usando exclusivamente o histórico recebido. */
  fit(trainingDraws: readonly TDraw[], previousWeights: TWeights, targetIndex: number): TWeights;
  /** Prevê o próximo concurso usando somente o histórico recebido e os pesos. */
  predict(trainingDraws: readonly TDraw[], weights: TWeights, targetIndex: number): TPrediction;
  /** Só é chamado depois de predict; aqui o resultado-alvo passa a ser conhecido. */
  score(prediction: TPrediction, actual: TDraw, targetIndex: number): number;
}

export interface WalkForwardReport<TDraw, TPrediction, TWeights> {
  evaluatedDraws: number;
  initialWindow: number;
  firstTargetIndex: number;
  lastTargetIndex: number;
  scoreMean: number;
  scores: number[];
  steps: Array<WalkForwardStep<TDraw, TPrediction, TWeights>>;
}

export class WalkForwardTrainer {
  static executar<TDraw, TPrediction, TWeights>(
    draws: readonly TDraw[],
    initialWeights: TWeights,
    config: WalkForwardConfig,
    callbacks: WalkForwardCallbacks<TDraw, TPrediction, TWeights>
  ): WalkForwardReport<TDraw, TPrediction, TWeights> {
    if (!Array.isArray(draws)) throw new Error('[WalkForwardTrainer] draws deve ser um array.');
    if (!config || !Number.isInteger(config.initialWindow) || config.initialWindow < 1) {
      throw new Error('[WalkForwardTrainer] initialWindow deve ser inteiro >= 1.');
    }
    if (draws.length <= config.initialWindow) {
      throw new Error('[WalkForwardTrainer] Histórico insuficiente: é necessário ao menos um concurso após a janela inicial.');
    }
    if (config.maxEvaluations !== undefined &&
        (!Number.isInteger(config.maxEvaluations) || config.maxEvaluations < 1)) {
      throw new Error('[WalkForwardTrainer] maxEvaluations deve ser inteiro >= 1.');
    }
    if (!callbacks || typeof callbacks.fit !== 'function' ||
        typeof callbacks.predict !== 'function' || typeof callbacks.score !== 'function') {
      throw new Error('[WalkForwardTrainer] callbacks fit, predict e score são obrigatórios.');
    }

    const firstTarget = Math.max(
      config.initialWindow,
      draws.length - (config.maxEvaluations ?? draws.length)
    );
    let weights = initialWeights;
    const steps: Array<WalkForwardStep<TDraw, TPrediction, TWeights>> = [];
    const scores: number[] = [];

    for (let targetIndex = firstTarget; targetIndex < draws.length; targetIndex++) {
      // Snapshot de array separado e congelado: callbacks não podem inserir/remover
      // registros do conjunto original nem alcançar draws[targetIndex].
      const history = Object.freeze(draws.slice(0, targetIndex)) as readonly TDraw[];

      // Ordem deliberada: fit -> predict -> score(actual). O alvo não é passado
      // a fit nem predict; só entra no sistema depois que a previsão foi produzida.
      const fittedWeights = callbacks.fit(history, weights, targetIndex);
      const prediction = callbacks.predict(history, fittedWeights, targetIndex);
      const actual = draws[targetIndex];
      const score = callbacks.score(prediction, actual, targetIndex);

      if (!Number.isFinite(score)) {
        throw new Error(`[WalkForwardTrainer] Pontuação inválida no índice ${targetIndex}.`);
      }

      weights = fittedWeights;
      scores.push(score);
      steps.push({
        targetIndex,
        trainingDrawCount: history.length,
        ...(config.includeTrainingHistory ? { trainingDraws: [...history] } : {}),
        weights: fittedWeights,
        prediction,
        actual,
        score
      });
    }

    if (scores.length === 0) {
      throw new Error('[WalkForwardTrainer] Nenhum alvo foi avaliado.');
    }

    return {
      evaluatedDraws: scores.length,
      initialWindow: config.initialWindow,
      firstTargetIndex: firstTarget,
      lastTargetIndex: draws.length - 1,
      scoreMean: scores.reduce((sum, score) => sum + score, 0) / scores.length,
      scores,
      steps
    };
  }
}
