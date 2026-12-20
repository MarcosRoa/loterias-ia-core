/** CP31-PROD-02 | Elegibilidade a partir do histórico ativo. */
/** CP-25 | 2026-12-06 | Registra a proveniência por motor, período, coluna e fingerprint dos pesos posicionais consumidos. */
import fs from 'node:fs';
import path from 'node:path';
import { resolveProjectPath } from './ProjectPaths';
import { createHash } from 'node:crypto';
import { normalizePeriod, PeriodKey } from '../config/periods';
import { validateSuperSeteEngineParameters, type SuperSeteEngineParameters } from './SuperSeteEngineParameters';
import { fingerprintDataset } from './DatasetFingerprint';
import { resolveMetaWeights } from './MetaRuntimeWeights';
import { recordRuntimeWeightProvenance } from './GenerationProvenance';
import { CsvLoader } from '../../services/CsvLoader';
import { operationalCsvPath } from './OperationalPaths';
import type { TrainingDatasetLoader } from './TrainingDatasetFactory';

export const SUPERSETE_WEIGHT_ENGINES = [
    'statistical', 'hybrid', 'specialist', 'smartrandom', 'probability',
    'predictive', 'conservative', 'balanced', 'aggressive'
] as const;
export type SuperSeteWeightEngine = typeof SUPERSETE_WEIGHT_ENGINES[number];

export interface SuperSetePositionalWeightFile {
    schemaVersion: '1.0.0';
    status: 'provisional' | 'trained' | 'approved';
    /** Baseline operacional vigente localmente; não equivale a validação estatística. */
    operationalRole: 'baseline' | 'trained';
    validated: boolean;
    source: string;
    identity: {
        lottery: 'supersete';
        period: PeriodKey;
        monthlyFilter?: '1m' | '3m' | '6m';
        engine: SuperSeteWeightEngine;
        column: number;
    };
    modelVersion: string;
    createdAt: string;
    weights: Record<string, number>;
    engineParameters: SuperSeteEngineParameters;
    trainingEvidence?: { candidateArtifactHash: string; candidateModelHash: string; datasetHash: string; referenceDate: string; metricName: string; trainingSamples: number; holdoutSamples: number; holdoutImprovement: number; baselineModelVersion: string; statisticalApproval: false; validationProtocol: 'holdout-70-30-local-mini-training' };
    engineParametersStatus?: 'baseline' | 'trained';
    promotionEvidence?: { schemaVersion: '1.0.0'; decisionId: string; authorizationHash: string; promotionEvidenceHash: string; datasetHash: string; referenceDate: string; metricName: string; trainingSamples: number; holdoutSamples: number; holdoutImprovement: number; baselineModelVersion: string; weightsHash: string; protocol: 'cp11-confirmatory-oos-holm-bootstrap' };
}

export interface SuperSeteResolvedWeights extends SuperSetePositionalWeightFile {
    filePath: string;
}

/**
 * Resolve pesos da Super Sete pela chave completa: modalidade + período + motor + coluna.
 * Não procura pesos em outra coluna, período ou motor e não usa o legado como fallback.
 * Os arquivos provisionais são carregáveis para preparar a integração; não representam
 * treinamento, validação estatística ou aprovação de produção.
 */
export class SuperSetePositionalWeightRegistry {
    private readonly registryPath: string;
    private readonly weightsRoot: string;
    private readonly loader: TrainingDatasetLoader;
    private readonly eligibilityCache = new Map<PeriodKey, { stamp: number | null; eligible: boolean; minimumAvailableDate: string | null; historyFirstDate: string | null }>();

    constructor(options: { registryPath?: string; weightsRoot?: string; loader?: TrainingDatasetLoader } = {}) {
        this.registryPath = options.registryPath ?? resolveProjectPath('src', 'ai', 'config', 'supersete-positional-weight-registry.json');
        this.weightsRoot = options.weightsRoot ?? resolveProjectPath('src', 'ai', 'config', 'weights');
        this.loader = options.loader ?? CsvLoader;
    }

    /** A matriz mantém 378 identidades, mas o runtime só pode resolver contextos com janela integral no CSV atual. */
    isPeriodEligible(periodValue: unknown): boolean {
        const period = normalizePeriod(periodValue);
        let stamp: number | null = null;
        if (this.loader === CsvLoader) {
            const csvPath = operationalCsvPath('supersete');
            try { stamp = fs.statSync(csvPath).mtimeMs; } catch { stamp = null; }
            const cached = this.eligibilityCache.get(period);
            if (cached && cached.stamp === stamp) return cached.eligible;
        }
        const dataset = this.loader.load('supersete', period);
        const eligible = dataset.periodContext?.eligibility ? dataset.periodContext.eligibility === 'eligible' : dataset.dados.length > 0;
        this.eligibilityCache.set(period, { stamp, eligible, minimumAvailableDate: dataset.periodContext?.minimumAvailableDate ?? null, historyFirstDate: dataset.periodContext?.historyFirstDate ?? null });
        return eligible;
    }

    private assertPeriodEligible(period: PeriodKey): void {
        if (this.isPeriodEligible(period)) return;
        const cached = this.eligibilityCache.get(period);
        const earliest = cached?.minimumAvailableDate ? `; janela integral disponível a partir de ${cached.minimumAvailableDate}` : '';
        throw new Error(`[SuperSeteWeights] Período ${period} indisponível por histórico insuficiente${earliest}. Nenhum baseline ou peso pode ser consultado.`);
    }

    /**
     * Resolve uma janela mensal como dimensão temporal independente no mesmo registro.
     * A ausência de publicação CP-11 mensal é bloqueio explícito: nunca reutiliza o peso
     * canônico (1y/3y/5y/7y/9y/all) como fallback.
     */
    /** @deprecated Filtros mensais não pertencem mais ao contrato operacional. */
    resolveMonthly(_filterValue: unknown, _engineValue: string, _columnValue: number): never {
        throw new Error('[SuperSeteWeights] Filtros mensais foram desativados. Somente os seis períodos canônicos são aceitos.');
    }

    resolve(periodValue: unknown, engineValue: string, columnValue: number): SuperSeteResolvedWeights {
        const period = normalizePeriod(periodValue);
        const engine = this.normalizeEngine(engineValue);
        const column = this.normalizeColumn(columnValue);
        this.assertPeriodEligible(period);
        const registry = this.readRegistry();
        const entry = registry.entries.find(item =>
            item.period === period && item.engine === engine && item.column === column
        );
        if (!entry) {
            throw new Error(`[SuperSeteWeights] Configuração ausente: supersete|${period}|${engine}|column-${column}. Sem fallback.`);
        }
        const filePath = this.resolveContainedPath(entry.file);
        if (!fs.existsSync(filePath)) throw new Error(`[SuperSeteWeights] Arquivo não encontrado: ${filePath}`);
        const fileBytes = fs.readFileSync(filePath);
        const actualHash = createHash('sha256').update(fileBytes).digest('hex');
        if (actualHash !== entry.sha256) throw new Error(`[SuperSeteWeights] SHA-256 do arquivo diverge do manifesto: ${period}|${engine}|${column}.`);
        let parsed: unknown;
        try { parsed = JSON.parse(fileBytes.toString('utf8')); }
        catch (error) {
            throw new Error(`[SuperSeteWeights] JSON inválido: ${error instanceof Error ? error.message : String(error)}`);
        }
        const model = this.validateWeightFile(parsed);
        if (model.identity.lottery !== 'supersete' || model.identity.period !== period || model.identity.monthlyFilter !== undefined ||
            model.identity.engine !== engine || model.identity.column !== column) {
            throw new Error('[SuperSeteWeights] A identidade interna do arquivo diverge da chave solicitada.');
        }
        if (entry.modelVersion !== model.modelVersion || entry.status !== model.status || entry.operationalRole !== model.operationalRole) {
            throw new Error('[SuperSeteWeights] Manifesto e arquivo de pesos estão divergentes.');
        }
        // Custom registries supplied to this class are isolated from the global release.
        const meta=this.registryPath===resolveProjectPath('src','ai','config','supersete-positional-weight-registry.json')?resolveMetaWeights('supersete',period,engine,`column-${column}`,{weights:model.weights}):undefined;
        if(meta){
            recordRuntimeWeightProvenance({lottery:'supersete',dimension:`column-${column}`,period,engine,status:'approved',source:'meta-weight-registry',weightsFingerprint:fingerprintDataset({weights:meta.weights,engineParameters:model.engineParameters,modelVersion:meta.modelVersion}),trainingDatasetHash:meta.trainingDatasetHash,modelVersion:meta.modelVersion,column});
            const {trainingEvidence,promotionEvidence,...rest}=model;
            return {...rest,weights:meta.weights,status:'approved',validated:true,operationalRole:'trained',source:'meta-weight-registry',modelVersion:meta.modelVersion,filePath};
        }
        recordRuntimeWeightProvenance({ lottery: 'supersete', dimension: `column-${column}`, period, engine, status: model.status === 'approved' ? 'approved' : 'provisional', source: 'supersete-positional-registry', weightsFingerprint: fingerprintDataset({ weights: model.weights, engineParameters: model.engineParameters, modelVersion: model.modelVersion }), trainingDatasetHash: model.promotionEvidence?.datasetHash ?? model.trainingEvidence?.datasetHash, modelVersion: model.modelVersion, column });
        return { ...model, weights: { ...model.weights }, filePath };
    }

    private readRegistry(): { schemaVersion: string; entries: Array<{ period: PeriodKey; engine: string; column: number; file: string; status: string; modelVersion: string; operationalRole: 'baseline' | 'trained'; sha256: string }> } {
        if (!fs.existsSync(this.registryPath)) throw new Error(`[SuperSeteWeights] Registro não encontrado: ${this.registryPath}`);
        let value: any;
        try { value = JSON.parse(fs.readFileSync(this.registryPath, 'utf8')); }
        catch (error) { throw new Error(`[SuperSeteWeights] Registro JSON inválido: ${error instanceof Error ? error.message : String(error)}`); }
        if (!value || value.schemaVersion !== '1.0.0' || value.lottery !== 'supersete' || !Array.isArray(value.entries)) {
            throw new Error('[SuperSeteWeights] Estrutura ou versão do registro inválida.');
        }
        const seen = new Set<string>();
        for (const entry of value.entries) {
            const key = `${entry.period}|${entry.engine}|${entry.column}`;
            if (seen.has(key)) throw new Error(`[SuperSeteWeights] Chave duplicada: ${key}.`);
            seen.add(key);
            if (!SUPERSETE_WEIGHT_ENGINES.includes(entry.engine) || !Number.isInteger(entry.column) || entry.column < 1 || entry.column > 7 ||
                normalizePeriod(entry.period) !== entry.period || typeof entry.file !== 'string' ||
                typeof entry.modelVersion !== 'string' || typeof entry.status !== 'string' || !['baseline', 'trained'].includes(entry.operationalRole)) {
                throw new Error(`[SuperSeteWeights] Entrada inválida: ${key}.`);
            }
            if (typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(entry.sha256)) throw new Error(`[SuperSeteWeights] Contexto sem SHA-256 válido no manifesto: ${key}.`);
            const expected = path.posix.join('supersete', entry.period, entry.engine, `column-${entry.column}.json`);
            if (entry.file !== expected) throw new Error(`[SuperSeteWeights] Caminho não canônico para ${key}.`);
        }
        // monthlyEntries legados são ignorados integralmente: não fazem parte do contrato operacional.
        return value;
    }

    private validateWeightFile(value: unknown): SuperSetePositionalWeightFile {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('[SuperSeteWeights] Arquivo deve conter um objeto.');
        const model = value as SuperSetePositionalWeightFile;
        if (model.schemaVersion !== '1.0.0' || !['provisional', 'trained', 'approved'].includes(model.status) ||
            typeof model.validated !== 'boolean' || typeof model.source !== 'string' ||
            typeof model.modelVersion !== 'string' || typeof model.createdAt !== 'string' || !['baseline', 'trained'].includes(model.operationalRole) ||
            !model.weights || typeof model.weights !== 'object' || Array.isArray(model.weights) ||
            Object.keys(model.weights).length === 0) {
            throw new Error('[SuperSeteWeights] Metadados ou pesos ausentes/inválidos.');
        }
        if (model.identity.monthlyFilter !== undefined) throw new Error('[SuperSeteWeights] Arquivo com identidade mensal não pode ser consumido pelo runtime canônico.');
        model.engineParameters = validateSuperSeteEngineParameters(model.engineParameters);
        for (const [name, weight] of Object.entries(model.weights)) {
            if (!name.trim() || !Number.isFinite(weight) || weight < 0) throw new Error(`[SuperSeteWeights] Coeficiente inválido: ${name}.`);
        }
        if (model.status === 'provisional' && (model.validated || model.operationalRole !== 'baseline')) {
            throw new Error('[SuperSeteWeights] Peso provisional deve permanecer baseline e não validado.');
        }
        if (model.status === 'trained' || (model.operationalRole === 'trained' && (model.status !== 'approved' || model.validated !== true))) {
            throw new Error('[SuperSeteWeights] Peso treinado sem aprovação estatística não pode ser consumido pelo runtime. Restaure o baseline ou aguarde aprovação CP-24.');
        }
        if (model.status === 'approved' && (model.validated !== true || model.operationalRole !== 'trained')) {
            throw new Error('[SuperSeteWeights] Peso aprovado deve estar validado e marcado como treinado operacional.');
        }
        if (model.status === 'approved') {
            const evidence = model.promotionEvidence;
            if (!evidence || evidence.schemaVersion !== '1.0.0' || !evidence.decisionId ||
                !/^[a-f0-9]{64}$/i.test(evidence.authorizationHash) || !/^[a-f0-9]{64}$/i.test(evidence.promotionEvidenceHash) ||
                !/^[a-f0-9]{64}$/i.test(evidence.datasetHash) || !/^[a-f0-9]{64}$/i.test(evidence.weightsHash) ||
                !evidence.referenceDate || !evidence.metricName || !evidence.baselineModelVersion ||
                !Number.isInteger(evidence.trainingSamples) || evidence.trainingSamples < 1 ||
                !Number.isInteger(evidence.holdoutSamples) || evidence.holdoutSamples < 1 ||
                !Number.isFinite(evidence.holdoutImprovement) || evidence.protocol !== 'cp11-confirmatory-oos-holm-bootstrap') {
                throw new Error('[SuperSeteWeights] Peso aprovado sem evidência CP-11 posicional verificável.');
            }
            if (fingerprintDataset(model.weights) !== evidence.weightsHash) {
                throw new Error('[SuperSeteWeights] Hash dos coeficientes aprovados diverge da evidência CP-11.');
            }
            if (!['baseline', 'trained'].includes(model.engineParametersStatus ?? '')) {
                throw new Error('[SuperSeteWeights] Estado dos parâmetros de runtime não declarado.');
            }
        }
        return model;
    }

    private normalizeEngine(value: string): SuperSeteWeightEngine {
        if (typeof value !== 'string' || !SUPERSETE_WEIGHT_ENGINES.includes(value.trim().toLowerCase() as SuperSeteWeightEngine)) {
            throw new Error(`[SuperSeteWeights] Motor não suportado: ${String(value)}.`);
        }
        return value.trim().toLowerCase() as SuperSeteWeightEngine;
    }

    private normalizeColumn(value: number): number {
        if (!Number.isInteger(value) || value < 1 || value > 7) throw new Error(`[SuperSeteWeights] Coluna inválida: ${String(value)}. Use 1 a 7.`);
        return value;
    }

    private resolveContainedPath(relativeFile: string): string {
        if (path.isAbsolute(relativeFile)) throw new Error('[SuperSeteWeights] Caminho absoluto não permitido.');
        const root = path.resolve(this.weightsRoot);
        const target = path.resolve(root, relativeFile);
        if (target !== root && !target.startsWith(root + path.sep)) throw new Error('[SuperSeteWeights] Caminho fora da pasta de pesos.');
        return target;
    }
}

export default SuperSetePositionalWeightRegistry;
