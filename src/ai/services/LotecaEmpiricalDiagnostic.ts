/** CP31-PROD-02 | Snapshot único para diagnóstico Loteca. */
/** CP31-PROD-01 | Identidade canônica do snapshot no diagnóstico Loteca. */
/** CAMINHO: src/ai/services/LotecaEmpiricalDiagnostic.ts | PACOTE: CP30.3-B-REV1
 * FINALIDADE: auditar cálculo posicional oficial sem liberar geração pública da Loteca.
 */
import { CsvLoader } from '../../services/CsvLoader';
import { normalizePeriod } from '../config/periods';
import { LotecaColumnAnalytics, LotecaEngineStrategy } from './LotecaColumnAnalytics';
import { withEmpiricalReference } from './EmpiricalReferenceRuntime';
import { withGenerationProvenance } from './GenerationProvenance';
import { fingerprintDataset } from './DatasetFingerprint';
import { windowDatasetHash } from './EmpiricalReferenceSnapshot';
export function auditLotecaEmpiricalReference(periodValue:unknown,engine:string,seed:number) {
    const period=normalizePeriod(periodValue), raw=CsvLoader.readSourceBytes('loteca'), dataset=CsvLoader.loadFromBytes('loteca',period,raw);
    if(!dataset.totalDraws)throw new Error('[LotecaEmpiricalDiagnostic] Histórico insuficiente.');
    const firstDate=dataset.periodContext?.firstDate??null,lastDate=dataset.periodContext?.lastDate??null;
    const strategy=(engine==='smartrandom'?'smartRandom':engine) as LotecaEngineStrategy;
    const result=withGenerationProvenance({lottery:'loteca',period,engine,seed,datasetHash:fingerprintDataset({dates:dataset.datas,contests:dataset.concursos,draws:dataset.dados}),datasetRows:dataset.totalDraws,datasetFirstDate:firstDate,datasetLastDate:lastDate,requestedGames:1},()=>withEmpiricalReference({lottery:'loteca',period,engine,contests:dataset.totalDraws,firstDate,lastDate,sourceSha256:dataset.sourceSha256,datasetSha256:windowDatasetHash('loteca',period,dataset)},()=>{
        // Diagnóstico interno: calcula a seleção nativa, mas não retorna aposta nem persiste no ledger de geração.
        const outcome=LotecaColumnAnalytics.generate(dataset.dados,strategy,seed);
        return {diagnosticSha256:fingerprintDataset(outcome)};
    },raw));
    return {status:'diagnostic-only' as const, generationEnabled:false,diagnosticSha256:result.value.diagnosticSha256,empiricalReferences:result.provenance.empiricalReferences};
}
