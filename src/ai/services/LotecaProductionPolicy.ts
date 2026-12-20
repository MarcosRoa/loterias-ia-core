// CAMINHO: src/ai/services/LotecaProductionPolicy.ts
// DATA: 11/12/2026
// MOTIVO: Separar a prontidão interna de treinamento da Loteca da execução de geração de jogos.
// RESPONSABILIDADE: Declarar a política operacional da modalidade e bloquear geração em um único contrato compartilhado.
// INTEGRAÇÕES: BaseEngine; treinamento especializado; auditorias de capacidade.
// RESTRIÇÕES: Não publica pesos, não aprova candidatos e não habilita a Loteca no fluxo de geração.

import { CsvLoader } from '../../services/CsvLoader';

export interface LotteryExecutionPolicy {
    lottery: string;
    integrationStatus: 'integrated' | 'unmanaged';
    trainingEnabled: boolean;
    diagnosticEvidenceEnabled: boolean;
    generationEnabled: boolean;
    runtimeParticipation: 'excluded' | 'enabled';
    reason: string;
}

const LOTECA_POLICY: LotteryExecutionPolicy = Object.freeze({
    lottery: 'loteca',
    integrationStatus: 'integrated',
    trainingEnabled: true,
    diagnosticEvidenceEnabled: true,
    generationEnabled: false,
    runtimeParticipation: 'excluded',
    reason: 'Loteca permanece integrada para treinamento e auditoria; geração de jogos está deliberadamente desabilitada.'
});

export function getLotteryExecutionPolicy(lottery: string): LotteryExecutionPolicy {
    const canonical = CsvLoader.normalizeLotteryType(lottery);
    if (canonical === 'loteca') return { ...LOTECA_POLICY };
    return {
        lottery: canonical, integrationStatus: 'unmanaged', trainingEnabled: true,
        diagnosticEvidenceEnabled: true, generationEnabled: true, runtimeParticipation: 'enabled',
        reason: 'Sem política especial de exclusão de geração.'
    };
}

export class LotteryGenerationDisabledError extends Error {
    readonly code = 'LOTTERY_GENERATION_DISABLED';
    readonly lottery = 'loteca';

    constructor() {
        super('[LOTTERY_GENERATION_DISABLED] A Loteca está integrada para treinamento e auditoria, mas não participa da geração de jogos.');
        this.name = 'LotteryGenerationDisabledError';
    }
}

export function assertLotteryGenerationEnabled(lottery: string): void {
    const policy = getLotteryExecutionPolicy(lottery);
    if (!policy.generationEnabled) throw new LotteryGenerationDisabledError();
}
