import { loadCookieCloudConfig, loadStandaloneConfig } from './libs/config.js';
import { cookieMap } from './libs/cookies.js';
import { createStandaloneService } from './libs/standalone-server.js';

const cookieCloudConfig = loadCookieCloudConfig();
if (!cookieCloudConfig) {
    console.error('[CookieCloud] Missing required env vars: COOKIE_CLOUD_HOST, COOKIE_CLOUD_UUID, COOKIE_CLOUD_PASSWORD');
    process.exit(1);
}

const standaloneConfig = loadStandaloneConfig();
if (!standaloneConfig.apiToken) {
    console.warn('[CookieCloud] WARNING: SYNC_API_TOKEN is empty; HTTP API endpoints are unprotected.');
}

const { server, syncNow } = createStandaloneService({
    cookieCloudConfig,
    standaloneConfig,
    cookieMap,
});

let timer = null;

server.listen(standaloneConfig.port, standaloneConfig.host, async () => {
    console.log(
        `[CookieCloud] Standalone HTTP API listening on http://${standaloneConfig.host}:${standaloneConfig.port} (rules: ${cookieMap.size}, interval: ${cookieCloudConfig.interval / 1000}s)`
    );
    await syncNow();
    timer = setInterval(() => {
        void syncNow();
    }, cookieCloudConfig.interval);
});

const shutdown = (signal) => {
    console.log(`[CookieCloud] Received ${signal}, shutting down...`);
    if (timer) {
        clearInterval(timer);
        timer = null;
    }
    server.close(() => {
        process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
