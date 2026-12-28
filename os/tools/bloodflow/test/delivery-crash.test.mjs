import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { readBoard } from '../../home/dashboard.mjs';
import { startJob } from '../src/jobs.mjs';
import { bloodflow, client, command, configure, folder, here, home, lines, ok, root, runJudge } from './harness.mjs';

ok('add', 'judge', '--file', here('judge.blood'));
ok('approve', 'judge', '--version', '1');

test('a surviving sender keeps its retry until its receipt proves delivery', async t => {
    configure({ agents: { judge: client }, messages: { command: ['/usr/bin/false'] } });
    const { run } = runJudge('sunny', '--reply-to', 'original');
    const original = ok('inspect', run.id, '--step', '5').step;
    assert.equal(original.result.sent, false);
    assert.equal(ok('missed').messages[0].status, 'missed');

    const log = join(folder, 'sends'), release = join(folder, 'release'), done = join(folder, 'done');
    const send = `printf '%s\\n' "$(cat)" >> "$1"
        n=0; until test -f "$2"; do n=$((n+1)); test "$n" -lt 400 || exit 75; sleep 0.05; done
        touch "$3"`;
    configure({ messages: { command: ['/bin/sh', '-c', send, 'send', log, release, done] } });
    const db = new DatabaseSync(join(home, 'bloodflow.sqlite'), { readOnly: true });
    t.after(() => db.close());
    const retry = ['redeliver', run.id, '--step', '5'];
    const [cli, args, options] = command(retry);
    const driver = spawn(cli, args, { ...options, stdio: 'ignore' });
    const closed = once(driver, 'close');
    try {
        try {
            await t.waitFor(() => assert.equal(lines(log).length, 1), { timeout: 10_000 });
            assert.equal(bloodflow(...retry).error.reason, 'busy');
            assert.equal(bloodflow(...retry, '--confirm-sent').error.reason, 'busy');
        } finally {
            driver.kill('SIGKILL');
            await closed;
        }
        const { messages } = ok('missed');
        assert.equal(messages[0].status, 'sending');
        assert.equal(messages[0].attempts, 1);
        assert.doesNotMatch(ok('inspect', run.id).next.join(' '), /redeliver/);
        assert.deepEqual(readBoard(db, []).missed, messages);
        assert.equal(bloodflow(...retry, '--confirm-unsent').error.reason, 'busy');
    } finally {
        writeFileSync(release, '');
        if (existsSync(log)) await t.waitFor(() => assert.ok(existsSync(done)));
    }
    await t.waitFor(() => assert.deepEqual(ok('missed').messages, []));
    assert.deepEqual(readBoard(db, []).missed, []);
    assert.equal(ok(...retry).outcome, 'already_sent');
    assert.deepEqual(lines(log).map(line => JSON.parse(line)), [{ to: 'original', text: original.request.text, retry: true }]);
    assert.deepEqual(ok('inspect', run.id, '--step', '5').step, original);
});

test('a retry started by the previous runtime stays busy across a home path alias', async t => {
    const alias = join(root, 'alternate');
    symlinkSync(home, alias);
    configure({ agents: { judge: client }, messages: { command: ['/usr/bin/false'] } });
    const { run } = runJudge('sunny', '--reply-to', 'original');
    const db = new DatabaseSync(join(home, 'bloodflow.sqlite'));
    t.after(() => db.close());
    db.prepare("INSERT INTO deliveries VALUES (?,4,1,'sending',999999,'2001-01-01T00:00:00.000Z')").run(run.id);
    const path = join(alias, 'jobs', `deliver-${run.id}-4`), gate = join(folder, 'legacy-release');
    startJob(path, { program: '/bin/sh', args: ['-c', 'n=0; until test -f "$1"; do n=$((n+1)); test "$n" -lt 200 || exit 75; sleep 0.05; done', 'send', gate], stdin: '' });
    try {
        await t.waitFor(() => assert.ok(existsSync(join(path, 'pid'))));
        assert.equal(ok('inspect', run.id).run.missed[0].status, 'sending');
        assert.equal(bloodflow('redeliver', run.id, '--step', '5', '--confirm-unsent').error.reason, 'busy');
    } finally {
        writeFileSync(gate, '');
        await t.waitFor(() => assert.ok(existsSync(join(path, 'code'))));
    }
    assert.deepEqual(ok('inspect', run.id).run.missed, []);
});
