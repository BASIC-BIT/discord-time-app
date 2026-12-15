import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const api = path.join(root, 'api');
const requireApi = createRequire(path.join(api, 'package.json'));
const { build } = requireApi('esbuild');
const stage = path.join(root, 'src-tauri', 'sidecars', 'hammer-overlay-api');
const addon = requireApi.resolve('better-sqlite3/build/Release/better_sqlite3.node');

// Keep the notices that used to ship inside node_modules, without installing
// thousands of source files, maps and declarations as separate MSI components.
function thirdPartyNotices(inputs) {
  const packages = new Set();
  for (const input of Object.keys(inputs)) {
    const match = input.replaceAll('\\', '/').match(/^(.*\bnode_modules\/(?:@[^/]+\/)?[^/]+)(?=\/|$)/);
    if (match) packages.add(path.resolve(api, match[1]));
  }

  const notices = [];
  for (const dir of [...packages].sort()) {
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
    notices.push(`${pkg.name}@${pkg.version} (${pkg.license ?? 'see below'})`);
    for (const name of readdirSync(dir).sort()) {
      if (/^(licen[cs]e|notice|copyright|copying)(\..*)?$/i.test(name)) {
        notices.push(readFileSync(path.join(dir, name), 'utf8'));
      }
    }
  }
  return notices.join('\n\n') + '\n';
}

// Bundle from the API's locked install. Node and its ABI-matched native addon
// remain real files. The desktop launcher still starts api/bin/node api/dist/index.js.
const result = await build({
  absWorkingDir: api,
  entryPoints: ['dist/index.js'],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  outfile: 'sidecar/index.js',
  write: false,
  metafile: true,
  legalComments: 'eof',
  define: {
    __HAMMER_SQLITE_ADDON__: JSON.stringify(path.basename(addon)),
    'process.env.NODE_ENV': '"production"',
  },
});
const notices = thirdPartyNotices(result.metafile.inputs);

// Recreate the staging directory so a previous unpacked build cannot leak in.
rmSync(stage, { force: true, recursive: true });
mkdirSync(path.join(stage, 'dist'), { recursive: true });
mkdirSync(path.join(stage, 'bin'), { recursive: true });
writeFileSync(path.join(stage, 'dist', 'index.js'), result.outputFiles[0].contents);
writeFileSync(path.join(stage, 'package.json'), '{"type":"commonjs"}\n');
writeFileSync(path.join(stage, 'THIRD-PARTY-NOTICES.txt'), notices);
copyFileSync(addon, path.join(stage, 'dist', path.basename(addon)));
copyFileSync(process.execPath, path.join(stage, 'bin', process.platform === 'win32' ? 'node.exe' : 'node'));
console.log(`Prepared API sidecar in ${path.relative(root, stage)}`);
