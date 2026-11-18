import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('AnyRouter maps only the session cookie to ANYROUTER_SESSION', async () => {
    const source = await readFile(new URL('../libs/cookies/anyrouter.js', import.meta.url), 'utf8');
    const { default: mapping } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
    assert.deepEqual(mapping, {
        ANYROUTER_SESSION: [{ domain: 'anyrouter.top', name: 'session' }],
    });
});
