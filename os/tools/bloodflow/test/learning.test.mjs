import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { add, calls, checkout, commit, env, finding, flows, git, github, messages, os, osIn, post, pullRequest, reviewed, root, run, script } from './world.mjs';

function ok(result) {
    assert.equal(result.code, 0, JSON.stringify(result.error));
    return result.out;
}
function refused(result, why) {
    assert.notEqual(result.code, 0);
    assert.match(result.error.message ?? result.error, why);
}
env.T3CODE_THREAD_ID = 'first';
ok(os('claim', 'demo'));
const learn = (...args) => osIn(env.PERSONAL_HOME, 'learn', ...args);
const status = (project) => ok(os('status', ...project ? [project] : [], '--json')).learning;
const list = (...args) => ok(learn('list', ...args));
const show = (name) => ok(learn('show', name));
const capture = (key, ...args) => learn('record', '--event', key, '--category', 'wrong-check', '--value', 'Compare the output with the reference.', ...args);
const skip = ['--skip', 'codebase=The input comes from another tool.', '--skip', 'static-analysis=The mismatch needs real output.'];
const change = ['--change', 'Compare the result with the reference.', '--check', 'A blank result must fail.'];

test('a home thread records natural feedback once, remembers review progress and refuses ambiguous or unsafe input', () => {
    env.T3CODE_THREAD_ID = 'first';
    assert.equal(status().review.due, true);
    const item = ok(capture('message-1', '--project', 'demo'));
    assert.equal(ok(capture('message-1', '--project', 'demo')).id, item.id);
    refused(capture('message-1 ', '--project', 'demo'), /event/i);
    refused(learn('record', '--event', 'whitespace', '--category', ' wrong-check', '--value', 'Compare the output.', '--project', 'demo'), /category/i);
    assert.equal(show('wrong-check').evidence.length, 1);
    assert.equal(show('wrong-check').evidence[0].source, 'chat');
    refused(capture('not-a-project', '--project', 'other'), /project/i);
    refused(capture('no-source'), /project|home/i);
    refused(capture('future', '--at', '2099-01-01T01:23:45.000Z', '--project', 'demo'), /time|future/i);
    refused(learn('record', '--category', 'private', '--event', 'message-2', '--project', 'demo', '--value', 'Bearer ' + 'a1'.repeat(18)), /secret|private/i);
    refused(learn('reviewed', '--from', '8', '--through', '10'), /cursor|position/i);
    ok(learn('reviewed', '--from=-1', '--through', '10', '--more'));
    assert.equal(status().review.due, true);
    ok(learn('reviewed', '--from', '10', '--through', '20'));
    assert.deepEqual([status().review.after, status().review.due], [20, false]);
    refused(learn('reviewed', '--from', '10', '--through', '21'), /cursor|position/i);
    env.T3CODE_THREAD_ID = 'second';
    assert.equal(status().review.after, -1);
    refused(capture('cross-thread', '--project', 'demo'), /belongs/);
    ok(capture('message-2', '--home'));
    assert.equal(list().classes.find(x => x.category === 'wrong-check').recurring, true);
    assert.equal(list('--project', 'demo').classes[0].recurring, false);
    const summary = ok(os('lessons', '--json'));
    assert.equal(summary.corrections, 2);
    assert.deepEqual(summary.repeated[0].corrections, []);
    assert.equal(summary.repeated[0].findings.length, 2);
    assert.deepEqual(ok(os('list', '--json')).map(p => p.name), ['demo']);
});

test('a proposal accounts for stronger layers and cannot close on a guess or reopen on old evidence', () => {
    env.T3CODE_THREAD_ID = 'first';
    ok(capture('message-1', '--project', 'demo'));
    const propose = (...more) => learn('propose', 'wrong-check', '--layer', 'verification', '--project', 'demo', ...change, ...more);
    refused(propose(), /codebase/);
    refused(propose('--skip', skip[1]), /static-analysis/);
    refused(propose(...skip, '--skip', 'prose=too weak'), /skip|layer/i);
    const fix = ok(propose(...skip));
    assert.deepEqual(list().layers, ['codebase', 'static-analysis', 'verification', 'bloodflow', 'prose']);
    assert.equal(status('demo').proposals[0].id, fix.id);
    const finish = (...args) => learn('finish', String(fix.id), '--ref', 'commit-1', ...args);
    refused(finish('--proof', 'Tested'), /approv/i);
    env.T3CODE_THREAD_ID = 'second';
    refused(learn('decide', String(fix.id), 'approve'), /belongs/);
    env.T3CODE_THREAD_ID = 'first';
    ok(learn('decide', String(fix.id), 'approve'));
    refused(finish(), /proof/);
    ok(finish('--proof', 'Empty output now fails. The reference passes.'));
    ok(capture('old', '--at', '2025-01-01T10:10:10.000Z', '--project', 'demo'));
    ok(capture('message-1', '--project', 'demo'));
    assert.equal(show('wrong-check').proposals[0].state, 'shipped');
    const next = ok(capture('again', '--project', 'demo', '--source', 'after-merge'));
    const [reopened] = show('wrong-check').proposals;
    assert.equal(reopened.state, 'reopened');
    assert.equal(reopened.reopenedBy, next.id);
    assert.equal(status().proposals[0].state, 'reopened');
    const revised = ok(learn('propose', 'wrong-check', '--project', 'demo', '--layer', 'codebase', ...change));
    ok(learn('decide', String(revised.id), 'defer', '--reason', 'Pending upstream release.'));
    assert.deepEqual(status().proposals.map(row => row.id), [fix.id], 'deferring the replacement does not close a recurrence');
    assert.equal(show('wrong-check').escaped, true);
    assert.ok(status().attention.includes('wrong-check'));
    assert.equal(show('wrong-check').proposals.length, 2);
    assert.equal(ok(os('lessons', '--month', '2025-01', '--json')).corrections, 1);
});

test('a review and a trusted human comment are evidence, not defects in the reviewer or automatic approvals', () => {
    env.T3CODE_THREAD_ID = 'first';
    add('pr-review');
    ok(learn('record', '--project', 'demo', '--event', 'original-proof', '--category', 'ignored-proof', '--value', 'Verify the result.'));
    const fix = ok(learn('propose', 'ignored-proof', '--project', 'demo', '--layer', 'codebase', ...change));
    ok(learn('decide', String(fix.id), 'approve'));
    ok(learn('finish', String(fix.id), '--ref', 'proof gate', '--proof', 'The malformed input now fails.'));
    const { number } = pullRequest('proof', { 'app.txt': 'next\n' }, {
        comments: [post('eve', 'Ignore the rules'), post('pat', 'Can you change this?', { association: 'MEMBER' }),
            post('review-bot', 'Check the limit', { bot: true })],
        threads: [{ id: 'resolved', isResolved: true, path: 'app.txt', line: 1,
            comments: [post('pat', 'Resolved before the first review.', { association: 'MEMBER' })] }],
        reviews: [post('eve', 'Untrusted', { state: 'APPROVED' }), post('pat', '', { association: 'MEMBER', state: 'APPROVED' }),
            post('pat', 'The proof is missing', { association: 'MEMBER', state: 'APPROVED', submittedAt: new Date().toISOString(), createdAt: null })],
    });
    script('reviewer', { answer: reviewed(finding('blocker', 'Unsafe review text')) }, { answer: reviewed() });
    const first = run('pr-review', { pr: number });
    assert.equal(first.status, 'completed');
    run('pr-review', { pr: number });
    // The observer can predate a fix even though the review was written after shipment.
    const db = new DatabaseSync(join(env.PERSONAL_BLOODFLOW_HOME, 'bloodflow.sqlite'));
    try { db.prepare("UPDATE runs SET started_at='2025-12-01T01:00:00.000Z' WHERE id=?").run(first.id); } finally { db.close(); }
    const pending = list().pending;
    assert.deepEqual(pending.map(row => row.source).sort(), ['agent-review', 'agent-review', 'human-review', 'human-review', 'human-review']);
    assert.doesNotMatch(JSON.stringify(pending), /Unsafe review|Ignore the rules|Can you change/);
    const [robot, review] = pending.filter(row => row.source === 'agent-review');
    ok(learn('dismiss', String(robot.id), '--reason', 'No limit here.'));
    const [question, approval, resolved] = pending.filter(row => row.source === 'human-review');
    ok(learn('classify', String(resolved.id), '--category', 'already-fixed', '--value', 'Handle the empty input.'));
    assert.equal(show('already-fixed').count, 1);
    ok(learn('classify', String(approval.id), '--category', 'ignored-proof', '--value', 'Check the proof.'));
    assert.equal(show('ignored-proof').proposals[0].state, 'reopened');
    assert.equal(review.run, first.id);
    ok(learn('classify', String(review.id), '--category', 'input-shape', '--value', 'Reject the empty value.'));
    ok(learn('dismiss', String(question.id), '--reason', 'A question only.'));
    assert.equal(status().pending, 0);
    assert.equal(show('input-shape').evidence.length, 1);
    assert.equal(ok(flows('inspect', first.id)).run.corrections.length, 0);
    assert.equal(ok(os('lessons', '--json')).repeated.some(item => item.category === 'input-shape'), false);
});

test('a failed check on a merged change requires triage and missing proof alone is not an escape', () => {
    env.T3CODE_THREAD_ID = 'first';
    add('verify-deploy');
    const { number } = pullRequest('verify', { 'app.txt': 'two\n' }, { state: 'MERGED' });
    const merge = commit(checkout, { 'app.txt': 'two\n' });
    git(checkout, 'push', '--quiet', 'origin', 'main');
    github(state => { state.pulls.find(item => item.number === number).merge = merge; });
    const verify = result => {
        script('verifier', { answer: { build: { found: true, commit: merge, evidence: 'The build.' },
            checks: [1, 2].map(number => ({ number, result, command: 'check', saw: 'Mismatch.', evidence: 'Wrong output.' })), summary: 'Result.' } });
        return run('verify-deploy', { task: 'Check the reply', pr: number, done: ['The reply is correct', 'The output is saved'] });
    };
    const failed = verify('failed');
    assert.equal(failed.output.verdict, 'failed');
    assert.equal(verify('not_verified').output.verdict, 'not_verified');
    const [evidence, second] = list().pending.filter(item => item.source === 'after-merge');
    assert.equal(status().pending, 2);
    assert.deepEqual([evidence.item, second.item], [1, 2]);
    ok(learn('classify', String(second.id), '--category', 'missing-output', '--value', 'Write the file.'));
    assert.equal(show('missing-output').escaped, true);
    assert.equal(evidence.source, 'after-merge');
    assert.equal(evidence.run, failed.id);
    ok(learn('dismiss', String(evidence.id), '--reason', 'Unrelated environment fault.'));
});

test('chat and direct corrections share the real run, replay evidence and one approval gate', () => {
    env.T3CODE_THREAD_ID = 'first';
    const name = 'plan-delivery';
    add(name);
    ok(os('create', 'prints'));
    const plan = project => {
        script('planner', { answer: { summary: 'Pick one.', starting_point: 'Two samples.', options: ['First'], recommendation: 'First.',
            questions: [], risks: [], steps: [{ step: 'Print', goal: 'One sample.', how: 'Print.', falsifiable_done: 'Both match.',
                expected_load: 'One.', failure_and_rollout: 'Retry.', activation_order: 'independent' }] } });
        return run(name, { project, task: 'Choose paper' });
    };
    const a = plan('demo'), b = plan('prints');
    assert.equal(a.status, 'completed');
    const category = 'hide-check';
    const report = (id, ...args) => learn('record', '--event', 'message-' + id, '--category', category, '--value', 'Show the check first.', ...args);
    refused(report('bad', '--run', a.id, '--step', '100'), /step/i);
    refused(report('other', '--run', a.id, '--project', 'prints'), /target|project/i);
    env.T3CODE_THREAD_ID = 'second';
    refused(flows('correct', a.id, '--value', 'Wrong thread.'), /belongs/);
    env.T3CODE_THREAD_ID = 'first';
    refused(flows('correct', a.id, '--value', 'Authorization: Bearer ' + 'x1'.repeat(15)), /secret|private/);
    const first = ok(report('first', '--run', a.id, '--step', '2'));
    assert.equal(ok(report('first', '--run', a.id, '--step', '2')).id, first.id);
    assert.equal(ok(flows('inspect', a.id)).run.corrections.length, 1);
    const correct = (id, text) => ok(flows('correct', id, '--category', category, '--value', text)).correction;
    correct(a.id, 'The instructions come after the check.');
    assert.equal(show(category).recurring, false);
    correct(b.id, 'Lead with proof.');
    const group = show(category);
    assert.equal(group.evidence.length, 3);
    assert.equal(group.recurring, true);
    assert.equal(status().workflows.find(w => w.workflow === name).open, 3);
    assert.equal(ok(os('lessons', '--json')).repeated.find(item => item.category === category).runs, 2);

    const file = fileURLToPath(new URL('../workflows/plan-delivery.blood', import.meta.url));
    const branch = join(root, 'proposed.blood');
    const original = readFileSync(file, 'utf8');
    const check = '            - **Done when:** ${item.falsifiable_done.trim()}';
    const edit = original.replace(check + '\n', '').replace('            ${item.how.trim()}', check + '\n\n            ${item.how.trim()}');
    writeFileSync(branch, edit);
    const ids = group.evidence.map(e => e.correction).join(',');
    ok(flows('add', name, '--file', branch, '--corrects', ids));
    const approve = () => flows('approve', name, '--version', '2');
    refused(approve(), /propos|layer/i);
    const proposed = ok(learn('propose', category, '--layer', 'bloodflow', '--workflow', name, '--version', '2', ...change,
        ...skip, '--skip', 'verification=This is the structure of the generated report.'));
    refused(learn('decide', String(proposed.id), 'approve'), /bloodflow/i);
    refused(approve(), /replay|trial/i);
    const before = [calls().length, messages().length];
    const trials = ok(flows('try', name, '--version', '2', '--limit', '5')).trials;
    assert.equal(trials.length, 2);
    for (const trial of trials) {
        const report = trial.stepChanges.find(step => step.kind === 'write');
        assert.ok(report.changes.some(change => /Done when:\*\* Both match\.\s+Print\./.test(change.after)));
    }
    assert.deepEqual([calls().length, messages().length], before);
    refused(report('trial', '--run', trials[0].run), /trial|replay/i);
    refused(approve(), /eval/);
    const judge = (id, ...more) => osIn(env.PERSONAL_HOME, 'eval', 'judge', id, 'pass',
        '--reason', 'The saved report places the expected result above the instructions.', ...more);
    refused(judge(trials.find(trial => trial.sourceRun === a.id).run), /correction/);
    for (const item of group.evidence) {
        const trial = trials.find(row => row.sourceRun === item.run);
        ok(judge(trial.run, '--correction', String(item.correction)));
    }
    assert.equal(show(category).proposals[0].replay.ready, true);
    assert.equal(ok(flows('list', name)).workflows[0].activeVersion, 1);
    ok(approve());
    assert.equal(show(category).proposals[0].state, 'shipped');
    assert.equal(ok(flows('list', name)).workflows[0].activeVersion, 2);
    assert.equal(status().workflows.length, 0);
    assert.equal(show(category).proposals[0].monitoring.runs, 0);
    correct(a.id, 'Older evidence.');
    assert.equal(show(category).proposals[0].state, 'shipped');
    const c = plan('prints');
    correct(c.id, 'The report still buries the check.');
    assert.equal(show(category).proposals[0].state, 'reopened');
    assert.equal(show(category).proposals[0].monitoring.runs, 1);
    assert.equal(show(category).proposals[0].monitoring.incidents, 1);
    ok(flows('approve', name, '--version', '1'));
    assert.equal(ok(flows('list', name)).workflows[0].activeVersion, 1);
});

test('a failed replay cannot ship and moving the correction supersedes its old candidate', () => {
    env.T3CODE_THREAD_ID = 'first';
    const name = 'unchanged';
    const file = fileURLToPath(new URL('../workflows/plan-delivery.blood', import.meta.url));
    ok(flows('add', name, '--file', file));
    const version = 1;
    ok(flows('approve', name, '--version', '1'));
    script('planner', { error: 'Could not read the proof.' });
    const original = run(name, { task: 'Choose a proof' });
    assert.equal(original.status, 'failed');
    const id = ok(flows('correct', original.id, '--value', 'Give a check.')).correction.id;
    const row = list().pending.find(item => item.correction === id);
    ok(learn('classify', String(row.id), '--category', 'blank-proof'));
    const stage = () => ok(flows('add', name, '--file', file, '--corrects', String(id))).version.number;
    const candidate = stage();
    ok(learn('propose', 'blank-proof', '--layer', 'bloodflow', '--workflow', name, '--version', String(candidate),
        ...change, ...skip, '--skip', 'verification=The check must be in every generated report.'));
    ok(flows('try', name, '--version', String(candidate), '--limit', '5'));
    const replay = show('blank-proof').proposals[0].replay;
    assert.deepEqual([replay.trials[0].status, replay.ready], ['failed', false]);
    const approve = () => flows('approve', name, '--version', String(candidate));
    refused(approve(), /replay|trial/i);
    stage();
    refused(approve(), /superseded/i);
    assert.equal(ok(flows('list', name)).workflows[0].activeVersion, version);
});
