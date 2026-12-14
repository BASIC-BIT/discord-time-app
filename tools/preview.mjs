import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';

const types = { html: 'text/html;charset=utf-8', js: 'text/javascript', css: 'text/css',
  webp: 'image/webp', woff2: 'font/woff2', png: 'image/png', svg: 'image/svg+xml' };

export async function preview(port = 0) {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const file = url.pathname === '/' ? '/index.html' : url.pathname;
    try {
      if (!/^\/(?:assets\/|lib\/)?[a-z0-9-]+\.[a-z0-9]+$/.test(file)) throw Error();
      const content = await readFile(new URL('..' + file, import.meta.url));
      response.writeHead(200, { 'Content-Type': types[file.split('.').pop()] ?? 'text/plain', 'Cache-Control': 'no-store' });
      response.end(content);
    } catch { response.writeHead(404).end(); }
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return { server, origin: 'http://127.0.0.1:' + server.address().port };
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { origin } = await preview(4176);
  console.log(origin);
}
