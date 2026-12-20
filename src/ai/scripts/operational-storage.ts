/** CP31-PROD-02 | Comando administrativo explícito; não aciona treinamento ou publicação. */
import { initializeOperationalStorage, verifyOperationalStorage } from '../services/OperationalStorage';
try {
    const [mode,...args]=process.argv.slice(2);
    if(mode==='verify'&&args.length===0)console.log(JSON.stringify(verifyOperationalStorage(),null,2));
    else if(mode==='init'){
        const opts:Record<string,string>={};for(const arg of args){const m=/^--(fresh|migrate|csv-directory|ledger|references)(?:=(.+))?$/.exec(arg);if(!m||Object.hasOwnProperty.call(opts,m[1])||(['fresh','migrate'].includes(m[1])?m[2]!==undefined:m[2]===undefined))throw Error('Argumento inválido: '+arg);opts[m[1]]=m[2]??'true';}
        if(Boolean(opts.fresh)===Boolean(opts.migrate))throw Error('Especifique exclusivamente --fresh ou --migrate.');
        console.log(JSON.stringify(initializeOperationalStorage({fresh:Boolean(opts.fresh),csvDirectory:opts['csv-directory'],ledgerFile:opts.ledger,referenceDirectory:opts.references}),null,2));
    }else throw Error('Uso: operational-storage init --fresh|--migrate [--csv-directory=...] [--ledger=...] [--references=...] ou verify.');
}catch(e){console.error(e instanceof Error?e.message:String(e));process.exitCode=1;}
