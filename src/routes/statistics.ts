/** CP31-PROD-02 | Erros públicos sem exposição de caminhos internos. */
// ============================================
// CAMINHO: src/routes/statistics.ts
// ============================================
// ROTA /api/statistics
// ============================================

import { normalizePeriod } from '../ai/config/periods';
import { Request, Response } from 'express';
import { StatisticsService } from '../statistics';
import { normalizeLotteryRouteParameter } from '../security/CsvAccess';

const statisticsService = new StatisticsService();

export async function handleStatistics(req: Request, res: Response) {
    try {
        const { lottery, period = 'all' } = req.query;

        if (!lottery || typeof lottery !== 'string') {
            return res.status(400).json({
                success: false,
                errorCode:'LOTTERY_INVALID',error: 'Parâmetro "lottery" é obrigatório'
            });
        }

        const normalizedLottery = normalizeLotteryRouteParameter(lottery);
        if (!normalizedLottery) {
            return res.status(400).json({
                success: false,
                errorCode:'LOTTERY_INVALID',error: 'Modalidade inválida.'
            });
        }

        console.log(`📊 /api/statistics chamado: lottery=${normalizedLottery}, period=${period}`);

        let canonical;try{canonical=normalizePeriod(period);}catch{return res.status(400).json({success:false,errorCode:'PERIOD_INVALID',error:'Período inválido.'});}
        const result = await statisticsService.getStatistics(normalizedLottery, canonical);

        if (!result.success) {
            const status=result.periodAvailability?422:result.errorCode==='OPERATIONAL_STORAGE_UNAVAILABLE'||result.errorCode==='CSV_DATA_INVALID'?503:500;
            return res.status(status).json(status>=500?{success:false,errorCode:result.errorCode??'STATISTICS_FAILURE',error:'Estatísticas temporariamente indisponíveis.'}:result);
        }

        return res.status(200).json(result);

    } catch (error) {
        console.error('❌ Erro em /api/statistics:', error);
        return res.status(500).json({
            success: false,
            errorCode:'STATISTICS_FAILURE', error: 'Erro ao calcular estatísticas'
        });
    }
}
