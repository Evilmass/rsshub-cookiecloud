import crypto from 'node:crypto';
import { cookieMap } from './cookies.js';
import { CookieCloudConfig } from './config.js';
import { setConfig } from './set-config.js';
import { resolveCookieEnvs } from './cookie-query.js';

// interface CookieItem {
//     domain: string;
//     name: string;
//     value: string;
//     path: string;
//     expirationDate: number;
//     hostOnly: boolean;
//     httpOnly: boolean;
//     secure: boolean;
//     sameSite: string;
// }
//
// interface CookieData {
//     [key: string]: CookieItem[];
// }
//
// interface DecryptedData {
//     cookie_data: CookieData;
//     local_storage_data: Record<string, any>;
// }

const _envs = process.env;
const OPENSSL_SALTED_HEADER = Buffer.from('Salted__', 'ascii');

const deriveCookieCloudPassphrase = (uuid, password) =>
    crypto.createHash('md5').update(`${uuid}-${password}`).digest('hex').substring(0, 16);

const decryptAes128CbcFixed = (encrypted, passphrase) => {
    const key = Buffer.from(passphrase, 'utf8');
    const iv = Buffer.alloc(16, 0);
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
    const plaintext = Buffer.concat([decipher.update(Buffer.from(encrypted, 'base64')), decipher.final()]);
    return JSON.parse(plaintext.toString('utf8'));
};

const decryptLegacyOpenSsl = (encrypted, passphrase) => {
    const rawData = Buffer.from(encrypted, 'base64');
    if (rawData.length < 16 || !rawData.subarray(0, 8).equals(OPENSSL_SALTED_HEADER)) {
        throw new Error('Invalid CookieCloud encrypted payload: missing OpenSSL Salted__ header');
    }

    const salt = rawData.subarray(8, 16);
    const ciphertext = rawData.subarray(16);
    const passphraseBuf = Buffer.from(passphrase, 'utf8');

    // OpenSSL EVP_BytesToKey (MD5, 1 iteration) -> 32-byte key + 16-byte IV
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
    const key = keyIv.subarray(0, 32);
    const iv = keyIv.subarray(32, 48);

    const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(plaintext.toString('utf8'));
};

export const cookieDecrypt = (uuid, encrypted, password, cryptoType = 'legacy') => {
    const passphrase = deriveCookieCloudPassphrase(uuid, password);
    if (cryptoType === 'aes-128-cbc-fixed') {
        return decryptAes128CbcFixed(encrypted, passphrase);
    }
    return decryptLegacyOpenSsl(encrypted, passphrase);
};

export const normalizeCookieData = (cookieData) => {
    const cookies = [];
    if (!cookieData || typeof cookieData !== 'object') {
        return cookies;
    }
    for (const key of Object.keys(cookieData)) {
        const list = cookieData[key];
        if (!Array.isArray(list)) {
            continue;
        }
        for (const item of list) {
            if (!item || typeof item !== 'object') {
                continue;
            }
            cookies.push(item.sameSite === 'unspecified' ? { ...item, sameSite: 'Lax' } : item);
        }
    }
    return cookies;
};

export const fetchCloudCookies = async (config = CookieCloudConfig, fetchImpl = fetch) => {
    if (!config) {
        throw new Error('CookieCloud config is not set');
    }
    const baseHost = config.host.replace(/\/+$/, '');
    const url = `${baseHost}/get/${encodeURIComponent(config.uuid)}`;
    const response = await fetchImpl(url);
    if (!response.ok) {
        throw new Error(`CookieCloud request failed with status ${response.status}`);
    }

    const json = await response.json();
    if (!json || typeof json !== 'object') {
        return [];
    }

    if (typeof json.encrypted === 'string' && json.encrypted.length > 0) {
        const decrypted = cookieDecrypt(config.uuid, json.encrypted, config.password, json.crypto_type);
        return normalizeCookieData(decrypted?.cookie_data);
    }

    if (json.cookie_data && typeof json.cookie_data === 'object') {
        return normalizeCookieData(json.cookie_data);
    }

    return [];
};

export const fetchResolvedCookies = async ({
    config = CookieCloudConfig,
    map = cookieMap,
    fetchImpl = fetch,
    nowSeconds,
} = {}) => {
    const cookies = await fetchCloudCookies(config, fetchImpl);
    const envs = resolveCookieEnvs(map, cookies, {}, nowSeconds !== undefined ? { nowSeconds } : {});
    return { cookies, envs };
};

const cloudCookie = async () => {
    let cookies = [];
    try {
        cookies = await fetchCloudCookies(CookieCloudConfig);
    } catch (error) {
        console.log('[CookieCloud] error during update: ', error);
        return;
    }

    const newEnvs = resolveCookieEnvs(cookieMap, cookies, _envs);
    if (Object.keys(newEnvs).length > 0) {
        if (CookieCloudConfig.debug) {
            console.log('[CookieCloud] start updating: ' + JSON.stringify(newEnvs));
        }
        setConfig(newEnvs);
        console.log('[CookieCloud] update success: ' + Object.keys(newEnvs).join(', '));
    } else if (CookieCloudConfig.debug) {
        console.log('[CookieCloud] nothing to update.');
    }
};

export const createCookieCloudSyncJob = async (once) => {
    await cloudCookie();
    if (!once) {
        setInterval(async () => await cloudCookie(), CookieCloudConfig.interval);
    }
};
