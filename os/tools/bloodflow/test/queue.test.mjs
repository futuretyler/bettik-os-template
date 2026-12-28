import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { add, calls, env, first, flows, github, messages, os, reviewed, root, script } from './world.mjs';

env.T3CODE_THREAD_ID = 'primary';
const task = (action, ...args) => os('task', action, ...args.map(String));
const ok = result => { assert.equal(result.code, 0, JSON.stringify(result)); return result.out; };
const status = () => ok(os('status', '--json'));
const show = id => ok(task('show', id));
const newTask = (target, title, ...options) => ok(task('add', target, '--title', title, '--done', 'Run test -f app.txt. The check passes', ...options)).id;
const build = (title, ...options) => newTask('demo', title, '--workflow', 'build-pr', ...options);
const plan = (task, ...args) => flows('run', 'plan-delivery', '--data', JSON.stringify({ project: 'demo', task }), ...args);
add('build-pr');
add('plan-delivery');

test('route an idea once, record a decision and enforce proof and dependencies across projects', () => {
    ok(os('create', 'research'));
    const idea = ok(os('inbox', 'Test the design')).id;
    assert.equal(status().inbox[0].id, idea);
    const source = ok(task('add', 'research', '--from', idea, '--done', 'A report')).id;
    assert.match(task('add', 'research', '--from', idea, '--done', 'Another').error, /routed/);
    assert.deepEqual(status().inbox, []);
    const decision = ok(os('decision', 'research', 'Which size?')).id;
    assert.equal(status().decisions.length, 1);
    ok(os('decide', String(decision), 'Small'));
    assert.deepEqual(status().decisions, []);
    assert.match(os('decide', String(decision), 'Large').error, /answered/);
    assert.match(task('start', source).error, /approval/);
    const delivery = newTask('demo', 'Build a prototype', '--need', source);
    assert.match(task('depend', source, delivery).error, /cycle/);
    assert.deepEqual(show(source).needs, []);
    ok(task('approve', delivery));
    assert.match(task('start', delivery).error, /needs/);
    assert.deepEqual(show(delivery).waitingFor, [source]);
    ok(task('approve', source));
    ok(task('block', source, '--reason', 'Missing samples', '--next', 'Collect two'));
    assert.match(task('start', source).error, /Missing samples/);
    assert.equal(show(source).next, 'Collect two');
    ok(task('unblock', source));
    assert.equal(ok(task('start', source)).state, 'working');
    assert.match(task('finish', source).error, /proof/);
    ok(task('finish', source, '--proof', 'Two samples in the report.'));
    assert.equal(show(delivery).ready, true);
    ok(task('start', delivery));
    ok(task('finish', delivery, '--proof', 'Prototype tested.'));
    assert.equal(show(delivery).state, 'done');
});

test('a successful build does not release a dependency until the same head has merged', async () => {
    ok(os('claim', 'demo'));
    const title = 'Say two';
    const item = build(title);
    const follower = newTask('research', 'Review the prototype', '--need', item);
    ok(task('approve', follower));
    const raw = task => flows('run', 'build-pr', '--data', JSON.stringify({ project: 'demo', task }));
    assert.equal(raw(title).error.reason, 'not_approved');
    assert.equal(raw('unapproved').error.reason, 'queue_required');
    ok(task('approve', item));
    script('builder', { sh: 'echo two > app.txt; git add app.txt; git commit -q -m Two', answer: {
        outcome: 'built', blocker: '', title, summary: 'It is two now.', body: '## Why\nIt was one.\n\n## Verification\nThe checks passed.',
    } });
    script('reviewer', { answer: reviewed() });
    // Keep these PRs open for later corrections and review changes.
    github(state => { state.mergeStateStatus = 'BLOCKED'; });
    const ready = ok(task('start', item));
    assert.equal(ready.state, 'review', JSON.stringify(ready));
    assert.equal(ready.pr, 1);
    assert.equal(github().pulls[0].state, 'OPEN');
    github(state => { state.mergeStateStatus = 'CLEAN'; });
    assert.ok(calls('builder')[0].prompt.includes('The check passes'));
    assert.equal(show(follower).ready, false);
    assert.equal(raw(title).error.reason, 'duplicate');
    const finish = () => task('finish', item, '--proof', 'Tested the app.');
    assert.match(finish().error, /merged/);
    github(state => Object.assign(state.pulls[0], { state: 'MERGED', merge: ready.head, headOid: first }));
    assert.match(finish().error, /head differs/);
    github(state => { state.pulls[0].headOid = undefined; state.pulls[0].merge = null; });
    assert.match(finish().error, /merge commit/);
    github(state => { state.pulls[0].state = 'OPEN'; });
    const correction = build('Fix a detail', '--pr', '1');
    ok(task('approve', correction));
    script('builder', { sh: 'echo three > app.txt; git add app.txt; git commit -q -m Three', answer: {
        outcome: 'built', blocker: '', title, summary: 'It is three now.', body: '',
    } });
    const fixed = ok(task('start', correction));
    assert.notEqual(fixed.head, ready.head);
    assert.match(os('merge-pr', 'demo', '1', fixed.head, 'main').error, /needs a fresh review/);
    add('pr-watch');
    const watch = newTask('demo', 'Watch this correction', '--workflow', 'pr-watch', '--pr', '1');
    ok(task('approve', watch));
    const beforeWatch = messages().length;
    const watching = ok(task('start', watch, '--detach', '--reply-to', 'primary'));
    try {
        for (let i = 0; i < 150 && messages().length === beforeWatch; i++) await delay(100);
        assert.match(messages()[beforeWatch] ?? '', /^NEEDS YOU .*pr-review/s);
    } finally {
        flows('cancel', watching.run);
    }
    github(state => Object.assign(state.pulls[0], { state: 'MERGED', merge: fixed.head }));
    assert.match(finish().error, /review/i, 'a correction did not review its own commit');
    assert.match(task('finish', correction, '--proof', 'Tested.').error, /review/i);
    assert.equal(show(follower).ready, false);
    github(state => Object.assign(state.pulls[0], { state: 'OPEN', merge: null }));
    add('pr-review');
    script('reviewer', { answer: reviewed() });
    const review = ok(flows('run', 'pr-review', '--data', JSON.stringify({ project: 'demo', pr: 1 })));
    assert.equal(review.run.output.head, fixed.head);
    assert.equal(ok(os('pr', 'demo', '1', '--until', 'change', '--minutes', '0')).review_needed, false);
    ok(os('merge-pr', 'demo', '1', fixed.head, 'main'));
    assert.equal(ok(task('finish', correction, '--proof', 'Tested.')).state, 'done');
    assert.equal(ok(finish()).state, 'done');
    assert.equal(show(follower).ready, true);
    assert.equal(calls('builder').length, 2);
    const week = ok(os('scorecard', 'demo', '--week', 'current', '--json')).current;
    assert.equal(week.partial, true);
    assert.deepEqual(week.firstAttempt, { passed: 2, total: 2 }, 'the cancelled watcher and direct review are not task attempts');
    assert.equal(week.interventions.completed, 2, 'both builds finished with proof');
});

test('serializes starts, enforces capacity at the agent boundary and stops at a pause between steps', async () => {
    ok(os('limit', '1'));
    const gate = join(root, 'gate');
    script('planner', { sh: `until test -e '${gate}'; do sleep 0.1; done`, error: 'planner stopped' });
    const one = newTask('demo', 'One', '--workflow', 'plan-delivery');
    ok(task('approve', one));
    const before = calls('planner').length;
    const child = spawn(fileURLToPath(new URL('../../../bin/os', import.meta.url)), ['task', 'start', String(one)], { env, stdio: 'ignore' });
    const closed = once(child, 'close');
    try {
        for (let i = 0; i < 100 && calls('planner').length === before; i++) await delay(100);
        assert.equal(calls('planner').length, before + 1);
        assert.equal(status().active, 1);
        assert.equal(task('start', one).out.run, show(one).run);
        const second = plan('Two');
        assert.match(second.error?.message ?? second.out.run.detail, /slots/);
        assert.equal(calls('planner').length, before + 1);
        ok(os('pause', 'demo'));
    } finally {
        writeFileSync(gate, 'continue');
        await closed;
    }
    const after = show(one);
    assert.equal(after.runStatus, 'stuck');
    assert.equal(flows('resume', after.run).error.reason, 'paused');
    ok(os('resume', 'demo'));
    assert.equal(flows('resume', after.run).out.run.status, 'failed');
    assert.equal(show(one).state, 'failed');
    assert.equal(calls('planner').length, before + 1);
    ok(task('retry', one, '--reason', 'Checked failure, no writes.'));
    assert.equal(show(one).ready, true);
});


test('dispatch considers only approved workflows and rejects a changed task until a new approval', () => {
    const file = join(root, 'review-me.md');
    writeFileSync(file, '# Original');
    const changed = newTask('research', 'Review notes', '--workflow', 'plan-delivery', '--task', file);
    const draft = newTask('research', 'Draft', '--workflow', 'plan-delivery');
    ok(task('approve', changed));
    writeFileSync(file, '# Changed');
    assert.match(task('start', changed).error, /changed/);
    ok(task('approve', changed));
    const result = ok(os('dispatch', 'research'));
    assert.equal(result.started.length, 1, JSON.stringify(result));
    assert.equal(result.started[0].id, changed);
    assert.equal(show(draft).state, 'draft');
    assert.equal(show(changed).state, 'failed');
    assert.match(task('start', changed).error, /retry/);
    const prompt = calls('planner').at(-1).prompt;
    assert.ok(prompt.includes('Changed'));
    assert.ok(prompt.includes('The check passes'), 'file tasks keep their independent acceptance criteria');
    writeFileSync(file, 'A later edit');
    const saved = ok(flows('inspect', show(changed).run)).run;
    assert.match(saved.input.task, /^# Changed/);
    assert.ok(!saved.steps.some(step => step.name === 'read-task'), 'resume reads the approved snapshot from the run');
    assert.equal(show(changed).input.task, file);
    assert.equal(status().tasks.find(item => item.id === changed).input, undefined, 'only task show prints the full input');
    assert.match(task('retry', changed, '--reason', 'Read the stopped run.').error, /changed/);
    assert.match(task('revise', changed, '--done', 'A list of applicable changes.').error, /reason/);
    const revision = ok(task('revise', changed, '--done', 'A list of applicable changes.', '--reason', 'No files were written.'));
    assert.deepEqual([revision.state, revision.attempts, revision.run], ['draft', 1, null]);
    assert.equal(ok(task('approve', changed)).ready, true);
});

test('queued work respects scope and duplicate intake cannot bypass a dependency', () => {
    const id = build('Later');
    ok(task('approve', id));
    assert.match(task('add', 'demo', '--title', 'Later', '--done', 'x', '--workflow', 'build-pr').error, /existing task/);
    const raw = flows('run', 'build-pr', '--data', JSON.stringify({ project: 'demo', task: 'Later\n\nNew instructions' }));
    assert.equal(raw.error?.reason, 'queue_required');
    ok(os('scope', 'demo', 'read'));
    assert.equal(show(id).ready, false);
    assert.match(task('start', id).error, /read/);
    ok(os('scope', 'demo', 'all'));
    assert.equal(show(id).ready, true);
});
