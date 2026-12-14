import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const tauri = new URL('../src-tauri/', import.meta.url);

test('Windows bundle and tray use the multi-size HammerOverlay icon', () => {
  const config = JSON.parse(readFileSync(new URL('tauri.conf.json', tauri), 'utf8'));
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

    // Tauri emits PNG frames. Check the actual IHDR dimensions as well as the directory.
    const frame = ico.subarray(offset, offset + length);
    assert.equal(frame.toString('hex', 0, 8), '89504e470d0a1a0a', 'expected PNG frame');
    assert.equal(frame.toString('ascii', 12, 16), 'IHDR');
    assert.equal(frame.readUInt32BE(16), width);
    assert.equal(frame.readUInt32BE(20), height);
    assert.equal(width, height, 'expected a square icon');
    sizes.add(width);
  }
  for (const size of [16, 24, 32, 48, 64, 256]) {
    assert.ok(sizes.has(size), `missing ${size}px frame in ${path}`);
  }
});
