import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const tauri = new URL('../src-tauri/', import.meta.url);
const config = JSON.parse(readFileSync(new URL('tauri.conf.json', tauri), 'utf8'));
const pngSignature = '89504e470d0a1a0a';

function checkPng(image, size, name) {
  assert.equal(image.toString('hex', 0, 8), pngSignature, name);
  assert.equal(image.toString('ascii', 12, 16), 'IHDR', name);
  assert.equal(image.readUInt32BE(16), size, name);
  assert.equal(image.readUInt32BE(20), size, name);
  assert.equal(image.subarray(-12).toString('hex'), '0000000049454e44ae426082', `missing IEND in ${name}`);
}

test('Bundled PNGs have the expected sizes and the ICNS file has its declared length', () => {
  for (const [file, size] of [['32x32.png', 32], ['128x128.png', 128], ['128x128@2x.png', 256]]) {
    const path = `icons/${file}`;
    assert.ok(config.bundle.icon.includes(path), path);
    checkPng(readFileSync(new URL(path, tauri)), size, path);
  }
  const path = 'icons/icon.icns';
  assert.ok(config.bundle.icon.includes(path), path);
  const icns = readFileSync(new URL(path, tauri));
  assert.equal(icns.toString('ascii', 0, 4), 'icns');
  assert.ok(icns.length > 8);
  assert.equal(icns.readUInt32BE(4), icns.length, path);
});

test('Windows bundle and tray use the multi-size HammerOverlay icon', () => {
  const path = 'icons/icon.ico';
  assert.equal(config.app.trayIcon.iconPath, path);
  assert.ok(config.bundle.icon.includes(path));

  const ico = readFileSync(new URL(path, tauri));
  assert.equal(ico.readUInt16LE(0), 0, 'reserved ICO field');
  assert.equal(ico.readUInt16LE(2), 1, 'expected ICO type 1');
  const count = ico.readUInt16LE(4);
  const directoryEnd = 6 + count * 16;
  assert.ok(directoryEnd <= ico.length, 'incomplete ICO directory');

  const sizes = new Set();
  for (let entry = 6; entry < directoryEnd; entry += 16) {
    // ICO stores a 256-pixel dimension as a zero byte.
    const width = ico[entry] || 256;
    const height = ico[entry + 1] || 256;
    const length = ico.readUInt32LE(entry + 8);
    const offset = ico.readUInt32LE(entry + 12);
    assert.ok(offset >= directoryEnd && length >= 24 && offset + length <= ico.length,
      `invalid ${width}px icon data range`);

    assert.equal(width, height, 'expected a square icon');
    const frame = ico.subarray(offset, offset + length);
    if (frame.toString('hex', 0, 8) === pngSignature) {
      checkPng(frame, width, `${width}px ICO frame`);
    } else {
      // A Windows DIB stores both the color bitmap and the transparency mask in its height.
      assert.ok(frame.length >= 40 && frame.readUInt32LE(0) === 40, 'expected BITMAPINFOHEADER');
      assert.equal(frame.readInt32LE(4), width);
      assert.equal(frame.readInt32LE(8), 2 * height);
    }
    sizes.add(width);
  }
  for (const size of [16, 24, 32, 48, 64, 256]) {
    assert.ok(sizes.has(size), `missing ${size}px frame in ${path}`);
  }
});

// Tauri may write the same ICNS images in a different order on each run.
function icnsImages(data) {
  const images = [];
  for (let pos = 8; pos < data.length;) {
    const length = data.readUInt32BE(pos + 4);
    assert.ok(length > 8 && pos + length <= data.length, 'invalid ICNS entry');
    images.push(createHash('sha256').update(data.subarray(pos, pos + length)).digest('hex'));
    pos += length;
  }
  return images.sort();
}

test('Windows packaging uses the icons rendered from public/hammer.svg', {
  skip: process.platform !== 'win32' && 'Compare artwork on the Windows build platform',
}, (t) => {
  const output = mkdtempSync(join(tmpdir(), 'hammeroverlay-icons-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  const cli = fileURLToPath(import.meta.resolve('@tauri-apps/cli/tauri.js'));
  execFileSync(process.execPath, [cli, 'icon', 'public/hammer.svg', '--output', output], {
    cwd: new URL('../', import.meta.url),
    stdio: 'pipe',
    timeout: 60000,
  });

  const artwork = [
    'icon.ico', 'icon.png', '32x32.png', '128x128.png', '128x128@2x.png', 'StoreLogo.png',
    ...[30, 44, 71, 89, 107, 142, 150, 284, 310].map(size => `Square${size}x${size}Logo.png`),
  ];
  for (const file of artwork) {
    const actual = readFileSync(new URL(`icons/${file}`, tauri));
    assert.ok(actual.equals(readFileSync(join(output, file))),
      `${file} differs from public/hammer.svg. See docs/development.md.`);
  }
  assert.deepEqual(icnsImages(readFileSync(new URL('icons/icon.icns', tauri))),
    icnsImages(readFileSync(join(output, 'icon.icns'))), 'icon.icns differs from public/hammer.svg');
});
