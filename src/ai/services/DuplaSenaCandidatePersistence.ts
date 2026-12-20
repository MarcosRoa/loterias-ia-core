// CP-24 — ponte explícita da campanha Dupla Sena para a persistência compartilhada CP-20F.
import { EnginePeriodCandidateArtifactStore, EnginePeriodCandidatePersistResult } from './EnginePeriodCandidateArtifactStore';
import { TrainingPipelineReport } from './TrainingPipeline';
import { normalizePeriod } from '../config/periods';

export interface DuplaSenaCandidatePersistenceOptions {
    store: EnginePeriodCandidateArtifactStore;
    runId: string;
    referenceDate: string;
    algorithmFingerprint: string;
    configurationFingerprint: string;
    profileFingerprintByKey: Readonly<Record<string, string>>;
    attemptedAt?: string;
}

/**
 * Persiste cada sorteio em dimensão própria: duplasena|draw-1|motor|período
 * e duplasena|draw-2|motor|período. Não publica nem ativa pesos.
 */
export function persistDuplaSenaCampaignCandidates<TWeights>(
    report: TrainingPipelineReport<TWeights>,
    options: DuplaSenaCandidatePersistenceOptions
): EnginePeriodCandidatePersistResult[] {
    if (!report || report.totalJobs !== 108 || !Array.isArray(report.results) || report.results.length !== 108) {
        throw new Error('[CP-24] Persistência exige exatamente 108 resultados de campanha.');
    }
    if (!options?.store || !options.runId?.trim()) throw new Error('[CP-24] Store e runId são obrigatórios.');
    const seen = new Set<string>();
    const results: EnginePeriodCandidatePersistResult[] = [];
    for (const result of report.results) {
        const context = result.context;
        const drawNumber = context?.drawNumber;
        if (context?.lottery !== 'duplasena' || (drawNumber !== 1 && drawNumber !== 2)) {
            throw new Error('[CP-24] Relatório contém contexto fora da Dupla Sena ou sem sorteio explícito.');
        }
        const period = normalizePeriod(context.period);
        const engine = String(context.engine).trim().toLowerCase();
        const dimension = `draw-${drawNumber}`;
        const contextKey = `duplasena|${dimension}|${engine}|${period}`;
        if (seen.has(contextKey)) throw new Error(`[CP-24] Contexto duplicado: ${contextKey}.`);
        seen.add(contextKey);
        const datasetHash = context.dataset?.datasetHash;
        if (typeof datasetHash !== 'string' || !/^[a-f0-9]{64}$/i.test(datasetHash)) {
            throw new Error(`[CP-24] Hash SHA-256 ausente para ${contextKey}.`);
        }
        const profileKey = `duplasena|${dimension}|${engine}|${period}`;
        const profileFingerprint = options.profileFingerprintByKey[profileKey];
        if (!profileFingerprint) throw new Error(`[CP-24] Fingerprint de perfil ausente: ${profileKey}.`);
        const completed = result.status === 'completed' && !!result.report;
        results.push(options.store.persist({
            context: { lottery: 'duplasena', dimension, engine, period },
            metadata: {
                runId: options.runId,
                referenceDate: options.referenceDate,
                algorithmFingerprint: options.algorithmFingerprint,
                configurationFingerprint: options.configurationFingerprint,
                profileFingerprint
            },
            datasetFingerprint: datasetHash,
            status: completed ? (result.report!.passed ? 'candidate' : 'rejected') : 'failed',
            ...(completed ? {
                candidateWeights: result.report!.candidateWeights,
                candidateEvidence: {
                    drawNumber, evaluationProtocol: result.report!.evaluationProtocol,
                    trainingDraws: result.report!.trainingDraws, validationDraws: result.report!.validationDraws,
                    candidate: result.report!.candidate, baseline: result.report!.baseline,
                    chanceBaseline: result.report!.chanceBaseline, trainingWindow: result.report!.trainingWindow,
                    validationWindow: result.report!.validationWindow, passed: result.report!.passed,
                    reasons: result.report!.reasons, stabilityWindows: result.report!.stabilityWindows,
                    confirmatoryOosEvidence: result.report!.confirmatoryOosEvidence,
                    confirmatoryOosEvidenceStatus: result.report!.confirmatoryOosEvidenceStatus,
                    promotionAssessment: result.promotionAssessment ?? null
                }
            } : { error: result.error ?? 'Job sem relatório concluído.' }),
            attemptedAt: options.attemptedAt ?? new Date().toISOString()
        }));
    }
    if (seen.size !== 108) throw new Error(`[CP-24] Cobertura persistida inconsistente: ${seen.size}/108.`);
    return results;
}
