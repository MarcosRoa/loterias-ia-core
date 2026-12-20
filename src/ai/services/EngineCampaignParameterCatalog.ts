// ============================================
// CAMINHO: src/ai/services/EngineCampaignParameterCatalog.ts
// DATA: 13/11/2026
// MOTIVO: Consolidar o contrato técnico verificável das oito engines e das três loterias do piloto 020, sem inventar ou aprovar parâmetros.
// PACOTE: 020-C1 — Matriz de parâmetros técnicos.
// ============================================
// IMPLEMENTA:
// - Reúne limites, defaults de implementação, campos obrigatórios e fórmulas observadas nos adaptadores.
// - Distingue mínimo padrão auditado de piso aceito pelo código.
// - Documenta parâmetros compartilhados de campanha, baseline e calibração probabilística.
// - Não gera perfis, não escolhe valores experimentais, não aprova e não inicia treinamento.
// ============================================

export const CAMPAIGN_PILOT_LOTTERIES = ['megasena', 'quina', 'lotofacil'] as const;
export const CAMPAIGN_PILOT_ENGINES = [
    'conservative', 'balanced', 'aggressive', 'statistical',
    'specialist', 'hybrid', 'probability', 'smartrandom'
] as const;

export type CampaignPilotLottery = typeof CAMPAIGN_PILOT_LOTTERIES[number];
export type CampaignPilotEngine = typeof CAMPAIGN_PILOT_ENGINES[number];

export interface LotteryTechnicalRules {
    lottery: CampaignPilotLottery;
    populationSize: number;
    drawnNumbers: number;
    selectedNumbers: number;
    maxNumero: number;
    incluirZero: false;
    source: string;
}

export interface EngineParameterContract {
    engine: CampaignPilotEngine;
    family: 'fixed' | 'adaptive';
    adapterDefaultMinTrainingDraws: number;
    codeMinimumTrainingDraws: number;
    requiredCalibrationFields: readonly string[];
    optionalCalibrationFields: readonly string[];
    adaptiveLearningRequired: boolean;
    fixedWeightBaseline?: Readonly<Record<string, number>>;
    scoringContract: string;
    implementationEvidence: readonly string[];
    reviewNotes: readonly string[];
}

export interface SharedParameterContract {
    evaluationSeed: {
        required: true;
        constraint: 'integer';
        rationale: string;
    };
    campaignConfig: {
        trainingFraction: '(0, 1)';
        minValidationDraws: 'integer >= 3 in preflight';
        minAbsoluteGain: 'finite number >= 0';
        minimumStabilityDrawsPerWindow: 'integer >= 1; implementation default 10';
        minRelativeGainPercent: 'optional finite number';
        protocol: 'expanding-window';
    };
    probabilityCalibrationConfig: {
        calibrationFraction: '[0.1, 0.9]';
        minObservations: 'positive integer; implementation default 100';
        minPositiveEvents: 'positive integer; implementation default 10';
        minNegativeEvents: 'positive integer; implementation default 10';
        reliabilityBinCount: 'integer [2, 100]; implementation default 10';
        minCalibrationDraws: 'positive integer; required by campaign preflight';
        minHoldoutDraws: 'positive integer; required by campaign preflight';
    };
    approval: readonly string[];
}

const LOTTERY_RULES: Readonly<Record<CampaignPilotLottery, LotteryTechnicalRules>> = {
    megasena: {
        lottery: 'megasena', populationSize: 60, drawnNumbers: 6,
        selectedNumbers: 6, maxNumero: 60, incluirZero: false,
        source: 'ExploratoryLearningCurveRunner.resolveCalibrationConfig; CsvParser lottery rules'
    },
    quina: {
        lottery: 'quina', populationSize: 80, drawnNumbers: 5,
        selectedNumbers: 5, maxNumero: 80, incluirZero: false,
        source: 'ExploratoryLearningCurveRunner.resolveCalibrationConfig; CsvParser lottery rules'
    },
    lotofacil: {
        lottery: 'lotofacil', populationSize: 25, drawnNumbers: 15,
        selectedNumbers: 15, maxNumero: 25, incluirZero: false,
        source: 'ExploratoryLearningCurveRunner.resolveCalibrationConfig; CsvParser lottery rules'
    }
};

const ENGINE_CONTRACTS: Readonly<Record<CampaignPilotEngine, EngineParameterContract>> = {
    conservative: {
        engine: 'conservative', family: 'fixed',
        adapterDefaultMinTrainingDraws: 15, codeMinimumTrainingDraws: 15,
        requiredCalibrationFields: ['maxNumero', 'incluirZero', 'quantidadeNumeros'],
        optionalCalibrationFields: ['minTreino'],
        adaptiveLearningRequired: false,
        fixedWeightBaseline: { frequencia: 0.70, atraso: 0.30 },
        scoringContract: 'Frequência normalizada × 0,70 + atraso normalizado × 0,30; pesos de baseline fixos.',
        implementationEvidence: ['ConservativeCalibrationAdapter.DEFAULT_WEIGHTS', 'ConservativeCalibrationAdapter.validateConfig'],
        reviewNotes: ['minTreino explícito não pode ser inferior a 15.', 'Pesos versionados por período só são resolvidos quando a flag LOTTERY_PERIOD_WEIGHTS_ENABLED está ativa.']
    },
    balanced: {
        engine: 'balanced', family: 'fixed',
        adapterDefaultMinTrainingDraws: 20, codeMinimumTrainingDraws: 20,
        requiredCalibrationFields: ['maxNumero', 'incluirZero', 'quantidadeNumeros'],
        optionalCalibrationFields: ['minTreino', 'numbersPerPattern'],
        adaptiveLearningRequired: false,
        fixedWeightBaseline: { frequencia: 0.25, atraso: 0.25, probabilidade: 0.25, padrao: 0.25 },
        scoringContract: 'Quatro fatores com pesos-base iguais; numbersPerPattern tem default de implementação 3.',
        implementationEvidence: ['BalancedCalibrationAdapter.DEFAULT_WEIGHTS', 'BalancedCalibrationAdapter.validateConfig'],
        reviewNotes: ['minTreino explícito não pode ser inferior a 20.', 'O default de numbersPerPattern reproduz o motor; não é uma escolha experimental aprovada.']
    },
    aggressive: {
        engine: 'aggressive', family: 'fixed',
        adapterDefaultMinTrainingDraws: 25, codeMinimumTrainingDraws: 25,
        requiredCalibrationFields: ['maxNumero', 'incluirZero', 'quantidadeNumeros'],
        optionalCalibrationFields: ['minTreino', 'numbersPerPattern', 'topPatternsCount'],
        adaptiveLearningRequired: false,
        fixedWeightBaseline: { padrao: 0.40, probabilidade: 0.30, frequencia: 0.20, atraso: 0.10 },
        scoringContract: 'Padrão 0,40 + probabilidade 0,30 + frequência 0,20 + atraso 0,10; defaults de seleção: cinco números por padrão e oito padrões.',
        implementationEvidence: ['AggressiveCalibrationAdapter.DEFAULT_WEIGHTS', 'AggressiveCalibrationAdapter.validateConfig'],
        reviewNotes: ['minTreino explícito não pode ser inferior a 25.', 'numbersPerPattern e topPatternsCount têm defaults de implementação 5 e 8.']
    },
    statistical: {
        engine: 'statistical', family: 'adaptive',
        adapterDefaultMinTrainingDraws: 300, codeMinimumTrainingDraws: 10,
        requiredCalibrationFields: ['maxNumero', 'incluirZero', 'quantidadeNumeros', 'minTreino', 'passo', 'adaptiveLearning', 'temDispersao'],
        optionalCalibrationFields: ['dispersao'],
        adaptiveLearningRequired: true,
        scoringContract: 'Combina frequência adaptativa e atraso adaptativo com proporção-base 0,60/0,40; dispersão é condicional e tem de ser explicitada.',
        implementationEvidence: ['AdaptiveEngineCalibrationSupport.validateAdaptiveConfig', 'StatisticalCalibrationAdapter.scoreHistory'],
        reviewNotes: ['300 é o default/minimum auditado do adaptador; o validador genérico aceita minTreino >= 10. Redução abaixo de 300 exige justificativa e revisão explícita.', 'temDispersao é obrigatório; dispersao usa default 15 no scorer, mas deve ser explicitada no perfil para eliminar ambiguidade.']
    },
    specialist: {
        engine: 'specialist', family: 'adaptive',
        adapterDefaultMinTrainingDraws: 300, codeMinimumTrainingDraws: 10,
        requiredCalibrationFields: ['maxNumero', 'incluirZero', 'quantidadeNumeros', 'minTreino', 'passo', 'adaptiveLearning'],
        optionalCalibrationFields: ['dispersao', 'numbersPerPattern', 'multiplicadorCandidatos'],
        adaptiveLearningRequired: true,
        scoringContract: 'Frequência 0,40 + atraso 0,30 + padrão 0,30 antes da normalização; três melhores padrões e três números por padrão como comportamento documentado do scorer.',
        implementationEvidence: ['AdaptiveEngineCalibrationSupport.validateAdaptiveConfig', 'SpecialistCalibrationAdapter.scoreHistory', 'SpecialistCalibrationAdapter.selectPrediction'],
        reviewNotes: ['300 é o default/minimum auditado do adaptador; o validador genérico aceita minTreino >= 10. Redução abaixo de 300 exige justificativa e revisão explícita.', 'multiplicadorCandidatos tem default de implementação 5; não é parâmetro aprovado por campanha.']
    },
    hybrid: {
        engine: 'hybrid', family: 'adaptive',
        adapterDefaultMinTrainingDraws: 300, codeMinimumTrainingDraws: 10,
        requiredCalibrationFields: ['maxNumero', 'incluirZero', 'quantidadeNumeros', 'minTreino', 'passo', 'adaptiveLearning', 'temDispersao'],
        optionalCalibrationFields: ['dispersao'],
        adaptiveLearningRequired: true,
        scoringContract: 'Frequência 0,35 + atraso 0,25 + probabilidade 0,30 + padrão 0,10, ajustados pelos pesos adaptativos e normalizados; dispersão condicional.',
        implementationEvidence: ['AdaptiveEngineCalibrationSupport.validateAdaptiveConfig', 'HybridCalibrationAdapter.scoreHistory'],
        reviewNotes: ['300 é o default/minimum auditado do adaptador; o validador genérico aceita minTreino >= 10. Redução abaixo de 300 exige justificativa e revisão explícita.', 'temDispersao é obrigatório; dispersao usa default 15 no scorer, mas deve ser explicitada no perfil para eliminar ambiguidade.']
    },
    probability: {
        engine: 'probability', family: 'adaptive',
        adapterDefaultMinTrainingDraws: 300, codeMinimumTrainingDraws: 10,
        requiredCalibrationFields: ['maxNumero', 'incluirZero', 'quantidadeNumeros', 'minTreino', 'passo', 'adaptiveLearning'],
        optionalCalibrationFields: ['recentWindow', 'topPatternsCount', 'numbersPerPattern', 'dispersao', 'multiplicadorCandidatos'],
        adaptiveLearningRequired: true,
        scoringContract: 'Probabilidade-base multiplicada pela razão entre score adaptativo e média adaptativa; distribuição final normalizada para soma 1.',
        implementationEvidence: ['AdaptiveEngineCalibrationSupport.validateAdaptiveConfig', 'ProbabilityCalibrationAdapter.scoreHistory'],
        reviewNotes: ['300 é o default/minimum auditado do adaptador; o validador genérico aceita minTreino >= 10. Redução abaixo de 300 exige justificativa e revisão explícita.', 'Os parâmetros opcionais têm defaults no suporte compartilhado; o perfil de campanha deve registrar valores explícitos para reprodutibilidade.']
    },
    smartrandom: {
        engine: 'smartrandom', family: 'adaptive',
        adapterDefaultMinTrainingDraws: 300, codeMinimumTrainingDraws: 10,
        requiredCalibrationFields: ['maxNumero', 'incluirZero', 'quantidadeNumeros', 'minTreino', 'passo', 'adaptiveLearning'],
        optionalCalibrationFields: ['recentWindow', 'topPatternsCount', 'numbersPerPattern', 'dispersao', 'multiplicadorCandidatos'],
        adaptiveLearningRequired: true,
        scoringContract: 'Frequência × (0,5 + score adaptativo) + perturbação pseudoaleatória × 0,5; seed por alvo determinística. Score é peso relativo, não probabilidade.',
        implementationEvidence: ['AdaptiveEngineCalibrationSupport.validateAdaptiveConfig', 'SmartRandomCalibrationAdapter.scoreHistory', 'SmartRandomCalibrationAdapter.calibrationSeed'],
        reviewNotes: ['300 é o default/minimum auditado do adaptador; o validador genérico aceita minTreino >= 10. Redução abaixo de 300 exige justificativa e revisão explícita.', 'A seed é parte da definição do experimento; não alterar entre folds/alvos sem versionar a campanha.']
    }
};

export const SHARED_CAMPAIGN_PARAMETER_CONTRACT: SharedParameterContract = {
    evaluationSeed: {
        required: true,
        constraint: 'integer',
        rationale: 'Todos os oito adaptadores exigem seed inteira explícita para avaliação reproduzível.'
    },
    campaignConfig: {
        trainingFraction: '(0, 1)',
        minValidationDraws: 'integer >= 3 in preflight',
        minAbsoluteGain: 'finite number >= 0',
        minimumStabilityDrawsPerWindow: 'integer >= 1; implementation default 10',
        minRelativeGainPercent: 'optional finite number',
        protocol: 'expanding-window'
    },
    probabilityCalibrationConfig: {
        calibrationFraction: '[0.1, 0.9]',
        minObservations: 'positive integer; implementation default 100',
        minPositiveEvents: 'positive integer; implementation default 10',
        minNegativeEvents: 'positive integer; implementation default 10',
        reliabilityBinCount: 'integer [2, 100]; implementation default 10',
        minCalibrationDraws: 'positive integer; required by campaign preflight',
        minHoldoutDraws: 'positive integer; required by campaign preflight'
    },
    approval: ['reviewedBy', 'reviewedAt', 'rationale', 'calibrationMethodVersion', 'campaignMethodVersion', 'evidenceReferences[]']
};

export class EngineCampaignParameterCatalog {
    static getLotteryRules(lottery: CampaignPilotLottery): LotteryTechnicalRules {
        const rules = LOTTERY_RULES[lottery];
        if (!rules) throw new Error(`[EngineCampaignParameterCatalog] Loteria não suportada: ${String(lottery)}.`);
        return { ...rules };
    }

    static getEngineContract(engine: CampaignPilotEngine): EngineParameterContract {
        const contract = ENGINE_CONTRACTS[engine];
        if (!contract) throw new Error(`[EngineCampaignParameterCatalog] Engine não suportada: ${String(engine)}.`);
        return {
            ...contract,
            requiredCalibrationFields: [...contract.requiredCalibrationFields],
            optionalCalibrationFields: [...contract.optionalCalibrationFields],
            implementationEvidence: [...contract.implementationEvidence],
            reviewNotes: [...contract.reviewNotes],
            fixedWeightBaseline: contract.fixedWeightBaseline ? { ...contract.fixedWeightBaseline } : undefined
        };
    }

    static listMatrix(): Array<{ lottery: CampaignPilotLottery; engine: CampaignPilotEngine; rules: LotteryTechnicalRules; contract: EngineParameterContract }> {
        return CAMPAIGN_PILOT_LOTTERIES.flatMap(lottery =>
            CAMPAIGN_PILOT_ENGINES.map(engine => ({
                lottery,
                engine,
                rules: this.getLotteryRules(lottery),
                contract: this.getEngineContract(engine)
            }))
        );
    }

    static getSharedContract(): SharedParameterContract {
        return {
            evaluationSeed: { ...SHARED_CAMPAIGN_PARAMETER_CONTRACT.evaluationSeed },
            campaignConfig: { ...SHARED_CAMPAIGN_PARAMETER_CONTRACT.campaignConfig },
            probabilityCalibrationConfig: { ...SHARED_CAMPAIGN_PARAMETER_CONTRACT.probabilityCalibrationConfig },
            approval: [...SHARED_CAMPAIGN_PARAMETER_CONTRACT.approval]
        };
    }
}
