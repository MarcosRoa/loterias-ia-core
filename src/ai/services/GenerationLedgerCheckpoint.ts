/** CP31-PROD-03-INTEGRADO | Verificação e confirmação em âncora externa. */
/** CP31-PROD-02-FIX1 | Âncora monotônica e intenção durável, sob o mesmo lock do ledger. */
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fingerprintDataset} from './DatasetFingerprint';
import type {GenerationProvenanceLedgerEvent as Event} from './GenerationProvenanceLedger';
import {assertExternalHead,advanceExternalHead} from './ExternalGenerationAnchor';
import {configuredVolume,regularFile} from './OperationalPaths';
const ZERO='0'.repeat(64), HASH=/^[a-f0-9]{64}$/;
export type Head={sequence:number;headHash:string};
type Body={schemaVersion:1;stateId:string;committed:Head;pending:Event|null};
type Anchor=Body & {sha256:string};
const error=(s:string)=>new Error('[GenerationLedgerCheckpoint] '+s);
export function head(events:readonly Event[]):Head{return {sequence:events.length,headHash:events.at(-1)?.eventHash??ZERO};}
export function checkpointLocation(ledger:string):string|undefined{
 const v=configuredVolume();if(!v)return undefined;
 const state=path.join(v,'lottery-state');return path.resolve(ledger)===path.join(state,'ledger','generations.jsonl')?state:undefined;
}
export function stateIdentity(state:string):string{const p=path.join(state,'state.json');regularFile(p);const m=JSON.parse(fs.readFileSync(p,'utf8'));if(typeof m.id!=='string'||!/^[0-9a-f-]{36}$/i.test(m.id))throw error('Identidade inválida.');return m.id;}
function same(a:Head,b:Head):boolean{return a.sequence===b.sequence&&a.headHash===b.headHash;}
function validHead(h:Head):boolean{return !!h&&Number.isSafeInteger(h.sequence)&&h.sequence>=0&&typeof h.headHash==='string'&&HASH.test(h.headHash)&& (h.sequence!==0||h.headHash===ZERO);}
function syncDir(d:string){if(process.platform!=='win32'){const fd=fs.openSync(d,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}}
export function atomicBytes(file:string,bytes:Buffer,exclusive=false):void{
 const dir=path.dirname(file),temp=path.join(dir,'.checkpoint-'+randomUUID()+'.tmp');
 try{const fd=fs.openSync(temp,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 if(exclusive){fs.linkSync(temp,file);fs.unlinkSync(temp);}else{regularFile(file);fs.renameSync(temp,file);}syncDir(dir);
 }finally{fs.rmSync(temp,{force:true});}
}
const file=(state:string)=>path.join(state,'generation-checkpoint.json');
const receipt=(state:string)=>path.join(state,'generation-checkpoint-enrollment.json');
function encoded(body:Body):Buffer{return Buffer.from(JSON.stringify({...body,sha256:fingerprintDataset(body)})+'\n');}
export function enrollCheckpoint(state:string,stateId:string,events:readonly Event[]):void{
 // Não recriar âncora desaparecida. Recibo separado impede re-enrollment acidental.
 for(const p of [file(state),receipt(state)]){try{fs.lstatSync(p);throw error('Checkpoint/recibo já existe; nunca reinicializar.');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}}
 const initial=head(events);const enrollment={schemaVersion:1,stateId,initial};atomicBytes(receipt(state),Buffer.from(JSON.stringify({...enrollment,sha256:fingerprintDataset(enrollment)})+'\n'),true);
 atomicBytes(file(state),encoded({schemaVersion:1,stateId,committed:initial,pending:null}),true);
}
export function readCheckpoint(state:string):Anchor{
 try{const id=stateIdentity(state);regularFile(receipt(state));regularFile(file(state));const r=JSON.parse(fs.readFileSync(receipt(state),'utf8'));const a=JSON.parse(fs.readFileSync(file(state),'utf8')) as Anchor;
 const {sha256,...body}=a;const {sha256:receiptHash,...receiptBody}=r;if(fingerprintDataset(receiptBody)!==receiptHash||a.schemaVersion!==1||a.stateId!==id||r.schemaVersion!==1||r.stateId!==id||!validHead(r.initial)||!validHead(a.committed)||a.committed.sequence<r.initial.sequence||!HASH.test(sha256)||fingerprintDataset(body)!==sha256||!(a.pending===null||a.pending&&a.pending.sequence===a.committed.sequence+1&&a.pending.previousHash===a.committed.headHash&&HASH.test(a.pending.eventHash)))throw error('Âncora inválida.');return a;
 }catch(e){throw error('Checkpoint ausente ou inválido; restaure evidência autorizada. '+(e instanceof Error?e.message:String(e)));}
}
export function assertCommitted(state:string,events:readonly Event[]):Anchor{
 const a=readCheckpoint(state);if(a.pending)throw error('Intenção pendente; reconciliação administrativa obrigatória.');
 const initial=JSON.parse(fs.readFileSync(receipt(state),'utf8')).initial as Head;
 if(initial.sequence>events.length||(initial.sequence>0&&events[initial.sequence-1].eventHash!==initial.headHash))throw error('Ledger regrediu ou divergiu do marco de adesão.');
 if(!same(a.committed,head(events)))throw error('Ledger regrediu, divergiu ou contém extensão não autorizada.');assertExternalHead(a.stateId,a.committed);return a;
}
export function beginCheckpoint(state:string,a:Anchor,event:Event):void{
 atomicBytes(file(state),encoded({schemaVersion:1,stateId:a.stateId,committed:a.committed,pending:event}));
}
export function finishCheckpoint(state:string,a:Anchor,event:Event):void{
 const current=readCheckpoint(state);if(!current.pending||current.pending.eventHash!==event.eventHash||!same(current.committed,a.committed))throw error('Intenção divergente.');
 const next={sequence:event.sequence,headHash:event.eventHash};advanceExternalHead(a.stateId,a.committed,next);
 atomicBytes(file(state),encoded({schemaVersion:1,stateId:a.stateId,committed:next,pending:null}));
}
