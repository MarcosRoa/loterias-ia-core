// ============================================
// CAMINHO: src/ai/services/EngineActivationAuthorization.ts
// DATA: 18/11/2026
// MOTIVO: Evoluir a autorização humana independente para aceitar assinatura digital Ed25519 verificável no ledger CP-8.3.
// RESPONSABILIDADE: Vincular a decisão de ativação à identidade exata do bundle, manifesto, artefato, pesos, dataset e autorização de publicação.
// INTEGRAÇÕES: DatasetFingerprint, period config, SignatureService, Ledger e RuntimeArtifactProvider.
// CONTRATOS: Não modifica HumanPromotionAuthorization; publicação e ativação permanecem decisões independentes.
// DEPENDÊNCIAS FUTURAS: âncora externa/WORM e identidade independente do revisor exigem infraestrutura/processo separado.
// RESTRIÇÕES: O protocolo calcula hashes; a assinatura Ed25519 é aplicada/verificada pelo EngineActivationSignatureService. Não prova custódia exclusiva da chave, não ativa motores, não publica pesos e não acessa banco/API.
// ============================================

import { isPeriodKey, PeriodKey } from '../config/periods';
import { fingerprintDataset } from './DatasetFingerprint';

export interface EngineActivationTarget {
    key: string;
    lottery: string;
    period: PeriodKey;
    engine: string;
    modelVersion: string;
    bundleSha256: string;
    manifestSha256: string;
    artifactSha256: string;
    weightsFingerprint: string;
    datasetHash: string;
    publicationAuthorizationHash: string;
}

export interface EngineActivationHumanDecision {
    outcome: 'approve' | 'reject';
    reviewerId: string;
    decidedAt: string;
    rationale: string;
}

export interface EngineActivationAuthorizationInput {
    authorizationId: string;
    version: string;
    target: EngineActivationTarget;
    human: EngineActivationHumanDecision;
    validity: { notBefore: string; expiresAt: string };
}

export interface EngineActivationSignature {
    algorithm: 'Ed25519';
    keyId: string;
    reviewerId: string;
    signatureBase64: string;
}

export interface EngineActivationAuthorization extends EngineActivationAuthorizationInput {
    schemaVersion: '1.0.0';
    status: 'approved' | 'rejected';
    activationAllowed: boolean;
    targetHash: string;
    authorizationHash: string;
    signature?: EngineActivationSignature;
}

export interface EngineActivationRevocationInput {
    revocationId: string;
    reviewerId: string;
    revokedAt: string;
    rationale: string;
}

export interface EngineActivationRevocation extends EngineActivationRevocationInput {
    schemaVersion: '1.0.0';
    authorizationId: string;
    authorizationHash: string;
    targetHash: string;
    revocationHash: string;
    signature?: EngineActivationSignature;
}

const HASH = /^[a-f0-9]{64}$/;
const IDENTIFIER = /^[a-z0-9+_-]+$/;

function requiredText(value: unknown, field: string): asserts value is string {
    if (typeof value !== 'string' || !value.trim()) {
        throw new Error(`[EngineActivationAuthorization] ${field} é obrigatório.`);
    }
}

function canonicalTimestamp(value: unknown, field: string): asserts value is string {
    if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)) ||
        !value.includes('T') || new Date(value).toISOString() !== value) {
        throw new Error(`[EngineActivationAuthorization] ${field} deve ser timestamp ISO-8601 canônico.`);
    }
}

function validateTarget(value: unknown): asserts value is EngineActivationTarget {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('[EngineActivationAuthorization] target inválido.');
    }
    const target = value as EngineActivationTarget;
    for (const [field, identifier] of [['lottery', target.lottery], ['engine', target.engine]] as const) {
        requiredText(identifier, `target.${field}`);
        if (identifier !== identifier.trim().toLowerCase() || !IDENTIFIER.test(identifier)) {
            throw new Error(`[EngineActivationAuthorization] target.${field} deve ser identificador canônico.`);
        }
    }
    if (!isPeriodKey(target.period)) {
        throw new Error('[EngineActivationAuthorization] target.period inválido.');
    }
    if (target.key !== `${target.lottery}|${target.period}|${target.engine}`) {
        throw new Error('[EngineActivationAuthorization] target.key não corresponde à identidade canônica.');
    }
    requiredText(target.modelVersion, 'target.modelVersion');
    for (const field of [
        'bundleSha256', 'manifestSha256', 'artifactSha256',
        'weightsFingerprint', 'datasetHash', 'publicationAuthorizationHash'
    ] as const) {
        if (typeof target[field] !== 'string' || !HASH.test(target[field])) {
            throw new Error(`[EngineActivationAuthorization] target.${field} deve ser SHA-256 hexadecimal minúsculo.`);
        }
    }
}

function validateHuman(value: unknown): asserts value is EngineActivationHumanDecision {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('[EngineActivationAuthorization] decisão humana ausente.');
    }
    const human = value as EngineActivationHumanDecision;
    if (human.outcome !== 'approve' && human.outcome !== 'reject') {
        throw new Error('[EngineActivationAuthorization] outcome humano deve ser approve ou reject.');
    }
    requiredText(human.reviewerId, 'human.reviewerId');
    requiredText(human.rationale, 'human.rationale');
    canonicalTimestamp(human.decidedAt, 'human.decidedAt');
}

function validateValidity(value: unknown, decidedAt: string): asserts value is EngineActivationAuthorizationInput['validity'] {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('[EngineActivationAuthorization] validity ausente.');
    }
    const validity = value as EngineActivationAuthorizationInput['validity'];
    canonicalTimestamp(validity.notBefore, 'validity.notBefore');
    canonicalTimestamp(validity.expiresAt, 'validity.expiresAt');
    if (Date.parse(validity.notBefore) < Date.parse(decidedAt)) {
        throw new Error('[EngineActivationAuthorization] notBefore não pode anteceder a decisão humana.');
    }
    if (Date.parse(validity.expiresAt) <= Date.parse(validity.notBefore)) {
        throw new Error('[EngineActivationAuthorization] expiresAt deve ser posterior a notBefore.');
    }
}

export class EngineActivationAuthorizationProtocol {
    static assess(input: EngineActivationAuthorizationInput): EngineActivationAuthorization {
        if (!input || typeof input !== 'object') throw new Error('[EngineActivationAuthorization] input inválido.');
        requiredText(input.authorizationId, 'authorizationId');
        requiredText(input.version, 'version');
        validateTarget(input.target);
        validateHuman(input.human);
        validateValidity(input.validity, input.human.decidedAt);

        const payload = {
            schemaVersion: '1.0.0' as const,
            authorizationId: input.authorizationId.trim(),
            version: input.version.trim(),
            target: JSON.parse(JSON.stringify(input.target)) as EngineActivationTarget,
            human: JSON.parse(JSON.stringify(input.human)) as EngineActivationHumanDecision,
            validity: JSON.parse(JSON.stringify(input.validity)) as EngineActivationAuthorizationInput['validity'],
            status: input.human.outcome === 'approve' ? 'approved' as const : 'rejected' as const,
            activationAllowed: input.human.outcome === 'approve',
            targetHash: fingerprintDataset(input.target)
        };
        return { ...payload, authorizationHash: fingerprintDataset(payload) };
    }

    static verify(value: unknown): asserts value is EngineActivationAuthorization {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error('[EngineActivationAuthorization] registro inválido.');
        }
        const record = value as EngineActivationAuthorization;
        if (record.schemaVersion !== '1.0.0' ||
            record.status !== (record.human?.outcome === 'approve' ? 'approved' : 'rejected') ||
            record.activationAllowed !== (record.status === 'approved')) {
            throw new Error('[EngineActivationAuthorization] schema, status ou flag de ativação inconsistentes.');
        }
        const { authorizationHash, signature: _signature, ...payload } = record;
        if (typeof authorizationHash !== 'string' || fingerprintDataset(payload) !== authorizationHash) {
            throw new Error('[EngineActivationAuthorization] hash da autorização adulterado.');
        }
        const rebuilt = this.assess({
            authorizationId: record.authorizationId,
            version: record.version,
            target: record.target,
            human: record.human,
            validity: record.validity
        });
        if (rebuilt.authorizationHash !== record.authorizationHash || rebuilt.targetHash !== record.targetHash ||
            rebuilt.status !== record.status || rebuilt.activationAllowed !== record.activationAllowed) {
            throw new Error('[EngineActivationAuthorization] autorização não corresponde à decisão humana revalidada.');
        }
    }

    static revoke(
        authorization: EngineActivationAuthorization,
        input: EngineActivationRevocationInput
    ): EngineActivationRevocation {
        this.verify(authorization);
        if (authorization.status !== 'approved' || authorization.activationAllowed !== true) {
            throw new Error('[EngineActivationAuthorization] somente uma autorização aprovada pode ser revogada.');
        }
        requiredText(input?.revocationId, 'revocationId');
        requiredText(input?.reviewerId, 'reviewerId');
        requiredText(input?.rationale, 'rationale');
        canonicalTimestamp(input?.revokedAt, 'revokedAt');
        if (Date.parse(input.revokedAt) < Date.parse(authorization.human.decidedAt)) {
            throw new Error('[EngineActivationAuthorization] revogação não pode anteceder a autorização.');
        }
        const payload = {
            schemaVersion: '1.0.0' as const,
            revocationId: input.revocationId.trim(),
            reviewerId: input.reviewerId.trim(),
            revokedAt: input.revokedAt,
            rationale: input.rationale.trim(),
            authorizationId: authorization.authorizationId,
            authorizationHash: authorization.authorizationHash,
            targetHash: authorization.targetHash
        };
        return { ...payload, revocationHash: fingerprintDataset(payload) };
    }

    static verifyRevocation(value: unknown, authorization: EngineActivationAuthorization): asserts value is EngineActivationRevocation {
        this.verify(authorization);
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error('[EngineActivationAuthorization] registro de revogação inválido.');
        }
        const revocation = value as EngineActivationRevocation;
        const { revocationHash, signature: _signature, ...payload } = revocation;
        if (revocation.schemaVersion !== '1.0.0' ||
            revocation.authorizationId !== authorization.authorizationId ||
            revocation.authorizationHash !== authorization.authorizationHash ||
            revocation.targetHash !== authorization.targetHash ||
            typeof revocationHash !== 'string' || fingerprintDataset(payload) !== revocationHash) {
            throw new Error('[EngineActivationAuthorization] revogação não corresponde à autorização ou foi adulterada.');
        }
        requiredText(revocation.revocationId, 'revocation.revocationId');
        requiredText(revocation.reviewerId, 'revocation.reviewerId');
        requiredText(revocation.rationale, 'revocation.rationale');
        canonicalTimestamp(revocation.revokedAt, 'revocation.revokedAt');
        if (Date.parse(revocation.revokedAt) < Date.parse(authorization.human.decidedAt)) {
            throw new Error('[EngineActivationAuthorization] timestamp de revogação inválido.');
        }
    }

    static assertUsable(
        authorization: EngineActivationAuthorization,
        expectedTarget: EngineActivationTarget,
        now: string,
        revocation?: EngineActivationRevocation
    ): void {
        this.verify(authorization);
        validateTarget(expectedTarget);
        canonicalTimestamp(now, 'now');
        if (authorization.status !== 'approved' || authorization.activationAllowed !== true) {
            throw new Error('[EngineActivationAuthorization] ativação não autorizada por decisão humana.');
        }
        if (fingerprintDataset(expectedTarget) !== authorization.targetHash) {
            throw new Error('[EngineActivationAuthorization] autorização vinculada a outro bundle/modelo/identidade.');
        }
        if (Date.parse(now) < Date.parse(authorization.validity.notBefore) ||
            Date.parse(now) >= Date.parse(authorization.validity.expiresAt)) {
            throw new Error('[EngineActivationAuthorization] autorização fora da janela de validade.');
        }
        if (revocation) {
            this.verifyRevocation(revocation, authorization);
            throw new Error('[EngineActivationAuthorization] autorização revogada; ativação bloqueada.');
        }
    }
}

export default EngineActivationAuthorizationProtocol;
