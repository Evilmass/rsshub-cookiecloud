import crypto from 'node:crypto';
import http from 'node:http';
import { fetchResolvedCookies } from './cookie-cloud.js';

const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest();

const isAuthorized = (req, apiToken) => {
    if (!apiToken) {
        return true;
    }

    let provided = '';
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && /^bearer\s+/i.test(authHeader)) {
        provided = authHeader.replace(/^bearer\s+/i, '').trim();
    } else if (typeof req.headers['x-api-token'] === 'string') {
        provided = req.headers['x-api-token'].trim();
    }

    if (!provided) {
        return false;
    }

    return crypto.timingSafeEqual(sha256(provided), sha256(apiToken));
};

const sendJson = (res, statusCode, payload, extraHeaders = {}) => {
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(body),
        ...extraHeaders,
    });
    res.end(body);
};

const sendText = (res, statusCode, text, extraHeaders = {}) => {
    const body = String(text);
    res.writeHead(statusCode, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(body),
        ...extraHeaders,
    });
    res.end(body);
};

const diffChangedKeys = (prevEnvs, nextEnvs) => {
    const allKeys = new Set([...Object.keys(prevEnvs), ...Object.keys(nextEnvs)]);
    const changed = [];
    for (const key of allKeys) {
        if (prevEnvs[key] !== nextEnvs[key]) {
            changed.push(key);
        }
    }
    return changed;
};

const shouldRefresh = (searchParams) => {
    const refresh = searchParams.get('refresh') ?? searchParams.get('remote');
    return refresh !== null && refresh !== '' && refresh !== '0' && refresh !== 'false';
};

export const createStandaloneService = ({
    cookieCloudConfig,
    standaloneConfig,
    cookieMap,
    fetchImpl = fetch,
    logger = console,
    now = () => Date.now(),
}) => {
    const state = {
        envs: {},
        syncedAt: null,
        lastError: null,
        inFlight: null,
    };

    const syncNow = async () => {
        if (state.inFlight) {
            return state.inFlight;
        }

        state.inFlight = (async () => {
            try {
                const { envs } = await fetchResolvedCookies({
                    config: cookieCloudConfig,
                    map: cookieMap,
                    fetchImpl,
                    nowSeconds: now() / 1000,
                });

                const changedKeys = diffChangedKeys(state.envs, envs);
                state.envs = envs;
                state.syncedAt = new Date(now()).toISOString();
                state.lastError = null;

                const keys = Object.keys(envs);
                if (changedKeys.length > 0) {
                    if (cookieCloudConfig.debug) {
                        logger.log(`[CookieCloud] synced values: ${JSON.stringify(envs)}`);
                    }
                    logger.log(`[CookieCloud] sync success (${keys.length} keys, changed: ${changedKeys.join(', ')})`);
                } else if (cookieCloudConfig.debug) {
                    logger.log(`[CookieCloud] sync complete (${keys.length} keys, no changes)`);
                }

                return {
                    ok: true,
                    syncedAt: state.syncedAt,
                    keys,
                    changedKeys,
                };
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                state.lastError = message;
                logger.error(`[CookieCloud] sync failed: ${message}`);
                return {
                    ok: false,
                    error: message,
                    syncedAt: state.syncedAt,
                };
            } finally {
                state.inFlight = null;
            }
        })();

        return state.inFlight;
    };

    const server = http.createServer(async (req, res) => {
        try {
            const method = (req.method || 'GET').toUpperCase();
            const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
            const pathname = parsedUrl.pathname.replace(/\/+$/, '') || '/';

            if (pathname === '/health') {
                if (method !== 'GET') {
                    return sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'GET' });
                }
                const status = state.lastError ? 'degraded' : state.syncedAt ? 'ok' : 'waiting';
                return sendJson(res, 200, {
                    status,
                    syncedAt: state.syncedAt,
                    keyCount: Object.keys(state.envs).length,
                    hasError: Boolean(state.lastError),
                });
            }

            if (!isAuthorized(req, standaloneConfig.apiToken)) {
                return sendJson(res, 401, { error: 'Unauthorized' });
            }

            if (pathname === '/sync') {
                if (method !== 'POST') {
                    return sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'POST' });
                }
                const result = await syncNow();
                return sendJson(res, result.ok ? 200 : 502, result);
            }

            if (pathname === '/cookies') {
                if (method !== 'GET') {
                    return sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'GET' });
                }
                if (shouldRefresh(parsedUrl.searchParams)) {
                    const result = await syncNow();
                    if (!result.ok && !state.syncedAt) {
                        return sendJson(res, 502, { error: result.error });
                    }
                }
                return sendJson(res, 200, {
                    syncedAt: state.syncedAt,
                    cookies: { ...state.envs },
                });
            }

            if (pathname.startsWith('/cookies/')) {
                if (method !== 'GET') {
                    return sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'GET' });
                }
                const rawKey = pathname.slice('/cookies/'.length);
                if (!rawKey || rawKey.includes('/')) {
                    return sendJson(res, 404, { error: 'Not found' });
                }

                let key;
                try {
                    key = decodeURIComponent(rawKey);
                } catch {
                    return sendJson(res, 400, { error: 'Invalid cookie key encoding' });
                }

                if (shouldRefresh(parsedUrl.searchParams)) {
                    const result = await syncNow();
                    if (!result.ok && !state.syncedAt) {
                        return sendJson(res, 502, { error: result.error });
                    }
                }

                if (!Object.prototype.hasOwnProperty.call(state.envs, key)) {
                    return sendJson(res, 404, { error: 'Not found', key });
                }

                const value = state.envs[key];
                if (parsedUrl.searchParams.get('format') === 'text') {
                    return sendText(res, 200, value);
                }

                return sendJson(res, 200, {
                    key,
                    value,
                    syncedAt: state.syncedAt,
                });
            }

            return sendJson(res, 404, { error: 'Not found' });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            logger.error(`[CookieCloud] unhandled HTTP error: ${message}`);
            return sendJson(res, 500, { error: 'Internal server error' });
        }
    });

    return {
        server,
        syncNow,
        getState: () => ({
            envs: { ...state.envs },
            syncedAt: state.syncedAt,
            lastError: state.lastError,
        }),
    };
};
