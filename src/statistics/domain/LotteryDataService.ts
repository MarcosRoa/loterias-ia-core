/**
 * CAMINHO: src/statistics/domain/LotteryDataService.ts
 * DATA: 19/11/2026
 * MOTIVO: Expor um único fluxo de parsing e normalização para as dez modalidades.
 * RESPONSABILIDADE: Resolver identidade, executar parser específico e entregar dataset canônico validado.
 * INTEGRAÇÕES: ParserFactory, LotteryIdentity e LotteryNormalizer.
 * RESTRIÇÕES: Não ignora linhas, não altera o CSV original e propaga erros de parsing/contrato.
 */

import { ParserFactory } from '../parsers/ParserFactory';
import { normalizeLotteryDataset, NormalizedLotteryDataset } from './LotteryNormalizer';
import { resolveLotteryId } from './LotteryIdentity';

export function parseAndNormalizeLotteryCsv(
    lottery: string,
    csv: string
): NormalizedLotteryDataset {
    if (typeof csv !== 'string' || !csv.trim()) {
        throw new Error('[LotteryDataService] Conteúdo CSV vazio.');
    }
    const lotteryId = resolveLotteryId(lottery);
    const parsed = ParserFactory.create(lotteryId).parse(csv);
    return normalizeLotteryDataset(lotteryId, parsed);
}
