import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { add, calls, env, flows, messages, os, root, script } from './world.mjs';

const launcher = fileURLToPath(new URL('../../../bin/os', import.meta.url));
const ok = result => { assert.equal(result.code, 0, JSON.stringify(result)); return result.out; };
const status = () => ok(os('status', '--json'));
const plan = {
    summary: 'Collect sources.', starting_point: 'Read the project notes.', options: [], recommendation: 'Use the archive.',
    questions: [], risks: [], steps: [{
        step: 'Search', goal: 'Find a source', how: 'Check the archive.', falsifiable_done: 'One citation is recorded.',
        expected_load: 'One search', failure_and_rollout: 'Try another catalog.', activation_order: 'independent',
    }],
};

test('two approved runs compete for one slot and only the new owner can continue after handoff', async t => {
    env.T3CODE_THREAD_ID = 'first';
    add('plan-delivery');
    ok(os('create', 'research'));
    ok(os('claim', 'research'));
    ok(os('limit', '1'));
    const tasks = ['Maps', 'Letters'].map(title => {
        const { id } = ok(os('task', 'add', 'research', '--title', title, '--done', 'Check the citation.', '--workflow', 'plan-delivery'));
        return ok(os('task', 'approve', String(id)));
    });

    // Hold whichever planner wins until its competitor has tried to reserve the same slot.
    const hold = 'n=0; until test -e "$WORLD/release"; do n=$((n+1)); test "$n" -lt 400; sleep 0.05; done';
    script('planner', { sh: hold, answer: plan }, { answer: plan });
    const starts = tasks.map(async ({ id }) => {
        const { stdout } = await promisify(execFile)(launcher, ['task', 'start', String(id)], { env });
        return JSON.parse(stdout);
    });
    let waiting;
    try {
        waiting = await Promise.race(starts);
        assert.equal(waiting.runStatus, 'stuck');
        assert.match(ok(flows('inspect', waiting.run)).run.detail, /slots/);
        await t.waitFor(() => assert.equal(calls('planner').length, 1), { timeout: 10000 });
        assert.equal(status().active, 1);
        ok(os('handoff', 'research', 'second', '--note', 'Continue both plans.'));
    } finally {
        writeFileSync(join(root, 'release'), '');
        await Promise.allSettled(starts);
    }

    const admitted = (await Promise.all(starts)).find(item => item.id !== waiting.id);
    assert.equal(admitted.runStatus, 'stuck');
    assert.match(ok(flows('inspect', admitted.run)).run.detail, /belongs to second/);
    assert.equal(status().active, 0);
    assert.deepEqual(messages(), []);
    assert.equal(flows('resume', waiting.run).error.reason, 'owned');

    env.T3CODE_THREAD_ID = 'second';
    for (const item of [admitted, waiting]) {
        const { run } = ok(flows('resume', item.run));
        assert.equal(run.status, 'completed', run.detail);
        assert.equal(run.output.title, item.title);
    }
    assert.deepEqual(calls('planner').map(call => call.title), [admitted, waiting].map(item => 'Plan research: ' + item.title));
    assert.deepEqual(messages().map(text => text.split('\n')[0]), [admitted, waiting].map(item => 'PLAN READY | research | ' + item.title));
    assert.equal(status().active, 0);
});
