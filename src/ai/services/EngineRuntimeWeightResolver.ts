/** CP-25 | 2026-12-06 | Captura hash e identidade dos pesos efetivamente resolvidos no contexto da geração. */
/** CP30.3-A — pesos persistidos permanecem operacionais; maturidade estatística é registrada separadamente. */
import { normalizePeriod, PeriodKey } from '../config/periods';
import { WeightRegistry, ResolvedWeightConfiguration } from './WeightRegistry';
import { GlobalProvisionalWeightCatalog } from './GlobalProvisionalWeightCatalog';
import { fingerprintDataset } from './DatasetFingerprint';
import type { TrevoPolicy } from './MilionariaTrevoAnalytics';
import type { DuplaPolicy } from './DuplaSenaJointSelection';
import { resolveMetaWeights } from './MetaRuntimeWeights';
import { recordRuntimeWeightProvenance } from './GenerationProvenance';

export type RuntimeWeightStatus = 'approved' | 'provisional';
export interface RuntimeResolvedWeightConfiguration {
  lottery:string; dimension:string; period:PeriodKey; engine:string; status:RuntimeWeightStatus;
  /** Estado operacional não depende da aprovação estatística: uma configuração resolvida pode alimentar o runtime. */
  operationalState?: 'active';
  /** Origem de aprendizado; catálogo estrutural não é apresentado como treinamento real. */
  learningState?: 'trained' | 'not-trained';
  /** Validação estatística é independente da disponibilidade operacional. */
  validationState?: 'approved' | 'pending';
  /** Fingerprint SHA-256 dos coeficientes efetivamente entregues ao motor. */
  weightsFingerprint?: string;
  /** Versão do modelo, quando houver metadados de treinamento/publicação. */
  modelVersion?: string;
  metaTrainedAt?: string;
  trevoPolicy?:TrevoPolicy;
  duplaPolicy?:DuplaPolicy;
  /** Versão do catálogo de origem quando ainda não existe modelo treinado. */
  catalogVersion?: string;
  source:'meta-weight-registry'|'weight-registry'|'global-provisional-catalog'|'supersete-positional-registry'|'timemania-independent-registry'|'milionaria-trevo-registry'; weights:Record<string,number>; engineWeights?:Record<string,number>;
  filePath?:string; metadata?:ResolvedWeightConfiguration['metadata'];
}
export class EngineRuntimeWeightResolver {
  private readonly registry:WeightRegistry;
  private readonly provisional:GlobalProvisionalWeightCatalog;
  private readonly useMeta:boolean;
  constructor(registry?:WeightRegistry, provisional?:GlobalProvisionalWeightCatalog) {
    this.registry=registry??new WeightRegistry();this.provisional=provisional??new GlobalProvisionalWeightCatalog();this.useMeta=registry===undefined&&provisional===undefined;
  }
  resolve(lotteryValue:string, periodValue:unknown, engineValue:string, drawNumber?:1|2, dimensionValue?:string):RuntimeResolvedWeightConfiguration {
    if(!lotteryValue?.trim() || !engineValue?.trim()) throw new Error('[EngineRuntimeWeightResolver] Loteria e motor são obrigatórios.');
    const lottery=lotteryValue.trim().toLowerCase(), engine=engineValue.trim().toLowerCase(), period=normalizePeriod(periodValue);
    const defaultDimension = lottery==='duplasena' ? (drawNumber===1?'draw-1':drawNumber===2?'draw-2':'main') : lottery==='timemania' ? 'numbers' : lottery==='milionaria' ? 'numbers' : lottery==='diadesorte' ? 'main' : 'main';
    const dimension=(dimensionValue??defaultDimension).trim().toLowerCase();
    if(lottery==='duplasena' && drawNumber!==1 && drawNumber!==2) throw new Error('[EngineRuntimeWeightResolver] Dupla Sena exige drawNumber 1 ou 2.');
    if(lottery!=='duplasena' && drawNumber!==undefined) throw new Error('[EngineRuntimeWeightResolver] drawNumber só pode ser usado na Dupla Sena.');
    const applyMeta=(weights:Record<string,number>,engineWeights:Record<string,number>):RuntimeResolvedWeightConfiguration|undefined=>{
      if(!this.useMeta)return undefined;
      const x=resolveMetaWeights(lottery,period,engine,dimension,{weights,engineWeights});if(!x)return undefined;
      const weightsFingerprint=fingerprintDataset({weights:x.weights,engineWeights:x.engineWeights,...(x.trevoPolicy?{trevoPolicy:x.trevoPolicy}:{}),...(x.duplaPolicy?{duplaPolicy:x.duplaPolicy}:{})});
      recordRuntimeWeightProvenance({lottery,dimension,period,engine,status:'approved',source:'meta-weight-registry',weightsFingerprint,trainingDatasetHash:x.trainingDatasetHash,modelVersion:x.modelVersion});
      return {lottery,dimension,period,engine,status:'approved',operationalState:'active',learningState:'trained',validationState:'approved',source:'meta-weight-registry',weightsFingerprint,modelVersion:x.modelVersion,metaTrainedAt:x.trainedAt,weights:x.weights,engineWeights:x.engineWeights,...(x.trevoPolicy?{trevoPolicy:x.trevoPolicy}:{}),...(x.duplaPolicy?{duplaPolicy:x.duplaPolicy}:{})};
    };
    // A versão aprovada publicada continua tendo precedência. Só a ausência de chave autoriza consultar o catálogo provisório.
    try {
      const approved=this.registry.resolve(lottery,period,engine,drawNumber,dimension);
      const meta=applyMeta(approved.weights,approved.weights);if(meta)return meta;
      const weightsFingerprint = fingerprintDataset(approved.weights);
      recordRuntimeWeightProvenance({lottery,dimension,period,engine,status:'approved',source:'weight-registry',weightsFingerprint,trainingDatasetHash:approved.metadata?.sourceDatasetHash,modelVersion:approved.metadata?.modelVersion});
      return {lottery,dimension,period,engine,status:'approved',operationalState:'active',learningState:'trained',validationState:'approved',weightsFingerprint,modelVersion:approved.metadata?.modelVersion,source:'weight-registry',weights:{...approved.weights},engineWeights:{...approved.weights},filePath:approved.filePath,metadata:approved.metadata};
    } catch(error) {
      const message=error instanceof Error?error.message:String(error);
      if(!message.includes('Nenhum peso registrado')) throw error;
    }
    let entry;
    try { entry=this.provisional.resolve(lottery,dimension,engine,period,drawNumber); }
    catch(provisionalError) {
      const detail=provisionalError instanceof Error?provisionalError.message:String(provisionalError);
      if(detail.includes('Catálogo ausente')) throw new Error(`[WeightRegistry] Nenhum peso registrado para loteria="${lottery}", período="${period}", motor="${engine}". Não será usado fallback para outra configuração.`);
      throw provisionalError;
    }
    const resolvedWeights = entry.scoringWeights ?? entry.weights;
    const meta=applyMeta(resolvedWeights,entry.weights);if(meta)return meta;
    const weightsFingerprint = fingerprintDataset({weights:resolvedWeights,engineWeights:entry.weights});
    recordRuntimeWeightProvenance({lottery,dimension,period,engine,status:'provisional',source:'global-provisional-catalog',weightsFingerprint});
    return {lottery,dimension,period,engine,status:'provisional',operationalState:'active',learningState:'not-trained',validationState:'pending',weightsFingerprint,catalogVersion:'1.0.0',source:'global-provisional-catalog',weights:{...resolvedWeights},engineWeights:{...entry.weights},filePath:entry.file};
  }
}
