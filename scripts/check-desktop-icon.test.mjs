import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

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

  // Keep the artwork verified in the installed MSI, even if a replacement has all six sizes.
  const verifiedIconSha256 = '4bcf7da4ead18011659e384d13f9441864be8993ba1f042f5610a74cb0ed4611';
  assert.equal(createHash('sha256').update(ico).digest('hex'), verifiedIconSha256,
    'Windows icon differs from the verified HammerOverlay artwork. See docs/development.md.');
});
