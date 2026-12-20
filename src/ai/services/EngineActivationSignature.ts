// ============================================
// CAMINHO: src/ai/services/EngineActivationSignature.ts
// DATA: 18/11/2026
// MOTIVO: Adicionar autenticação criptográfica Ed25519 às decisões de ativação e revogação CP-8.3.
// RESPONSABILIDADE: Assinar e verificar payloads canônicos, vincular keyId a reviewerId e respeitar validade/revogação da chave.
// INTEGRAÇÕES: EngineActivationAuthorization, EngineActivationAuthorizationLedger, node:crypto e keyring JSON local.
// CONTRATOS: Keyring schema 1.0.0; algoritmo Ed25519; assinatura cobre o registro integral sem o campo signature.
// DEPENDÊNCIAS FUTURAS: Custódia protegida de chave privada, WORM e coordenação distribuída exigem infraestrutura operacional separada.
// RESTRIÇÕES: Não autentica pessoa por si só; a confiança depende da associação/revogação de chaves e da custódia privada. Não oferece WORM nem lock multi-host.
// ============================================

import fs from 'node:fs';
import {
    createPrivateKey,
    createPublicKey,
    sign as cryptoSign,
    verify as cryptoVerify,
    KeyObject
} from 'node:crypto';
import {
    EngineActivationAuthorization,
    EngineActivationRevocation,
    EngineActivationSignature
} from './EngineActivationAuthorization';

export interface EngineActivationTrustedKey {
    keyId: string;
    reviewerId: string;
    algorithm: 'Ed25519';
    publicKeyPem: string;
    status: 'active' | 'retired' | 'revoked';
    retiredAt?: string;
    notBefore: string;
    expiresAt: string;
}

export interface EngineActivationKeyring {
    schemaVersion: '1.0.0';
    keys: EngineActivationTrustedKey[];
}

export interface EngineActivationSignatureServiceOptions {
    publicKeyringPath: string;
    privateKeyPaths?: Record<string, string>;
}

function requiredText(value: unknown, field: string): asserts value is string {
    if (typeof value !== 'string' || !value.trim()) {
        throw new Error(`[EngineActivationSignature] ${field} é obrigatório.`);
    }
}

function canonicalTimestamp(value: unknown, field: string): asserts value is string {
    if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)) ||
        !value.includes('T') || new Date(value).toISOString() !== value) {
        throw new Error(`[EngineActivationSignature] ${field} deve ser timestamp ISO-8601 canônico.`);
    }
}

function canonicalize(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(item => canonicalize(item)).join(',')}]`;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).filter(key => record[key] !== undefined).sort();
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalize(record[key])}`).join(',')}}`;
}

function payloadFor(domain: 'activation-authorization' | 'activation-revocation', value: object): Buffer {
    const { signature: _signature, ...payload } = value as Record<string, unknown>;
    return Buffer.from(`LOTERIAS-IA:${domain}:v1\n${canonicalize(payload)}`, 'utf8');
}

function normalizePem(value: string): string {
    return value.replace(/\r\n/g, '\n').trim();
}

export class EngineActivationSignatureService {
    constructor(private readonly options: EngineActivationSignatureServiceOptions) {
        requiredText(options?.publicKeyringPath, 'publicKeyringPath');
    }

    private loadKeyring(): EngineActivationKeyring {
        let parsed: unknown;
        try {
            const stat = fs.lstatSync(this.options.publicKeyringPath);
            if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('keyring deve ser arquivo regular, não link simbólico');
            if (process.platform !== 'win32' && (stat.mode & 0o022) !== 0) throw new Error('keyring não pode ser gravável por grupo/outros');
            parsed = JSON.parse(fs.readFileSync(this.options.publicKeyringPath, 'utf8'));
        } catch (error) {
            throw new Error(`[EngineActivationSignature] Não foi possível ler keyring confiável: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('[EngineActivationSignature] keyring inválido.');
        }
        const keyring = parsed as EngineActivationKeyring;
        if (keyring.schemaVersion !== '1.0.0' || !Array.isArray(keyring.keys) || keyring.keys.length === 0) {
            throw new Error('[EngineActivationSignature] schema/key list do keyring inválidos.');
        }
        const ids = new Set<string>();
        for (const key of keyring.keys) {
            requiredText(key?.keyId, 'key.keyId');
            requiredText(key?.reviewerId, 'key.reviewerId');
            requiredText(key?.publicKeyPem, 'key.publicKeyPem');
            canonicalTimestamp(key?.notBefore, 'key.notBefore');
            canonicalTimestamp(key?.expiresAt, 'key.expiresAt');
            if (key.algorithm !== 'Ed25519' || !['active', 'retired', 'revoked'].includes(key.status) ||
                Date.parse(key.expiresAt) <= Date.parse(key.notBefore) || ids.has(key.keyId) ||
                (key.status === 'retired' && (!key.retiredAt || !Number.isFinite(Date.parse(key.retiredAt)) ||
                    new Date(key.retiredAt).toISOString() !== key.retiredAt ||
                    Date.parse(key.retiredAt) < Date.parse(key.notBefore) || Date.parse(key.retiredAt) > Date.parse(key.expiresAt))) ||
                (key.status !== 'retired' && key.retiredAt !== undefined)) {
                throw new Error('[EngineActivationSignature] chave com algoritmo, status, validade ou keyId inválido.');
            }
            ids.add(key.keyId);
            try {
                const publicKey = createPublicKey(key.publicKeyPem);
                if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('tipo de chave incorreto');
            } catch (error) {
                throw new Error(`[EngineActivationSignature] chave pública inválida (${key.keyId}): ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        return keyring;
    }

    validarKeyring(): void {
        this.loadKeyring();
    }

    private keyForReviewer(reviewerId: string, at: string): EngineActivationTrustedKey {
        const candidates = this.loadKeyring().keys.filter(key => key.reviewerId === reviewerId);
        const usable = candidates.filter(key => key.status === 'active' &&
            Date.parse(at) >= Date.parse(key.notBefore) && Date.parse(at) < Date.parse(key.expiresAt));
        if (usable.length !== 1) {
            throw new Error(`[EngineActivationSignature] deve existir exatamente uma chave ativa e vigente para o revisor ${reviewerId}; encontradas ${usable.length}.`);
        }
        return usable[0];
    }

    private privateKeyFor(key: EngineActivationTrustedKey): KeyObject {
        const privatePath = this.options.privateKeyPaths?.[key.keyId];
        if (!privatePath) {
            throw new Error(`[EngineActivationSignature] chave privada não configurada para assinatura (${key.keyId}).`);
        }
        let privateKey: KeyObject;
        try {
            const privateStat = fs.statSync(privatePath);
            if (process.platform !== 'win32' && (privateStat.mode & 0o077) !== 0) {
                throw new Error('permissões POSIX da chave privada devem ser restritas ao proprietário (0600 ou mais restritivas)');
            }
            privateKey = createPrivateKey(fs.readFileSync(privatePath, 'utf8'));
        } catch (error) {
            throw new Error(`[EngineActivationSignature] não foi possível carregar chave privada (${key.keyId}): ${error instanceof Error ? error.message : String(error)}`);
        }
        if (privateKey.asymmetricKeyType !== 'ed25519') {
            throw new Error(`[EngineActivationSignature] chave privada ${key.keyId} não é Ed25519.`);
        }
        const derivedPublic = createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString();
        if (normalizePem(derivedPublic) !== normalizePem(key.publicKeyPem)) {
            throw new Error(`[EngineActivationSignature] chave privada não corresponde à chave pública confiável (${key.keyId}).`);
        }
        return privateKey;
    }

    private sign(domain: 'activation-authorization' | 'activation-revocation', value: object,
        reviewerId: string, timestamp: string): EngineActivationSignature {
        const key = this.keyForReviewer(reviewerId, timestamp);
        const privateKey = this.privateKeyFor(key);
        const signatureBase64 = cryptoSign(null, payloadFor(domain, value), privateKey).toString('base64');
        return { algorithm: 'Ed25519', keyId: key.keyId, reviewerId, signatureBase64 };
    }

    private verify(domain: 'activation-authorization' | 'activation-revocation', value: object,
        signature: EngineActivationSignature | undefined, reviewerId: string, timestamp: string): void {
        if (!signature || signature.algorithm !== 'Ed25519' || typeof signature.signatureBase64 !== 'string' ||
            !signature.signatureBase64 || signature.reviewerId !== reviewerId) {
            throw new Error('[EngineActivationSignature] assinatura ausente ou metadados inconsistentes.');
        }
        const key = this.loadKeyring().keys.find(candidate => candidate.keyId === signature.keyId);
        const historicallyValid = key?.status === 'retired' && typeof key.retiredAt === 'string' &&
            Date.parse(timestamp) < Date.parse(key.retiredAt);
        if (!key || (key.status !== 'active' && !historicallyValid) || key.status === 'revoked' ||
            key.algorithm !== 'Ed25519' || key.reviewerId !== reviewerId ||
            Date.parse(timestamp) < Date.parse(key.notBefore) || Date.parse(timestamp) >= Date.parse(key.expiresAt)) {
            throw new Error('[EngineActivationSignature] chave desconhecida, revogada, de outro revisor ou fora da validade.');
        }
        let valid = false;
        try {
            valid = cryptoVerify(null, payloadFor(domain, value), createPublicKey(key.publicKeyPem),
                Buffer.from(signature.signatureBase64, 'base64'));
        } catch {
            valid = false;
        }
        if (!valid) throw new Error('[EngineActivationSignature] assinatura Ed25519 inválida.');
    }

    assinarAutorizacao<T extends EngineActivationAuthorization>(authorization: T): T {
        const signature = this.sign('activation-authorization', authorization,
            authorization.human.reviewerId, authorization.human.decidedAt);
        return { ...authorization, signature };
    }

    verificarAutorizacao(authorization: EngineActivationAuthorization): void {
        this.verify('activation-authorization', authorization, authorization.signature,
            authorization.human.reviewerId, authorization.human.decidedAt);
    }

    assinarRevogacao<T extends EngineActivationRevocation>(revocation: T): T {
        const signature = this.sign('activation-revocation', revocation,
            revocation.reviewerId, revocation.revokedAt);
        return { ...revocation, signature };
    }

    verificarRevogacao(revocation: EngineActivationRevocation): void {
        this.verify('activation-revocation', revocation, revocation.signature,
            revocation.reviewerId, revocation.revokedAt);
    }
}

export default EngineActivationSignatureService;
