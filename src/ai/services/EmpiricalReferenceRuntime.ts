/** CP31-PROD-02 | Referência vinculada à leitura da geração, inclusive durante atualização concorrente. */
/** CP31-PROD-01 | Referência operacional atualizada por snapshot canônico, sem SHA fixo do CSV.
 * Escopo: janela oficial exata, dados descritivos, pesos operacionais preservados; treinamento isolado.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { CsvLoader } from '../../services/CsvLoader';
import { fingerprintDataset } from './DatasetFingerprint';
import { recordEmpiricalReferenceProvenance } from './GenerationProvenance';
import { buildReferenceSnapshot, verifyPersistedSnapshot, referenceRoot, sha, ENGINES, Value, Window, ReferenceSnapshot } from './EmpiricalReferenceSnapshot';
import { PERIOD_KEYS, PeriodKey } from '../config/periods';
export const EMPIRICAL_METHOD = 'bounded-relative-frequency-v1' as const;
export const EMPIRICAL_STRENGTH = 0.15;
export class EmpiricalReferenceError extends Error {
    readonly errorCode = 'EMPIRICAL_REFERENCE_INVALID' as const;
    constructor(message:string){super(message);this.name='EmpiricalReferenceError';}
}
type Scope = { lottery:string; period:string; engine:string; window:Window; sourceSha256:string; artifactSha256:string; consumed:Set<string> };
const storage = new AsyncLocalStorage<Scope>();
const cache=new Map<string,ReferenceSnapshot>();
export interface EmpiricalWindowIdentity {lottery:string;period:string;engine:string;contests:number;firstDate:string|null;lastDate:string|null;sourceSha256:string|undefined;datasetSha256?:string;}
export function withEmpiricalReference<T>(identity:EmpiricalWindowIdentity,operation:()=>T,sourceBytes?:Buffer):T {
    const {lottery,period,engine}=identity;
    let scope:Scope;
    try{
        if(!ENGINES.includes(engine)||!PERIOD_KEYS.includes(period as PeriodKey))throw Error('Contexto exato ausente.');
        const raw=sourceBytes??CsvLoader.readSourceBytes(lottery), sourceSha256=sha(raw);
        if(identity.sourceSha256!==sourceSha256)throw Error('CSV diverge dos bytes efetivamente lidos; repita a requisição.');
        const key=referenceRoot()+'|'+lottery;
        let snapshot=cache.get(key);
        if(!snapshot||snapshot.sourceSha256!==sourceSha256){snapshot=buildReferenceSnapshot(lottery,raw);cache.set(key,snapshot);if(cache.size>20)cache.delete(cache.keys().next().value!);}
        const window=snapshot.periods[period as PeriodKey];
        if(!window.eligible)throw Error('Histórico insuficiente.');
        if(identity.contests!==window.drawCount||identity.firstDate!==window.startDate||identity.lastDate!==window.endDate||(identity.datasetSha256!==undefined&&identity.datasetSha256!==window.datasetSha256))throw Error('Janela diverge da referência; fallback proibido.');
        const {artifactSha256}=verifyPersistedSnapshot(snapshot,raw);
        scope={lottery,period,engine,window,sourceSha256,artifactSha256,consumed:new Set()};
    }catch(err){throw new EmpiricalReferenceError('[EmpiricalReference] '+(err instanceof Error?err.message:String(err)));}
    return storage.run(scope,()=>{
        const result=operation();
        if(result&&typeof (result as any).then==='function')throw new EmpiricalReferenceError('[EmpiricalReference] Operação deve ser síncrona.');
        const missing=Object.keys(scope.window.dimensions).filter(d=>!scope.consumed.has(d));
        if(missing.length)throw new EmpiricalReferenceError(`[EmpiricalReference] Dimensões não consumidas: ${missing.join(', ')}`);
        return result;
    });
}
/** Modulação limitada, preserva zeros e escala nativa; não é probabilidade de previsão. */
export function modulateEmpiricalScore(score:number,ratio:number):number {
    if(!Number.isFinite(score)||score<0||!Number.isFinite(ratio)||ratio<=0) throw new EmpiricalReferenceError('[EmpiricalReference] Score ou razão inválido.');
    return score*(1-EMPIRICAL_STRENGTH+EMPIRICAL_STRENGTH*Math.max(.25,Math.min(4,ratio)));
}
const teamKey=(v:Value)=>String(v).trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleUpperCase('pt-BR').replace(/\s+/g,' ');
export interface TrevoPositionReference {slot:1|2;values:readonly number[];}
export function trevoPositionRatios(position:TrevoPositionReference):Map<number,number>{
    if(![1,2].includes(position.slot)||!position.values.length||position.values.some(v=>!Number.isInteger(v)||v<1||v>6))throw new EmpiricalReferenceError('[EmpiricalReference] Trevo posicional inválido.');
    return new Map(Array.from({length:6},(_,i)=>[i+1,(1+position.values.filter(v=>v===i+1).length)*6/(position.values.length+6)]));
}
export function applyEmpiricalScores<T extends {value:Value;score:number}>(lottery:string,dimension:string,items:readonly T[],engine?:string,period?:string,position?:TrevoPositionReference):T[] {
    const scope=storage.getStore();
    if(!scope) return [...items]; // chamadas legadas e validação temporal permanecem isoladas
    if(scope.lottery!==lottery||(engine!==undefined&&scope.engine!==engine)||(period!==undefined&&scope.period!==period)) throw new EmpiricalReferenceError('[EmpiricalReference] Identidade do consumidor divergente.');
    const ref=scope.window.dimensions[dimension];
    if(!ref?.eligible||ref.status!=='descriptive_baseline_only'||ref.observations<=0||!ref.distribution.length||!items.length) throw new EmpiricalReferenceError('[EmpiricalReference] Dimensão indisponível.');
    const key=dimension==='team'?teamKey:(v:Value)=>v;
    const ratios=new Map<Value,{sum:number;n:number}>();
    for(const entry of ref.distribution){const k=key(entry.value),prev=ratios.get(k)??{sum:0,n:0};prev.sum+=entry.frequencyRatioToUniform;prev.n++;ratios.set(k,prev);}
    if(position){
        if(lottery!=='milionaria'||dimension!=='trevos'||position.values.length!==scope.window.drawCount)throw new EmpiricalReferenceError('[EmpiricalReference] Janela posicional divergente.');
        ratios.clear();
        for(const [v,ratio] of trevoPositionRatios(position))ratios.set(v,{sum:ratio,n:1});
    }
    const result=items.map(item=>{const entry=ratios.get(key(item.value));if(!entry)throw new EmpiricalReferenceError(`[EmpiricalReference] Valor fora do domínio ${lottery}/${dimension}: ${item.value}`);return {...item,score:modulateEmpiricalScore(item.score,entry.sum/entry.n)};});
    scope.consumed.add(dimension);
    recordEmpiricalReferenceProvenance({lottery,dimension,period:scope.period,engine:scope.engine,status:'descriptive_baseline_only',method:EMPIRICAL_METHOD,strength:EMPIRICAL_STRENGTH,artifactSha256:scope.artifactSha256,sourceSha256:scope.sourceSha256,referenceSha256:fingerprintDataset(position?{slot:position.slot,ratios:[...ratios]}:ref),inputScoresSha256:fingerprintDataset(items),outputScoresSha256:fingerprintDataset(result)});
    return result;
}
export function applyEmpiricalNumbers(lottery:string,dimension:string,scores:{numero:number;score:number}[],engine?:string,period?:string):{numero:number;score:number}[] {
    return applyEmpiricalScores(lottery,dimension,scores.map(s=>({value:s.numero,score:s.score})),engine,period).map(s=>({numero:s.value,score:s.score}));
}
