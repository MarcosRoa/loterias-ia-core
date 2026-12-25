/** CP31-PROD-04: registro imutável por release Git, autorizado por Ed25519.
 * Sem registro ativo, preserva integralmente os resolvers anteriores.
 * A chave pública é configuração do operador; nunca é obtida do próprio registro.
 */
import fs from 'node:fs';
import { createPublicKey, verify, createHash } from 'node:crypto';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { resolveProjectPath } from './ProjectPaths';
import { fingerprintDataset } from './DatasetFingerprint';
import { TREVO_POLICIES, type TrevoPolicy } from './MilionariaTrevoAnalytics';
import { DUPLA_OPERATIONAL_POLICIES, type DuplaPolicy } from './DuplaSenaJointSelection';
export const META_CONTRACT='cp31-prod04-native-v1';
export interface MetaBlock { weights:Record<string,number>; engineWeights?:Record<string,number> }
export interface MetaEntry extends MetaBlock {
    lottery:string; period:string; engine:string; dimension:string;
    trevoPolicy?:TrevoPolicy;
    duplaPolicy?:DuplaPolicy;
    trainingCampaignSha256?:string;
    baseFingerprint:string; modelVersion:string; trainingDatasetHash:string; decisionHash:string; trainedAt:string;
}
export interface MetaRegistry { schema:1; contract:string; codeFingerprint:string; revision:number; parent:string|null; entries:MetaEntry[] }
const hashPattern=/^[a-f0-9]{64}$/;
// Bind the signed registry to the exact AI implementation (not e-mail, UI, or CSV bytes).
export function metaCodeFingerprint():string {
    const root=resolveProjectPath('src'),files:string[]=[];
    const walk=(dir:string)=>{for(const e of fs.readdirSync(dir,{withFileTypes:true})){const f=path.join(dir,e.name);if(e.isDirectory()&&!['tests','scripts','config'].includes(e.name))walk(f);else if(e.isFile()&&e.name.endsWith('.ts')&&!e.name.endsWith('.test.ts'))files.push(f);}};
    walk(path.join(root,'ai'));
    walk(path.join(root,'statistics'));
    for(const name of ['CsvLoader.ts','PeriodContext.ts'])files.push(path.join(root,'services',name));
    // Bind the structural JSON parameters and original weight files as well, excluding the signed overlay itself.
    const configWalk=(dir:string)=>{for(const e of fs.readdirSync(dir,{withFileTypes:true})){const f=path.join(dir,e.name);if(e.isDirectory())configWalk(f);else if(e.isFile()&&e.name!=='meta-active.json'&&(e.name.endsWith('.ts')||e.name.endsWith('.json')))files.push(f);}};
    configWalk(path.join(root,'ai','config'));
    return fingerprintDataset(files.map(f=>[path.relative(root,f).split(path.sep).join('/'),createHash('sha256').update(fs.readFileSync(f)).digest('hex')]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0));
}
const validPeriods=['1y','3y','5y','7y','9y','all'];
const engines=['predictive','probability','statistical','hybrid','specialist','smartrandom','conservative','balanced','aggressive'];
const dimensions:Record<string,string[]>={megasena:['main'],quina:['main'],lotofacil:['main'],lotomania:['main'],duplasena:['draw-1','draw-2'],timemania:['numbers','team'],milionaria:['numbers','trevo-1','trevo-2'],diadesorte:['main','month'],supersete:Array.from({length:7},(_,i)=>`column-${i+1}`)};
const identity=(l:string,p:string,e:string,d:string)=>`${l}|${p}|${e}|${d}`;
function requireCondition(x:unknown,message:string):asserts x {if(!x)throw new Error('[MetaRuntimeWeights] '+message);}
function vector(x:unknown):x is Record<string,number>{return !!x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length>1&&Object.values(x).every(v=>typeof v==='number'&&Number.isFinite(v)&&v>=0)&&Object.values(x).reduce((a,b)=>a+b,0)>0;}
export function validateMetaRegistry(r:MetaRegistry):void {
    requireCondition(r&&r.schema===1&&r.contract===META_CONTRACT&&hashPattern.test(r.codeFingerprint)&&Number.isSafeInteger(r.revision)&&r.revision>=1&&(r.parent===null||hashPattern.test(r.parent))&&Array.isArray(r.entries),'Registro inválido');
    const seen=new Set<string>();
    for(const x of r.entries){
        requireCondition(x&&Object.prototype.hasOwnProperty.call(dimensions,x.lottery)&&dimensions[x.lottery].includes(x.dimension)&&validPeriods.includes(x.period)&&engines.includes(x.engine),'Identidade inválida');
        const k=identity(x.lottery,x.period,x.engine,x.dimension);requireCondition(!seen.has(k),'Identidade duplicada');seen.add(k);
        requireCondition(hashPattern.test(x.baseFingerprint)&&hashPattern.test(x.trainingDatasetHash)&&hashPattern.test(x.decisionHash)&&x.modelVersion===`meta-${x.decisionHash}`&&typeof x.trainedAt==='string'&&Number.isFinite(Date.parse(x.trainedAt)),'Proveniência inválida');
        requireCondition(x.trevoPolicy===undefined||(x.lottery==='milionaria'&&['trevo-1','trevo-2'].includes(x.dimension)&&TREVO_POLICIES.includes(x.trevoPolicy)),'Política de trevos inválida');
        requireCondition(x.duplaPolicy===undefined||(x.lottery==='duplasena'&&DUPLA_OPERATIONAL_POLICIES.includes(x.duplaPolicy)&&typeof x.trainingCampaignSha256==='string'&&hashPattern.test(x.trainingCampaignSha256)),'Política Dupla Sena inválida');
        requireCondition(vector(x.weights)&&(x.lottery==='supersete'?x.engineWeights===undefined:vector(x.engineWeights)),'Vetor inválido');
    }
    for(const x of r.entries.filter(e=>e.lottery==='milionaria'&&e.dimension==='trevo-1')){
        const other=r.entries.find(e=>e.lottery===x.lottery&&e.period===x.period&&e.engine===x.engine&&e.dimension==='trevo-2');
        requireCondition(other&&other.trevoPolicy===x.trevoPolicy,'Políticas dos trevos divergentes');
    }
    for(const x of r.entries.filter(e=>e.lottery==='duplasena'&&e.dimension==='draw-1')){
        const other=r.entries.find(e=>e.lottery===x.lottery&&e.period===x.period&&e.engine===x.engine&&e.dimension==='draw-2');
        requireCondition(other&&other.duplaPolicy===x.duplaPolicy&&other.trainingCampaignSha256===x.trainingCampaignSha256,'Políticas Dupla Sena divergentes');
    }
    // A aprovação se aplica ao conjunto avaliado em conjunto, não a uma coluna/trevo arbitrariamente recortado.
    for(const x of r.entries)for(const d of dimensions[x.lottery])requireCondition(r.entries.some(y=>y.lottery===x.lottery&&y.period===x.period&&y.engine===x.engine&&y.dimension===d&&y.decisionHash===x.decisionHash),'Conjunto incompleto ou misturado');
}
let cache:{path:string;bytesHash:string;key:string;registry:MetaRegistry}|undefined;
function loadMetaRegistry():MetaRegistry|undefined {
    const file=resolveProjectPath('src','ai','config','meta-active.json'),key=process.env.LOTTERY_META_PUBLIC_KEY;
    let bytes:Buffer;
    try{const s=fs.lstatSync(file);requireCondition(s.isFile()&&!s.isSymbolicLink(),'Arquivo não regular');bytes=fs.readFileSync(file);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT'&&!key)return undefined;throw e;}
    requireCondition(typeof key==='string'&&key.trim(),'Registro existente sem chave pública confiável');
    const bytesHash=fingerprintDataset(bytes.toString('utf8'));
    if(cache&&cache.path===file&&cache.bytesHash===bytesHash&&cache.key===key)return cache.registry;
    const parsed=JSON.parse(bytes.toString('utf8'));
    const publicKey=createPublicKey(key.replace(/\\n/g,'\n'));requireCondition(publicKey.asymmetricKeyType==='ed25519','Chave deve ser Ed25519');
    requireCondition(typeof parsed.signature==='string'&&verify(null,Buffer.from(fingerprintDataset(parsed.payload),'hex'),publicKey,Buffer.from(parsed.signature,'base64')),'Assinatura inválida');
    validateMetaRegistry(parsed.payload);requireCondition(parsed.payload.codeFingerprint===metaCodeFingerprint(),'Código do motor mudou; registro exige nova autorização');
    cache={path:file,bytesHash,key,registry:parsed.payload};return parsed.payload;
}
const scope=new AsyncLocalStorage<{registry:MetaRegistry|undefined}>();
export function withMetaRegistryScope<T>(operation:()=>T):T {return scope.run({registry:loadMetaRegistry()},operation);}
export function readMetaRegistry():MetaRegistry|undefined {const r=loadMetaRegistry();return r?structuredClone(r):undefined;}
export function resolveMetaWeights(l:string,p:string,e:string,d:string,base:MetaBlock):MetaEntry|undefined {
    const active=scope.getStore(),registry=active?active.registry:loadMetaRegistry();if(!registry)return undefined;
    const x=registry.entries.find(x=>identity(x.lottery,x.period,x.engine,x.dimension)===identity(l,p,e,d));if(!x)return undefined;
    requireCondition(x.baseFingerprint===fingerprintDataset(base),'Baseline estrutural mudou; revalidar '+identity(l,p,e,d));
    const check=(a:Record<string,number>,b:Record<string,number>)=>{requireCondition(Object.keys(a).sort().join('|')===Object.keys(b).sort().join('|'),'Schema de coeficientes divergente');const sum=(v:Record<string,number>)=>Object.values(v).reduce((s,n)=>s+n,0);requireCondition(Math.abs(sum(a)-sum(b))<=1e-6*Math.max(1,sum(b)),'Massa de coeficientes divergente');};
    check(x.weights,base.weights);if(x.engineWeights&&base.engineWeights)check(x.engineWeights,base.engineWeights);else requireCondition(x.engineWeights===base.engineWeights,'Família de coeficientes divergente');
    return structuredClone(x);
}
