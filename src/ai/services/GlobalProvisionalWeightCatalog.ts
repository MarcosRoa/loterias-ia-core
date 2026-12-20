import fs from 'node:fs';
import path from 'node:path';
import { normalizePeriod, PeriodKey } from '../config/periods';
import { resolveProjectPath } from './ProjectPaths';

export const GLOBAL_WEIGHT_ENGINES = ['predictive','probability','statistical','hybrid','specialist','smartrandom','conservative','balanced','aggressive'] as const;
export type GlobalWeightEngine = typeof GLOBAL_WEIGHT_ENGINES[number];
export interface GlobalProvisionalWeightEntry {
  lottery: string; dimension: string; engine: GlobalWeightEngine; period: PeriodKey;
  status: 'provisional'; validated: false; source: string; weights: Record<string, number>; scoringWeights?: Record<string, number>;
  file?: string; drawNumber?: 1 | 2;
}
interface Catalog { schemaVersion: '1.0.0'; entries: GlobalProvisionalWeightEntry[]; unsupported?: Record<string,{reason:string}>; reservedDimensions?: Record<string,{status:string;dimensions:Array<Record<string,unknown>>}> }

/** Domínio explicitamente reconhecido, mas sem pesos compatíveis neste catálogo. */
export class UnsupportedWeightDomainError extends Error {
  readonly code = 'UNSUPPORTED_WEIGHT_DOMAIN';
  constructor(lottery: string, reason: string) {
    super(`[GlobalProvisionalWeightCatalog] ${lottery} sem pesos provisionais compatíveis: ${reason}`);
    this.name = 'UnsupportedWeightDomainError';
  }
}

export class GlobalProvisionalWeightCatalog {
  constructor(private readonly catalogPath = resolveProjectPath('src','ai','config','global-provisional-weight-catalog.json')) {}
  read(): Catalog {
    if (!fs.existsSync(this.catalogPath)) throw new Error(`[GlobalProvisionalWeightCatalog] Catálogo ausente: ${this.catalogPath}`);
    let raw: unknown;
    try { raw = JSON.parse(fs.readFileSync(this.catalogPath,'utf8')); }
    catch (e) { throw new Error(`[GlobalProvisionalWeightCatalog] JSON inválido: ${e instanceof Error ? e.message : String(e)}`); }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || (raw as Catalog).schemaVersion !== '1.0.0' || !Array.isArray((raw as Catalog).entries)) throw new Error('[GlobalProvisionalWeightCatalog] Cabeçalho inválido.');
    const catalog=raw as Catalog; const seen=new Set<string>();
    for (const e of catalog.entries) {
      if (!e || typeof e !== 'object' || !e.lottery || !e.dimension || !GLOBAL_WEIGHT_ENGINES.includes(e.engine) || e.status!=='provisional' || e.validated!==false || !e.weights || typeof e.weights!=='object' || Array.isArray(e.weights)) throw new Error('[GlobalProvisionalWeightCatalog] Entrada inválida.');
      const p=normalizePeriod(e.period); if(p!==e.period) throw new Error('[GlobalProvisionalWeightCatalog] Período não canônico.');
      const key=this.key(e.lottery,e.dimension,e.engine,e.period,e.drawNumber); if(seen.has(key)) throw new Error(`[GlobalProvisionalWeightCatalog] Chave duplicada: ${key}`); seen.add(key);
      for(const [factor,value] of Object.entries(e.weights)) if(!factor || typeof value!=='number' || !Number.isFinite(value) || value<0) throw new Error(`[GlobalProvisionalWeightCatalog] Peso inválido: ${key}/${factor}`);
      if(e.scoringWeights) for(const [factor,value] of Object.entries(e.scoringWeights)) if(!factor || typeof value!=='number' || !Number.isFinite(value) || value<0) throw new Error(`[GlobalProvisionalWeightCatalog] Peso de scoring inválido: ${key}/${factor}`);
      if(e.file){const target=path.resolve(path.dirname(this.catalogPath),e.file);const root=resolveProjectPath('src','ai','config','weights');if(!target.startsWith(root+path.sep) || !fs.existsSync(target)) throw new Error(`[GlobalProvisionalWeightCatalog] Arquivo referenciado ausente ou fora da raiz: ${e.file}`);}
    }
    if (catalog.entries.length !== (raw as any).entryCount) throw new Error('[GlobalProvisionalWeightCatalog] entryCount divergente.');
    return catalog;
  }
  resolve(lotteryValue:string, dimensionValue:string, engineValue:string, periodValue:unknown, drawNumber?:1|2): GlobalProvisionalWeightEntry {
    const lottery=lotteryValue.trim().toLowerCase(), dimension=dimensionValue.trim().toLowerCase(), engine=engineValue.trim().toLowerCase() as GlobalWeightEngine, period=normalizePeriod(periodValue);
    if(!lottery || !dimension || !GLOBAL_WEIGHT_ENGINES.includes(engine)) throw new Error('[GlobalProvisionalWeightCatalog] Chave de consulta inválida.');
    const catalog=this.read(); const entry=catalog.entries.find(e=>this.key(e.lottery,e.dimension,e.engine,e.period,e.drawNumber)===this.key(lottery,dimension,engine,period,drawNumber));
    if(!entry){const unsupported=catalog.unsupported?.[lottery];if(unsupported) throw new UnsupportedWeightDomainError(lottery, unsupported.reason);throw new Error(`[GlobalProvisionalWeightCatalog] Peso provisório ausente para ${lottery}|${dimension}|${engine}|${period}; fallback proibido.`);}
    return {...entry,weights:{...entry.weights},scoringWeights:entry.scoringWeights?{...entry.scoringWeights}:undefined};
  }
  private key(l:string,d:string,e:string,p:string,n?:number):string{return `${l}|${d}|${e}|${p}|${n??''}`;}
}
