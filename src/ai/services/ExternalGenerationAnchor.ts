/** CP31-PROD-03-INTEGRADO | Âncora externa monotônica; nenhuma promoção ou fallback remoto. */
import { spawnSync } from 'node:child_process';
import type { Head } from './GenerationLedgerCheckpoint';
const HASH=/^[a-f0-9]{64}$/;
function fail(message:string):never{throw new Error('[GenerationLedgerCheckpoint] Âncora externa: '+message);}
export function externalAnchorConfigured():boolean{
 const url=process.env.LOTTERY_EXTERNAL_ANCHOR_URL,token=process.env.LOTTERY_EXTERNAL_ANCHOR_TOKEN,id=process.env.LOTTERY_EXTERNAL_ANCHOR_STATE_ID;
 const required=process.env.LOTTERY_EXTERNAL_ANCHOR_REQUIRED==='1'||Boolean(process.env.RAILWAY_PROJECT_ID);
 if(!url&&!token&&!id&&!required)return false;
 if(!url||!token||token.length<32||!id||!(/^[0-9a-f-]{36}$/i.test(id)))fail('configuração incompleta.');
 let u:URL;try{u=new URL(url);}catch{fail('URL inválida.');}
 if(u.username||u.password||u.search||u.hash||u.pathname!=='/'||!(u.protocol==='https:'||(u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname))))fail('HTTPS obrigatório (HTTP somente loopback de teste).');
 if(required&&u.protocol!=='https:'&&process.env.NODE_ENV==='production')fail('HTTPS obrigatório em produção.');
 return true;
}
const requestScript=`const fs=require('node:fs');(async()=>{const q=JSON.parse(fs.readFileSync(0,'utf8'));const r=await fetch(q.url,{method:q.body?'POST':'GET',headers:{authorization:'Bearer '+process.env.LOTTERY_EXTERNAL_ANCHOR_TOKEN,'content-type':'application/json'},...(q.body?{body:JSON.stringify(q.body)}:{}),redirect:'error',signal:AbortSignal.timeout(4000)});if(!r.ok)throw Error('HTTP '+r.status);const text=await r.text();if(text.length>4096)throw Error('response too large');process.stdout.write(text);})().catch(e=>{process.stderr.write(e.message);process.exitCode=1;});`;
function request(stateId:string,body?:{expected:Head;next:Head}):Head|undefined{
 if(!externalAnchorConfigured())return undefined;
 if(stateId!==process.env.LOTTERY_EXTERNAL_ANCHOR_STATE_ID)fail('identidade do volume divergente.');
 const url=new URL('/v1/anchor/'+stateId,process.env.LOTTERY_EXTERNAL_ANCHOR_URL).toString();
 // API do ledger historicamente síncrona. Isola transporte em processo limitado; nunca ignora timeout.
 const r=spawnSync(process.execPath,['-e',requestScript],{input:JSON.stringify({url,body}),encoding:'utf8',timeout:5500,maxBuffer:16384,windowsHide:true,env:{...process.env,NODE_OPTIONS:''}});
 if(r.error||r.signal||r.status!==0)fail('serviço indisponível ou conflito; operação bloqueada.');
 let p;try{p=JSON.parse(r.stdout);}catch{fail('resposta inválida.');}
 if(p.stateId!==stateId||!p.head||!Number.isSafeInteger(p.head.sequence)||p.head.sequence<0||!HASH.test(p.head.headHash))fail('resposta divergente.');
 return p.head as Head;
}
const same=(a:Head,b:Head)=>a.sequence===b.sequence&&a.headHash===b.headHash;
export function assertExternalHead(id:string,committed:Head,pending?:Head):void{const h=request(id);if(h&&!same(h,committed)&&(!pending||!same(h,pending)))fail('rollback/fork detectado; restauração autorizada obrigatória.');}
export function advanceExternalHead(id:string,expected:Head,next:Head):void{const h=request(id,{expected,next});if(h&&!same(h,next))fail('confirmação divergente.');}
