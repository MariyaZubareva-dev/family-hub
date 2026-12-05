import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { createGateway } from './server.mjs';

const origin = 'https://teamportal.ru';
const secret = 'a-test-secret-longer-than-thirty-two-characters';
const family = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const other = '01ARZ3NDEKTSV4RRFFQ69G5FAW';

function ticket(room, scopes = ['family', 'shopping']) {
    const payload = Buffer.from(JSON.stringify({
        family: room, scopes, exp: Math.floor(Date.now() / 1000) + 25,
    })).toString('base64url');
    return payload + '.' + createHmac('sha256', secret).update(payload).digest('base64url');
}

test('gateway authenticates tickets and delivers only authorized family signals', async (t) => {
    const { server, wss } = createGateway({ secret, origin });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = '127.0.0.1:' + server.address().port;
    t.after(() => {
        for (const ws of wss.clients) ws.terminate();
        server.close();
    });

    const connect = async (grant) => {
        const ws = new WebSocket('ws://' + address + '/realtime', { origin });
        await once(ws, 'open');
        const ready = once(ws, 'message');
        ws.send(grant);
        assert.deepEqual(JSON.parse((await ready)[0]), { type: 'ready' });
        return ws;
    };
    const bad = new WebSocket('ws://' + address + '/realtime', { origin });
    await once(bad, 'open');
    const rejected = once(bad, 'close');
    bad.send(ticket(family) + 'tampered');
    assert.equal((await rejected)[0], 1008);

    const shopping = await connect(ticket(family));
    const restricted = await connect(ticket(family, ['family']));
    const anotherFamily = await connect(ticket(other));
    const unexpected = [];
    restricted.on('message', raw => unexpected.push(JSON.parse(raw)));
    anotherFamily.on('message', raw => unexpected.push(JSON.parse(raw)));

    const publish = (scope, providedSecret = secret) => fetch('http://' + address + '/internal/publish', {
        method: 'POST',
        headers: { 'x-realtime-secret': providedSecret, 'content-type': 'application/json' },
        body: JSON.stringify({ family, scope }),
    });

    assert.equal((await publish('shopping', 'invalid')).status, 401);
    const changed = once(shopping, 'message');
    assert.equal((await publish('shopping')).status, 204);
    assert.deepEqual(JSON.parse((await changed)[0]), { type: 'changed', scope: 'shopping' });
    const close = once(restricted, 'close');
    assert.equal((await publish('family')).status, 204);
    await close;
    assert.deepEqual(unexpected, [{ type: 'changed', scope: 'family' }]);
    assert.equal(anotherFamily.readyState, WebSocket.OPEN);
});
