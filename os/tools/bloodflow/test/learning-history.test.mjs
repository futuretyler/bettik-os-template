import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openStore } from '../src/store.mjs';
import { checkout, env, flows, os, osIn } from './world.mjs';

const learn = (...args) => osIn(env.PERSONAL_HOME, 'learn', ...args);
const file = join(env.PERSONAL_BLOODFLOW_HOME, 'bloodflow.sqlite');
function ok({ code, out, error }) {
    assert.equal(code, 0, JSON.stringify(error));
    return out;
}

test('an old personal database imports live corrections once and keeps decisions, cursors and evidence in a verified backup', () => {
    env.T3CODE_THREAD_ID = 'owner';
    // Seed the earlier database shape without starting a new personal host.
    const old = openStore(env.PERSONAL_BLOODFLOW_HOME);
    const workflow = 'old';
    const binary = { source: '', description: '', program: Buffer.from([]), sha256: '', toolchain: '' };
    old.addVersion(workflow, binary, []);
    old.approve(workflow, 1);
    const run = { workflow, version: 1, input: '{"project":"demo"}' };
    old.addRun({ ...run, id: 'original' });
    old.settle('original', 'completed');
    const token = 'AWS_SECRET_ACCESS_KEY=' + 'a1'.repeat(20);
    const correction = old.addCorrection('original', null, '[no-proof] Include proof. ' + token);
    old.addRun({ ...run, id: 'trial', sourceRun: 'original' });
    old.settle('trial', 'completed');
    old.addCorrection('trial', null, '[no-proof] From a trial.');
    old.addVersion(workflow, binary, [correction]);
    old.close();
    const show = () => ok(learn('show', 'no-proof'));
    assert.equal(show().evidence[0].correction, correction);
    assert.ok(!JSON.stringify(show()).includes(token));
    assert.equal(show().evidence.length, 1);
    assert.match(flows('approve', workflow, '--version', '2').error.message, /proposal/i);
    assert.equal(ok(os('lessons', '--json')).corrections, 1);
    assert.equal(ok(flows('list', workflow)).workflows[0].activeVersion, 1);

    const proposal = ok(learn('propose', 'no-proof', '--project', 'demo', '--layer', 'codebase',
        '--change', 'Require the report to contain evidence.', '--check', 'An empty report fails.'));
    ok(learn('decide', String(proposal.id), 'reject', '--reason', 'The check applies only to printed reports.'));
    ok(learn('reviewed', '--from=-1', '--through', '5'));
    const saved = ok(os('backup'));
    ok(os('verify-backup', saved.path));
    const db = new DatabaseSync(join(saved.path, 'bloodflow.sqlite'), { readOnly: true });
    try {
        assert.equal(db.prepare('SELECT count(*) AS count FROM home_findings').get().count, 1);
        assert.equal(db.prepare('SELECT state FROM home_proposals').get().state, 'rejected');
        assert.equal(db.prepare('SELECT position FROM home_reviews').get().position, 5);
    } finally { db.close(); }
});

test('a personal thread checks for missed corrections again after a day and cannot advance from a project checkout', () => {
    env.T3CODE_THREAD_ID = 'review';
    const review = () => ok(os('status', '--json')).learning.review;
    assert.match(osIn(checkout, 'learn', 'reviewed', '--from=-1', '--through', '5').error, /home/);
    ok(learn('reviewed', '--from=-1', '--through', '5'));
    assert.equal(review().due, false);
    const db = new DatabaseSync(file);
    try { db.prepare("UPDATE home_reviews SET reviewed_at=? WHERE actor='review'").run(new Date(Date.now() - 86_401_000).toISOString()); }
    finally { db.close(); }
    assert.equal(review().due, true);
    assert.equal(review().after, 5);
    delete env.T3CODE_THREAD_ID;
    assert.equal(review().due, false);
    assert.match(learn('reviewed', '--from=-1', '--through', '7').error, /T3/);
});

test('the strongest effective control must account for each higher layer and survives a rejected replacement', () => {
    env.T3CODE_THREAD_ID = 'personal';
    const capture = (event, ...args) => learn('record', '--event', event, '--category', 'tone', '--value', 'Use a quiet tone.', ...args);
    const show = () => ok(learn('show', 'tone'));
    const propose = (...skip) => learn('propose', 'tone', '--shared', '--layer', 'prose',
        '--change', 'Give an example of the tone.', '--check', 'Read a fresh draft in a review.', ...skip);
    const above = ['--skip', 'codebase=The choice depends on the audience.', '--skip', 'static-analysis=Words change with context.',
        '--skip', 'verification=There is no single correct output.'];
    ok(capture('note-1', '--home'));
    assert.match(propose(...above).error, /bloodflow/);
    const all = [...above, '--skip', 'bloodflow=The reader judges the tone.'];
    const item = ok(propose(...all));
    ok(learn('decide', String(item.id), 'approve'));
    ok(learn('finish', String(item.id), '--proof', 'A reader accepted the new draft.', '--ref', 'writing guide'));
    const next = ok(propose(...all));
    ok(learn('decide', String(next.id), 'reject', '--reason', 'The example is too specific.'));
    const after = ok(capture('note-2', '--project', 'demo'));
    const original = show().proposals.find(row => row.id === item.id);
    assert.equal(original.state, 'reopened');
    assert.equal(original.reopenedBy, after.id);
    assert.equal(show().proposals[0].state, 'rejected');
    assert.equal(ok(learn('list', '--project', 'demo')).classes.find(row => row.category === 'tone').count, 1);
});

test('unsafe evidence and conflicting event keys do not create a second record', () => {
    env.T3CODE_THREAD_ID = 'owner';
    const record = (event, text, ...more) => learn('record', '--event', event, '--value', text, '--category', 'private-data', '--home', ...more);
    assert.match(record('bad-date', 'Bad clock.', '--at', '2025-02-29T00:00:00.000Z').error, /time|date/);
    const good = ok(record('evt', 'Keep sample names out of reports.'));
    assert.equal(ok(record('evt', 'Keep example names out of reports.')).id, good.id);
    assert.match(record('evt', 'Report it once.', '--source', 'human-review').error, /already/);
    for (const secret of ['ann' + '@example.com', 'Cookie: sid=' + 'a'.repeat(25), 'Authorization: Basic ' + 'a1'.repeat(12),
        'AWS_SECRET_ACCESS_KEY=' + 'x1'.repeat(20), 'PRIVATE_KEY=' + 'x1'.repeat(20), 'SG.' + 'a1'.repeat(8) + '.' + 'x1'.repeat(8),
        'hf_' + 'a1'.repeat(15), 'AIza' + 'a1'.repeat(18), 'https://hooks.slack.com/services/' + 'a1'.repeat(12)]) {
        const result = record('sensitive', secret);
        assert.match(result.error, /secret|private/);
        assert.ok(!result.error.includes(secret));
    }
    assert.equal(ok(learn('show', 'private-data')).evidence.length, 1);
});
