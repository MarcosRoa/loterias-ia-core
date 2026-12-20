/** CP31-PROD-02 | Inspeção e reconciliação explícita de transições interrompidas. */
/** CP31-PROD-01 | Comando administrativo de append/rollback do histórico ativo. */
import fs from 'node:fs';
import { activateOperationalCsv, inspectOperationalCsv, reconcileOperationalCsv } from '../services/OperationalCsvUpdate';
function main(args:string[]){
    const options=new Map<string,string>();
    for(const arg of args){const i=arg.indexOf('=');if(i<3||!arg.startsWith('--')||options.has(arg.slice(2,i)))throw Error('Argumento inválido ou duplicado: '+arg);options.set(arg.slice(2,i),arg.slice(i+1));}
    const lottery=options.get('lottery');if(!lottery)throw Error('--lottery obrigatório');
    const mode=options.get('mode');
    if(mode==='inspect'&&options.size===2){console.log(JSON.stringify(inspectOperationalCsv(lottery),null,2));return;}
    if(mode==='reconcile'&&options.size===3&&options.get('expected-current')){console.log(JSON.stringify(reconcileOperationalCsv(lottery,options.get('expected-current')!),null,2));return;}
    const expected=options.get('expected-current');if(!expected||options.size!==4)throw Error('Use --lottery=... --mode=append --expected-current=SHA256 --csv=CAMINHO ou --mode=rollback --archived=SHA256.');
    const csv=options.get('csv'),archived=options.get('archived');
    if(mode==='append'&&csv&&!archived)console.log(JSON.stringify(activateOperationalCsv(lottery,expected,{mode:'append',bytes:fs.readFileSync(csv)}),null,2));
    else if(mode==='rollback'&&archived&&!csv)console.log(JSON.stringify(activateOperationalCsv(lottery,expected,{mode:'rollback',archivedSha256:archived}),null,2));
    else throw Error('Modo/argumentos inválidos.');
}
try{main(process.argv.slice(2));}catch(error){console.error('[CP31-PROD-01]',error instanceof Error?error.message:error);process.exitCode=1;}
