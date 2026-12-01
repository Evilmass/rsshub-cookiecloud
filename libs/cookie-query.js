export const matchCookieDomain = (cookieDomain, queryDomain) => {
    if (typeof cookieDomain !== 'string' || typeof queryDomain !== 'string' || !queryDomain) {
        return false;
    }
    const normalizedCookie = cookieDomain.replace(/^\./, '').toLowerCase();
    const normalizedQuery = queryDomain.replace(/^\./, '').toLowerCase();
    return normalizedCookie === normalizedQuery || normalizedCookie.endsWith(`.${normalizedQuery}`);
};

export const isCookieExpired = (cookie, nowSeconds = Date.now() / 1000) => {
    const expires = cookie?.expirationDate;
    return typeof expires === 'number' && Number.isFinite(expires) && expires > 0 && expires <= nowSeconds;
};

export const createQueryCookie = (cookies, { nowSeconds = Date.now() / 1000 } = {}) => {
    return (query) => {
        let result;
        for (const cookieCloudItem of cookies) {
            if (!cookieCloudItem || !matchCookieDomain(cookieCloudItem.domain, query.domain)) {
                continue;
            }
            if (isCookieExpired(cookieCloudItem, nowSeconds)) {
                continue;
            }
            if (query.path !== undefined && (cookieCloudItem.path ?? '/') !== query.path) {
                continue;
            }
            if (typeof cookieCloudItem.value !== 'string' || cookieCloudItem.value.length === 0) {
                continue;
            }
            if (typeof query.name === 'string') {
                if (cookieCloudItem.name !== query.name) {
                    continue;
                }
                return cookieCloudItem.value;
            }
            if (Array.isArray(query.name) && !query.name.includes(cookieCloudItem.name)) {
                continue;
            }
            if (result === undefined) {
                result = {};
            }
            result[cookieCloudItem.name] = cookieCloudItem.value;
        }
        if (result === undefined) {
            return undefined;
        }
        return Object.entries(result).map(([k, v]) => `${k}=${v};`).join(' ');
    };
};

export const resolveCookieEnvs = (cookieMap, cookies, currentEnvs = {}, options = {}) => {
    const queryCookie = createQueryCookie(cookies, options);
    const newEnvs = {};
    for (const [key, queryList] of cookieMap) {
        for (const query of queryList) {
            const result = queryCookie(query);
            if (result === undefined) {
                continue;
            }

            let realKey = key;
            if (query.keyName !== undefined && typeof query.keyName === 'function') {
                realKey = query.keyName(queryCookie);
                if (!realKey) {
                    continue;
                }
            }
            if (currentEnvs[realKey] !== result) {
                newEnvs[realKey] = result;
                currentEnvs[realKey] = result;
            }
            if (query.keyName === undefined) {
                break;
            }
        }
    }
    return newEnvs;
};
