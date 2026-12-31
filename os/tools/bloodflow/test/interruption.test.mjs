import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readBoard } from '../../home/dashboard.mjs';
import { isProcess } from '../src/jobs.mjs';
import { add, calls, env, flows, messages, os, root, script } from './world.mjs';

const launcher = fileURLToPath(new URL('../../../bin/bloodflow', import.meta.url));
const ok = result => { assert.equal(result.code, 0, JSON.stringify(result)); return result.out; };
function active() {
    const count = ok(os('status', '--json')).active;
    const db = new DatabaseSync(join(env.PERSONAL_BLOODFLOW_HOME, 'bloodflow.sqlite'), { readOnly: true });
    try { assert.equal(readBoard(db, []).active, count, 'dashboard and CLI must agree'); }
    finally { db.close(); }
    return count;
}
const plan = {
    summary: 'Find the map.', starting_point: 'Index', options: [], recommendation: 'Visit the archive.',
    questions: [], risks: [], steps: [{
        step: 'Search', goal: 'Find the map', how: 'Read the index.', falsifiable_done: 'Record the shelf number.',
        expected_load: 'One search', failure_and_rollout: 'Try another archive.', activation_order: 'independent',
    }],
};

add('plan-delivery');
ok(os('limit', '1'));

// Kill only this run's driver. The detached worker waits on a per-run gate.
async function interrupt(t, project, task) {
    const release = () => writeFileSync(join(root, task + '.release'), '');
    script('planner', {
        sh: `touch "$WORLD/${task}.ready"; n=0; until test -e "$WORLD/${task}.release"; do n=$((n+1)); test "$n" -lt 400; sleep 0.05; done`,
        answer: plan,
    });
    const input = JSON.stringify({ project, task });
    const driver = spawn(launcher, ['run', 'plan-delivery', '--data', input, '--reply-to', 'first'], { env, stdio: 'ignore' });
    const closed = once(driver, 'close');
    t.after(release);
    try {
        await t.waitFor(() => assert.ok(existsSync(join(root, task + '.ready'))), { timeout: 10000 });
    } finally {
        driver.kill('SIGKILL');
        await closed;
    }
    const id = ok(flows('list', 'plan-delivery')).runs[0].id;
    const { run } = ok(flows('inspect', id));
    assert.equal(run.status, 'interrupted');
    assert.equal(run.input.task, task);
    assert.equal(active(), 1, 'the planner survived its driver');
    const folder = join(env.PERSONAL_BLOODFLOW_HOME, 'jobs', `${id}-${run.steps.at(-1).step}`);
    return { id, folder, release };
}

function wrapper(folder) {
    const pid = Number(readFileSync(join(folder, 'pid'), 'utf8'));
    assert.ok(Number.isSafeInteger(pid) && pid > 1 && isProcess(pid, folder));
    return pid;
}

test('the new owner collects a finished planner once without keeping its slot until resume', async t => {
    env.T3CODE_THREAD_ID = 'first';
    ok(os('create', 'research'));
    ok(os('claim', 'research'));
    const { id, folder, release } = await interrupt(t, 'research', 'Maps');
    ok(os('handoff', 'research', 'second', '--note', 'Finish the plan.'));
    assert.equal(flows('resume', id).error.reason, 'owned');
    assert.equal(flows('resume', id, '--force').error.reason, 'owned');
    release();
    await t.waitFor(() => assert.equal(readFileSync(join(folder, 'code'), 'utf8').trim(), '0'), { timeout: 10000 });
    assert.equal(active(), 0, 'a saved answer must free the slot before resume');
    assert.deepEqual(messages(), []);
    env.T3CODE_THREAD_ID = 'second';
    const { run } = ok(flows('resume', id, '--force'));
    assert.equal(run.status, 'completed', run.detail);
    assert.equal(run.output.summary, plan.summary);
    assert.equal(flows('resume', id, '--force').error.reason, 'conflict');
    assert.equal(calls('planner').length, 1);
    assert.equal(messages().length, 1);
    assert.equal(active(), 0);
});

test('a lost read-only job releases its slot and must win it back before retry', async t => {
    env.T3CODE_THREAD_ID = 'first';
    ok(os('create', 'archive'));
    const before = calls('planner').length;
    const lost = await interrupt(t, 'archive', 'Letters');
    process.kill(-wrapper(lost.folder), 'SIGKILL');
    await t.waitFor(() => assert.equal(active(), 0), { timeout: 5000 });

    const other = await interrupt(t, 'archive', 'Photos');
    const blocked = flows('resume', lost.id, '--force');
    assert.equal(blocked.out.run.status, 'stuck');
    assert.match(blocked.out.run.detail, /slots/);
    assert.equal(calls('planner').length, before + 2);
    assert.equal(active(), 1);
    ok(flows('cancel', other.id));
    assert.equal(active(), 0);

    script('planner', { answer: plan });
    const { run } = ok(flows('resume', lost.id));
    assert.equal(run.status, 'completed', run.detail);
    assert.equal(run.output.title, 'Letters');
    assert.equal(calls('planner').length, before + 3);
    assert.equal(active(), 0);
});

test('a lost job releases its slot when a process of the system has its number', {
    skip: process.platform !== 'darwin' && 'Requires macOS root-owned logd',
}, async t => {
    env.T3CODE_THREAD_ID = 'first';
    ok(os('create', 'museum'));
    const lost = await interrupt(t, 'museum', 'Coins');
    process.kill(-wrapper(lost.folder), 'SIGKILL');
    // A restart gives old numbers to new processes. logd belongs to root, so we cannot signal it.
    const [number] = spawnSync('/usr/bin/pgrep', ['-u', 'root', '-x', 'logd'], { encoding: 'utf8' }).stdout.split('\n');
    assert.throws(() => process.kill(Number(number), 0), { code: 'EPERM' });
    writeFileSync(join(lost.folder, 'pid'), number);
    assert.equal(active(), 0);
    ok(flows('cancel', lost.id));
});

test('a planner that survives both driver and wrapper still occupies its slot', async t => {
    env.T3CODE_THREAD_ID = 'first';
    ok(os('create', 'library'));
    const job = await interrupt(t, 'library', 'Books');
    const pid = wrapper(job.folder);
    process.kill(pid, 'SIGKILL');
    await t.waitFor(() => assert.equal(isProcess(pid, job.folder), false));
    assert.equal(active(), 1, 'the planner process group is still alive');
    assert.equal(flows('cancel', job.id).error.reason, 'busy');
    assert.equal(active(), 1);
    job.release();
    await t.waitFor(() => assert.equal(active(), 0), { timeout: 5000 });
    ok(flows('cancel', job.id));
});
