import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { add, calls, env, flows, ghCalls, gitContacts, github, os, osWith, pullRequest } from './world.mjs';

env.T3CODE_THREAD_ID = 'one';
add('plan-delivery');
add('build-pr');
const plan = (project, ...options) => flows('run', 'plan-delivery', '--data', JSON.stringify({ project, task: 'Design a test' }), ...options);
const status = () => os('status', '--json').out;

test('status keeps open requests visible after a hundred subsequent runs and respects a rollback', () => {
    const db = new DatabaseSync(join(env.PERSONAL_BLOODFLOW_HOME, 'bloodflow.sqlite'));
    try {
        const insert = db.prepare(`INSERT INTO runs(id, workflow, version, input, status, started_at, ended_at)
            VALUES (?, 'plan-delivery', 1, '{"project":"demo"}', ?, CURRENT_TIMESTAMP, ?)`);
        insert.run('old-question', 'waiting', null);
        for (let index = 0; index < 101; index++) insert.run('completed-' + index, 'completed', '2026-01-01');
        db.exec(`INSERT INTO versions SELECT workflow,2,source,description,program,sha256,toolchain,created_at FROM versions WHERE workflow='plan-delivery';
            INSERT INTO approvals(workflow,version,at) VALUES ('plan-delivery',2,CURRENT_TIMESTAMP),('plan-delivery',1,CURRENT_TIMESTAMP);`);
        const view = status();
        assert.ok(view.runs.some(run => run.id === 'old-question'));
        assert.deepEqual(view.pending, []);
    } finally {
        db.close();
    }
});

test('one coordinator owns all targets. Handoff transfers authority and context', () => {
    assert.equal(os('claim', 'demo').code, 0);
    assert.equal(os('claim', 'demo').code, 0);
    assert.equal(status().projects[0].owner, 'one');
    const pr = pullRequest('check', { 'app.txt': 'a' });
    env.T3CODE_THREAD_ID = 'two';
    assert.match(os('claim', 'demo').error, /one/);
    assert.equal(plan('demo').error.reason, 'owned');
    assert.equal(calls().length, 0);
    const count = github().log.length;
    assert.match(osWith('text', 'comment', 'demo', String(pr.number), 'marker').error, /one/);
    assert.match(os('git', 'demo', 'push', 'origin', 'main').error, /one/);
    assert.equal(github().log.length, count);
    env.T3CODE_THREAD_ID = 'one';
    assert.equal(os('handoff', 'demo', 'two', '--note', 'Check the results').code, 0);
    assert.equal(plan('demo').error.reason, 'owned');
    env.T3CODE_THREAD_ID = 'two';
    assert.equal(status().projects[0].handoff, 'Check the results');
    assert.equal(os('claim', 'demo').code, 0);
});

test('pause all except one applies to future projects, direct launches and writes', () => {
    assert.equal(os('create', 'research').code, 0);
    assert.equal(os('pause', 'all', '--except', 'research', '--reason', 'Focus').code, 0);
    assert.equal(os('create', 'later').code, 0);
    const before = [ghCalls().length, gitContacts().length, calls().length, flows('list').out.runs];
    assert.equal(plan('demo').error.reason, 'paused');
    assert.equal(plan('later').error.reason, 'paused');
    assert.match(os('gh', 'demo', 'pr', 'edit', '1', '--title', 'x').error, /Focus/);
    assert.equal(os('project', 'demo').code, 0, 'read access stays available');
    assert.deepEqual([ghCalls().length, gitContacts().length, calls().length, flows('list').out.runs], before);
    assert.equal(plan('research').out.run.status, 'failed', 'it reached the stand-in planner');
    assert.equal(calls('planner').length, 1);
    assert.equal(os('pause', 'demo', '--reason', 'Another reason').code, 0);
    assert.equal(os('resume', 'all').code, 0);
    assert.match(plan('demo').error.message, /Another reason/);
    assert.equal(os('resume', 'demo').code, 0);
    const { number } = pullRequest('after-pause', { 'app.txt': 'resume\n' });
    assert.equal(osWith('Resumed.', 'comment', 'demo', String(number), '<!-- resumed -->').code, 0);
    assert.equal(github().log.at(-1), `comment ${number}`);
    assert.equal(os('scope', 'demo', 'read').code, 0);
    assert.equal(flows('run', 'build-pr', '--data', '{"project":"demo","task":"change"}').error.reason, 'scope');
    assert.equal(os('scope', 'demo', 'all').code, 0);
});

test('a durable request key returns the original result and rejects a conflicting task', () => {
    const first = plan('demo', '--request', 'test-id');
    assert.ok(first.out.run, JSON.stringify(first));
    const count = calls().length;
    const again = plan('demo', '--request', 'test-id');
    assert.equal(again.out.run.id, first.out.run.id);
    assert.equal(again.out.outcome, 'existing');
    assert.equal(calls().length, count);
    const conflict = flows('run', 'plan-delivery', '--data', '{"project":"demo","task":"new"}', '--request', 'test-id');
    assert.equal(conflict.error.reason, 'conflict');
});

test('a lost owner requires an explicit takeover with the expected owner', () => {
    env.T3CODE_THREAD_ID = 'three';
    assert.notEqual(os('claim', 'demo', '--from', 'one', '--note', 'recover').code, 0);
    assert.notEqual(os('claim', 'demo', '--from', 'two').code, 0);
    assert.equal(os('claim', 'demo', '--from', 'two', '--note', 'recover').code, 0);
    assert.equal(status().projects[0].owner, 'three');
});

test('a handoff cannot be bypassed by using a different launcher or a forged parent run', () => {
    const other = spawnSync(process.execPath, [fileURLToPath(new URL('../src/cli.mjs', import.meta.url)), 'list'],
        { env: { ...env, BLOODFLOW_HOME: env.PERSONAL_BLOODFLOW_HOME }, encoding: 'utf8' });
    assert.equal(JSON.parse(other.stderr).reason, 'wrong_host');
    const previous = env.BLOODFLOW_RUN_ID;
    env.BLOODFLOW_RUN_ID = status().runs.find(run => run.target === 'demo').id;
    try {
        assert.equal(flows('run', 'build-pr', '--data', '{"project":"demo","task":"change","pr":1}').error.reason, 'scope');
    } finally {
        if (previous) env.BLOODFLOW_RUN_ID = previous;
        else delete env.BLOODFLOW_RUN_ID;
    }
});
