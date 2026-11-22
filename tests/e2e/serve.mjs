// Tiny dependency-free static file server for the e2e suite.
//
//   node tests/e2e/serve.mjs [--port 4173] [--host 127.0.0.1] [--root out] [--mount /demo=.next-demo]
//
// Serves `--root` at "/" and any number of `--mount /prefix=dir` folders under a prefix (used for
// the base-path build). Mirrors a static host with trailingSlash: "/x" redirects to "/x/", a
// directory serves its index.html, and anything else is a 404 using 404.html when it exists.
// A mount whose folder is missing is skipped (its URLs 404).

import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const mountArgs = args.flatMap((a, i) => (a === '--mount' ? [args[i + 1]] : []));

const port = Number(opt('port', '4173'));
const host = opt('host', '127.0.0.1');
const mounts = [
  ...mountArgs.map((m) => {
    const [prefix, dir] = m.split('=');
    return { prefix: prefix.replace(/\/+$/, ''), dir: resolve(dir) };
  }),
  { prefix: '', dir: resolve(opt('root', 'out')) },
];

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

const isFile = (p) => existsSync(p) && statSync(p).isFile();
const isDir = (p) => existsSync(p) && statSync(p).isDirectory();

function send(res, status, file, extra = {}) {
  res.writeHead(status, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', ...extra });
  createReadStream(file).pipe(res);
}

function notFound(res, mount) {
  const page = mount && join(mount.dir, '404.html');
  if (page && isFile(page)) return send(res, 404, page);
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end('Not found');
}

createServer((req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    res.writeHead(400).end('Bad request');
    return;
  }
  const mount = mounts.find((m) => pathname === m.prefix || pathname.startsWith(`${m.prefix}/`));
  if (!mount || !isDir(mount.dir)) return notFound(res, mounts[mounts.length - 1]);
  const rel = normalize(pathname.slice(mount.prefix.length) || '/');
  const target = join(mount.dir, rel);
  if (target !== mount.dir && !target.startsWith(mount.dir + sep)) return notFound(res, mount);

  if (isFile(target)) return send(res, 200, target);
  if (isDir(target)) {
    if (!pathname.endsWith('/')) {
      res.writeHead(308, { Location: `${pathname}/${new URL(req.url, 'http://x').search}` }).end();
      return;
    }
    const index = join(target, 'index.html');
    if (isFile(index)) return send(res, 200, index);
  }
  return notFound(res, mount);
}).listen(port, host, () => console.log(`e2e server on http://${host}:${port}`));
