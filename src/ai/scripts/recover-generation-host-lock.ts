/** CP31-PROD-03-INTEGRADO | Quarentena administrativa de lock de host desativado; não é fencing automático. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash,randomUUID } from 'node:crypto';
import { managedState,operationalLedgerPath,regularFile } from '../services/OperationalPaths';
import { readCheckpoint,head,atomicBytes } from '../services/GenerationLedgerCheckpoint';
import { externalAnchorConfigured,assertExternalHead } from '../services/ExternalGenerationAnchor';
import { GenerationProvenanceLedger } from '../services/GenerationProvenanceLedger';
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
try{
 const [ack,expected,...extra]=process.argv.slice(2);
 if(ack!=='--all-writers-stopped' || !/^--lock-sha256=[a-f0-9]{64}$/.test(expected??'') || extra.length)throw Error('Uso: recover-generation-host-lock --all-writers-stopped --lock-sha256=<SHA256 do lock preservado externamente>');
 const state=managedState();if(!state||!externalAnchorConfigured())throw Error('Volume e âncora externa obrigatórios.');
 const ledger=operationalLedgerPath(),lock=ledger+'.lock',guard=lock+'.recovery';regularFile(lock);
 // Operador deve primeiro parar TODOS os escritores, desativar réplica anterior e guardar backup independente.
 const fd=fs.openSync(guard,'wx',0o600);
 try{const stat=fs.lstatSync(lock),bytes=fs.readFileSync(lock);if(!stat.isFile()||stat.isSymbolicLink()||sha(bytes)!==expected.slice(14))throw Error('Hash do lock divergente.');
 const owner=JSON.parse(bytes.toString('utf8'));if(owner.schemaVersion!=='1.0.0'||typeof owner.hostname!=='string'||!owner.hostname||owner.hostname===os.hostname()||!Number.isSafeInteger(owner.pid)||owner.pid<1||!/^[0-9a-f-]{36}$/i.test(owner.token??'')||!Number.isFinite(Date.parse(owner.acquiredAt))||!Number.isFinite(Date.parse(owner.processStartedAt)))throw Error('Proprietário remoto inválido ou ambíguo.');
 const a=readCheckpoint(state),raw=fs.readFileSync(ledger);let end=0;
 for(let i=0;i<a.committed.sequence;i++){end=raw.indexOf(10,end)+1;if(!end)throw Error('Prefixo confirmado ausente.');}
 const prefix=raw.subarray(0,end),tail=raw.subarray(end),target=a.pending?Buffer.from(JSON.stringify(a.pending)+'\n'):Buffer.alloc(0);
 if(tail.length>target.length||!target.subarray(0,tail.length).equals(tail))throw Error('Cauda divergente.');
 const proof=path.join(path.dirname(ledger),'.host-recovery-proof-'+randomUUID());
 try{atomicBytes(proof,prefix,true);const events=new GenerationProvenanceLedger(proof).listar();if(head(events).headHash!==a.committed.headHash||events.length!==a.committed.sequence)throw Error('Prefixo confirmado inválido.');}finally{fs.rmSync(proof,{force:true});}
 assertExternalHead(a.stateId,a.committed,a.pending?{sequence:a.pending.sequence,headHash:a.pending.eventHash}:undefined);
 const current=fs.lstatSync(lock);if(current.ino!==stat.ino||current.dev!==stat.dev||!fs.readFileSync(lock).equals(bytes))throw Error('Lock alterado durante inspeção.');
 const quarantine=lock+'.remote-quarantine-'+owner.token+'-'+randomUUID();fs.renameSync(lock,quarantine);if(!fs.readFileSync(quarantine).equals(bytes))throw Error('Quarentena divergente; intervenção necessária.');
 console.log(JSON.stringify({quarantine,lockSha256:sha(bytes),stateId:a.stateId,operatorAttestation:'all-writers-stopped',pending:Boolean(a.pending),next:'generation-checkpoint verify ou reconcile'}));
 }finally{try{fs.closeSync(fd);}finally{fs.unlinkSync(guard);}}
}catch(e){console.error(e instanceof Error?e.message:String(e));process.exitCode=1;}
