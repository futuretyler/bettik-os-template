import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withBrowserContext } from '../../home/browser.mjs';

test('personal browser checks launch once, isolate the run and release their context before the browser', async () => {
    const calls = [];
    const chromium = {
        async launch(...options) {
            assert.deepEqual(options, [], 'no shared user data directory');
            calls.push('launch');
            return {
                async newContext() {
                    calls.push('new');
                    return { close: async () => calls.push('context closed') };
                },
                async close() { calls.push('browser closed'); },
            };
        },
    };
    const result = await withBrowserContext(chromium, async context => {
        assert.ok(context.close);
        calls.push('check');
        return 42;
    });
    assert.equal(result, 42);
    assert.deepEqual(calls, ['launch', 'new', 'check', 'context closed', 'browser closed']);
});

test('failed setup, checks and context teardown still release the owned browser', async () => {
    for (const failure of ['setup', 'check', 'teardown']) {
        const calls = [];
        const step = name => {
            calls.push(name);
            if (name === failure) throw new Error(name);
        };
        const type = {
            async launch() {
                return {
                    async newContext() {
                        step('setup');
                        return { async close() { step('teardown'); } };
                    },
                    async close() { step('close'); },
                };
            },
        };
        await assert.rejects(withBrowserContext(type, async () => step('check')), { message: failure });
        assert.deepEqual(calls, failure === 'setup' ? ['setup', 'close'] : ['setup', 'check', 'teardown', 'close']);
    }
});
