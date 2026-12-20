/** CP31-PROD-02 | Contrato HTTP tipado. */
/** CP31-PROD-01 | Erros operacionais HTTP 503 e validação de filtros sem descarte silencioso. */
/** CP-29C-C | 11/12/2026
 * CAMINHO: src/routes/generate.ts
 * MOTIVO: Traduzir a política de exclusão de geração da Loteca em conflito de domínio HTTP 409.
 * RESPONSABILIDADE: Devolver erro explícito sem tratar a Loteca como falha interna do servidor.
 */
/** CP-25 | 2026-12-06 | Expõe o envelope de proveniência da geração na resposta HTTP sem alterar a autenticação ou o contrato de créditos. */
// ============================================
// CAMINHO: src/routes/generate.ts
// DATA DE CRIAÇÃO/ATUALIZAÇÃO: 2026-10-25
// VERSÃO: 1.1.0
// STATUS: CORRIGIDO — TESTES DE CONTRATO APROVADOS; BUILD INTEGRAL PENDENTE
// RESPONSABILIDADE: validar a requisição e encaminhar a geração ao orquestrador.
// ============================================
// COMPATIBILIDADE VERIFICADA COM:
// - src/ai/config/periods.ts
// - src/ai/index.ts (IAOrchestrator.generate)
// - src/middleware/auth.ts
// - src/services/CsvLoader.ts
// ============================================

import express from 'express';
import {
  validateApiKey,
  validateLotteryType,
  validateCount,
  validateMethod
} from '../middleware/auth';
import { orchestrator } from '../ai';
import { normalizePeriod } from '../ai/config/periods';
import { validateGenerationFilters } from '../ai/services/GenerationFilters';

const router = express.Router();

router.post(
  '/',
  validateApiKey,
  validateLotteryType,
  validateCount,
  validateMethod,
  async (req, res) => {
    try {
      // ============================================
      // NORMALIZAÇÃO DA REQUISIÇÃO
      // ============================================

      // Os middlewares aceitam os aliases usados pelo frontend.
      const lottery = req.body.lotteryType ?? req.body.lottery;
      const count = req.body.count ?? req.body.quantity ?? 1;
      const method = req.body.method ?? req.body.mode ?? 'hybrid';

      const filterError=validateGenerationFilters(req.body.filters,req.body.period,req.body.dispersao);
      if(filterError)return res.status(400).json({success:false,errorCode:'FILTERS_INVALID',error:filterError});
      if(req.body.monthlyFilter!==undefined||req.body.filters?.monthlyFilter!==undefined)return res.status(400).json({success:false,errorCode:'MONTHLY_FILTER_DISABLED',error:'Filtros mensais desativados.'});

      // O contrato central aceita somente os períodos suportados.
      // Período inválido deve ser erro de requisição (400), não erro interno (500).
      const requestedPeriod = req.body.period ?? req.body.filters?.periodo;
      if ((requestedPeriod === undefined || requestedPeriod === null || requestedPeriod === '') && lottery !== 'loteca') {
        return res.status(400).json({
          success: false,
          lotteryType: lottery,
          errorCode: 'PERIOD_REQUIRED',
          error: 'Informe explicitamente period: 1y, 3y, 5y, 7y, 9y ou all. O período all não será selecionado silenciosamente.'
        });
      }
      let period: ReturnType<typeof normalizePeriod>;
      try {
        // Loteca será bloqueada pela política de geração antes de ler CSV; o valor
        // aqui serve somente para manter o contrato interno da chamada bloqueada.
        period = normalizePeriod(requestedPeriod ?? 'all');
      } catch (periodError: any) {
        return res.status(400).json({
          success: false,
          errorCode:'PERIOD_INVALID',error: periodError?.message || 'Filtro de período inválido.'
        });
      }

      const dispersao = req.body.dispersao ?? req.body.filters?.dispersao ?? 15;
      const {
        uid,
        extraNumbers,
        filters,
        isPro = false
      } = req.body;

      // Não aceitar histórico nem dados extras enviados pelo cliente como fonte
      // de produção. O orquestrador deve carregar o CSV do Railway e o CsvLoader
      // aplica o mesmo período canônico utilizado para selecionar os pesos.
      // A remoção destes campos evita contornar o filtro ou desalinhá-los.
      console.log('📥 isPro recebido no Railway:', isPro);
      console.log('📥 /api/generate - Requisição normalizada:', {
        lottery,
        count,
        method,
        period,
        dispersao,
        uid,
        extraNumbers,
        filters
      });

      const normalizedFilters = {
        ...(filters && typeof filters === 'object' ? filters : {}),
        periodo: period,
        dispersao
      };

      // ============================================
      // CHAMAR ORQUESTRADOR
      // ============================================
      const result = await orchestrator.generate({
        lotteryType: lottery,
        count,
        method,
        userId: uid,
        isPro,
        history: [],
        extraNumbers: extraNumbers ?? 0,
        seed: req.body.seed,
        period,
        dispersao,
        filters: normalizedFilters,
        dadosExtras: []
      });

      // ============================================
      // RESPOSTA
      // ============================================
      if (!result.success) {
        const statusCode = result.errorCode === 'LOTTERY_GENERATION_DISABLED'
          ? 409
          : ['EMPIRICAL_REFERENCE_INVALID','CSV_DATA_INVALID','GENERATION_LEDGER_FAILURE','RUNTIME_WEIGHT_FAILURE','OPERATIONAL_STORAGE_UNAVAILABLE'].includes(result.errorCode??'')
            ? 503
            : result.errorCode === 'PERIOD_UNAVAILABLE' || result.errorCode === 'PERIOD_INSUFFICIENT_DATA'
            ? 422
            : result.errorCode==='GENERATION_INTERNAL_FAILURE'?500:400;
        if(statusCode===503){console.error('[Generation] Falha operacional:',result.errorCode,result.error);return res.status(503).json({success:false,errorCode:result.errorCode,error:'Geração temporariamente indisponível; consulte a auditoria operacional.'});}
        if(statusCode===500)return res.status(500).json({success:false,errorCode:result.errorCode,error:'Falha interna na geração.'});
        return res.status(statusCode).json(result);
      }

      console.log(`✅ ${result.count} jogos gerados para ${result.lotteryType}`);

      return res.json({
        success: true,
        games: result.games || [],
        creditsSpent: result.creditsSpent || 0,
        creditsRemaining: result.creditsRemaining || 0,
        mode: result.method,
        engineName: result.engineName || 'IA',
        confidence: result.confidence ?? null,
        predictionEvidence: result.predictionEvidence,
        explanation: result.explanation || [],
        iaUsed: result.iaUsed || false,
        totalHistorico: result.totalHistorico || 0,
        isPro,
        generationProvenance: result.generationProvenance
      });
    } catch (error: any) {
      console.error('❌ Erro na geração:', error);
      return res.status(500).json({
        success: false,
        errorCode:'GENERATION_INTERNAL_FAILURE', error: 'Erro interno ao gerar jogos'
      });
    }
  }
);

export default router;
