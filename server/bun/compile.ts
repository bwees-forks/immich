import type { BunPlugin } from 'bun';
import { chmod, cp, mkdir, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const serverPath = join(import.meta.dirname, '..');
const distPath = join(serverPath, 'dist');
const outputPath = join(serverPath, 'dist-bun');
const nativePlatform = `${process.platform}-${process.arch}`;

const optionalPackages = [
  '@fastify/static',
  '@nestjs/microservices',
  'class-transformer',
  'class-validator',
  'pg-cloudflare',
  'typescript',
];

const resolvePackage = (name: string, from = serverPath) => dirname(Bun.resolveSync(`${name}/package.json`, from));

const swaggerPath = resolvePackage('@nestjs/swagger');
const exiftoolPath = resolvePackage('exiftool-vendored');
const extismPath = resolvePackage('@extism/extism');
const geoTzPath = resolvePackage('geo-tz');

const embeddedMigrations = async (folder: string) => {
  const files = (await readdir(folder)).filter((file) => file.endsWith('.js'));
  const imports = files.map((file, i) => `import * as migration${i} from ${JSON.stringify(join(folder, file))};`);
  const entries = files.map((file, i) => `${JSON.stringify(file.slice(0, -3))}: migration${i}`);
  return {
    imports: imports.join('\n'),
    provider: `{ getMigrations: async () => ({ ${entries.join(', ')} }) }`,
  };
};

const replaceOnce = (code: string, pattern: RegExp, replacement: string) => {
  if (!pattern.test(code)) {
    throw new Error(`Pattern not found: ${pattern}`);
  }
  return code.replace(pattern, () => replacement);
};

const embedMigrations = async (code: string, folder: string) => {
  const { imports, provider } = await embeddedMigrations(folder);
  const pattern = /new FileMigrationProvider\(\{[\S\s]*?migrationFolder:[^\n]*\n\s*\}\)/;
  return `${imports}\n${replaceOnce(code, pattern, provider)}`;
};

const embedNapiBinding = (code: string, binary: string) => {
  const exports = code
    .split('\n')
    .filter((line) => /^const \{.*\} = nativeBinding/.test(line) || /^export \{.*\}/.test(line));
  return [`const nativeBinding = require('./${binary}.${nativePlatform}-gnu.node');`, ...exports].join('\n');
};

type Transform = { filter: RegExp; transform: (code: string, path: string) => string | Promise<string> };

const transforms: Transform[] = [
  {
    filter: /\/dist\/schema\/migration-provider\.js$/,
    transform: (code, path) => embedMigrations(code, join(dirname(path), 'migrations')),
  },
  {
    filter: /\/backups-orchestrator-api\/dist\/repositories\/database\.repository\.js$/,
    transform: (code, path) => embedMigrations(code, join(dirname(path), '..', 'schema', 'migrations')),
  },
  {
    filter: /\/backups-orchestrator-api\/dist\/legacy-sqlite\/legacySqlite\.js$/,
    transform: (code, path) => embedMigrations(code, join(dirname(path), 'migrations')),
  },
  {
    filter: /\/native[-_]core(_node)?\/dist\/index\.js$/,
    transform: (code) => embedNapiBinding(code, 'native-core'),
  },
  {
    filter: /\/walkrs\/dist\/index\.js$/,
    transform: (code) => embedNapiBinding(code, 'walkrs'),
  },
  {
    filter: /\/bcrypt\/bcrypt\.js$/,
    transform: (code) =>
      replaceOnce(
        code,
        /require\('node-gyp-build'\)\([^\n]*\)/,
        `require('./prebuilds/${nativePlatform}/bcrypt.glibc.node')`,
      ),
  },
  {
    filter: /\/exiftool-vendored\/dist\/ExiftoolPath\.js$/,
    transform: (code) =>
      replaceOnce(
        code,
        /\(await import\(id\)\)/,
        '{ default: _path.join(_path.dirname(process.execPath), "exiftool", "bin", "exiftool") }',
      ),
  },
  {
    filter: /\/geo-tz\/dist\/find-[^/]+\.js$/,
    transform: (code) =>
      replaceOnce(
        code,
        /\w+\.join\(__dirname,"\.\.","data"\)/,
        'require("node:path").join(require("node:path").dirname(process.execPath),"geo-tz")',
      ),
  },
];

const applied = new Set<Transform>();

const embedPlugin: BunPlugin = {
  name: 'immich-embed',
  setup(build) {
    // The "bun" build of extism does not support WASI: it throws in the foreground and hangs in a worker
    build.onResolve({ filter: /^@extism\/extism$/ }, () => ({ path: join(extismPath, 'dist', 'esm', 'mod.js') }));
    // https://github.com/oven-sh/bun/issues/4290
    build.onResolve({ filter: /^better-sqlite3$/ }, () => ({ path: join(import.meta.dirname, 'better-sqlite3.ts') }));

    for (const item of transforms) {
      build.onLoad({ filter: item.filter }, async ({ path }) => {
        applied.add(item);
        return { contents: await item.transform(await Bun.file(path).text(), path), loader: 'js' };
      });
    }
  },
};

await rm(outputPath, { recursive: true, force: true });
await mkdir(outputPath, { recursive: true });

await Bun.build({
  entrypoints: ['main', 'workers/microservices', 'workers/maintenance'].map((name) => join(distPath, `${name}.js`)),
  root: distPath,
  target: 'bun',
  format: 'esm',
  bytecode: true,
  minify: { whitespace: true, syntax: true, keepNames: true },
  external: optionalPackages.flatMap((name) => [name, `${name}/*`]),
  plugins: [embedPlugin],
  compile: { outfile: join(outputPath, 'immich-server') },
});

const unused = transforms.filter((item) => !applied.has(item));
if (unused.length > 0) {
  throw new Error(`Transforms without a matching file: ${unused.map(({ filter }) => filter).join(', ')}`);
}

const resources: [source: string, target: string][] = [
  [join(serverPath, 'package.json'), 'package.json'],
  [join(serverPath, 'helmet.json'), 'helmet.json'],
  [join(serverPath, 'bin'), 'bin'],
  [join(resolvePackage('exiftool-vendored.pl', exiftoolPath), 'bin'), join('exiftool', 'bin')],
  [join(geoTzPath, 'data'), 'geo-tz'],
  [resolvePackage('swagger-ui-dist', swaggerPath), 'swagger-ui'],
];

for (const [source, target] of resources) {
  await cp(source, join(outputPath, target), { recursive: true, dereference: true });
}

await chmod(join(outputPath, 'immich-server'), 0o755);
console.log(`Compiled to ${outputPath}`);
