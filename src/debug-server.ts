import { WebSocketServer, WebSocket } from 'ws';
import * as fs from 'fs';
import * as path from 'path';
import * as http from 'http';
import { fileURLToPath } from 'url';

const WS_PORT = 9877;
const HTTP_PORT = 9878;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCREENSHOT_DIR = path.resolve(__dirname, '../debug-screenshots');

if (!fs.existsSync(SCREENSHOT_DIR)) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

// WebSocket server - communicates with the browser client
const wss = new WebSocketServer({ port: WS_PORT });
let browserSocket: WebSocket | null = null;
let pendingRequests = new Map<string, (data: any) => void>();
let requestId = 0;

wss.on('connection', (ws) => {
  console.log('[debug] Browser connected');
  browserSocket = ws;

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    const resolve = pendingRequests.get(msg.id);
    if (resolve) {
      pendingRequests.delete(msg.id);
      resolve(msg);
    }
  });

  ws.on('close', () => {
    console.log('[debug] Browser disconnected');
    browserSocket = null;
  });
});

function sendCommand(command: string, params?: any): Promise<any> {
  return new Promise((resolve, reject) => {
    if (!browserSocket || browserSocket.readyState !== WebSocket.OPEN) {
      reject(new Error('No browser connected'));
      return;
    }
    const id = String(++requestId);
    pendingRequests.set(id, resolve);
    browserSocket.send(JSON.stringify({ id, command, ...params }));

    // Timeout after 5s
    setTimeout(() => {
      if (pendingRequests.has(id)) {
        pendingRequests.delete(id);
        reject(new Error('Timeout'));
      }
    }, 5000);
  });
}

// HTTP server - lets Claude trigger commands via curl
const httpServer = http.createServer(async (req, res) => {
  const url = new URL(req.url!, `http://localhost:${HTTP_PORT}`);
  res.setHeader('Content-Type', 'application/json');

  try {
    if (url.pathname === '/screenshot') {
      const result = await sendCommand('screenshot');
      // result.data is a base64 data URL
      const base64 = result.data.replace(/^data:image\/png;base64,/, '');
      const filename = `screenshot-${Date.now()}.png`;
      const filepath = path.join(SCREENSHOT_DIR, filename);
      fs.writeFileSync(filepath, base64, 'base64');
      res.end(JSON.stringify({ ok: true, file: filepath }));

    } else if (url.pathname === '/state') {
      const result = await sendCommand('state');
      res.end(JSON.stringify({ ok: true, ...result }));

    } else if (url.pathname === '/console') {
      const result = await sendCommand('console');
      res.end(JSON.stringify({ ok: true, logs: result.logs }));

    } else if (url.pathname === '/keyframes') {
      const result = await sendCommand('keyframes');
      res.end(JSON.stringify({ ok: true, keyframes: result.keyframes }));

    } else if (url.pathname === '/eval') {
      // Accept GET ?expr= or POST with JSON body { "expr": "..." }
      let expr = url.searchParams.get('expr');
      if (!expr && req.method === 'POST') {
        const body = await new Promise<string>((resolve) => {
          let data = '';
          req.on('data', (chunk: Buffer) => data += chunk);
          req.on('end', () => resolve(data));
        });
        try { expr = JSON.parse(body).expr; } catch { expr = body; }
      }
      if (!expr) {
        res.end(JSON.stringify({ ok: false, error: 'Missing expr (GET ?expr= or POST {"expr":"..."})' }));
      } else {
        const result = await sendCommand('eval', { expr });
        res.end(JSON.stringify({ ok: true, ...result }));
      }

    } else if (url.pathname === '/eval-screenshot') {
      // Eval an expression, wait a frame, then take screenshot — avoids timing races
      let expr = url.searchParams.get('expr');
      if (!expr && req.method === 'POST') {
        const body = await new Promise<string>((resolve) => {
          let data = '';
          req.on('data', (chunk: Buffer) => data += chunk);
          req.on('end', () => resolve(data));
        });
        try { expr = JSON.parse(body).expr; } catch { expr = body; }
      }
      if (expr) {
        await sendCommand('eval', { expr });
      }
      // Wait two frames (~33ms) for render loop to process
      await new Promise(r => setTimeout(r, 50));
      const result = await sendCommand('screenshot');
      const base64 = result.data.replace(/^data:image\/png;base64,/, '');
      const filename = `screenshot-${Date.now()}.png`;
      const filepath = path.join(SCREENSHOT_DIR, filename);
      fs.writeFileSync(filepath, base64, 'base64');
      res.end(JSON.stringify({ ok: true, file: filepath }));

    } else if (url.pathname === '/pose') {
      // Trigger IK solve: /pose?bone=mixamorigLeftHand&x=0.5&y=1.2&z=0
      const bone = url.searchParams.get('bone');
      const x = parseFloat(url.searchParams.get('x') ?? '0');
      const y = parseFloat(url.searchParams.get('y') ?? '1');
      const z = parseFloat(url.searchParams.get('z') ?? '0');
      if (!bone) {
        res.end(JSON.stringify({ ok: false, error: 'Missing ?bone= parameter' }));
      } else {
        const result = await sendCommand('pose', { bone, target: { x, y, z } });
        res.end(JSON.stringify({ ok: true, ...result }));
      }

    } else if (url.pathname === '/setkey') {
      // Capture current pose as keyframe: /setkey?t=0.5
      const t = parseFloat(url.searchParams.get('t') ?? '-1');
      const result = await sendCommand('setkey', { time: t });
      res.end(JSON.stringify({ ok: true, ...result }));

    } else if (url.pathname === '/reset') {
      // Reset bones to T-pose
      const result = await sendCommand('reset');
      res.end(JSON.stringify({ ok: true, ...result }));

    } else {
      res.end(JSON.stringify({
        ok: true,
        endpoints: ['/screenshot', '/state', '/console', '/keyframes', '/pose?bone=&x=&y=&z=', '/setkey?t=', '/reset'],
        browserConnected: browserSocket?.readyState === WebSocket.OPEN,
      }));
    }
  } catch (err: any) {
    res.statusCode = 500;
    res.end(JSON.stringify({ ok: false, error: err.message }));
  }
});

httpServer.listen(HTTP_PORT, () => {
  console.log(`[debug] HTTP server on http://localhost:${HTTP_PORT}`);
  console.log(`[debug] WebSocket server on ws://localhost:${WS_PORT}`);
  console.log(`[debug] Endpoints: /screenshot /state /console /keyframes`);
});
