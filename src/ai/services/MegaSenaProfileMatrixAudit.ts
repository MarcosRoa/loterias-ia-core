/**
 * CP-19E — Auditoria read-only dos 54 perfis Mega-Sena.
 * Une a matriz de campanha dos oito motores e o catálogo separado do Predictive.
 * Não cria configurações, não aprova perfis e não inicia treinamento.
 */
import { PERIOD_KEYS, PeriodKey } from '../config/periods';

export const MEGASENA_PROFILE_AUDIT_ENGINES = [
    'conservative', 'balanced', 'aggressive', 'statistical', 'specialist',
    'hybrid', 'probability', 'smartrandom', 'predictive'
] as const;

export interface MegaSenaProfileAuditRow {
    key: string;
    engine: string;
    period: PeriodKey;
    profileId: string | null;
    status: string;
    profileKind: 'campaign' | 'predictive';
    missingFields: string[];
}

export interface MegaSenaProfileAuditReport {
    schemaVersion: '1.0.0';
    reportType: 'cp19e-megasena-profile-matrix-audit';
    generatedAt: string;
    expectedProfiles: 54;
    foundProfiles: number;
    uniqueProfiles: number;
    rows: MegaSenaProfileAuditRow[];
    summary: {
        completeDraft: number;
        incompleteDraft: number;
        approved: number;
        retired: number;
        missing: number;
        duplicate: number;
        trainingAllowed: false;
        weightsPublished: false;
        activationPerformed: false;
    };
}

export interface MegaSenaProfileMatrixAuditInput {
    campaignManifest: { schemaVersion: string; profiles: readonly Record<string, unknown>[] };
    predictiveManifest: { schemaVersion: string; profiles: readonly Record<string, unknown>[] };
    generatedAt?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function present(value: unknown): boolean {
    return value !== null && value !== undefined && !(typeof value === 'string' && value.trim() === '');
}

function profileKey(engine: string, period: string): string {
    return `megasena|main|${engine}|${period}`;
}

export class MegaSenaProfileMatrixAudit {
    static executar(input: MegaSenaProfileMatrixAuditInput): MegaSenaProfileAuditReport {
        if (!input || input.campaignManifest?.schemaVersion !== '1.0.0' ||
            !Array.isArray(input.campaignManifest.profiles) ||
            input.predictiveManifest?.schemaVersion !== '1.1.0' ||
            !Array.isArray(input.predictiveManifest.profiles)) {
            throw new Error('[CP-19E] Manifestos de perfis ausentes ou com schema incompatível.');
        }
        const campaign = input.campaignManifest.profiles.filter(profile => profile.lottery === 'megasena');
        const predictive = input.predictiveManifest.profiles.filter(profile => profile.lottery === 'megasena');
        const all: Array<{ profile: Record<string, unknown>; kind: 'campaign' | 'predictive' }> = [
            ...campaign.map(profile => ({ profile, kind: 'campaign' as const })),
            ...predictive.map(profile => ({ profile, kind: 'predictive' as const }))
        ];
        const seen = new Set<string>();
        const rows: MegaSenaProfileAuditRow[] = [];
        let duplicate = 0;

        for (const { profile, kind } of all) {
            const engine = String(profile.engine ?? '').trim().toLowerCase();
            const period = String(profile.period ?? '').trim();
            if (!(MEGASENA_PROFILE_AUDIT_ENGINES as readonly string[]).includes(engine) ||
                !(PERIOD_KEYS as readonly string[]).includes(period) ||
                (kind === 'predictive') !== (engine === 'predictive')) {
                throw new Error(`[CP-19E] Identidade de perfil Mega-Sena inválida: ${String(profile.profileId ?? '(sem id)')}.`);
            }
            const expectedId = `${engine}:megasena:${period}`;
            if (profile.profileId !== expectedId) {
                throw new Error(`[CP-19E] profileId não canônico: esperado=${expectedId}; recebido=${String(profile.profileId)}.`);
            }
            const key = profileKey(engine, period);
            if (seen.has(key)) {
                duplicate += 1;
                throw new Error(`[CP-19E] Perfil duplicado: ${key}.`);
            }
            seen.add(key);
            const missingFields: string[] = [];
            if (kind === 'campaign') {
                for (const field of ['evaluationSeed', 'calibrationConfig', 'campaignConfig', 'chanceBaseline', 'probabilityCalibrationConfig', 'approval']) {
                    if (!present(profile[field])) missingFields.push(field);
                }
            } else {
                const rules = profile.lotteryRules;
                const baseline = profile.chanceBaseline;
                if (!isRecord(rules) || rules.maxNumero !== 60 || rules.incluirZero !== false ||
                    rules.quantidadeNumerosBase !== 6 || rules.quantidadeSorteada !== 6 || rules.populationSize !== 60) {
                    missingFields.push('lotteryRules incompatível ou ausente');
                }
                if (!isRecord(baseline) || baseline.populationSize !== 60 || baseline.drawnNumbers !== 6 || baseline.selectedNumbers !== 6) {
                    missingFields.push('chanceBaseline incompatível ou ausente');
                }
                for (const field of ['calibrationConfig', 'campaignConfig', 'approval']) {
                    if (!present(profile[field])) missingFields.push(field);
                }
            }
            const status = typeof profile.status === 'string' ? profile.status : 'missing-status';
            if (!['draft', 'approved', 'retired'].includes(status)) {
                throw new Error(`[CP-19E] Status inválido em ${key}: ${status}.`);
            }
            if (status === 'approved' && missingFields.includes('approval')) {
                throw new Error(`[CP-19E] Perfil marcado approved sem aprovação documentada: ${key}.`);
            }
            rows.push({ key, engine, period: period as PeriodKey, profileId: expectedId, status, profileKind: kind, missingFields });
        }

        for (const engine of MEGASENA_PROFILE_AUDIT_ENGINES) for (const period of PERIOD_KEYS) {
            const key = profileKey(engine, period);
            if (!seen.has(key)) rows.push({ key, engine, period, profileId: null, status: 'missing',
                profileKind: engine === 'predictive' ? 'predictive' : 'campaign', missingFields: ['perfil ausente'] });
        }
        rows.sort((a, b) => a.engine.localeCompare(b.engine) || PERIOD_KEYS.indexOf(a.period) - PERIOD_KEYS.indexOf(b.period));
        const count = (predicate: (row: MegaSenaProfileAuditRow) => boolean) => rows.filter(predicate).length;
        const generatedAt = input.generatedAt ?? new Date().toISOString();
        if (Number.isNaN(Date.parse(generatedAt))) throw new Error('[CP-19E] generatedAt inválido.');
        return {
            schemaVersion: '1.0.0', reportType: 'cp19e-megasena-profile-matrix-audit', generatedAt,
            expectedProfiles: 54, foundProfiles: all.length, uniqueProfiles: seen.size, rows,
            summary: {
                completeDraft: count(row => row.status === 'draft' && row.missingFields.length === 0),
                incompleteDraft: count(row => row.status === 'draft' && row.missingFields.length > 0),
                approved: count(row => row.status === 'approved'), retired: count(row => row.status === 'retired'),
                missing: count(row => row.status === 'missing'), duplicate,
                trainingAllowed: false, weightsPublished: false, activationPerformed: false
            }
        };
    }
}
