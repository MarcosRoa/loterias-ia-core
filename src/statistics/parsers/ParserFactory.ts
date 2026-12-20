/**
 * CAMINHO: src/statistics/parsers/ParserFactory.ts
 * DATA: 19/11/2026
 * MOTIVO: Resolver todos os aliases por identidade canônica central antes de instanciar parsers.
 * RESPONSABILIDADE: Garantir que nomes equivalentes encaminhem ao parser da modalidade correta.
 * INTEGRAÇÕES: LotteryIdentity e os dez parsers especializados.
 * RESTRIÇÕES: Não realiza normalização do conteúdo nem aplica fallback para loterias desconhecidas.
 */

import { BaseParser } from './BaseParser';
import { MegaSenaParser } from './MegaSenaParser';
import { QuinaParser } from './QuinaParser';
import { LotofacilParser } from './LotofacilParser';
import { LotomaniaParser } from './LotomaniaParser';
import { DuplasenaParser } from './DuplasenaParser';
import { TimemaniaParser } from './TimemaniaParser';
import { MilionariaParser } from './MilionariaParser';
import { DiaDeSorteParser } from './DiaDeSorteParser';
import { SuperSeteParser } from './SuperSeteParser';
import { LotecaParser } from './LotecaParser';
import { resolveLotteryId } from '../domain/LotteryIdentity';

export class ParserFactory {
    static create(lotteryType: string): BaseParser {
        switch (resolveLotteryId(lotteryType)) {
            case 'supersete': return new SuperSeteParser();
            case 'timemania': return new TimemaniaParser();
            case 'milionaria': return new MilionariaParser();
            case 'diadesorte': return new DiaDeSorteParser();
            case 'megasena': return new MegaSenaParser();
            case 'quina': return new QuinaParser();
            case 'lotofacil': return new LotofacilParser();
            case 'lotomania': return new LotomaniaParser();
            case 'duplasena': return new DuplasenaParser();
            case 'loteca': return new LotecaParser();
        }
    }
}
