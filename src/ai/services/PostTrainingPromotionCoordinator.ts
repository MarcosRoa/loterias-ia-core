// CP-27E — integração posicional Super Sete ao fluxo compartilhado CP-5/CP-6/CP-11.
// Não treina, não cria evidência, não aprova decisões e não ativa engines.

import { HumanPromotionAuthorizationLedger } from './HumanPromotionAuthorizationLedger';
import { PublishApprovedModelInput, WeightPublisher } from './WeightPublisher';
import { WeightPublicationResult, WeightRegistry } from './WeightRegistry';
import { WeightMetadata } from './WeightMetadata';
import { TrainingJobResult } from './TrainingPipeline';
import { StabilityWindowEvidence } from './StatisticalApprovalGate';
import { SuperSetePositionalWeightPublisher, type SuperSetePositionalPublicationResult } from './SuperSetePositionalWeightPublisher';

export const POST_TRAINING_PROMOTION_CONFIRMATION = 'PUBLICAR-PESOS-CP27E';
type SuperSeteColumn = 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6' | 'C7';

export interface PostTrainingPromotionRequest<TWeights> {
    job: TrainingJobResult<TWeights>;
    trainedAt: string;
    stabilityWindows: readonly StabilityWindowEvidence[];
    ledger: HumanPromotionAuthorizationLedger;
    registry?: WeightRegistry;
}

/**
 * Ponte pós-treinamento do fluxo compartilhado CP-5/CP-6/CP-11.
 * Chaves aceitas: loteria|período|motor; Dupla Sena acrescenta drawNumber;
 * Super Sete acrescenta C1..C7. A coluna é validada em job, relatório,
 * evidência autorizada, ledger, metadados e dimensão do WeightRegistry.
 */
export class PostTrainingPromotionCoordinator {
    static preflight<TWeights>(request: PostTrainingPromotionRequest<TWeights>): WeightMetadata {
        return WeightPublisher.criarMetadadosAprovados(this.buildPublisherInput(request));
    }

    /** Publica Super Sete diretamente no registro posicional após o mesmo preflight CP-5/CP-6/CP-11. */
    static publishSuperSetePositional<TWeights>(
        request: PostTrainingPromotionRequest<TWeights>,
        confirmation: string,
        publisher: SuperSetePositionalWeightPublisher = new SuperSetePositionalWeightPublisher()
    ): SuperSetePositionalPublicationResult {
        if (confirmation !== POST_TRAINING_PROMOTION_CONFIRMATION) {
            throw new Error('[CP-28-A] Confirmação explícita inválida; publicação posicional não executada.');
        }
        const metadata = this.preflight(request);
        if (metadata.lottery !== 'supersete') {
            throw new Error('[CP-28-A] O publicador posicional aceita exclusivamente jobs Super Sete.');
        }
        return publisher.publishApprovedMetadata(metadata, request.ledger);
    }

    static publish<TWeights>(
        request: PostTrainingPromotionRequest<TWeights>,
        confirmation: string
    ): WeightPublicationResult {
        if (confirmation !== POST_TRAINING_PROMOTION_CONFIRMATION) {
            throw new Error('[CP-27E] Confirmação explícita inválida; publicação não executada.');
        }
        return WeightPublisher.publicar(this.buildPublisherInput(request), request.registry ?? new WeightRegistry());
    }

    private static buildPublisherInput<TWeights>(request: PostTrainingPromotionRequest<TWeights>): PublishApprovedModelInput<TWeights> {
        if (!request?.job || !request.ledger || !Array.isArray(request.stabilityWindows)) {
            throw new Error('[CP-27E] Job, ledger CP-11 e janelas de estabilidade são obrigatórios.');
        }
        if (request.job.status !== 'completed' || !request.job.report) {
            throw new Error('[CP-27E] Somente job concluído com relatório pode seguir para preflight/publicação.');
        }
        const parts = request.job.key.split('|').map(part => part.trim());
        if (parts.some(part => !part)) throw new Error('[CP-27E] Identidade do job inválida.');
        const lottery = parts[0].toLowerCase();
        let expectedDraw: 1 | 2 | undefined;
        let expectedColumn: SuperSeteColumn | undefined;
        let expectedMonthlyFilter: '1m' | '3m' | '6m' | undefined;
        if (lottery === 'supersete') {
            if (parts.length !== 4 || !/^C[1-7]$/.test(parts[3])) {
                throw new Error('[CP30.2-B] Super Sete exige chave canônica loteria|período|motor|C1..C7; dimensões mensais foram desativadas.');
            }
            expectedColumn = parts[3] as SuperSeteColumn;
            expectedMonthlyFilter = undefined;
        } else if (lottery === 'duplasena') {
            if (parts.length !== 4 || !['1', '2'].includes(parts[3])) {
                throw new Error('[CP-27E] Dupla Sena exige drawNumber 1 ou 2 como quarta dimensão.');
            }
            expectedDraw = Number(parts[3]) as 1 | 2;
        } else if (parts.length !== 3) {
            throw new Error('[CP-27E] Chave global deve conter exatamente loteria|período|motor.');
        }

        const jobContext = request.job.context as (typeof request.job.context & { column?: string; drawNumber?: number; monthlyFilter?: string });
        const reportContext = request.job.report.context as (typeof request.job.report.context & { column?: string; drawNumber?: number; monthlyFilter?: string });
        for (const [label, context] of [['job', jobContext], ['report', reportContext]] as const) {
            if (context.lottery !== lottery || context.period !== parts[1] || context.engine !== parts[2] ||
                context.drawNumber !== expectedDraw || context.column !== expectedColumn || context.monthlyFilter !== expectedMonthlyFilter) {
                throw new Error(`[CP-27E] Contexto ${label} não corresponde à chave exata do job (incluindo coluna/sorteio).`);
            }
        }

        const authorization = request.ledger.exigirAprovacaoPorChave(request.job.key);
        const stability = authorization.stabilityDecision;
        if (stability.lottery !== lottery || stability.period !== parts[1] || stability.engine !== parts[2] ||
            stability.drawNumber !== expectedDraw || stability.column !== expectedColumn || stability.monthlyFilter !== expectedMonthlyFilter) {
            throw new Error('[CP-27E] A autorização CP-11 não corresponde à identidade exata do job, incluindo coluna.');
        }
        return {
            job: request.job,
            trainedAt: request.trainedAt,
            stabilityWindows: request.stabilityWindows,
            promotionAuthorization: authorization,
            promotionAuthorizationLedger: request.ledger
        };
    }
}
