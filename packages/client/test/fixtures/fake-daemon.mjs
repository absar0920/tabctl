// Minimal stand-in for tabctld used by the autostart tests: handshake + echo, `daemon.stop` exits.
import { WebSocketServer } from 'ws';

const args = process.argv.slice(2);
const arg = (name) => args[args.indexOf(name) + 1];
const wss = new WebSocketServer({ host: arg('--host'), port: Number(arg('--port')), path: '/client' });
wss.on('connection', (ws) => {
  ws.on('message', (data) => {
    const frame = JSON.parse(String(data));
    if (frame.t === 'hello') ws.send(JSON.stringify({ t: 'welcome', v: 1, daemonVersion: 'fake' }));
    if (frame.t !== 'req') return;
    ws.send(JSON.stringify({ t: 'res', id: frame.id, ok: true, result: { pid: process.pid, args } }));
    if (frame.method === 'daemon.stop') setTimeout(() => process.exit(0), 10);
  });
});
