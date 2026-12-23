// 測試用的靜態網站伺服器。單獨執行：node tests/server.js 4173
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const MIME_TYPES = {
    '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
    '.svg': 'image/svg+xml', '.png': 'image/png'
};

// transform(pathname, body) 可以改寫內容，用來模擬網站更新
export async function startServer({ port = 0, transform } = {}) {
    const server = createServer(async (req, res) => {
        const { pathname } = new URL(req.url, 'http://localhost');
        const file = path.join(ROOT, pathname === '/' ? 'index.html' : decodeURIComponent(pathname));
        try {
            if (!file.startsWith(ROOT + path.sep)) throw new Error('超出網站目錄');
            let body = await readFile(file);
            if (transform) body = transform(pathname, body);
            res.writeHead(200, { 'content-type': MIME_TYPES[path.extname(file)] || 'application/octet-stream' });
            res.end(body);
        } catch (_) {
            res.writeHead(404);
            res.end();
        }
    });
    await new Promise(resolve => server.listen(port, resolve));
    return {
        url: `http://localhost:${server.address().port}/`,
        close: () => new Promise((resolve) => {
            server.close(resolve);
            server.closeAllConnections();
        })
    };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { url } = await startServer({ port: Number(process.argv[2]) || 4173 });
    console.log(`測試伺服器：${url}`);
}
