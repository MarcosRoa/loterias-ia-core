/** CP31-PROD-02-FIX1 | Administração explícita do checkpoint; nunca cria baseline automaticamente. */
import { operationalLedgerPath, managedState } from '../services/OperationalPaths';
import { GenerationProvenanceLedger } from '../services/GenerationProvenanceLedger';
try{
 const [mode,...args]=process.argv.slice(2);if(!managedState())throw Error('Volume operacional obrigatório.');
 const ledger=new GenerationProvenanceLedger(operationalLedgerPath());
 if(mode==='verify'&&args.length===0){const events=ledger.listar();console.log(JSON.stringify({sequence:events.length,headHash:events.at(-1)?.eventHash??'0'.repeat(64)}));}
 else if(mode==='reconcile'&&args.length===0)console.log(JSON.stringify(ledger.reconcileCheckpoint()));
 else if(mode==='enroll'&&args.length===1&&/^--expected-sha256=[a-f0-9]{64}$/.test(args[0])){ledger.enrollExistingCheckpoint(args[0].slice(18));console.log('Checkpoint enrolled; execute verify.');}
 else throw Error('Uso: generation-checkpoint verify | reconcile | enroll --expected-sha256=<hash de backup autorizado>');
}catch(e){console.error(e instanceof Error?e.message:String(e));process.exitCode=1;}
