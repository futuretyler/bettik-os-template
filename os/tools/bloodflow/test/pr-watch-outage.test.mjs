// The workflow here pauses for one second, one time, so the test does not need an hour. All else is the real file.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { flows, github, messages, pullRequest, root, run } from './world.mjs';

let source = readFileSync(new URL('../workflows/pr-watch.blood', import.meta.url), 'utf8');
for (const [was, is] of [['const PAUSE: u64 = 600', 'const PAUSE: u64 = 1'], ['const PAUSES: u64 = 6', 'const PAUSES: u64 = 1']]) {
    assert.ok(source.includes(was));
    source = source.replace(was, is);
}
writeFileSync(join(root, 'pr-watch.blood'), source);
assert.equal(flows('add', 'pr-watch', '--file', join(root, 'pr-watch.blood')).code, 0);
assert.equal(flows('approve', 'pr-watch', '--version', '1').code, 0);
// bloodflow stops a long wait when the computer slept in it. The file `slept` makes the next read of GitHub end its wait in the same way.
const gh = join(root, 'bin/gh'), slept = join(root, 'slept');
writeFileSync(gh, readFileSync(gh, 'utf8').replace('\n', `\nif [ "$2" = graphql ] && [ -e '${slept}' ]; then rm '${slept}'; kill -9 $PPID; exit 1; fi\n`));

test('a wait that is stopped again and again does not end the watch, and a long outage ends it with a message', async () => {
    const { number } = pullRequest('one', { 'app.txt': 'two\n' }, { isDraft: true });
    const { id } = run('pr-watch', { pr: number }, '--detach');
    const now = () => flows('inspect', id).out.run;
    const until = async (what, ready) => {
        for (let tries = 0; !ready(now()); tries++) {
            assert.ok(tries < 150 && (what === 'the end' || now().status === 'running'), `This did not come: ${what}. ${now().detail}`);
            await delay(50);
        }
    };
    const waits = ({ steps }) => steps.at(-1)?.name === 'wait-for-change' && steps.at(-2)?.name === 'read-time';
    try {
        for (const time of ['first', 'second', 'third']) {
            await until(`the ${time} long wait`, waits);
            if (time === 'third') break;
            writeFileSync(slept, '');
            await until(`the ${time} stop`, () => !existsSync(slept));
            await until(`the ${time} pause`, ({ steps }) => steps.at(-1)?.name === 'wait-for-github' || steps.at(-2)?.name === 'wait-for-github');
        }
        github((state) => state.pulls.pop());
        await until('the end', ({ status }) => status !== 'running');
    } finally { flows('cancel', id); }
    assert.equal(now().status, 'failed');
    assert.equal(messages().length, 1);
    assert.match(messages()[0], /^WATCH FAILED \| demo#1 \| nobody watches it now\nRun: `.*`\nReason: GitHub could not be read for an hour\. .*no pull request 1/);
});

test('a wrong number ends the watch at the first read', () => {
    const { status, steps } = run('pr-watch', { pr: 99 });
    assert.equal(status, 'failed');
    assert.ok(!steps.some(({ name }) => name === 'wait-for-github'));
    assert.match(messages().at(-1), /^WATCH FAILED \| demo#99 \|[^]*no pull request 99/);
});
