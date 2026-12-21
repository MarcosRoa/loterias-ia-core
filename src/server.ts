
/** CP31-PROD-02-FIX1 | Health verifica checkpoint e cadeia do ledger no volume. */
/** CP31-PROD-02 | Prontidão do armazenamento e erros HTTP explícitos. */
/** CP31-PROD-01: CSV e metadados da mesma leitura. */
// ============================================
// CAMINHO: src/server.ts
// DATA: 10/11/2026
// MOTIVO: Centralizar a inicialização segura da API, protegendo rotas, origens e recursos do servidor.
// ============================================
// IMPLEMENTA:
// - Helmet e CORS com allowlist explícita por ALLOWED_ORIGINS.
// - Rate limiting global e limites configuráveis por ambiente.
// - Limite de tamanho dos corpos JSON e URL-encoded.
// - Rotas de geração, estatísticas, CSV e solicitação de exclusão.
// - Allowlist de modalidades para impedir path traversal na rota de CSV.
// - Fábrica createApp para testes de integração sem iniciar listener automaticamente.
// ============================================

import 'dotenv/config';

import fs from 'node:fs';
import path from 'node:path';
import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';

import { handleStatistics } from './routes/statistics';
import generateRouter from './routes/generate';
import accountDeletionRouter from './routes/accountDeletion';
import { loadSecurityConfig, createCorsOptions } from './security/SecurityConfig';
import { resolveCsvFileName, normalizeLotteryRouteParameter } from './security/CsvAccess';
import { CsvLoader } from './services/CsvLoader';
import { operationalCsvDirectory, managedState, OperationalStorageError } from './ai/services/OperationalPaths';
import { verifyOperationalStorage, verifyOperationalLedger } from './ai/services/OperationalStorage';

export function createApp(env: NodeJS.ProcessEnv = process.env): express.Express {
    const security = loadSecurityConfig(env);
    const app = express();

    app.disable('x-powered-by');
    app.set('trust proxy', security.trustProxyHops);

    // Cabeçalhos HTTP de segurança.
    app.use(helmet());

    // CORS não substitui autenticação. Ele somente controla quais origens
    // de navegador podem ler as respostas da API.
    app.use(cors(createCorsOptions(security)));

    // Limite global para reduzir abuso e proteger endpoints de leitura e escrita.
    app.use(rateLimit({
        windowMs: security.rateLimitWindowMs,
        max: security.rateLimitMax,
        standardHeaders: true,
        legacyHeaders: false,
        handler: (_req, res) => {
            res.status(429).json({
                success: false,
                errorCode:'RATE_LIMIT_EXCEEDED', error: 'Muitas requisições. Tente novamente mais tarde.'
            });
        }
    }));

    app.use(express.json({ limit: '1mb' }));
    app.use(express.urlencoded({ extended: false, limit: '1mb' }));

    app.get('/health', (_req, res) => {
        try { if(managedState())verifyOperationalLedger(); } catch(error) { console.error('[Health]',error);return res.status(503).json({success:false,status:'UNAVAILABLE',errorCode:'OPERATIONAL_STORAGE_UNAVAILABLE'}); }
        res.status(200).json({
            success: true,
            status: 'OK',
            service: 'Loterias IA Core',
            timestamp: new Date().toISOString()
        });
    });

    app.get('/', (_req, res) => {
        res.status(200).json({
            success: true,
            service: 'Loterias IA Core',
            endpoints: {
                health: '/health',
                generate: '/api/generate',
                statistics: '/api/statistics',
                csv: '/api/csv/:lottery'
            }
        });
    });

    // Geração exige segredo de serviço no header x-api-key.
    app.use('/api/generate', generateRouter);

    // Leitura de estatísticas e CSV permanece pública, mas protegida pelo
    // rate limiter global e por validação estrita da modalidade.
    app.get('/api/statistics', handleStatistics);

    app.get('/api/csv/:lottery', (req, res) => {
        const fileName = resolveCsvFileName(req.params.lottery);
        if (!fileName) {
            res.status(400).json({
                success: false,
                errorCode:'LOTTERY_INVALID',error: 'Modalidade inválida para consulta de CSV.'
            });
            return;
        }

        const csvDirectory = operationalCsvDirectory();
        const csvPath = path.resolve(csvDirectory, fileName);
        if (!csvPath.startsWith(`${csvDirectory}${path.sep}`)) {
            res.status(400).json({ success: false, errorCode:'CSV_PATH_INVALID',error: 'Caminho de CSV inválido.' });
            return;
        }

        try {
            if (!fs.existsSync(csvPath)) {
                res.status(404).json({ success: false, errorCode:'CSV_NOT_FOUND',error: `CSV não encontrado: ${req.params.lottery}` });
                return;
            }

            const lottery = normalizeLotteryRouteParameter(req.params.lottery);
            if (!lottery) {
                res.status(400).json({ success: false, errorCode:'LOTTERY_INVALID',error: 'Modalidade inválida para consulta de CSV.' });
                return;
            }
            // O mesmo ParserFactory usado pelo treinamento valida o arquivo antes
            // de a API expor qualquer linha; não existe uma segunda leitura permissiva.
            const {dataset,content}=CsvLoader.loadWithRawText(lottery);
            const table = CsvLoader.parseRawCsvTable(content);

            res.status(200).json({
                success: true,
                lottery,
                total: table.records.length,
                parsedTotal: dataset.totalDraws,
                dataQuality: dataset.dataQuality,
                dados: table.records,
                cabecalho: table.headers
            });
        } catch (error) {
            const detail = error instanceof Error ? error.message : 'erro desconhecido';
            console.error('[API] Erro ao validar/servir CSV:', detail);
            const invalidCsv = /^(\[(CsvLoader|MegaSenaParser|QuinaParser|LotofacilParser|LotomaniaParser|DuplasenaParser|TimemaniaParser|MilionariaParser|DiaDeSorteParser|SuperSeteParser|LotecaParser)\])/.test(detail);
            res.status(error instanceof OperationalStorageError ? 503 : invalidCsv ? 422 : 500).json({
                success: false,
                errorCode:error instanceof OperationalStorageError?'OPERATIONAL_STORAGE_UNAVAILABLE':invalidCsv?'CSV_DATA_INVALID':'CSV_READ_FAILURE',
                error: invalidCsv ? 'CSV inválido; nenhum registro foi descartado silenciosamente.' : 'Erro interno ao ler CSV.'
                // O detalhe fica exclusivamente no log do servidor.
            });
        }
    });

    app.use('/api/account', accountDeletionRouter);

    app.use((_req, res) => {
        res.status(404).json({ success: false, errorCode:'ROUTE_NOT_FOUND', error: 'Rota não encontrada.' });
    });

    app.use((error: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
        if (error instanceof OperationalStorageError) { res.status(503).json({success:false,errorCode:error.errorCode,error:'Armazenamento operacional indisponível.'});return; }
        if (error.status === 403) {
            res.status(403).json({ success: false, errorCode:'ORIGIN_FORBIDDEN', error: 'Origem não permitida.' });
            return;
        }
        if (error instanceof SyntaxError) {
            res.status(400).json({ success: false, errorCode:'JSON_INVALID', error: 'Corpo JSON inválido.' });
            return;
        }
        if (typeof error.status === 'number' && error.status >= 400 && error.status < 500) {
            res.status(error.status).json({ success: false, errorCode:'REQUEST_INVALID', error: 'Requisição inválida ou excedeu o limite permitido.' });
            return;
        }
        console.error('[API] Erro não tratado:', error.message);
        res.status(500).json({ success: false, errorCode:'INTERNAL_FAILURE', error: 'Erro interno do servidor.' });
    });

    return app;
}

if (require.main === module) {
    const app = createApp();
    console.log('[OperationalStorage] prontidão inicial:',verifyOperationalStorage());
    const port = Number(process.env.PORT ?? 3000);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('PORT deve ser um número inteiro entre 1 e 65535.');
    }

    app.listen(port, () => {
        console.log(`[Loterias IA Core] Servidor ativo na porta ${port}.`);
    });
}
