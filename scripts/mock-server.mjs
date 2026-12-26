#!/usr/bin/env node
/**
 * Dependency-free Ordo mock server implementing the full dev protocol.
 *
 * Run:
 *   node scripts/mock-server.mjs
 *   ORDODEV_API_BASE=http://127.0.0.1:8787 node dist/main.js -p "hi"
 *
 * Scripted chat behavior (based on the latest user message):
 *   - contains "insufficient" -> SSE error insufficient_balance
 *   - contains "402"          -> HTTP 402 {code:"insufficient_balance"}
 *   - contains "401"          -> HTTP 401 {code:"unauthorized"}
 *   - contains "500"          -> HTTP 500 {code:"provider_error"}
 *   - contains "length"       -> normal answer but done.finish_reason = "length"
 *   - contains "tool" / "list files" -> tool_calls for list_files, then a final text answer
 *   - anything else           -> streamed text answer
 */

import http from 'node:http';
import { fileURLToPath } from 'node:url';

const DEFAULT_PORT = Number(process.env.MOCK_PORT || 8787);
const HOST = '127.0.0.1';
const MOCK_TOKEN = 'mock-token-123';

export function createMockServer() {
  const deviceCodes = new Map();
  const revoked = new Set();
  let counter = 0;

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || HOST}`);
      const method = req.method || 'GET';

      if (method === 'POST' && url.pathname === '/dev/v1/auth/device') {
        const body = await readJson(req);
        if (!body || typeof body !== 'object') return sendJson(res, 400, { code: 'invalid_request', message: 'Invalid body' });
        counter += 1;
        const deviceCode = `mock-device-${counter}`;
        deviceCodes.set(deviceCode, { polls: 0 });
        return sendJson(res, 200, {
          device_code: deviceCode,
          verification_url: `https://t.me/OrdoMockBot?start=dev_${deviceCode}`,
          expires_in: 600,
        });
      }

      if (method === 'POST' && url.pathname === '/dev/v1/auth/token') {
        const body = await readJson(req);
        const deviceCode = body && typeof body === 'object' ? body.device_code : undefined;
        if (deviceCode === 'expired') return sendJson(res, 410, { code: 'expired' });
        const entry = typeof deviceCode === 'string' ? deviceCodes.get(deviceCode) : undefined;
        if (!entry) return sendJson(res, 404, { code: 'unknown_code' });
        entry.polls += 1;
        if (entry.polls === 1) return sendJson(res, 202, { status: 'pending' });
        return sendJson(res, 200, {
          token: MOCK_TOKEN,
          user: mockUser(),
          device_id: 'mock-device-1',
          device_secret: 'bW9jay1kZXZpY2Utc2VjcmV0LTMyLWJ5dGVzISE',
        });
      }

      if (url.pathname === '/dev/v1/auth/logout' && method === 'POST') {
        const auth = checkAuth(req, revoked);
        if (!auth.ok) return sendJson(res, 401, { code: 'unauthorized', message: 'Invalid token' });
        revoked.add(auth.token);
        return sendJson(res, 200, { ok: true });
      }

      if (url.pathname === '/dev/v1/me' && method === 'GET') {
        const auth = checkAuth(req, revoked);
        if (!auth.ok) return sendJson(res, 401, { code: 'unauthorized', message: 'Invalid token' });
        return sendJson(res, 200, {
          user: mockUser(),
          balance_credits: 49.85,
          balance_cents: 1495.5,
          currency: 'USD',
        });
      }

      if (url.pathname === '/dev/v1/chat' && method === 'POST') {
        const auth = checkAuth(req, revoked);
        if (!auth.ok) return sendJson(res, 401, { code: 'unauthorized', message: 'Invalid token' });
        const body = await readJson(req);
        if (!body || typeof body !== 'object') return sendJson(res, 400, { code: 'invalid_request', message: 'Invalid body' });
        return handleChat(req, res, body);
      }

      return sendJson(res, 404, { code: 'not_found', message: 'Unknown endpoint' });
    } catch (error) {
      if (!res.headersSent) {
        sendJson(res, 500, { code: 'provider_error', message: error instanceof Error ? error.message : String(error) });
      } else {
        res.end();
      }
    }
  });

  return server;
}

function mockUser() {
  return { telegram_id: 123456, username: 'mockuser', first_name: 'Mock' };
}

function checkAuth(req, revoked) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return { ok: false };
  const token = header.slice('Bearer '.length).trim();
  if (!token || token === 'invalid') return { ok: false };
  if (revoked.has(token)) return { ok: false };
  return { ok: true, token };
}

function handleChat(req, res, body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const sessionId = typeof body.session_id === 'string' ? body.session_id : 'mock-session';
  const lastUser = [...messages].reverse().find((message) => message && message.role === 'user');
  const prompt = lastUser && typeof lastUser.content === 'string' ? lastUser.content : '';
  const lower = prompt.toLowerCase();
  const lastMessage = messages[messages.length - 1];
  const toolJustRan = lastMessage && lastMessage.role === 'tool';

  if (lower.includes('insufficient')) {
    return startSse(res, () => {
      sendEvent(res, 'error', {
        code: 'insufficient_balance',
        message: 'Not enough credit',
        balance_credits: 0,
        balance_cents: 0,
      });
    });
  }
  if (lower.includes('402')) {
    return sendJson(res, 402, {
      code: 'insufficient_balance',
      message: 'Not enough credit',
      balance_credits: 0,
      balance_cents: 0,
    });
  }
  if (lower.includes('401')) {
    return sendJson(res, 401, { code: 'unauthorized', message: 'Invalid token' });
  }
  if (lower.includes('500')) {
    return sendJson(res, 500, { code: 'provider_error', message: 'Mock upstream failure' });
  }

  if ((lower.includes('tool') || lower.includes('list files') || lower.includes('list_files')) && !toolJustRan) {
    return startSse(res, () => {
      sendEvent(res, 'started', { session_id: sessionId, model: 'mock-model' });
      sendEvent(res, 'delta', { text: 'Let me look at the files.' });
      sendEvent(res, 'tool_calls', {
        calls: [{ id: 'call_mock_1', name: 'list_files', arguments: { depth: 1 } }],
      });
      sendEvent(res, 'usage', {
        prompt_tokens: 12,
        completion_tokens: 8,
        cost_credits: 0.00044,
        balance_credits: 49.84956,
        cost_cents: 1,
        balance_cents: 999,
      });
      sendEvent(res, 'done', { finish_reason: 'tool_calls' });
    });
  }

  if (toolJustRan) {
    const resultText = typeof lastMessage.content === 'string' ? lastMessage.content : '';
    return startSse(res, () => {
      sendEvent(res, 'started', { session_id: sessionId, model: 'mock-model' });
      sendEvent(res, 'delta', { text: `Tool result received:\n${resultText.slice(0, 500)}` });
      sendEvent(res, 'usage', {
        prompt_tokens: 20,
        completion_tokens: 15,
        cost_credits: 0.0008,
        balance_credits: 49.84876,
        cost_cents: 1,
        balance_cents: 998,
      });
      sendEvent(res, 'done', { finish_reason: 'stop' });
    });
  }

  const finishReason = lower.includes('length') ? 'length' : 'stop';
  return startSse(res, () => {
    sendEvent(res, 'started', { session_id: sessionId, model: 'mock-model' });
    sendEvent(res, 'reasoning', { text: 'Thinking about the request...' });
    sendEvent(res, 'delta', { text: 'Hello' });
    sendEvent(res, 'delta', { text: ' from the Ordo mock server!' });
    sendEvent(res, 'usage', {
      prompt_tokens: 10,
      completion_tokens: 5,
      cost_credits: 0.0003,
      balance_credits: 49.8497,
      cost_cents: 1,
      balance_cents: 999,
    });
    sendEvent(res, 'done', { finish_reason: finishReason });
  });
}

function startSse(res, emit) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': ping\n\n');
  emit();
  res.end();
}

function sendEvent(res, name, data) {
  res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 2_000_000) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      if (!data.trim()) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch (error) {
        reject(new Error(`Invalid JSON: ${error instanceof Error ? error.message : String(error)}`));
      }
    });
    req.on('error', reject);
  });
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const server = createMockServer();
  const port = Number(process.env.MOCK_PORT || DEFAULT_PORT);
  server.listen(port, HOST, () => {
    const address = server.address();
    const actualPort = typeof address === 'object' && address ? address.port : port;
    console.log(`Ordo mock server listening on http://${HOST}:${actualPort}`);
    console.log('Try: ORDODEV_API_BASE=http://' + HOST + ':' + actualPort + ' node dist/main.js -p "hi"');
  });
  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
