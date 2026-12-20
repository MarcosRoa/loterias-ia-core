import fs from 'node:fs';
import path from 'node:path';
import { resolveProjectPath } from './ProjectPaths';
import { normalizePeriod, type PeriodKey } from '../config/periods';

export const MILIONARIA_TREVO_ENGINES = [
  'statistical','hybrid','specialist','smartrandom','probability','predictive','conservative','balanced','aggressive'
] as const;
export type MilionariaTrevoEngine = typeof MILIONARIA_TREVO_ENGINES[number];
export type MilionariaTrevoPosition = 1 | 2;
export interface MilionariaTrevoWeights {
  frequency: number;
  recent: number;
  delay: number;
}
export interface MilionariaTrevoWeightFile {
  schemaVersion: '1.0.0';
  status: 'provisional' | 'trained' | 'approved';
  validated: boolean;
  source: string;
  identity: { lottery: 'milionaria'; period: PeriodKey; engine: MilionariaTrevoEngine; position: MilionariaTrevoPosition };
  modelVersion: string;
  createdAt: string;
  weights: MilionariaTrevoWeights;
}
export interface ResolvedMilionariaTrevoWeights extends MilionariaTrevoWeightFile { filePath: string; }

export class MilionariaTrevoWeightRegistry {
  private readonly registryPath: string;
  private readonly weightsRoot: string;
  constructor(options: { registryPath?: string; weightsRoot?: string } = {}) {
    this.registryPath = options.registryPath ?? resolveProjectPath('src','ai','config','milionaria-trevo-weight-registry.json');
    this.weightsRoot = options.weightsRoot ?? resolveProjectPath('src','ai','config','weights');
  }
  resolve(periodValue: unknown, engineValue: string, positionValue: number): ResolvedMilionariaTrevoWeights {
    const period = normalizePeriod(periodValue);
    const engine = this.normalizeEngine(engineValue);
    const position = this.normalizePosition(positionValue);
    const registry = this.readRegistry();
    const entry = registry.entries.find((item:any) => item.period === period && item.engine === engine && item.position === position);
    if (!entry) throw new Error(`[MilionariaTrevoWeights] Configuração ausente: milionaria|${period}|${engine}|trevo-${position}. Sem fallback.`);
    const filePath = this.resolveContainedPath(entry.file);
    if (!fs.existsSync(filePath)) throw new Error(`[MilionariaTrevoWeights] Arquivo não encontrado: ${filePath}`);
    let parsed: unknown;
    try { parsed = JSON.parse(fs.readFileSync(filePath,'utf8')); }
    catch (error) { throw new Error(`[MilionariaTrevoWeights] JSON inválido: ${error instanceof Error ? error.message : String(error)}`); }
    const model = this.validateFile(parsed);
    if (model.identity.lottery !== 'milionaria' || model.identity.period !== period || model.identity.engine !== engine || model.identity.position !== position)
      throw new Error('[MilionariaTrevoWeights] Identidade interna divergente da chave solicitada.');
    if (entry.modelVersion !== model.modelVersion || entry.status !== model.status)
      throw new Error('[MilionariaTrevoWeights] Manifesto e arquivo divergentes.');
    return { ...model, weights: { ...model.weights }, filePath };
  }
  private readRegistry(): any {
    if (!fs.existsSync(this.registryPath)) throw new Error(`[MilionariaTrevoWeights] Registro não encontrado: ${this.registryPath}`);
    let value:any;
    try { value=JSON.parse(fs.readFileSync(this.registryPath,'utf8')); }
    catch(error) { throw new Error(`[MilionariaTrevoWeights] Registro inválido: ${error instanceof Error ? error.message : String(error)}`); }
    if (!value || value.schemaVersion !== '1.0.0' || value.lottery !== 'milionaria' || !Array.isArray(value.entries)) throw new Error('[MilionariaTrevoWeights] Estrutura/versão do registro inválida.');
    const seen=new Set<string>();
    for(const e of value.entries){
      const key=`${e.period}|${e.engine}|${e.position}`;
      if(seen.has(key)) throw new Error(`[MilionariaTrevoWeights] Entrada duplicada: ${key}.`); seen.add(key);
      if(!MILIONARIA_TREVO_ENGINES.includes(e.engine) || ![1,2].includes(e.position) || normalizePeriod(e.period)!==e.period || typeof e.file!=='string' || typeof e.modelVersion!=='string' || typeof e.status!=='string') throw new Error(`[MilionariaTrevoWeights] Entrada inválida: ${key}.`);
      const expected=path.posix.join('milionaria',e.period,e.engine,`trevo-${e.position}.json`);
      if(e.file!==expected) throw new Error(`[MilionariaTrevoWeights] Caminho não canônico: ${key}.`);
    }
    if(value.entries.length!==108) throw new Error(`[MilionariaTrevoWeights] Esperadas 108 entradas; recebidas ${value.entries.length}.`);
    return value;
  }
  private validateFile(value:unknown): MilionariaTrevoWeightFile {
    if(!value || typeof value!=='object' || Array.isArray(value)) throw new Error('[MilionariaTrevoWeights] Arquivo deve conter objeto.');
    const model=value as MilionariaTrevoWeightFile;
    if(model.schemaVersion!=='1.0.0' || !['provisional','trained','approved'].includes(model.status) || typeof model.validated!=='boolean' || typeof model.source!=='string' || typeof model.modelVersion!=='string' || typeof model.createdAt!=='string' || !model.weights || !['frequency','recent','delay'].every(k=>Number.isFinite((model.weights as any)[k]) && (model.weights as any)[k]>=0)) throw new Error('[MilionariaTrevoWeights] Metadados ou coeficientes inválidos.');
    if(model.status==='provisional' && model.validated) throw new Error('[MilionariaTrevoWeights] Peso provisional não pode estar validado.');
    return model;
  }
  private normalizeEngine(value:string):MilionariaTrevoEngine { const v=String(value).trim().toLowerCase(); if(!MILIONARIA_TREVO_ENGINES.includes(v as MilionariaTrevoEngine)) throw new Error(`[MilionariaTrevoWeights] Motor inválido: ${value}.`); return v as MilionariaTrevoEngine; }
  private normalizePosition(value:number):MilionariaTrevoPosition { if(value!==1 && value!==2) throw new Error(`[MilionariaTrevoWeights] Posição inválida: ${value}. Use 1 ou 2.`); return value; }
  private resolveContainedPath(file:string):string { if(path.isAbsolute(file)) throw new Error('[MilionariaTrevoWeights] Caminho absoluto não permitido.'); const root=path.resolve(this.weightsRoot); const target=path.resolve(root,file); if(target!==root && !target.startsWith(root+path.sep)) throw new Error('[MilionariaTrevoWeights] Caminho fora da pasta de pesos.'); return target; }
}
