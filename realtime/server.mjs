import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';

const scopes = new Set(['shopping', 'calendar', 'finance', 'family']);
const familyPattern = /^[0-9A-HJKMNP-TV-Z]{26}$/;

function matches(left, right) {
    const a = Buffer.from(left || '');
    const b = Buffer.from(right);
    return a.length === b.length && timingSafeEqual(a, b);
}

export function createGateway({ secret, origin }) {
    if (!secret || secret.length < 32 || !origin) throw new Error('Realtime configuration is incomplete.');
    const rooms = new Map();
    const wss = new WebSocketServer({ noServer: true, maxPayload: 2048 });
    const sign = (message) => createHmac('sha256', secret).update(message).digest('base64url');

    function authenticate(ticket) {
        if (typeof ticket !== 'string') return null;
        const [encoded, signature, extra] = ticket.split('.');
        if (!encoded || !signature || extra !== undefined || !matches(signature, sign(encoded))) return null;
        try {
            const grant = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
            const now = Math.floor(Date.now() / 1000);
            if (!familyPattern.test(grant.family) || !Array.isArray(grant.scopes) ||
                !Number.isInteger(grant.exp) || grant.exp < now || grant.exp > now + 30 ||
                !grant.scopes.every(scope => scopes.has(scope))) return null;
            return grant;
        } catch { return null; }
    }

    const server = createServer(async (req, res) => {
        if (req.url === '/health' && req.method === 'GET') return res.writeHead(204).end();
        if (req.url !== '/internal/publish' || req.method !== 'POST') return res.writeHead(404).end();
        if (!matches(req.headers['x-realtime-secret'], secret)) return res.writeHead(401).end();
        try {
            let input = '';
            for await (const chunk of req) {
                input += chunk;
                if (input.length > 1024) return res.writeHead(413).end();
            }
            const { family, scope } = JSON.parse(input);
            if (!familyPattern.test(family) || !scopes.has(scope)) return res.writeHead(422).end();
            const payload = JSON.stringify({ type: 'changed', scope });
            for (const ws of rooms.get(family) || []) {
                if (ws.readyState !== WebSocket.OPEN) continue;
                if (ws.bufferedAmount > 8192) { ws.terminate(); continue; }
                if (ws.scopes.includes(scope)) ws.send(payload);
                if (scope === 'family') ws.close(1000, 'Refresh access');
            }
            return res.writeHead(204).end();
        } catch { return res.writeHead(400).end(); }
    });

    server.on('upgrade', (req, socket, head) => {
        if (req.url !== '/realtime' || req.headers.origin !== origin || wss.clients.size >= 512) {
            socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            return;
        }
        wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
    });

    wss.on('connection', ws => {
        let family;
        let expiry;
        let alive = true;
        const deadline = setTimeout(() => ws.terminate(), 5000);
        ws.on('error', () => ws.terminate());
        ws.on('pong', () => { alive = true; });
        ws.once('message', raw => {
            clearTimeout(deadline);
            const grant = authenticate(raw.toString('utf8'));
            if (!grant) { ws.close(1008, 'Invalid ticket'); return; }
            family = grant.family;
            ws.scopes = grant.scopes;
            if (!rooms.has(family)) rooms.set(family, new Set());
            rooms.get(family).add(ws);
            expiry = setTimeout(() => ws.close(1000, 'Refresh access'), 300000);
            ws.send(JSON.stringify({ type: 'ready' }));
            ws.on('message', () => ws.close(1008, 'Read-only connection'));
        });
        ws.once('close', () => {
            clearTimeout(deadline);
            clearTimeout(expiry);
            const room = rooms.get(family);
            room?.delete(ws);
            if (room && !room.size) rooms.delete(family);
        });
        ws.checkHeartbeat = () => {
            if (!alive) { ws.terminate(); return; }
            alive = false;
            if (ws.readyState === WebSocket.OPEN) ws.ping();
        };
    });
    const heartbeat = setInterval(() => {
        for (const ws of wss.clients) ws.checkHeartbeat();
    }, 25000);
    heartbeat.unref();
    server.once('close', () => { clearInterval(heartbeat); wss.close(); });

    return { server, wss };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const server = process.env.REALTIME_SECRET
        ? createGateway({ secret: process.env.REALTIME_SECRET, origin: process.env.REALTIME_ORIGIN }).server
        : createServer((req, res) => res.writeHead(req.url === '/health' ? 204 : 503).end());
    server.listen(8080, '0.0.0.0');
}
