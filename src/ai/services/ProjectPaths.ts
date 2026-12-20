/**
 * CP-28-J/P12 — resolução determinística da raiz do projeto em src, dist e dist-test.
 * A raiz deve conter package.json e src/ai/config. LOTTERY_PROJECT_ROOT pode
 * apontar explicitamente para a raiz em deployments com artefatos separados.
 */
import fs from 'node:fs';
import path from 'node:path';

function isProjectRoot(candidate: string): boolean {
    return fs.existsSync(path.join(candidate, 'package.json')) &&
        fs.existsSync(path.join(candidate, 'src', 'ai', 'config'));
}

function ancestors(start: string): string[] {
    const result: string[] = [];
    let current = path.resolve(start);
    while (true) {
        result.push(current);
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
    }
    return result;
}

export function resolveProjectRoot(startDirectory: string = __dirname, cwd: string = process.cwd()): string {
    const configured = process.env.LOTTERY_PROJECT_ROOT?.trim();
    if (configured) {
        const explicit = path.resolve(configured);
        if (!isProjectRoot(explicit)) {
            throw new Error(`[ProjectPaths] LOTTERY_PROJECT_ROOT não aponta para uma raiz válida: ${explicit}`);
        }
        return explicit;
    }
    for (const candidate of [...ancestors(startDirectory), ...ancestors(cwd)]) {
        if (isProjectRoot(candidate)) return candidate;
    }
    throw new Error('[ProjectPaths] Não foi possível localizar a raiz do projeto. Defina LOTTERY_PROJECT_ROOT.');
}

export function resolveProjectPath(...segments: string[]): string {
    return path.resolve(resolveProjectRoot(), ...segments);
}
