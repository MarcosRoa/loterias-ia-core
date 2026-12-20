/** CP31-PROD-02 | Caminhos operacionais persistentes. Nenhum fallback se o volume foi configurado. */
import fs from 'node:fs';
import path from 'node:path';
import { resolveProjectPath } from './ProjectPaths';

export const OPERATIONAL_LOTTERIES = ['megasena','quina','lotofacil','lotomania','duplasena','timemania','milionaria','diadesorte','supersete','loteca'] as const;
export class OperationalStorageError extends Error {
    readonly errorCode = 'OPERATIONAL_STORAGE_UNAVAILABLE';
    constructor(message:string){super('[OperationalStorage] '+message);this.name='OperationalStorageError';}
}
export function regularFile(file:string):void {
    const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink())throw new OperationalStorageError('Arquivo não regular: '+path.basename(file));
}
export function regularDirectory(dir:string):void {
    const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink())throw new OperationalStorageError('Diretório inválido: '+path.basename(dir));
}
export function configuredVolume():string|undefined {
    const raw=process.env.LOTTERY_OPERATIONAL_DATA_DIR;
    if(raw===undefined)return undefined;
    if(!raw.trim()||!path.isAbsolute(raw))throw new OperationalStorageError('LOTTERY_OPERATIONAL_DATA_DIR deve ser absoluto.');
    const base=path.resolve(raw);
    const mount=process.env.RAILWAY_VOLUME_MOUNT_PATH;
    if((process.env.RAILWAY_ENVIRONMENT_ID||process.env.RAILWAY_PROJECT_ID)&&!mount)throw new OperationalStorageError('Railway exige volume montado (RAILWAY_VOLUME_MOUNT_PATH).');
    if(mount&&path.resolve(mount)!==base)throw new OperationalStorageError('Diretório operacional deve corresponder ao volume Railway montado.');
    // Um único contrato: não permitir que variáveis antigas redirecionem apenas parte do estado.
    if(process.env.LOTTERY_GENERATION_LEDGER_PATH!==undefined||process.env.LOTTERY_EMPIRICAL_REFERENCE_DIR!==undefined)throw new OperationalStorageError('Volume operacional incompatível com overrides individuais de ledger/referência.');
    return base;
}
export function managedState():string|undefined {
    const base=configuredVolume();if(!base)return undefined;
    try{
        regularDirectory(base);const state=path.join(base,'lottery-state');regularDirectory(state);
        const marker=path.join(state,'state.json');regularFile(marker);const m=JSON.parse(fs.readFileSync(marker,'utf8'));
        if(m.schemaVersion!==1||typeof m.id!=='string'||!/^[0-9a-f-]{36}$/i.test(m.id)||!Number.isSafeInteger(m.importedEvents)||m.importedEvents<0||!/^[a-f0-9]{64}$/.test(m.importedLedgerSha256??''))throw new Error('Marcador de estado inválido.');
        for(const name of ['csv','references','ledger'])regularDirectory(path.join(state,name));
        regularFile(path.join(state,'ledger','generations.jsonl'));
        return state;
    }catch(e){throw new OperationalStorageError('Volume não inicializado ou inacessível; restaure o estado autorizado. '+(e instanceof Error?e.message:String(e)));}
}
export function operationalCsvDirectory():string {const state=managedState();return state?path.join(state,'csv'):resolveProjectPath('public','csv');}
export function operationalCsvPath(lottery:string):string {
    if(!(OPERATIONAL_LOTTERIES as readonly string[]).includes(lottery))throw new Error('[CsvLoader] Modalidade inválida.');
    return path.join(operationalCsvDirectory(),lottery+'.csv');
}
export function operationalReferenceRoot():string {const state=managedState();return state?path.join(state,'references'):process.env.LOTTERY_EMPIRICAL_REFERENCE_DIR?path.resolve(process.env.LOTTERY_EMPIRICAL_REFERENCE_DIR):resolveProjectPath('artifacts','empirical-operational');}
export function operationalLedgerPath():string {const state=managedState();return state?path.join(state,'ledger','generations.jsonl'):process.env.LOTTERY_GENERATION_LEDGER_PATH?.trim()||resolveProjectPath('artifacts','generation-provenance','generations.jsonl');}
export function requireOperationalVolume():void {
    if((process.env.NODE_ENV==='production'||process.env.RAILWAY_ENVIRONMENT_ID||process.env.RAILWAY_PROJECT_ID)&&!configuredVolume())throw new OperationalStorageError('Produção exige LOTTERY_OPERATIONAL_DATA_DIR em volume persistente inicializado.');
    managedState();
}
