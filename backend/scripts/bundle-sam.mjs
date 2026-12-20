import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const backendRoot = resolve(__dirname, '..');
const repoRoot = resolve(backendRoot, '..');
const pnpmStoreDir = resolve(repoRoot, 'node_modules', '.pnpm');
const outRoot = resolve(backendRoot, 'sam-package');
const bundleDir = resolve(outRoot, 'bundle');
const outHandlersDir = resolve(bundleDir, 'handlers');

function findEsbuildEntry() {
  const directCandidates = [
    resolve(repoRoot, 'node_modules', 'esbuild', 'lib', 'main.js'),
    resolve(repoRoot, 'frontend', 'node_modules', 'esbuild', 'lib', 'main.js'),
    resolve(backendRoot, 'node_modules', 'esbuild', 'lib', 'main.js'),
  ];
  for (const candidate of directCandidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  if (!existsSync(pnpmStoreDir)) {
    throw new Error(`Could not locate esbuild in node_modules or pnpm store at ${pnpmStoreDir}`);
  }
  const candidates = readdirSync(pnpmStoreDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('esbuild@'))
    .map((entry) => entry.name)
    .sort()
    .reverse();

  for (const dirName of candidates) {
    const candidate = join(pnpmStoreDir, dirName, 'node_modules', 'esbuild', 'lib', 'main.js');
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(`No esbuild installation found under ${pnpmStoreDir}`);
}

const esbuildPath = findEsbuildEntry();
const esbuild = await import(pathToFileURL(esbuildPath).href);

rmSync(outRoot, { recursive: true, force: true });
mkdirSync(outHandlersDir, { recursive: true });
mkdirSync(resolve(outRoot, 'statemachine'), { recursive: true });

const HANDLERS = [
  'events',
  'validatePlan',
  'solverWorker',
  'selectBest',
  'nlRules',
];

const entryPoints = Object.fromEntries(
  HANDLERS.map((name) => [name, resolve(backendRoot, 'src', 'handlers', `${name}.ts`)]),
);

await esbuild.build({
  entryPoints,
  outdir: outHandlersDir,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  minify: true,
  sourcemap: false,
  logLevel: 'info',
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
});

writeFileSync(
  resolve(bundleDir, 'package.json'),
  `${JSON.stringify({ name: 'vyauna-backend-bundle', version: '1.0.0', private: true, type: 'module' }, null, 2)}\n`,
  'utf8',
);

copyFileSync(
  resolve(backendRoot, 'statemachine', 'solve-workflow.asl.json'),
  resolve(outRoot, 'statemachine', 'solve-workflow.asl.json'),
);

const rawTemplate = readFileSync(resolve(backendRoot, 'template.yaml'), 'utf8');
let samTemplate = rawTemplate
  .replace(/^(\s*)CodeUri:\s*\.$/gm, '$1CodeUri: bundle')
  .replace(/^(\s*)Handler:\s*dist\/handlers\/([A-Za-z0-9_]+)\.handler$/gm, '$1Handler: handlers/$2.handler');

if (!samTemplate.includes('BEDROCK_MODEL_ID:')) {
  samTemplate = samTemplate.replace(
    /(NlRulesFunction:\r?\n[\s\S]*?Timeout:\s*15\r?\n)/,
    `$1      Environment:\n        Variables:\n          BEDROCK_MODEL_ID: apac.anthropic.claude-3-5-sonnet-20241022-v2:0\n`,
  );
}

writeFileSync(resolve(outRoot, 'template.yaml'), samTemplate, 'utf8');

console.log(`Bundled ${HANDLERS.length} Lambda handlers into ${outRoot}`);
