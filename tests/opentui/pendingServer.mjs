/** Tiny mock API that always keeps device login pending (for welcome-screen PTY e2e). */
import http from 'node:http';

const port = Number(process.env.PORT || 18794);
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
  });
  req.on('end', () => {
    if (req.url === '/dev/v1/auth/device') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          device_code: 'dev-e2e-pending',
          verification_url: 'https://t.me/OrdoLabsBot?start=dev_e2e-pending',
          expires_in: 600,
        }),
      );
      return;
    }
    if (req.url === '/dev/v1/auth/token') {
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end('{"status":"pending"}');
      return;
    }
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end('{"code":"unauthorized"}');
    void body;
  });
});
server.listen(port, '127.0.0.1', () => {
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  process.stdout.write(`pending mock ${actualPort}\n`);
});
