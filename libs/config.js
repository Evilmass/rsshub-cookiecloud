export const loadCookieCloudConfig = (env = process.env) => {
    const rawHost = env.COOKIE_CLOUD_HOST || env.COOKIE_CLOUD_URL || '';
    const host = rawHost.trim().replace(/\/+$/, '');
    const uuid = (env.COOKIE_CLOUD_UUID || '').trim();
    const password = env.COOKIE_CLOUD_PASSWORD || '';

    if (!host || !uuid || !password) {
        return undefined;
    }

    const intervalSeconds = Number('COOKIE_CLOUD_INTERVAL' in env ? env.COOKIE_CLOUD_INTERVAL : '3600') || 3600;
    return {
        host,
        uuid,
        password,
        interval: Math.max(intervalSeconds, 1) * 1000,
        debug: 'COOKIE_CLOUD_DEBUG' in env ? env.COOKIE_CLOUD_DEBUG === 'true' : false,
    };
};

export const loadStandaloneConfig = (env = process.env) => {
    const parsedPort = Number(env.SYNC_PORT ?? 8089);
    const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 8089;
    return {
        host: (env.SYNC_HOST || '0.0.0.0').trim(),
        port,
        apiToken: (env.SYNC_API_TOKEN || '').trim(),
    };
};

export const CookieCloudConfig = loadCookieCloudConfig();
