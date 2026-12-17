import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const apiRoot = dirname(dirname(fileURLToPath(import.meta.url)));

export function resolveApiPath(path: string): string {
  return isAbsolute(path) ? path : join(apiRoot, path);
}

export function splitList(value: string): string[] {
  return value.split(',').map((entry) => entry.trim()).filter((entry) => entry.length > 0);
}
