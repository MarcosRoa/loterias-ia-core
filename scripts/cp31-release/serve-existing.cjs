'use strict';
// CP31: compatibility with the pre-existing service; no new credentials or
// storage required. Explicit operational configuration always uses strict CP31.
require('dotenv/config');
const express = require('express');
const cors = require('cors');

const storageSettings = [
  'LOTTERY_OPERATIONAL_DATA_DIR',
  'LOTTERY_EXTERNAL_ANCHOR_URL',
  'LOTTERY_EXTERNAL_ANCHOR_TOKEN',
  'LOTTERY_EXTERNAL_ANCHOR_STATE_ID',
  'LOTTERY_GENERATION_LEDGER_PATH',
  'LOTTERY_EMPIRICAL_REFERENCE_DIR'
];
function requiresManagedRuntime(env) {
  return storageSettings.some(name => env[name] !== undefined) ||
    (env.LOTTERY_EXTERNAL_ANCHOR_REQUIRED !== undefined &&
      env.LOTTERY_EXTERNAL_ANCHOR_REQUIRED !== '0');
}
function originalCors(env) {
  const origins = env.ALLOWED_ORIGINS?.trim();
  if (!origins || origins === '*') return cors();
  // Respect an existing explicit allowlist; do not require new variables or
  // change the configured API key. Original auth still checks the exact key.
  const {loadSecurityConfig,createCorsOptions} =
    require('../../dist/security/SecurityConfig');
  const config = loadSecurityConfig({
    ...env, NODE_ENV:'development', API_SECRET_KEY:undefined
  });
  return cors(createCorsOptions(config));
}
function normalizeOriginalRequest(req, _res, next) {
  // Legacy URL authentication is retained solely for existing clients.
  // Move it into the existing authenticated header path; never log the value.
  if (req.query && Object.prototype.hasOwnProperty.call(req.query,'apiKey')) {
    const legacy = req.query.apiKey;
    if (!req.headers['x-api-key'] && typeof legacy === 'string') {
      req.headers['x-api-key'] = legacy;
    }
    delete req.query.apiKey;
  }
  // Preserve the former default period, without relaxing validation of
  // explicit invalid periods, filter conflicts or unsupported modalities.
  if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
    if (req.body.filters === null) req.body.filters = {};
    if (req.body.period == null && req.body.filters?.periodo == null) {
      req.body.period = 'all';
    }
  }
  next();
}
function createCompatibilityApp() {
  if (requiresManagedRuntime(process.env)) {
    throw Error('[CP31-COMPAT] Estado operacional configurado; use o modo gerenciado.');
  }
  const {default:generateRouter} = require('../../dist/routes/generate');
  const {default:accountDeletionRouter} = require('../../dist/routes/accountDeletion');
  const {handleStatistics} = require('../../dist/routes/statistics');
  const {normalizeLotteryRouteParameter} = require('../../dist/security/CsvAccess');
  const {CsvLoader} = require('../../dist/services/CsvLoader');
  const app = express();
  app.disable('x-powered-by');
  app.use(originalCors(process.env));
  app.use(express.json());
  app.use('/api/generate', normalizeOriginalRequest, generateRouter);
  app.use('/api/account', accountDeletionRouter);
  app.get('/health', (_req,res) => res.json({
    success:true,status:'OK',service:'Loteria IA Core + Statistics',
    timestamp:new Date().toISOString()
  }));
  app.get('/api/statistics',handleStatistics);
  app.get('/api/csv/:lottery',(req,res)=>{
    const name = normalizeLotteryRouteParameter(req.params.lottery);
    if (!name) return res.status(404).json({success:false,error:'CSV não encontrado'});
    try {
      const {content} = CsvLoader.loadWithRawText(name);
      const table = CsvLoader.parseRawCsvTable(content);
      return res.json({
        success:true,lottery:name,total:table.records.length,
        dados:table.records,cabecalho:table.headers
      });
    } catch(error) {
      console.error('[CP31-COMPAT] CSV indisponível:',error instanceof Error?error.message:'erro');
      return res.status(500).json({success:false,error:'Erro ao ler CSV'});
    }
  });
  app.use((error,_req,res,_next)=>{
    if (error.status===403) return res.status(403).json({success:false,errorCode:'ORIGIN_FORBIDDEN',error:'Origem não permitida.'});
    if (error instanceof SyntaxError) return res.status(400).json({success:false,errorCode:'JSON_INVALID',error:'Corpo JSON inválido.'});
    if (Number.isInteger(error.status)&&error.status>=400&&error.status<500) {
      return res.status(error.status).json({success:false,errorCode:'REQUEST_INVALID',error:'Requisição inválida.'});
    }
    console.error('[CP31-COMPAT] Erro interno:',error.message);
    return res.status(500).json({success:false,errorCode:'INTERNAL_FAILURE',error:'Erro interno do servidor.'});
  });
  return app;
}
function main() {
  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port)||port<1||port>65535) throw Error('PORT inválida.');
  if (requiresManagedRuntime(process.env)) {
    const {createApp} = require('../../dist/server');
    const {verifyOperationalStorage} = require('../../dist/ai/services/OperationalStorage');
    const app = createApp();
    console.log('[OperationalStorage] prontidão inicial:',verifyOperationalStorage());
    app.listen(port,()=>console.log('[CP31-COMPAT] Modo gerenciado ativo:',port));
    return;
  }
  const app = createCompatibilityApp();
  console.warn('[CP31-COMPAT] Release Git, treinamento local; logs da geração na instância, sem persistência garantida entre deploys. Não usar esse ledger como evidência prospectiva de promoção.');
  app.listen(port,()=>console.log('[CP31-COMPAT] Servidor ativo:',port));
}
if (require.main===module) main();
module.exports={createCompatibilityApp,requiresManagedRuntime};
