/** CP31-PROD-02 | Erros de autenticação e entrada identificáveis. */
/** CP31-PROD-01: nove motores e limites explícitos. */
// ============================================
// CAMINHO: src/middleware/auth.ts
// ============================================
// MIDDLEWARE DE AUTENTICAÇÃO - CORRIGIDO
// AGORA ACEITA 'lottery' E 'quantity' (nomes do frontend)
// ============================================

import { timingSafeEqual } from 'node:crypto';
import { Request, Response, NextFunction } from 'express';

// ============================================
// VALIDAR API KEY
// ============================================
export function validateApiKey(req: Request, res: Response, next: NextFunction) {
  // Chaves em query string são rejeitadas explicitamente: URLs podem ser
  // armazenadas em logs, histórico do navegador, proxies e cabeçalhos Referer.
  if (req.query?.apiKey !== undefined) {
    return res.status(400).json({
      success: false,
      errorCode:'AUTH_TRANSPORT_INVALID',error: 'A API Key deve ser enviada exclusivamente no header x-api-key'
    });
  }

  const configuredSecret = process.env.API_SECRET_KEY;
  if (typeof configuredSecret !== 'string' || configuredSecret.length === 0) {
    console.error('[Auth] API_SECRET_KEY não está configurada.');
    return res.status(503).json({
      success: false,
      errorCode:'AUTH_UNAVAILABLE',error: 'Autenticação indisponível: segredo da API não configurado'
    });
  }

  // req.get() é a interface Express; o acesso a headers mantém compatibilidade
  // com adaptadores/mocks que não implementam req.get().
  const headerValue = typeof req.get === 'function'
    ? req.get('x-api-key')
    : req.headers?.['x-api-key'];
  const suppliedSecret = typeof headerValue === 'string' ? headerValue : undefined;

  if (!suppliedSecret) {
    return res.status(401).json({
      success: false,
      errorCode:'AUTH_INVALID',error: 'API Key inválida ou não fornecida'
    });
  }

  const expected = Buffer.from(configuredSecret, 'utf8');
  const supplied = Buffer.from(suppliedSecret, 'utf8');
  const matches = expected.length === supplied.length && timingSafeEqual(expected, supplied);

  if (!matches) {
    return res.status(401).json({
      success: false,
      errorCode:'AUTH_INVALID',error: 'API Key inválida ou não fornecida'
    });
  }

  next();
}

// ============================================
// VALIDAR LOTERIA - CORRIGIDO
// ============================================
export function validateLotteryType(req: Request, res: Response, next: NextFunction) {
  // 🔥 ACEITAR 'lottery' (frontend) ou 'lotteryType' (fallback)
  if(!req.body||typeof req.body!=='object'||Array.isArray(req.body))return res.status(400).json({success:false,errorCode:'REQUEST_INVALID',error:'Corpo deve ser objeto.'});
  const lottery = req.body.lottery ?? req.body.lotteryType;
  if(req.body.lottery!==undefined && req.body.lotteryType!==undefined && req.body.lottery!==req.body.lotteryType)return res.status(400).json({success:false,errorCode:'LOTTERY_INVALID',error:'Aliases de modalidade divergentes.'});
  
  const validLotteries = [
    'megasena', 
    'quina', 
    'lotofacil', 
    'lotomania', 
    'duplasena', 
    'timemania', 
    'milionaria', 
    'diadesorte', 
    'supersete',
    'loteca'  // ← ADICIONADO
  ];
  
  if (!lottery) {
    return res.status(400).json({
      success: false,
      errorCode:'LOTTERY_INVALID',error: 'Loteria não informada. Use: lottery (ex: megasena)'
    });
  }
  
  if (!validLotteries.includes(lottery)) {
    return res.status(400).json({
      success: false,
      errorCode:'LOTTERY_INVALID',error: `Loteria inválida. Use: ${validLotteries.join(', ')}`
    });
  }
  
  // 🔥 SALVAR NO BODY PARA USO POSTERIOR
  req.body.lotteryType = lottery;
  
  next();
}

// ============================================
// VALIDAR QUANTIDADE - CORRIGIDO
// ============================================
export function validateCount(req: Request, res: Response, next: NextFunction) {
  // 🔥 ACEITAR 'quantity' (frontend) ou 'count' (fallback)
  const quantity = req.body.quantity ?? req.body.count ?? 1;
  if(req.body.quantity!==undefined&&req.body.count!==undefined&&req.body.quantity!==req.body.count)return res.status(400).json({success:false,errorCode:'COUNT_INVALID',error:'Aliases de quantidade divergentes.'});
  const max = req.body.lotteryType==='supersete' && (req.body.mode??req.body.method)==='specialist' ? 100 : 50;
  
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > max) {
    return res.status(400).json({
      success: false,
      errorCode:'COUNT_INVALID', error: `Quantidade deve ser entre 1 e ${max}`
    });
  }
  
  // 🔥 SALVAR NO BODY PARA USO POSTERIOR
  req.body.count = quantity;
  
  next();
}

// ============================================
// VALIDAR MÉTODO - CORRIGIDO
// ============================================
export function validateMethod(req: Request, res: Response, next: NextFunction) {
  const method = req.body.mode ?? req.body.method ?? 'hybrid';
  if(req.body.mode!==undefined&&req.body.method!==undefined&&req.body.mode!==req.body.method)return res.status(400).json({success:false,errorCode:'METHOD_INVALID',error:'Aliases de motor divergentes.'});
  
  const validMethods = [
    'hybrid',
    'statistical',
    'specialist',
    'smartrandom',
    'probability',
    'predictive', 'conservative', 'balanced', 'aggressive'
  ];
  
  if (!validMethods.includes(method)) {
    return res.status(400).json({
      success: false,
      errorCode:'METHOD_INVALID', error: `Método inválido. Use: ${validMethods.join(', ')}`
    });
  }
  
  req.body.method = method;
  
  next();
}
