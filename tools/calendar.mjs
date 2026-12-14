// Reuse the shipped desktop picker's rules for gaps, repeated times, and epoch bounds.
// GitHub Pages serves static files, so commit the generated module along with the source.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

const release = '8248faccf88007b7ce1190d135e6f028eff83556'; // v0.1.12
const read = path => execFileSync('git', ['show', release + ':' + path], { encoding: 'utf8' });
const picker = read('src/lib/manualDateTime.ts');
const zones = read('api/src/temporal/timezones.ts');
const routing = read('shared/discord-timestamp-routing/index.js');
const bound = routing.match(/^const DISCORD_TIMESTAMP_MAX_EPOCH_SECONDS = \d+;$/m);
if (!bound) throw Error('Check the desktop timestamp limit before rebuilding.');

await build({
  stdin: {
    contents: picker + '\nexport { Temporal, DISCORD_TIMESTAMP_MAX_EPOCH_SECONDS };' +
      '\nexport { resolveTimeZone, stripResolvedTimeZoneText } from "desktop-zones";',
    loader: 'ts',
    resolveDir: process.cwd(),
    sourcefile: 'manualDateTime.ts'
  },
  plugins: [{
    name: 'desktop-calendar',
    setup(builder) {
      builder.onResolve({ filter: /^desktop-zones$/ },
        () => ({ path: 'zones', namespace: 'timezone' }));
      builder.onLoad({ filter: /.*/, namespace: 'timezone' },
        () => ({ contents: zones, loader: 'ts', resolveDir: process.cwd() }));
      builder.onResolve({ filter: /^@hammer-overlay\/discord-timestamp-routing$/ },
        () => ({ path: 'limits', namespace: 'desktop' }));
      builder.onLoad({ filter: /.*/, namespace: 'desktop' },
        () => ({ contents: 'export ' + bound[0] }));
    }
  }],
  banner: { js: '/* Built by tools/calendar.mjs. See calendar-license.txt. */' },
  bundle: true, format: 'esm', target: 'es2022', minify: true, legalComments: 'inline',
  outfile: 'lib/calendar.js'
});
writeFileSync('lib/calendar-license.txt', ['@js-temporal/polyfill', 'jsbi']
  .map(pkg => pkg + '\n\n' + readFileSync('node_modules/' + pkg + '/LICENSE', 'utf8').trim())
  .join('\n\n') + '\n');
