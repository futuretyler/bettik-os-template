import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { checkout, env, flows, ghCalls, gitContacts, os, project, root, settings } from './world.mjs';

const t3 = join(root, 't3'), contacts = join(root, 't3.log');
writeFileSync(contacts, '');
writeFileSync(t3, '#!/bin/sh\nprintf "%s\\n" "$*" >> "$WORLD/t3.log"\n', { mode: 0o755 });
env.T3CODE_CLI_PATH = t3;

test('snapshot local notes and active state without following links or changing the live installation', () => {
    assert.equal(os('inbox', 'One idea').code, 0);
    const other = join(root, 'outside.md');
    writeFileSync(other, 'Private');
    symlinkSync(other, join(project, 'link.md'));
    const saved = os('backup');
    assert.equal(saved.code, 0, saved.error);
    const path = saved.out.path;
    assert.equal(statSync(path).mode & 0o077, 0);
    assert.equal(existsSync(join(path, 'work/projects/demo/link.md')), false);
    assert.equal(existsSync(join(path, 'work/projects/demo/checkout')), true);
    assert.equal(readFileSync(join(path, 'work/projects/demo/project.md'), 'utf8'), '# demo\n');
    const db = new DatabaseSync(join(path, 'bloodflow.sqlite'), { readOnly: true });
    assert.equal(db.prepare('SELECT count(*) AS n FROM home_inbox').get().n, 1);
    db.close();
    assert.equal(os('verify-backup', path).code, 0);
    writeFileSync(join(path, 'work/projects/demo/project.md'), 'broken');
    assert.match(os('verify-backup', path).error, /project.md/);
    assert.equal(readFileSync(join(project, 'project.md'), 'utf8'), '# demo\n');
});

test('stage all workflows locally without contacting T3 or changing the active version', () => {
    const saved = os('install', '--workflows-only');
    assert.equal(saved.code, 0, saved.error);
    assert.equal(readFileSync(contacts, 'utf8'), '');
    assert.equal(flows('list').out.workflows.length, 8);
    assert.ok(flows('list').out.workflows.every(row => row.activeVersion === null));
    assert.equal(os('add', checkout).code, 0);
    const reports = os('doctor', '--full');
    assert.equal(reports.code, 0, reports.error);
    assert.match(reports.out, /8 pending/);
    settings({ checks: [] });
    assert.match(os('doctor', '--full').error, /checks/);
    settings();
    const config = join(env.PERSONAL_BLOODFLOW_HOME, 'config.json');
    writeFileSync(config, JSON.stringify({ agents: { default: { command: ['bad-program-absent'] } } }));
    assert.match(os('doctor', '--full').error, /bad-program-absent/);
});

test('restaging format-1 workflows preserves recorded decisions and demotes unused automatic activations', t => {
    const previous = env.PERSONAL_BLOODFLOW_HOME, storage = join(root, 'legacy-flows');
    env.PERSONAL_BLOODFLOW_HOME = storage;
    t.after(() => { env.PERSONAL_BLOODFLOW_HOME = previous; });
    const ok = (result) => { assert.equal(result.code, 0, JSON.stringify(result.error)); return result.out; };
    const stage = () => ok(os('install', '--workflows-only'));
    const t3Before = readFileSync(contacts, 'utf8');
    stage();
    ok(flows('approve', 'plan-delivery', '--version', '1'));
    ok(os('pause', 'demo', '--reason', 'Keep the accepted plan'));
    const file = join(storage, 'bloodflow.sqlite'), config = join(storage, 'config.json');
    const recorded = new DatabaseSync(file);
    try {
        // In format 1, a completed run disambiguates a real approval from an unused automatic activation.
        recorded.exec(`INSERT INTO runs(id, workflow, version, input, status, output, started_at, ended_at)
            VALUES ('old-plan', 'plan-delivery', 1, '{"project":"demo","task":"Plan a change"}', 'completed',
                '{"summary":"Keep the accepted plan"}', '2026-01-01T00:00:00Z', '2026-01-01T00:01:00Z');`);
    } finally { recorded.close(); }
    const decisions = () => ({
        list: ok(flows('list')),
        oldPlan: ok(flows('inspect', 'old-plan')).run.output,
        paused: flows('run', 'plan-delivery', '--data', '{"project":"demo","task":"New plan"}').error.reason,
        unapproved: flows('run', 'pr-review', '--data', '{"project":"demo","pr":1}').error.reason,
    });
    const before = decisions();
    assert.equal(before.list.workflows.find(row => row.name === 'plan-delivery').activeVersion, 1);
    assert.deepEqual([before.oldPlan, before.paused, before.unapproved], [{ summary: 'Keep the accepted plan' }, 'paused', 'not_approved']);

    const legacy = new DatabaseSync(file);
    try {
        // Format 1 activated newly staged workflows, even if they never ran.
        legacy.exec(`DROP VIEW approved_versions;
            ALTER TABLE approvals DROP COLUMN automatic;
            INSERT INTO approvals(workflow, version, at)
                SELECT workflow, number, created_at FROM versions WHERE workflow <> 'plan-delivery';
            PRAGMA user_version = 1;`);
    } finally { legacy.close(); }
    const transport = [ghCalls().length, gitContacts().length], configBefore = readFileSync(config);
    assert.match(stage(), /plan-delivery: version 1, no change, active/);
    const upgraded = new DatabaseSync(file, { readOnly: true });
    try { assert.equal(upgraded.prepare('PRAGMA user_version').get().user_version, 2); }
    finally { upgraded.close(); }
    assert.deepEqual(decisions(), before);
    const review = ok(flows('inspect', 'pr-review')).workflow;
    assert.deepEqual(review.automaticApprovals, [{ version: 1, at: review.versions[0].createdAt }]);
    assert.deepEqual(review.approvals, []);
    const state = readFileSync(file);
    const unchanged = stage().split('\n').filter(line => line.includes('no change'));
    assert.equal(unchanged.length, before.list.workflows.length);
    assert.deepEqual(readFileSync(file), state, 'a second no-op leaves the database bytes unchanged');
    assert.deepEqual(readFileSync(config), configBefore);
    assert.deepEqual([ghCalls().length, gitContacts().length], transport);
    assert.equal(readFileSync(contacts, 'utf8'), t3Before, 'staging never registers a T3 project');
});
