/** CP31-PROD-03-INTEGRADO | Prontidão exige configuração externa em Railway real. */
/** CP31-PROD-02-FIX1 | Genesis/migração com checkpoint e validação de prontidão. */
/** CP31-PROD-02 | Inicialização administrativa, migração e prontidão do volume. Não cria estado implicitamente no boot. */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { CsvLoader } from '../../services/CsvLoader';
import { resolveProjectPath } from './ProjectPaths';
import { configuredVolume, managedState, OPERATIONAL_LOTTERIES, regularDirectory, regularFile, requireOperationalVolume, operationalLedgerPath, operationalReferenceRoot } from './OperationalPaths';
import { buildReferenceSnapshot, persistSnapshot, persistImmutable, sha } from './EmpiricalReferenceSnapshot';
import { GenerationProvenanceLedger } from './GenerationProvenanceLedger';
import { externalAnchorConfigured } from './ExternalGenerationAnchor';
import { enrollCheckpoint } from './GenerationLedgerCheckpoint';
import { acquireLedgerFileLock } from './LedgerFileLock';

function copyTree(source:string,target:string):void {
    regularDirectory(source);
    for(const entry of fs.readdirSync(source,{withFileTypes:true})){
        const from=path.join(source,entry.name),to=path.join(target,entry.name);
        if(entry.isDirectory()&&!entry.isSymbolicLink())copyTree(from,to);
        else {regularFile(from);if(entry.name.endsWith('.lock')||entry.name.startsWith('.tmp-'))throw Error('Migração exige armazenamento de origem sem operações em andamento.');persistImmutable(to,fs.readFileSync(from));}
    }
}
function syncDir(dir:string):void {if(process.platform!=='win32'){const fd=fs.openSync(dir,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}}
export function initializeOperationalStorage(options:{fresh:boolean;csvDirectory?:string;ledgerFile?:string;referenceDirectory?:string}) {
    const volume=configuredVolume();if(!volume)throw Error('Configure LOTTERY_OPERATIONAL_DATA_DIR.');regularDirectory(volume);
    const lock=acquireLedgerFileLock(path.join(volume,'.initialize.lock'));
    const destination=path.join(volume,'lottery-state'),stage=path.join(volume,'.initialize-'+randomUUID());
    let sourceLock:ReturnType<typeof acquireLedgerFileLock>|undefined;
    try{
        if(fs.existsSync(destination))throw Error('Volume já possui estado; nunca sobrescrever ou reinicializar.');
        const source=options.csvDirectory??resolveProjectPath('public','csv');regularDirectory(source);
        const ledger=options.ledgerFile??resolveProjectPath('artifacts','generation-provenance','generations.jsonl');
        const references=options.referenceDirectory??resolveProjectPath('artifacts','empirical-operational');
        if(fs.existsSync(ledger+'.lock'))throw Error('Ledger de origem ocupado.');
        if(options.fresh&&(fs.existsSync(ledger)||options.ledgerFile||options.referenceDirectory||fs.existsSync(references)))throw Error('Inicialização fresh não permite abandonar histórico operacional existente.');
        if(!options.fresh){if(fs.existsSync(path.join(path.dirname(path.dirname(ledger)),'generation-checkpoint-enrollment.json'))||fs.existsSync(path.join(path.dirname(path.dirname(ledger)),'generation-checkpoint.json')))throw Error('Origem protegida: restaure o estado completo, nunca migre somente o ledger.');regularFile(ledger);if(options.referenceDirectory||fs.existsSync(references))regularDirectory(references);sourceLock=acquireLedgerFileLock(ledger+'.lock');}
        fs.mkdirSync(stage);for(const dir of ['csv','references','ledger'])fs.mkdirSync(path.join(stage,dir));
        const refRoot=path.join(stage,'references');
        if(!options.fresh){
            if(fs.existsSync(references))copyTree(references,refRoot);
            // Preserva backups, quarentenas e auditoria do ledger de origem, sem copiar lock ativo.
            for(const entry of fs.readdirSync(path.dirname(ledger),{withFileTypes:true})){
                if(!entry.name.startsWith(path.basename(ledger)+'.')||entry.name===path.basename(ledger)+'.lock')continue;
                const from=path.join(path.dirname(ledger),entry.name),to=path.join(stage,'ledger','generations.jsonl'+entry.name.slice(path.basename(ledger).length));
                if(entry.isDirectory())copyTree(from,to);else{regularFile(from);persistImmutable(to,fs.readFileSync(from));}
            }
        }
        const ledgerBytes=options.fresh?Buffer.alloc(0):fs.readFileSync(ledger);
        const targetLedger=path.join(stage,'ledger','generations.jsonl');persistImmutable(targetLedger,ledgerBytes);
        const events=new GenerationProvenanceLedger(targetLedger).listar();
        for(const lottery of OPERATIONAL_LOTTERIES){
            const file=path.join(source,lottery+'.csv');regularFile(file);const bytes=fs.readFileSync(file);
            persistSnapshot(buildReferenceSnapshot(lottery,bytes),bytes,refRoot);
            persistImmutable(path.join(stage,'csv',lottery+'.csv'),bytes);
        }
        // Os eventos operacionais PROD-01 referenciam arquivos imutáveis. Não aceitar uma migração incompleta.
        for(const event of events){const p=event.provenance;
            for(const ref of p.empiricalReferences??[]){
                if(!p.runtimeAlgorithmVersion?.startsWith('cp31-prod'))continue;
                const refFile=path.join(refRoot,ref.lottery,'references',ref.artifactSha256+'.json');
                const csvFile=path.join(refRoot,ref.lottery,'csv',ref.sourceSha256+'.csv');
                regularFile(refFile);regularFile(csvFile);
                if(sha(fs.readFileSync(refFile))!==ref.artifactSha256||sha(fs.readFileSync(csvFile))!==ref.sourceSha256)throw Error('Migração incompleta: proveniência anterior não reproduzível.');
            }
        }
        const marker={schemaVersion:1,id:randomUUID(),createdAt:new Date().toISOString(),mode:options.fresh?'fresh':'migration',importedEvents:events.length,importedLedgerSha256:sha(ledgerBytes)};
        persistImmutable(path.join(stage,'state.json'),Buffer.from(JSON.stringify(marker)+'\n'));
        enrollCheckpoint(stage,marker.id,events);
        syncDir(stage);fs.renameSync(stage,destination);syncDir(volume);return marker;
    }finally{try{fs.rmSync(stage,{recursive:true,force:true});}finally{try{sourceLock?.release();}finally{lock.release();}}}
}
/** Boot verifica arquivos ativos, referências e cadeia, sem reparar ou recriar artefatos ausentes. */
export function verifyOperationalStorage():{managed:boolean;lotteries:number;ledgerEvents:number} {
    requireOperationalVolume();externalAnchorConfigured();if(!managedState())return {managed:false,lotteries:0,ledgerEvents:0};
    for(const lottery of OPERATIONAL_LOTTERIES){
        const raw=CsvLoader.readSourceBytes(lottery);const snapshot=buildReferenceSnapshot(lottery,raw);const bytes=Buffer.from(JSON.stringify(snapshot)+'\n');
        const file=path.join(operationalReferenceRoot(),lottery,'references',sha(bytes)+'.json');regularFile(file);
        if(!fs.readFileSync(file).equals(bytes))throw Error('[OperationalStorage] Referência ativa divergente: '+lottery);
    }
    return {managed:true,lotteries:10,ledgerEvents:verifyOperationalLedger()};
}
export function verifyOperationalLedger():number {
    if(!managedState())return 0;
    const ledger=operationalLedgerPath();
    {
        const events=new GenerationProvenanceLedger(ledger).listar();
        const marker=JSON.parse(fs.readFileSync(path.join(managedState()!,'state.json'),'utf8'));
        const bytes=fs.readFileSync(ledger);let end=0;
        if(events.length<marker.importedEvents)throw Error('[OperationalStorage] Ledger regrediu abaixo do histórico migrado.');
        for(let i=0;i<marker.importedEvents;i++){const newline=bytes.indexOf(10,end);if(newline<0)throw Error('[OperationalStorage] Prefixo migrado incompleto.');end=newline+1;}
        if(sha(bytes.subarray(0,end))!==marker.importedLedgerSha256)throw Error('[OperationalStorage] Prefixo do ledger migrado foi modificado.');
        return events.length;
    }
}
