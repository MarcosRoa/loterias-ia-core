// ============================================
// CAMINHO: src/ai/services/TrainingSampleSufficiency.ts
// DATA: 10/11/2026
// MOTIVO: Separar a quantidade disponível para ajuste e validação sem inventar um mínimo de treinamento não demonstrado.
// ============================================
// IMPLEMENTA:
// - Cálculo explícito da divisão temporal treino/validação.
// - Comparação do orçamento de validação com o tamanho requerido pelo estudo de poder.
// - Indicação da insuficiência de validação e da quantidade faltante.
// - Declaração de que a suficiência do treinamento ainda requer análise de curva de aprendizado.
// ============================================

export interface TrainingSampleSplit {
    totalDraws: number;
    trainingFraction: number;
    trainingDraws: number;
    validationDraws: number;
}

export interface TrainingSampleSufficiencyAssessment extends TrainingSampleSplit {
    requiredValidationDraws: number;
    validationShortfall: number;
    validationAdequateForPowerTarget: boolean;
    trainingSufficiency: 'not-assessed';
    warning: string;
}

export class TrainingSampleSufficiency {
    static split(totalDraws: number, trainingFraction: number): TrainingSampleSplit {
        if (!Number.isInteger(totalDraws) || totalDraws < 1) {
            throw new Error('[TrainingSampleSufficiency] totalDraws deve ser inteiro positivo.');
        }
        if (!Number.isFinite(trainingFraction) || trainingFraction <= 0 || trainingFraction >= 1) {
            throw new Error('[TrainingSampleSufficiency] trainingFraction deve estar entre 0 e 1.');
        }
        const trainingDraws = Math.floor(totalDraws * trainingFraction);
        const validationDraws = totalDraws - trainingDraws;
        if (trainingDraws < 1 || validationDraws < 1) {
            throw new Error('[TrainingSampleSufficiency] A divisão precisa reservar ao menos um concurso para treino e um para validação.');
        }
        return { totalDraws, trainingFraction, trainingDraws, validationDraws };
    }

    static assess(
        totalDraws: number,
        trainingFraction: number,
        requiredValidationDraws: number
    ): TrainingSampleSufficiencyAssessment {
        if (!Number.isInteger(requiredValidationDraws) || requiredValidationDraws < 1) {
            throw new Error('[TrainingSampleSufficiency] requiredValidationDraws deve ser inteiro positivo.');
        }
        const split = this.split(totalDraws, trainingFraction);
        const validationShortfall = Math.max(0, requiredValidationDraws - split.validationDraws);
        return {
            ...split,
            requiredValidationDraws,
            validationShortfall,
            validationAdequateForPowerTarget: validationShortfall === 0,
            trainingSufficiency: 'not-assessed',
            warning: 'Este cálculo avalia somente o orçamento de validação. A suficiência do conjunto de treinamento deve ser estudada separadamente por curva de aprendizado e desempenho walk-forward.'
        };
    }
}
