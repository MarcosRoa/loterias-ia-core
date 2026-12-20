// ============================================
// CAMINHO: scripts/check-secret-files.cjs
// DATA: 10/11/2026
// MOTIVO: Impedir que arquivos locais de segredo sejam incluídos em artefatos distribuíveis.
// ============================================
// IMPLEMENTA:
// - Busca arquivos .env reais e arquivos de credenciais/certificados privados.
// - Preserva somente templates explicitamente permitidos.
// - Exclui dependências e diretórios de build gerados.
// - Retorna código diferente de zero quando encontra risco de distribuição.
// ============================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const EXCLUDED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'dist-test',
  '.expo',
  '.next',
]);
const ALLOWED_ENV_TEMPLATES = new Set(['.env.example', '.env.template']);
const SENSITIVE_NAMES = new Set([
  '.npmrc',
  'credentials.json',
  'service-account.json',
]);
const SENSITIVE_EXTENSIONS = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.jks',
  '.keystore',
  '.mobileprovision',
]);

const findings = [];

function isEnvSecretFile(name) {
  return (name === '.env' || name.startsWith('.env.')) && !ALLOWED_ENV_TEMPLATES.has(name);
}

function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    const relativePath = path.relative(ROOT, fullPath).split(path.sep).join('/');

    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRS.has(entry.name)) walk(fullPath);
      continue;
    }

    if (!entry.isFile()) continue;
    const extension = path.extname(entry.name).toLowerCase();
    if (isEnvSecretFile(entry.name) || SENSITIVE_NAMES.has(entry.name) || SENSITIVE_EXTENSIONS.has(extension)) {
      findings.push(relativePath);
    }
  }
}

walk(ROOT);

if (findings.length > 0) {
  process.stderr.write('Arquivos potencialmente sensíveis encontrados; não distribua este diretório:\n');
  for (const file of findings.sort()) process.stderr.write(`- ${file}\n`);
  process.stderr.write('\nMantenha credenciais em variáveis privadas do ambiente e use somente .env.example no pacote.\n');
  process.exitCode = 1;
} else {
  process.stdout.write('Verificação de arquivos sensíveis aprovada. .env.example é o único template de ambiente permitido.\n');
}
