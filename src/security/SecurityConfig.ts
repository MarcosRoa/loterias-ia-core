// ============================================
// CAMINHO: src/security/SecurityConfig.ts
// DATA: 10/11/2026
// MOTIVO: Centralizar e validar as configurações de segurança do servidor HTTP.
// ============================================
// IMPLEMENTA:
// - Lista explícita de origens CORS permitidas, sem wildcard com credenciais.
// - Validação de segredo forte em produção.
// - Limites de requisição e confiança configurável no proxy reverso.
// - Rejeição de configurações inválidas antes de iniciar o servidor.
// ============================================

import type { CorsOptions } from 'cors';

export interface SecurityConfig {
    nodeEnv: string;
    allowedOrigins: readonly string[];
    rateLimitWindowMs: number;
    rateLimitMax: number;
    trustProxyHops: number;
    apiSecret: string | undefined;
}

const DEVELOPMENT_ORIGINS = [
    'http://localhost:3000',
    'http://127.0.0.1:3000'
] as const;

function parseIntegerInRange(
    rawValue: string | undefined,
    fallback: number,
    variableName: string,
    minimum: number,
    maximum: number
): number {
    if (rawValue === undefined || rawValue.trim() === '') return fallback;
    if (!/^\d+$/.test(rawValue.trim())) {
        throw new Error(`[SecurityConfig] ${variableName} deve ser um inteiro válido.`);
    }

    const value = Number(rawValue);
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
        throw new Error(`[SecurityConfig] ${variableName} deve estar entre ${minimum} e ${maximum}.`);
    }
    return value;
}

function normalizeOrigin(rawOrigin: string): string {
    let parsed: URL;
    try {
        parsed = new URL(rawOrigin);
    } catch {
        throw new Error(`[SecurityConfig] Origem inválida em ALLOWED_ORIGINS: ${rawOrigin}`);
    }

    if (
        !['http:', 'https:'].includes(parsed.protocol) ||
        parsed.username !== '' ||
        parsed.password !== '' ||
        parsed.pathname !== '/' ||
        parsed.search !== '' ||
        parsed.hash !== ''
    ) {
        throw new Error(`[SecurityConfig] ALLOWED_ORIGINS deve conter somente origens HTTP(S), sem caminhos: ${rawOrigin}`);
    }
    return parsed.origin;
}

function parseAllowedOrigins(rawValue: string | undefined, isProduction: boolean): string[] {
    const values = (rawValue ?? '')
        .split(',')
        .map(value => value.trim())
        .filter(Boolean);

    if (values.includes('*')) {
        throw new Error('[SecurityConfig] Wildcard (*) não é permitido em ALLOWED_ORIGINS.');
    }
    if (values.length === 0) {
        if (isProduction) {
            throw new Error('[SecurityConfig] ALLOWED_ORIGINS é obrigatório em produção.');
        }
        return [...DEVELOPMENT_ORIGINS];
    }

    return [...new Set(values.map(normalizeOrigin))];
}

export function loadSecurityConfig(
    env: NodeJS.ProcessEnv = process.env
): SecurityConfig {
    const nodeEnv = (env.NODE_ENV ?? 'development').trim().toLowerCase();
    const isProduction = nodeEnv === 'production';
    const apiSecret = env.API_SECRET_KEY?.trim() || undefined;

    if (isProduction) {
        if (!apiSecret) {
            throw new Error('[SecurityConfig] API_SECRET_KEY é obrigatória em produção.');
        }
        if (Buffer.byteLength(apiSecret, 'utf8') < 32) {
            throw new Error('[SecurityConfig] API_SECRET_KEY deve possuir pelo menos 32 bytes em produção.');
        }
    }

    if (apiSecret && Buffer.byteLength(apiSecret, 'utf8') < 32) {
        throw new Error('[SecurityConfig] API_SECRET_KEY deve possuir pelo menos 32 bytes. Gere um segredo aleatório forte.');
    }

    const defaultTrustProxy = isProduction ? 1 : 0;
    const trustProxyHops = parseIntegerInRange(
        env.TRUST_PROXY_HOPS, defaultTrustProxy, 'TRUST_PROXY_HOPS', 0, 10
    );

    return {
        nodeEnv,
        allowedOrigins: parseAllowedOrigins(env.ALLOWED_ORIGINS, isProduction),
        rateLimitWindowMs: parseIntegerInRange(
            env.RATE_LIMIT_WINDOW,
            15 * 60 * 1000,
            'RATE_LIMIT_WINDOW',
            1_000,
            24 * 60 * 60 * 1000
        ),
        rateLimitMax: parseIntegerInRange(
            env.RATE_LIMIT_MAX,
            100,
            'RATE_LIMIT_MAX',
            1,
            100_000
        ),
        trustProxyHops,
        apiSecret
    };
}

export function createCorsOptions(config: SecurityConfig): CorsOptions {
    const allowedOrigins = new Set(config.allowedOrigins);

    return {
        origin(origin, callback) {
            // Aplicativos nativos e chamadas servidor-servidor podem não enviar Origin.
            if (!origin) {
                callback(null, true);
                return;
            }
            if (allowedOrigins.has(origin)) {
                callback(null, true);
                return;
            }
            const error = new Error('Origem não permitida pela política CORS.') as Error & { status?: number };
            error.status = 403;
            callback(error);
        },
        methods: ['GET', 'POST', 'OPTIONS'],
        allowedHeaders: ['Content-Type', 'Authorization', 'x-api-key'],
        credentials: true,
        optionsSuccessStatus: 204,
        maxAge: 600
    };
}
