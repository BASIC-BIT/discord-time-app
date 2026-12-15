import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const api = path.join(root, 'api');
const requireApi = createRequire(path.join(api, 'package.json'));
const { build } = requireApi('esbuild');
const stage = path.join(root, 'src-tauri', 'sidecars', 'hammer-overlay-api');
const addon = requireApi.resolve('better-sqlite3/build/Release/better_sqlite3.node');

// This process is the Node runtime we ship. Catch stale native dependencies
// from another Node version before touching a previously working stage.
requireApi(addon);

// The official Windows archive puts LICENSE next to node.exe. Unix archives
// put the executable in bin/ and the license in the installation root.
function nodeNotices() {
  const bin = path.dirname(process.execPath);
  for (const dir of [bin, path.dirname(bin)]) {
    const file = path.join(dir, 'LICENSE');
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    if (text.includes('Copyright Node.js contributors')) return `Node.js ${process.version}\n\n${text}`;
  }
  throw new Error(`Missing Node.js ${process.version} LICENSE at ${bin} or its parent. Use the full Node.js distribution.`);
}

function licenseFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.isSymbolicLink()) continue;
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...licenseFiles(file));
    } else if (entry.isFile() && /^(?:licen[cs]es?|notices?|copyright|copying)(?:[._ -]|$)/i.test(entry.name)) {
      files.push(file);
    }
  }
  return files;
}

// Keep the notices that used to ship inside node_modules, without installing
// thousands of source files, maps and declarations as separate MSI components.
function thirdPartyNotices(inputs) {
  const packages = new Set();
  for (const input of Object.keys(inputs)) {
    const match = input.replaceAll('\\', '/').match(/^(.*\bnode_modules\/(?:@[^/]+\/)?[^/]+)(?=\/|$)/);
    if (match) packages.add(path.resolve(api, match[1]));
  }

  // Some npm tarballs omit their upstream license. Keep these texts offline
  // and check the exact package version before using the supplement.
  const supplement = readFileSync(new URL('./sidecar-supplemental-notices.txt', import.meta.url), 'utf8');
  const covered = new Set(supplement.split(/\r?\n/));
  const notices = [nodeNotices()];
  for (const dir of [...packages].sort()) {
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const id = `${pkg.name}@${pkg.version}`;
    const files = licenseFiles(dir).sort();
    if (!files.length) {
      if (!covered.has(id) || pkg.license !== 'MIT') {
        throw new Error(`Missing license text for ${id}. Verify the upstream terms and update scripts/sidecar-supplemental-notices.txt.`);
      }
      continue;
    }
    notices.push(`${id} (${pkg.license ?? 'see below'})`);
    for (const file of files) {
      notices.push(path.relative(dir, file).replaceAll('\\', '/'), readFileSync(file, 'utf8'));
    }
  }
  return [...notices, supplement.trim()].join('\n\n') + '\n';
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
  logLevel: 'warning',
  define: {
    __HAMMER_SQLITE_ADDON__: JSON.stringify(path.basename(addon)),
    'process.env.NODE_ENV': '"production"',
  },
});
if (result.warnings.length) throw new Error('Fix the esbuild warnings before packaging the desktop parser.');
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
