import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { cookieDecrypt, fetchResolvedCookies } from '../libs/cookie-cloud.js';
import { loadCookieCloudConfig, loadStandaloneConfig } from '../libs/config.js';
import { cookieMap } from '../libs/cookies.js';
import { createStandaloneService } from '../libs/standalone-server.js';

const NOW = 1_796_100_000;

const derivePassphrase = (uuid, password) =>
    crypto.createHash('md5').update(`${uuid}-${password}`).digest('hex').substring(0, 16);

const encryptLegacyOpenSsl = (payload, uuid, password, salt = crypto.randomBytes(8)) => {
    const passphraseBuf = Buffer.from(derivePassphrase(uuid, password), 'utf8');
    const derived = [];
    let derivedLen = 0;
    let prev = Buffer.alloc(0);
    while (derivedLen < 48) {
        const hash = crypto.createHash('md5');
        if (prev.length > 0) {
            hash.update(prev);
        }
        hash.update(passphraseBuf);
        hash.update(salt);
        prev = hash.digest();
        derived.push(prev);
        derivedLen += prev.length;
    }
    const keyIv = Buffer.concat(derived, derivedLen);
    const cipher = crypto.createCipheriv('aes-256-cbc', keyIv.subarray(0, 32), keyIv.subarray(32, 48));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
    return Buffer.concat([Buffer.from('Salted__', 'ascii'), salt, ciphertext]).toString('base64');
};

const encryptAes128CbcFixed = (payload, uuid, password) => {
    const key = Buffer.from(derivePassphrase(uuid, password), 'utf8');
    const iv = Buffer.alloc(16, 0);
    const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
    return ciphertext.toString('base64');
};

const samplePayload = () => ({
    cookie_data: {
        'anyrouter.top': [
            {
                domain: 'anyrouter.top',
                name: 'new_api_refresh',
                value: 'refresh-token-value',
                path: '/api/user/auth',
                expirationDate: NOW + 86400,
                sameSite: 'unspecified',
            },
            {
                domain: 'anyrouter.top',
                name: 'session',
                value: 'session-value',
                path: '/',
                expirationDate: NOW + 86400,
            },
        ],
    },
    local_storage_data: {},
});

test('cookieDecrypt decrypts legacy OpenSSL Salted__ payload using native node:crypto', () => {
    const uuid = 'test-uuid';
    const password = 'test-password';
    const payload = samplePayload();
    const encrypted = encryptLegacyOpenSsl(payload, uuid, password);

    const decrypted = cookieDecrypt(uuid, encrypted, password, 'legacy');
    assert.deepEqual(decrypted, payload);
});

test('cookieDecrypt decrypts aes-128-cbc-fixed payload using native node:crypto', () => {
    const uuid = 'test-uuid';
    const password = 'test-password';
    const payload = samplePayload();
    const encrypted = encryptAes128CbcFixed(payload, uuid, password);

    const decrypted = cookieDecrypt(uuid, encrypted, password, 'aes-128-cbc-fixed');
    assert.deepEqual(decrypted, payload);
});

test('cookieDecrypt rejects invalid legacy payload without Salted__ header', () => {
    assert.throws(
        () => cookieDecrypt('u', Buffer.from('not-salted-payload').toString('base64'), 'p', 'legacy'),
        /Salted__/
    );
});

test('loadCookieCloudConfig trims trailing slashes and supports COOKIE_CLOUD_URL fallback', () => {
    const config = loadCookieCloudConfig({
        COOKIE_CLOUD_URL: 'http://cookiecloud:8088///',
        COOKIE_CLOUD_UUID: 'u1',
        COOKIE_CLOUD_PASSWORD: 'p1',
        COOKIE_CLOUD_INTERVAL: '120',
    });
    assert.deepEqual(config, {
        host: 'http://cookiecloud:8088',
        uuid: 'u1',
        password: 'p1',
        interval: 120_000,
        debug: false,
    });
    assert.equal(loadCookieCloudConfig({ COOKIE_CLOUD_HOST: 'http://x' }), undefined);
});

test('loadStandaloneConfig parses port and token defaults', () => {
    assert.deepEqual(loadStandaloneConfig({}), {
        host: '0.0.0.0',
        port: 8089,
        apiToken: '',
    });
    assert.deepEqual(loadStandaloneConfig({ SYNC_HOST: '127.0.0.1', SYNC_PORT: '9000', SYNC_API_TOKEN: 'sec' }), {
        host: '127.0.0.1',
        port: 9000,
        apiToken: 'sec',
    });
});

test('fetchResolvedCookies loads real cookieMap and resolves encrypted CookieCloud payload', async () => {
    const uuid = 'u-sync';
    const password = 'p-sync';
    const encrypted = encryptLegacyOpenSsl(samplePayload(), uuid, password);
    let requestedUrl = '';

    const { envs } = await fetchResolvedCookies({
        config: { host: 'http://cookiecloud:8088/', uuid, password },
        map: cookieMap,
        nowSeconds: NOW,
        fetchImpl: async (url) => {
            requestedUrl = url;
            return {
                ok: true,
                status: 200,
                json: async () => ({ encrypted }),
            };
        },
    });

    assert.equal(requestedUrl, 'http://cookiecloud:8088/get/u-sync');
    assert.equal(envs.ANYROUTER_REFRESH_TOKEN, 'refresh-token-value');
    assert.equal(envs.ANYROUTER_SESSION, 'session-value');
    assert.equal(envs.ANYROUTER_COOKIES, 'new_api_refresh=refresh-token-value; session=session-value;');
});

test('standalone HTTP API enforces auth, serves JSON/text cookies, and handles manual sync & upstream errors', async (t) => {
    const uuid = 'api-uuid';
    const password = 'api-password';
    const token = 'super-secret-token';
    let upstreamMode = 'ok';
    let currentPayload = samplePayload();
    let fetchCount = 0;

    const { server } = createStandaloneService({
        cookieCloudConfig: { host: 'http://cookiecloud:8088', uuid, password, interval: 60_000, debug: false },
        standaloneConfig: { host: '127.0.0.1', port: 0, apiToken: token },
        cookieMap,
        logger: { log() {}, error() {}, warn() {} },
        now: () => NOW * 1000,
        fetchImpl: async () => {
            fetchCount += 1;
            if (upstreamMode === 'fail') {
                return { ok: false, status: 500, json: async () => ({}) };
            }
            const encrypted = encryptLegacyOpenSsl(currentPayload, uuid, password);
            return { ok: true, status: 200, json: async () => ({ encrypted }) };
        },
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));

    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. /health works without auth in waiting state
    const healthBefore = await fetch(`${baseUrl}/health`);
    assert.equal(healthBefore.status, 200);
    assert.deepEqual(await healthBefore.json(), {
        status: 'waiting',
        syncedAt: null,
        keyCount: 0,
        hasError: false,
    });

    // 2. Protected routes reject missing/wrong token
    assert.equal((await fetch(`${baseUrl}/cookies`)).status, 401);
    assert.equal(
        (await fetch(`${baseUrl}/cookies`, { headers: { Authorization: 'Bearer wrong' } })).status,
        401
    );

    // 3. POST /sync triggers sync with Bearer token
    const syncRes = await fetch(`${baseUrl}/sync`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(syncRes.status, 200);
    const syncBody = await syncRes.json();
    assert.equal(syncBody.ok, true);
    assert.ok(syncBody.keys.includes('ANYROUTER_REFRESH_TOKEN'));
    assert.ok(syncBody.changedKeys.includes('ANYROUTER_REFRESH_TOKEN'));

    // 4. GET /cookies via X-API-Token returns all cookies with no-store
    const allRes = await fetch(`${baseUrl}/cookies`, {
        headers: { 'X-API-Token': token },
    });
    assert.equal(allRes.status, 200);
    assert.equal(allRes.headers.get('cache-control'), 'no-store');
    const allBody = await allRes.json();
    assert.equal(allBody.cookies.ANYROUTER_REFRESH_TOKEN, 'refresh-token-value');

    // 5. GET /cookies/:key supports JSON and ?format=text
    const keyJsonRes = await fetch(`${baseUrl}/cookies/ANYROUTER_REFRESH_TOKEN`, {
        headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(keyJsonRes.status, 200);
    assert.equal((await keyJsonRes.json()).value, 'refresh-token-value');

    const keyTextRes = await fetch(`${baseUrl}/cookies/ANYROUTER_REFRESH_TOKEN?format=text`, {
        headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(keyTextRes.status, 200);
    assert.equal(await keyTextRes.text(), 'refresh-token-value');

    // 6. Missing key returns 404; wrong method returns 405
    assert.equal(
        (await fetch(`${baseUrl}/cookies/NON_EXISTENT`, { headers: { Authorization: `Bearer ${token}` } })).status,
        404
    );
    assert.equal(
        (await fetch(`${baseUrl}/sync`, { method: 'GET', headers: { Authorization: `Bearer ${token}` } })).status,
        405
    );

    // 7. ?refresh=1 fetches updated cookie immediately
    currentPayload = {
        cookie_data: {
            'anyrouter.top': [
                {
                    domain: 'anyrouter.top',
                    name: 'new_api_refresh',
                    value: 'rotated-refresh-token',
                    path: '/api/user/auth',
                    expirationDate: NOW + 86400,
                },
            ],
        },
    };
    const refreshedRes = await fetch(`${baseUrl}/cookies/ANYROUTER_REFRESH_TOKEN?refresh=1&format=text`, {
        headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(refreshedRes.status, 200);
    assert.equal(await refreshedRes.text(), 'rotated-refresh-token');
    assert.equal(fetchCount, 2);

    // 8. Upstream failure returns 502 on /sync, marks /health degraded, and preserves last cached cookies
    upstreamMode = 'fail';
    const failSyncRes = await fetch(`${baseUrl}/sync`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(failSyncRes.status, 502);

    const healthDegraded = await (await fetch(`${baseUrl}/health`)).json();
    assert.equal(healthDegraded.status, 'degraded');
    assert.equal(healthDegraded.hasError, true);
    assert.ok(healthDegraded.keyCount >= 1);

    const cachedAfterFail = await fetch(`${baseUrl}/cookies/ANYROUTER_REFRESH_TOKEN?format=text`, {
        headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(cachedAfterFail.status, 200);
    assert.equal(await cachedAfterFail.text(), 'rotated-refresh-token');
});
