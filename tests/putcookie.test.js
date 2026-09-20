import assert from 'node:assert/strict';
import test from 'node:test';

import worker from '../src/index.js';

function setup() {
    const writes = new Map();
    const env = {
        AUTH_SECRET: 'test-admin-secret',
        AUTH_ENABLED: 'false',
        METING_COOKIE_KV: {
            async get(key) { return writes.get(key) ?? null; },
            async put(key, value) { writes.set(key, value); },
        },
    };
    return {
        writes,
        request({ method = 'POST', body = '{"MUSIC_U":"new-cookie"}', headers = {}, query = '' } = {}) {
            return worker.fetch(new Request(`https://worker.test/api/putcookie${query}`, {
                method,
                headers: {
                    Authorization: 'Bearer test-admin-secret',
                    'Content-Type': 'application/json',
                    ...headers,
                },
                ...(method === 'POST' ? { body } : {}),
            }), env, { waitUntil() { } });
        },
    };
}

test('POST JSON 写入 Cookie 和元信息，保留特殊字符且响应脱敏', async () => {
    const { request, writes } = setup();
    const cookie = 'new+cookie/with=padding==';
    const response = await request({
        body: JSON.stringify({ MUSIC_U: cookie }),
        query: '?MUSIC_U=ignored-query-cookie',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
    assert.equal(response.status, 200);
    assert.equal(writes.get('NETEASE_COOKIE'), `MUSIC_U=${cookie}`);
    const metadata = JSON.parse(writes.get('NETEASE_COOKIE_META'));
    assert.equal(metadata.source, 'manual_put_cookie');
    assert.equal(metadata.path, '/api/putcookie');
    assert.deepEqual(metadata.storedCookieNames, ['MUSIC_U']);
    const text = await response.text();
    assert.equal(JSON.parse(text).ok, true);
    assert.ok(!text.includes(cookie));
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
});

test('JSON 支持小写 music_u 字段', async () => {
    const { request, writes } = setup();
    assert.equal((await request({ body: '{"music_u":"lowercase-cookie"}' })).status, 200);
    assert.equal(writes.get('NETEASE_COOKIE'), 'MUSIC_U=lowercase-cookie');
});

test('GET 写入被拒绝，预检只允许 POST 和 OPTIONS', async () => {
    const { request, writes } = setup();
    const response = await request({ method: 'GET', query: '?MUSIC_U=old-style-cookie' });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('Allow'), 'POST, OPTIONS');
    const preflight = await request({ method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), 'POST, OPTIONS');
    assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /Authorization/);
    assert.equal(writes.size, 0);
});

test('即使关闭音乐接口鉴权，写入仍需要正确 Bearer Token', async () => {
    const { request, writes } = setup();
    for (const authorization of ['', 'Bearer wrong-secret']) {
        const response = await request({ headers: { Authorization: authorization } });
        assert.equal(response.status, 401);
    }
    assert.equal(writes.size, 0);
});

test('错误 Content-Type 被拒绝且不写 KV', async () => {
    const { request, writes } = setup();
    assert.equal((await request({ headers: { 'Content-Type': 'text/plain' } })).status, 415);
    assert.equal(writes.size, 0);
});

test('非法 JSON 或 Cookie 返回 400，查询参数不能代替正文', async () => {
    const { request, writes } = setup();
    for (const body of [
        '', '{', 'null', '[]', '"cookie"', '{}',
        '{"MUSIC_U":123}', '{"MUSIC_U":{}}', '{"MUSIC_U":null}',
        '{"MUSIC_U":"   "}',
        JSON.stringify({ MUSIC_U: 'cookie;other=value' }),
        JSON.stringify({ MUSIC_U: 'cookie\r\ninjected' }),
        JSON.stringify({ MUSIC_U: 'a'.repeat(4097) }),
    ]) {
        const response = await request({ body, query: '?MUSIC_U=query-must-not-be-used' });
        assert.equal(response.status, 400);
        assert.equal(response.headers.get('Cache-Control'), 'no-store');
        assert.equal(writes.size, 0);
    }
});
