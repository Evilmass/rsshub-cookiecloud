import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const importLocalEsm = async (relativePath) => {
    const source = await readFile(new URL(relativePath, import.meta.url), 'utf8');
    return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
};

const { default: anyrouterMapping } = await importLocalEsm('../libs/cookies/anyrouter.js');
const { createQueryCookie, resolveCookieEnvs } = await importLocalEsm('../libs/cookie-query.js');

const NOW = 1_796_100_000;

const sampleAnyrouterCookies = () => [
    {
        domain: 'anyrouter.top',
        name: 'new_api_refresh',
        value: 'sid-uuid.refresh-secret',
        path: '/api/user/auth',
        expirationDate: NOW + 86400 * 28,
        httpOnly: true,
    },
    {
        domain: 'anyrouter.top',
        name: 'session',
        value: 'legacy-gin-session',
        path: '/',
        expirationDate: NOW + 86400 * 14,
        httpOnly: true,
    },
    {
        domain: 'anyrouter.top',
        name: 'new_api_has_session',
        value: '1',
        path: '/',
        expirationDate: NOW + 86400 * 28,
        httpOnly: false,
    },
    {
        domain: 'anyrouter.top',
        name: 'acw_tc',
        value: 'waf-acw-tc',
        path: '/',
        expirationDate: NOW + 1800,
    },
    {
        domain: 'anyrouter.top',
        name: 'cdn_sec_tc',
        value: 'waf-cdn-sec-tc',
        path: '/',
        expirationDate: NOW + 1800,
    },
    {
        domain: 'anyrouter.top',
        name: 'acw_sc__v2',
        value: 'waf-acw-sc-v2',
        path: '/',
        expirationDate: NOW + 1800,
    },
];

test('AnyRouter maps session, refresh token, and auth cookies', () => {
    assert.deepEqual(anyrouterMapping, {
        ANYROUTER_SESSION: [{ domain: 'anyrouter.top', name: 'session', path: '/' }],
        ANYROUTER_REFRESH_TOKEN: [{ domain: 'anyrouter.top', name: 'new_api_refresh', path: '/api/user/auth' }],
        ANYROUTER_COOKIES: [{ domain: 'anyrouter.top', name: ['session', 'new_api_refresh', 'new_api_has_session'] }],
    });
});

test('AnyRouter resolves session, refresh token, and auth cookies while excluding WAF cookies', () => {
    const cookieMap = new Map(Object.entries(anyrouterMapping));
    const currentEnvs = {};
    const newEnvs = resolveCookieEnvs(cookieMap, sampleAnyrouterCookies(), currentEnvs, { nowSeconds: NOW });

    assert.deepEqual(newEnvs, {
        ANYROUTER_SESSION: 'legacy-gin-session',
        ANYROUTER_REFRESH_TOKEN: 'sid-uuid.refresh-secret',
        ANYROUTER_COOKIES: 'new_api_refresh=sid-uuid.refresh-secret; session=legacy-gin-session; new_api_has_session=1;',
    });
    assert.deepEqual(currentEnvs, newEnvs);

    // Second run with unchanged cookies should not emit updates.
    const repeatEnvs = resolveCookieEnvs(cookieMap, sampleAnyrouterCookies(), currentEnvs, { nowSeconds: NOW });
    assert.deepEqual(repeatEnvs, {});
});

test('Missing session cookie does not leak other cookies into ANYROUTER_SESSION', () => {
    const cookieMap = new Map(Object.entries(anyrouterMapping));
    const cookiesWithoutLegacySession = sampleAnyrouterCookies().filter((c) => c.name !== 'session');
    const currentEnvs = {};
    const newEnvs = resolveCookieEnvs(cookieMap, cookiesWithoutLegacySession, currentEnvs, { nowSeconds: NOW });

    assert.equal('ANYROUTER_SESSION' in newEnvs, false);
    assert.deepEqual(newEnvs, {
        ANYROUTER_REFRESH_TOKEN: 'sid-uuid.refresh-secret',
        ANYROUTER_COOKIES: 'new_api_refresh=sid-uuid.refresh-secret; new_api_has_session=1;',
    });
});

test('Path filtering enforces /api/user/auth for new_api_refresh and / for session', () => {
    const cookieMap = new Map(Object.entries(anyrouterMapping));
    const wrongPathCookies = [
        {
            domain: 'anyrouter.top',
            name: 'new_api_refresh',
            value: 'wrong-path-refresh',
            path: '/',
            expirationDate: NOW + 3600,
        },
        {
            domain: 'anyrouter.top',
            name: 'session',
            value: 'wrong-path-session',
            path: '/api',
            expirationDate: NOW + 3600,
        },
    ];
    const newEnvs = resolveCookieEnvs(cookieMap, wrongPathCookies, {}, { nowSeconds: NOW });

    assert.equal('ANYROUTER_REFRESH_TOKEN' in newEnvs, false);
    assert.equal('ANYROUTER_SESSION' in newEnvs, false);
    assert.equal(newEnvs.ANYROUTER_COOKIES, 'new_api_refresh=wrong-path-refresh; session=wrong-path-session;');
});

test('Expired cookies are ignored while session cookies without expirationDate still match', () => {
    const cookieMap = new Map(Object.entries(anyrouterMapping));
    const cookies = [
        {
            domain: 'anyrouter.top',
            name: 'new_api_refresh',
            value: 'expired-refresh',
            path: '/api/user/auth',
            expirationDate: NOW - 10,
        },
        {
            domain: 'anyrouter.top',
            name: 'session',
            value: 'session-without-expiry',
            path: '/',
        },
    ];
    const newEnvs = resolveCookieEnvs(cookieMap, cookies, {}, { nowSeconds: NOW });

    assert.deepEqual(newEnvs, {
        ANYROUTER_SESSION: 'session-without-expiry',
        ANYROUTER_COOKIES: 'session=session-without-expiry;',
    });
});

test('Domain matching rejects lookalike domains and accepts subdomains', () => {
    const queryCookie = createQueryCookie(
        [
            { domain: 'evil-anyrouter.top', name: 'new_api_refresh', value: 'bad', path: '/api/user/auth' },
            { domain: '.anyrouter.top', name: 'session', value: 'dot-domain', path: '/' },
        ],
        { nowSeconds: NOW }
    );

    assert.equal(queryCookie({ domain: 'anyrouter.top', name: 'new_api_refresh', path: '/api/user/auth' }), undefined);
    assert.equal(queryCookie({ domain: 'anyrouter.top', name: 'session', path: '/' }), 'dot-domain');
});

test('resolveCookieEnvs tries fallback rules and supports dynamic keyName', () => {
    const cookieMap = new Map([
        [
            'FALLBACK_KEY',
            [
                { domain: 'example.com', name: 'missing' },
                { domain: 'example.com', name: 'present' },
                { domain: 'example.com', name: 'later' },
            ],
        ],
        [
            'BILIBILI_COOKIE',
            [
                {
                    domain: 'bilibili.com',
                    keyName: (query) => `BILIBILI_COOKIE_${query({ domain: 'bilibili.com', name: 'DedeUserID' })}`,
                },
            ],
        ],
    ]);

    const cookies = [
        { domain: 'example.com', name: 'present', value: 'ok' },
        { domain: 'example.com', name: 'later', value: 'should-not-overwrite' },
        { domain: '.bilibili.com', name: 'DedeUserID', value: '12345' },
        { domain: '.bilibili.com', name: 'SESSDATA', value: 'abc' },
    ];

    const newEnvs = resolveCookieEnvs(cookieMap, cookies, {}, { nowSeconds: NOW });
    assert.deepEqual(newEnvs, {
        FALLBACK_KEY: 'ok',
        BILIBILI_COOKIE_12345: 'DedeUserID=12345; SESSDATA=abc;',
    });
});
