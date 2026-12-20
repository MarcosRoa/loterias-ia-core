/** CP31-PROD-02 | Arquivo versionado no armazenamento operacional. */
/** CP31-PROD-01 | Referência operacional descritiva derivada do mesmo parser e bytes oficiais.
 * Não depende de pesos treinados ou da referência histórica CP30.3-B. Nenhum modelo é publicado.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { CsvLoader, LotteryDataset } from '../../services/CsvLoader';
import { PERIOD_KEYS, PeriodKey } from '../config/periods';
import { fingerprintDataset } from './DatasetFingerprint';
import { operationalReferenceRoot, managedState, regularFile } from './OperationalPaths';
import { acquireLedgerFileLock } from './LedgerFileLock';
export type Value = string | number;
export type Dimension = { eligible:boolean; observations:number; domainSize:number; smoothing:string; status:string; distribution:{value:Value;count:number;empiricalRate:number;smoothedRate:number;uniformRate:number;frequencyRatioToUniform:number}[] };
export type Window = { eligible:boolean; drawCount:number; startDate:string|null; endDate:string|null; datasetSha256:string; dimensions:Record<string,Dimension> };
export type ReferenceSnapshot = {schemaVersion:'1.0.0'; method:'descriptive_empirical_frequency_with_laplace_alpha_1'; lottery:string; sourceSha256:string; parserVersion:string; periods:Record<PeriodKey,Window>};
export const ENGINES = ['predictive','probability','statistical','hybrid','specialist','smartrandom','conservative','balanced','aggressive'];
export const REFERENCE_PARSER_VERSION = 'canonical-csv-reference-v1';
export const sha = (bytes:Buffer) => createHash('sha256').update(bytes).digest('hex');
const range=(a:number,b:number)=>Array.from({length:b-a+1},(_,i)=>a+i);
const domains:Record<string,Record<string,Value[]>> = {
    megasena:{main:range(1,60)},quina:{main:range(1,80)},lotofacil:{main:range(1,25)},lotomania:{main:range(0,99)},
    duplasena:{'draw-1':range(1,50),'draw-2':range(1,50)},timemania:{numbers:range(1,80),team:[]},
    milionaria:{numbers:range(1,50),trevos:range(1,6)},diadesorte:{numbers:range(1,31),month:range(1,12)},
    supersete:Object.fromEntries(range(1,7).map(i=>[`column-${i}`,range(0,9)])),
    loteca:Object.fromEntries(range(1,14).map(i=>[`match-${i}`,['1','X','2']]))
};
export function windowDatasetHash(lottery:string,period:string,dataset:LotteryDataset):string {
    return fingerprintDataset({lottery,period,contests:dataset.concursos,dates:dataset.datas,draws:dataset.dados,extras:dataset.dadosExtras});
}
function values(lottery:string,dimension:string,d:LotteryDataset):Value[] {
    switch(lottery){
        case 'duplasena': {
            if(d.totalDraws%2!==0)throw Error('Dupla Sena sem par completo.');
            const result:Value[]=[];for(let i=0;i<d.totalDraws;i+=2){
                if(d.concursos[i]!==d.concursos[i+1]||d.datas[i]!==d.datas[i+1])throw Error('Dupla Sena com par desalinhado.');
                result.push(...d.dados[i+(dimension==='draw-2'?1:0)]);
            }return result;
        }
        case 'timemania': if(dimension==='team')return d.dadosExtras.map(v=>String(v));break;
        case 'diadesorte': if(dimension==='month')return d.dadosExtras.map(v=>Number(v));break;
        case 'milionaria': if(dimension==='trevos')return d.dadosExtras.flatMap(v=>v.trevos);break;
        case 'supersete':return d.dados.map(row=>row[Number(dimension.slice(7))-1]);
        case 'loteca':return d.dados.map(row=>{const v=row[Number(dimension.slice(6))-1];if(v===0)return 'X';if(v===1||v===2)return String(v);throw Error('Loteca: resultado inválido.');});
    }
    return d.dados.flat();
}
export function buildReferenceSnapshot(lottery:string,bytes:Buffer):ReferenceSnapshot {
    if(!Object.prototype.hasOwnProperty.call(domains,lottery))throw Error('Modalidade da referência inválida.');
    const datasets=CsvLoader.loadAllPeriodsFromBytes(lottery,bytes);
    const dimensions=domains[lottery];
    const periods={} as Record<PeriodKey,Window>;
    for(const period of PERIOD_KEYS){
        const d=datasets[period],context=d.periodContext!;
        const eligible=context.eligibility==='eligible';
        const window:Window={eligible,drawCount:lottery==='duplasena'?d.totalDraws/2:d.totalDraws,startDate:context.firstDate,endDate:context.lastDate,datasetSha256:windowDatasetHash(lottery,period,d),dimensions:{}};
        for(const [dimension,fixedDomain] of Object.entries(dimensions)){
            const domain=fixedDomain.length?fixedDomain:[...new Set(values(lottery,dimension,datasets.all))].sort();
            if(!domain.length)throw Error(`Domínio vazio ${lottery}/${dimension}.`);
            const observed=eligible?values(lottery,dimension,d):[];
            const counts=new Map<Value,number>(domain.map(v=>[v,0]));
            for(const v of observed){const count=counts.get(v);if(count===undefined)throw Error(`Valor inválido ${lottery}/${dimension}: ${v}`);counts.set(v,count+1);}
            const observations=observed.length;
            if(eligible&&observations===0)throw Error(`Dimensão vazia ${lottery}/${period}/${dimension}.`);
            const distribution=eligible?domain.map(value=>{const count=counts.get(value)!;const smoothedRate=(count+1)/(observations+domain.length);return {value,count,empiricalRate:count/observations,smoothedRate,uniformRate:1/domain.length,frequencyRatioToUniform:smoothedRate*domain.length};}):[];
            window.dimensions[dimension]={eligible,observations,domainSize:domain.length,smoothing:'Laplace alpha=1',status:eligible?'descriptive_baseline_only':'insufficient-history',distribution};
        }
        periods[period]=window;
    }
    return {schemaVersion:'1.0.0',method:'descriptive_empirical_frequency_with_laplace_alpha_1',lottery,sourceSha256:sha(bytes),parserVersion:REFERENCE_PARSER_VERSION,periods};
}
export function referenceRoot():string {
    return operationalReferenceRoot();
}
/** Publicação imutável por conteúdo: somente um arquivo completo pode aparecer no nome final.
 * Lock exclusivo e rename no mesmo volume. Não requer hard links.
 */
export function persistImmutable(file:string,bytes:Buffer):void {
    const verify=()=>{const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink())throw Error(`Artefato não regular: ${path.basename(file)}`);if(!fs.readFileSync(file).equals(bytes))throw Error(`SHA-256/conteúdo divergente no artefato ${path.basename(file)}.`);};
    try{verify();return;}catch(err){if((err as NodeJS.ErrnoException).code!=='ENOENT')throw err;}
    fs.mkdirSync(path.dirname(file),{recursive:true});
    const lock=acquireLedgerFileLock(file+'.lock');
    const temp=path.join(path.dirname(file),`.tmp-${randomUUID()}`);
    try{
        try{verify();return;}catch(err){if((err as NodeJS.ErrnoException).code!=='ENOENT')throw err;}
        const fd=fs.openSync(temp,'wx',0o600);
        try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        fs.renameSync(temp,file);
        verify();
        if(process.platform!=='win32'){const fd=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
    }finally{try{fs.rmSync(temp,{force:true});}finally{lock.release();}}
}
export function persistSnapshot(snapshot:ReferenceSnapshot,raw:Buffer,root=referenceRoot()):{artifactSha256:string;file:string} {
    if(snapshot.sourceSha256!==sha(raw))throw Error('CSV diverge dos bytes da referência.');
    const bytes=Buffer.from(JSON.stringify(snapshot)+'\n');
    const artifactSha256=sha(bytes);
    const file=path.join(root,snapshot.lottery,'references',`${artifactSha256}.json`);
    // Arquiva o CSV original por hash para reprodução e rollback. Nunca publica pesos.
    persistImmutable(path.join(root,snapshot.lottery,'csv',`${snapshot.sourceSha256}.csv`),raw);
    persistImmutable(file,bytes);
    return {artifactSha256,file};
}

/** CP31-PROD-02: em volume gerenciado, a referência ativa deve existir ANTES da geração. */
export function verifyPersistedSnapshot(snapshot:ReferenceSnapshot,raw:Buffer):{artifactSha256:string;file:string} {
    if(!managedState())return persistSnapshot(snapshot,raw);
    if(snapshot.sourceSha256!==sha(raw))throw Error('CSV diverge da referência.');
    const bytes=Buffer.from(JSON.stringify(snapshot)+'\n'),artifactSha256=sha(bytes),root=referenceRoot();
    const file=path.join(root,snapshot.lottery,'references',artifactSha256+'.json');
    const archived=path.join(root,snapshot.lottery,'csv',snapshot.sourceSha256+'.csv');
    regularFile(file);regularFile(archived);
    if(!fs.readFileSync(file).equals(bytes)||!fs.readFileSync(archived).equals(raw))throw Error('SHA-256/conteúdo da referência ou CSV arquivado divergente.');
    return {artifactSha256,file};
}
