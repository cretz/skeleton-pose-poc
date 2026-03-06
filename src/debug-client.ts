// Browser-side debug bridge - connects to debug-server via WebSocket
// and responds to commands (screenshot, state, console logs, etc.)

let ws: WebSocket | null = null;
let canvas: HTMLCanvasElement | null = null;
let getState: (() => any) | null = null;

// Capture console logs
const consoleLogs: { level: string; args: string; time: number }[] = [];
const MAX_LOGS = 100;

const origLog = console.log;
const origWarn = console.warn;
const origError = console.error;

function captureLog(level: string, args: any[]) {
  consoleLogs.push({
    level,
    args: args.map(a => {
      try { return typeof a === 'object' ? JSON.stringify(a) : String(a); }
      catch { return String(a); }
    }).join(' '),
    time: Date.now(),
  });
  if (consoleLogs.length > MAX_LOGS) consoleLogs.shift();
}

console.log = (...args: any[]) => { captureLog('log', args); origLog(...args); };
console.warn = (...args: any[]) => { captureLog('warn', args); origWarn(...args); };
console.error = (...args: any[]) => { captureLog('error', args); origError(...args); };

function connect() {
  ws = new WebSocket('ws://localhost:9877');

  ws.onopen = () => origLog('[debug-client] Connected to debug server');
  ws.onclose = () => {
    origLog('[debug-client] Disconnected, retrying in 2s...');
    setTimeout(connect, 2000);
  };
  ws.onerror = () => {}; // suppress noise, onclose handles reconnect

  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    handleCommand(msg);
  };
}

function handleCommand(msg: { id: string; command: string }) {
  const { id, command } = msg;

  switch (command) {
    case 'screenshot': {
      if (!canvas) {
        send({ id, error: 'No canvas registered' });
        return;
      }
      const data = canvas.toDataURL('image/png');
      send({ id, data });
      break;
    }

    case 'state': {
      const state = getState ? getState() : { error: 'No state callback registered' };
      send({ id, ...state });
      break;
    }

    case 'console': {
      send({ id, logs: consoleLogs.slice(-50) });
      break;
    }

    case 'keyframes': {
      const state = getState ? getState() : {};
      send({ id, keyframes: state.keyframes ?? [] });
      break;
    }

    case 'eval': {
      try {
        const expr = (msg as any).expr;
        // window.__debug has: skeleton, interactionState, timeline, timelineUI, scene, THREE
        const fn = new Function('__d', `with(__d) { return eval(${JSON.stringify(expr)}) }`);
        const raw = fn((window as any).__debug ?? {});
        // Try to serialize; fall back to String
        let result: any;
        try { result = JSON.parse(JSON.stringify(raw)); } catch { result = String(raw); }
        send({ id, result });
      } catch (err: any) {
        send({ id, error: err.message, stack: err.stack });
      }
      break;
    }

    default: {
      const handler = customHandlers.get(command);
      if (handler) {
        try {
          const result = handler(msg);
          send({ id, ok: true, ...result });
        } catch (err: any) {
          send({ id, error: err.message });
        }
      } else {
        send({ id, error: `Unknown command: ${command}` });
      }
    }
  }
}

function send(data: any) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

type CommandHandler = (msg: any) => any;
const customHandlers = new Map<string, CommandHandler>();

export function registerDebugCommand(name: string, handler: CommandHandler) {
  customHandlers.set(name, handler);
}

export function initDebugClient(
  canvasEl: HTMLCanvasElement,
  stateCallback: () => any,
) {
  canvas = canvasEl;
  getState = stateCallback;
  connect();
}
