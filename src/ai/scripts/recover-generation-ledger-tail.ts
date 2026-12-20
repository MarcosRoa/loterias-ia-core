/** CP-28-L — recuperação explícita e conservadora do delimitador final do ledger de proveniência. */
import path from 'node:path';
import { GenerationProvenanceLedger, getDefaultGenerationProvenanceLedgerPath } from '../services/GenerationProvenanceLedger';

function readLedgerPath(argv: string[]): string {
    if (argv.length === 0) return getDefaultGenerationProvenanceLedgerPath();
    if (argv.length !== 2 || argv[0] !== '--ledger' || !argv[1] || argv[1].startsWith('--')) {
        throw new Error('Uso: npm run ledger:generation:recover-tail -- [--ledger <caminho>].');
    }
    return path.resolve(argv[1]);
}

try {
    const ledgerPath = readLedgerPath(process.argv.slice(2));
    const result = new GenerationProvenanceLedger(ledgerPath).recuperarDelimitadorFinal();
    process.stdout.write(`${JSON.stringify({ ledgerPath, ...result }, null, 2)}\n`);
} catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
}
