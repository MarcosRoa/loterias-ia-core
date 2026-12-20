/** CP31-PROD-02 | Ativação sobre o mesmo CSV persistente consumido pelo runtime. */
/** CP31-PROD-01 | Atualização transacional de CSV, sem acoplamento à conclusão de treinamento.
 * O nome do CSV oficial é o ponto de ativação. Referências e CSVs arquivados por hash
 * são imutáveis; nunca se remove o CSV ativo para efetuar uma substituição.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { CsvLoader } from '../../services/CsvLoader';
import { buildReferenceSnapshot, verifyPersistedSnapshot, persistSnapshot, persistImmutable, referenceRoot, sha } from './EmpiricalReferenceSnapshot';
import { acquireLedgerFileLock } from './LedgerFileLock';
import { operationalCsvPath, regularFile } from './OperationalPaths';
import { fingerprintDataset } from './DatasetFingerprint';
import { PeriodContext } from '../../services/PeriodContext';
function syncDirectory(directory:string):void {
    if(process.platform==='win32')return;
    const fd=fs.openSync(directory,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
type PreparedTransition={id:string;lottery:string;status:'prepared';previousSourceSha256:string;sourceSha256:string;previousReferenceSha256:string;artifactSha256:string};
const hashPattern=/^[a-f0-9]{64}$/;
function pendingTransitions(lottery:string):{file:string;event:PreparedTransition}[] {
    const dir=path.join(referenceRoot(),lottery,'transitions');if(!fs.existsSync(dir))return [];
    const pending:{file:string;event:PreparedTransition}[]=[];
    for(const name of fs.readdirSync(dir).filter(n=>n.endsWith('.json')).sort()){
        const file=path.join(dir,name);regularFile(file);const event=JSON.parse(fs.readFileSync(file,'utf8')) as PreparedTransition;
        if(event.status!=='prepared'||event.lottery!==lottery||!/^[0-9a-f-]{36}$/i.test(event.id)||name!==event.id+'.json'||![event.sourceSha256,event.previousSourceSha256,event.artifactSha256,event.previousReferenceSha256].every(h=>hashPattern.test(h)))throw Error('[OperationalCsvUpdate] Transição inválida: '+name);
        const completed=file+'.committed',aborted=file+'.aborted';const hasCompleted=fs.existsSync(completed),hasAborted=fs.existsSync(aborted);
        if(hasCompleted&&hasAborted)throw Error('[OperationalCsvUpdate] Transição com decisões contraditórias: '+event.id);
        if(hasCompleted||hasAborted){const marker=hasCompleted?completed:aborted;regularFile(marker);const terminal=JSON.parse(fs.readFileSync(marker,'utf8'));if(terminal.id!==event.id||terminal.sourceSha256!==(hasCompleted?event.sourceSha256:event.previousSourceSha256))throw Error('[OperationalCsvUpdate] Marcador terminal divergente: '+event.id);}
        else pending.push({file,event});
    }return pending;
}
export function inspectOperationalCsv(lotteryValue:string){
    const lottery=CsvLoader.normalizeLotteryType(lotteryValue),raw=CsvLoader.readSourceBytes(lottery),sourceSha256=sha(raw);
    const pending=pendingTransitions(lottery).map(({event})=>({...event,activeState:sourceSha256===event.sourceSha256?'new-active':sourceSha256===event.previousSourceSha256?'previous-active':'ambiguous'}));
    return {lottery,sourceSha256,pending};
}
/** O operador só confirma o estado observado; nunca faz rollback ou remove histórico automaticamente. */
export function reconcileOperationalCsv(lotteryValue:string,expectedCurrentSha256:string){
    const lottery=CsvLoader.normalizeLotteryType(lotteryValue);if(!hashPattern.test(expectedCurrentSha256))throw Error('[OperationalCsvUpdate] SHA atual obrigatório.');
    const lock=acquireLedgerFileLock(operationalCsvPath(lottery)+'.update.lock');
    try{
        const raw=CsvLoader.readSourceBytes(lottery),current=sha(raw);if(current!==expectedCurrentSha256)throw Error('[OperationalCsvUpdate] SHA atual diverge.');
        const pending=pendingTransitions(lottery);if(!pending.length)return {status:'unchanged',lottery,sourceSha256:current};if(pending.length!==1)throw Error('[OperationalCsvUpdate] Múltiplas transições pendentes; revisão administrativa obrigatória.');
        const {file,event}=pending[0];const committed=current===event.sourceSha256;if(!committed&&current!==event.previousSourceSha256)throw Error('[OperationalCsvUpdate] Estado ambíguo; não reconciliado.');
        const ref=verifyPersistedSnapshot(buildReferenceSnapshot(lottery,raw),raw);if(ref.artifactSha256!==(committed?event.artifactSha256:event.previousReferenceSha256))throw Error('[OperationalCsvUpdate] Referência não corresponde à intenção.');
        const status=committed?'committed':'aborted';persistImmutable(file+'.'+status,Buffer.from(JSON.stringify({id:event.id,sourceSha256:current,reconciledAt:new Date().toISOString(),resolution:'observed-active-hash'})+'\n'));
        return {status,lottery,sourceSha256:current,id:event.id};
    }finally{lock.release();}
}
export function activateOperationalCsv(lotteryValue:string,expectedCurrentSha256:string,update:{bytes:Buffer;mode:'append'}|{archivedSha256:string;mode:'rollback'}) {
    const lottery=CsvLoader.normalizeLotteryType(lotteryValue);
    if(!/^[a-f0-9]{64}$/.test(expectedCurrentSha256))throw Error('[OperationalCsvUpdate] SHA-256 atual obrigatório.');
    const target=operationalCsvPath(lottery);
    const directory=path.dirname(target);
    const lock=acquireLedgerFileLock(`${target}.update.lock`);
    let temp:string|undefined;
    try{
        const stat=fs.lstatSync(target);if(!stat.isFile()||stat.isSymbolicLink())throw Error('[OperationalCsvUpdate] CSV oficial deve ser arquivo regular.');
        const original=CsvLoader.readSourceBytes(lottery),oldHash=sha(original);
        if(oldHash!==expectedCurrentSha256)throw Error('[OperationalCsvUpdate] SHA-256 atual diverge; atualização concorrente ou base incorreta.');
        if(pendingTransitions(lottery).length)throw Error('[OperationalCsvUpdate] Transição pendente; execute inspect/reconcile antes de nova ativação.');
        let candidate:Buffer;
        if(update.mode==='rollback'){
            if(!/^[a-f0-9]{64}$/.test(update.archivedSha256))throw Error('[OperationalCsvUpdate] SHA-256 de rollback inválido.');
            candidate=fs.readFileSync(path.join(referenceRoot(),lottery,'csv',`${update.archivedSha256}.csv`));
            if(sha(candidate)!==update.archivedSha256)throw Error('[OperationalCsvUpdate] SHA-256 de rollback diverge do arquivo arquivado.');
        }else candidate=update.bytes;
        const newHash=sha(candidate);
        const oldSnapshot=buildReferenceSnapshot(lottery,original),newSnapshot=buildReferenceSnapshot(lottery,candidate);
        const oldData=CsvLoader.loadAllPeriodsFromBytes(lottery,original).all,newData=CsvLoader.loadAllPeriodsFromBytes(lottery,candidate).all;
        const rows=(dataset:typeof oldData)=>dataset.concursos.map((contest,i)=>({contest,date:PeriodContext.formatDate(PeriodContext.parseDate(dataset.datas[i])),draw:dataset.dados[i],extra:dataset.dadosExtras[i]??null}));
        if(update.mode==='append'&&newHash!==oldHash){
            const before=rows(oldData),after=rows(newData);
            if(after.length<=before.length||fingerprintDataset(before)!==fingerprintDataset(after.slice(0,before.length)))throw Error('[OperationalCsvUpdate] Atualização não preserva o prefixo histórico e não é um append válido.');
            const last=before[before.length-1];
            if(after.slice(before.length).some(row=>row.contest<=last.contest||row.date<last.date))throw Error('[OperationalCsvUpdate] Novo concurso ou data retrocede no histórico.');
        }
        const oldRef=verifyPersistedSnapshot(oldSnapshot,original),newRef=persistSnapshot(newSnapshot,candidate);
        if(newHash===oldHash)return {status:'unchanged',lottery,sourceSha256:newHash,artifactSha256:newRef.artifactSha256};
        const event={schemaVersion:'1.0.0',lottery,mode:update.mode,previousSourceSha256:oldHash,sourceSha256:newHash,previousReferenceSha256:oldRef.artifactSha256,artifactSha256:newRef.artifactSha256,previousRows:oldData.totalDraws,newRows:newData.totalDraws,preparedAt:new Date().toISOString(),id:randomUUID()};
        const eventPath=path.join(referenceRoot(),lottery,'transitions',`${event.id}.json`);
        // Intenção durável ANTES do ponto de commit; o SHA do CSV ativo resolve
        // a situação se houver interrupção entre preparação e rename.
        persistImmutable(eventPath,Buffer.from(JSON.stringify({...event,status:'prepared'})+'\n'));
        temp=path.join(directory,`.${lottery}.update-${randomUUID()}.tmp`);
        const fd=fs.openSync(temp,'wx',stat.mode&0o777);try{fs.writeFileSync(fd,candidate);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        if(sha(fs.readFileSync(target))!==oldHash)throw Error('[OperationalCsvUpdate] CSV modificado fora do atualizador durante a preparação.');
        fs.renameSync(temp,target);temp=undefined;
        // A partir do rename, o CSV novo é a versão ativa e já está arquivado.
        syncDirectory(directory);
        if(sha(fs.readFileSync(target))!==newHash)throw Error('[OperationalCsvUpdate] Divergência após ativação: verifique o SHA ativo e o registro prepared.');
        persistImmutable(eventPath+'.committed',Buffer.from(JSON.stringify({id:event.id,sourceSha256:newHash,committedAt:new Date().toISOString()})+'\n'));
        return {status:'activated',...event};
    }finally{try{if(temp)fs.rmSync(temp,{force:true});}finally{lock.release();}}
}
