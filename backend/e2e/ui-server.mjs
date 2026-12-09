// Local UI + API against the test project's real Firebase services. Stop with Ctrl-C.
import { createServer as createHttpServer } from 'node:http';
import { createServer as createViteServer } from 'vite';
process.env.GOOGLE_APPLICATION_CREDENTIALS ||= '/home/ubuntu/.config/sidequester/aws-wif.json';
const { handler } = await import('../index.mjs');
const api = createHttpServer(async (req, res) => {
  try {
    let body = '';
    for await (const chunk of req) { body += chunk; if (body.length > 20000) throw new Error('Request too large'); }
    const result = await handler({ rawPath: req.url, headers: req.headers, body, requestContext: { http: { method: req.method } } });
    res.writeHead(result.statusCode, result.headers); res.end(result.body);
  } catch { res.writeHead(500); res.end('{}'); }
});
api.listen(5185, '127.0.0.1');
const vite = await createViteServer({ server: { port: 5184, host: '127.0.0.1', proxy: { '/api': 'http://127.0.0.1:5185' } } });
await vite.listen();
console.log('UI http://localhost:5184, local API :5185');
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await vite.close(); api.close(); process.exit(0); });
