import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { cancelRun, isDriver } from '../src/engine.mjs';
import { finishJob, startJob } from '../src/jobs.mjs';
import { openStore } from '../src/store.mjs';
import { bloodflow, command, folder, here, home, lines, ok } from './harness.mjs';

ok('add', 'patience', '--file', here('patience.blood'));
ok('approve', 'patience', '--version', '1');

test('a command goes on when bloodflow is killed, and resume uses its result', async () => {
    const [cli, args, options] = command(['run', 'patience', '--data', JSON.stringify({ folder, seconds: '2' })]);
    const driver = spawn(cli, args, { ...options, stdio: 'ignore' });
    while (lines(join(folder, 'starts.txt')).length < 1) await delay(50);
    driver.kill('SIGKILL');
    await delay(200);
    const { runs: [run] } = ok('list', 'patience');
    assert.equal(run.status, 'interrupted');
    const { run: waiting } = ok('resume', run.id);
    assert.equal(waiting.status, 'waiting');
    assert.equal(waiting.detail, 'Is that all?');
    const { run: done } = ok('answer', run.id, '--step', '3', '--value', 'yes');
    assert.deepEqual(done.output, { said: 'slept', answer: 'yes' });
    assert.equal(lines(join(folder, 'starts.txt')).length, 1, 'the command ran one time');
});

test('a command that was killed too is not done again without --force', async () => {
    const before = lines(join(folder, 'starts.txt')).length;
    const { run } = ok('run', 'patience', '--data', JSON.stringify({ folder, seconds: '3' }), '--detach');
    assert.equal(run.status, 'running', 'the run has its driver before the command ends');
    while (lines(join(folder, 'starts.txt')).length === before) await delay(50);
    assert.equal(bloodflow('resume', run.id).error.reason, 'busy');
    spawnSync('/usr/bin/pkill', ['-9', '-f', run.id]);
    const stuck = bloodflow('resume', run.id);
    assert.equal(stuck.code, 1);
    assert.match(stuck.out.run.detail, /nobody knows whether the step was done/);
    assert.equal(lines(join(folder, 'starts.txt')).length, before + 1);
    assert.equal(ok('resume', run.id, '--force').run.status, 'waiting');
    assert.equal(lines(join(folder, 'starts.txt')).length, before + 2);
    assert.deepEqual(ok('try', 'patience', '--version', '1', '--limit', '10').trials.map((trial) => trial.sameResult), [true], 'only a run that ended can be tried');
});

test('a run can go on or end when a process of the system has the number of its old job', {
    skip: process.platform !== 'darwin' && 'Requires macOS root-owned logd',
}, async () => {
    // A restart of the computer gives the old numbers to new processes. logd belongs to root, so we cannot signal it.
    const [number] = spawnSync('/usr/bin/pgrep', ['-u', 'root', '-x', 'logd'], { encoding: 'utf8' }).stdout.split('\n');
    assert.throws(() => process.kill(Number(number), 0), { code: 'EPERM' });
    const before = lines(join(folder, 'starts.txt')).length;
    const { run } = ok('run', 'patience', '--data', JSON.stringify({ folder, seconds: '3' }), '--detach');
    while (lines(join(folder, 'starts.txt')).length === before) await delay(50);
    spawnSync('/usr/bin/pkill', ['-9', '-f', run.id]);
    writeFileSync(join(home, 'jobs', `${run.id}-1`, 'pid'), number);
    const { out, error } = bloodflow('resume', run.id);
    assert.match(out?.run.detail ?? error.message, /nobody knows whether the step was done/);
    assert.equal(ok('cancel', run.id).run.status, 'failed');
});

test('the time that the computer sleeps does not count for a program', async (t) => {
    const job = join(folder, 'job'), seconds = (count) => ({ program: '/bin/sleep', args: [count], stdin: '' });
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const after = async (time) => {
        const done = finishJob(job, Date.now() + 5000);
        await delay(300);
        t.mock.timers.setTime(Date.now() + time);
        return (await done).code;
    };
    startJob(job, seconds('1'));
    assert.equal(await after(3_600_000), 0);
    startJob(job, seconds('9'));
    assert.equal(await after(6000), 124, 'without a sleep the limit counts');
    startJob(job, seconds('9'));
    const back = after(-3_600_000);
    await delay(700);
    t.mock.timers.setTime(Date.now() + 6000);
    assert.equal(await back, 124, 'a clock that goes back gives no more time');
});

test('a sleep of a month does not end at once', async () => {
    const { run } = ok('run', 'patience', '--data', JSON.stringify({ folder, seconds: '0', rest: 30 * 24 * 3600 }), '--detach');
    while (ok('inspect', run.id).run.steps.length < 2) await delay(50);
    await delay(500);
    assert.equal(ok('inspect', run.id).run.status, 'running');
    spawnSync('/usr/bin/pkill', ['-9', '-f', run.id]);
    assert.equal(ok('inspect', run.id).run.status, 'interrupted');
});

test('cancel ends a run and the program of its open step', async () => {
    const before = lines(join(folder, 'starts.txt')).length;
    const { run } = ok('run', 'patience', '--data', JSON.stringify({ folder, seconds: '31.4159' }), '--detach');
    while (lines(join(folder, 'starts.txt')).length === before) await delay(50);
    const { run: ended } = ok('cancel', run.id);
    assert.deepEqual([ended.status, ended.detail], ['failed', 'A person cancelled the run.']);
    assert.equal(spawnSync('/usr/bin/pgrep', ['-f', 'sleep 31.4159']).status, 1, 'the program stopped');
    for (const command of ['cancel', 'resume']) assert.equal(bloodflow(command, run.id).error.reason, 'conflict');
});

test('cancel ends a run that waits for a person', () => {
    const { run } = ok('run', 'patience', '--data', JSON.stringify({ folder, seconds: '0', rest: 0 }));
    assert.equal(run.status, 'waiting');
    assert.equal(ok('cancel', run.id).run.status, 'failed');
    assert.equal(bloodflow('answer', run.id, '--step', '3', '--value', 'yes').error.reason, 'conflict');
});

test('a pending cancellation cannot settle a run claimed by a replacement driver', async t => {
    const store = openStore(home);
    t.after(() => store.close());
    const input = JSON.stringify({ folder, seconds: '0', rest: 60 });
    const { run } = ok('run', 'patience', '--data', input, '--detach');
    await t.waitFor(() => assert.equal(store.steps(run.id).length, 2));
    // cancelRun has signalled the first driver. A synchronous CLI invocation
    // claims the interrupted run while cancellation is waiting for that exit.
    const cancelling = cancelRun({ home, store }, run.id);
    ok('resume', run.id, '--detach');
    const replacement = store.run(run.id);
    try {
        await assert.rejects(cancelling, { reason: 'busy' });
        assert.equal(ok('inspect', run.id).run.status, 'running');
    } finally {
        if (isDriver(replacement)) process.kill(replacement.pid, 'SIGKILL');
    }
});
