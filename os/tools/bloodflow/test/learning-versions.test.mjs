import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { env, flows, osIn, root, run } from './world.mjs';

function ok({ code, out, error }) {
    assert.equal(code, 0, JSON.stringify(error));
    return out;
}
const learn = (...args) => ok(osIn(env.PERSONAL_HOME, 'learn', ...args));
const name = 'proof';
const file = join(root, 'proof.blood');
const category = 'missing-proof';
const show = () => learn('show', category);
const approve = n => ok(flows('approve', name, '--version', String(n)));
const assess = (trial, verdict = 'pass') => osIn(env.PERSONAL_HOME, 'eval', 'judge', trial, verdict,
    '--reason', 'Compared the report prefix and preserved task with the requested result.');
const correct = run => ok(flows('correct', run.id, '--category', category, '--value', 'Check the output.')).correction.id;

function stage(version, correction, output = version) {
    writeFileSync(file, `namespace workflow
@derive(std.Json)
pub struct Input { project: str, task: str }
@derive(std.Json)
pub struct Output { summary: str }
pub fn run(input: Input, mut f: flow.Flow) -> Output fails { flow.Stop } {
    Output { summary: "${output} \${input.task}" }
}
`);
    ok(flows('add', name, '--file', file, ...correction ? ['--corrects', String(correction)] : []));
    if (!correction) return;
    learn('propose', category, '--layer', 'bloodflow', '--workflow', name, '--version', String(version),
        '--skip', 'codebase=The input is external.', '--skip', 'static-analysis=The values arrive at runtime.',
        '--skip', 'verification=The workflow needs a mandatory proof step.', '--change', 'Include proof.', '--check', 'Inspect the proof.');
}

test('replay covers the staged sample and recent controls, then a rollback attributes a repeat to the active fix', () => {
    stage(1);
    approve(1);
    const first = run(name, { task: 'First' });
    const other = run(name, { task: 'Other' });
    const chosen = correct(first);
    correct(other);
    stage(2, chosen);
    ok(flows('try', name, '--version', '2'));
    assert.match(flows('approve', name, '--version', '2').error.message, /replay/);
    const control = show().proposals[0].replay.trials.find(item => item.source === other.id);
    assert.equal(control.status, 'missing');
    ok(flows('try', name, '--version', '2', '--runs', other.id));
    const trials = show().proposals[0].replay.trials;
    assert.equal(trials[0].cases[0].verdict, 'unjudged');
    assert.equal(trials[1].control.verdict, 'unjudged');
    ok(assess(trials[0].run));
    assert.match(flows('approve', name, '--version', '2').error.message, /eval/);
    ok(assess(trials[1].run, 'fail'));
    assert.match(assess(trials[1].run).error, /already/i);
    assert.match(flows('approve', name, '--version', '2').error.message, /eval/);
    const [retry] = ok(flows('try', name, '--version', '2', '--runs', other.id)).trials;
    assert.match(assess(trials[1].run).error, /latest/);
    assert.equal(show().proposals[0].replay.ready, false, 'an old judgment never applies to a new trial');
    ok(assess(retry.run));
    assert.equal(show().proposals[0].replay.approval.eligible, true);
    // New evidence can arrive between reading the report and asking to activate it.
    const [replacement] = ok(flows('try', name, '--version', '2', '--runs', first.id)).trials;
    assert.match(flows('approve', name, '--version', '2').error.message, /eval/);
    assert.equal(show().proposals[0].state, 'proposed');
    assert.equal(ok(flows('list', name)).workflows[0].activeVersion, 1);
    ok(assess(replacement.run));
    approve(2);
    assert.deepEqual(JSON.parse(show().proposals[0].proof), [replacement.run, retry.run]);
    assert.equal(show().open, 1, 'an unlinked correction stays open even if the run was also a control');
    const later = run(name, { task: 'Later' });
    stage(3, correct(later));
    ok(flows('try', name, '--version', '3', '--limit', '5'));
    for (const trial of show().proposals[0].replay.trials) ok(assess(trial.run));
    approve(3);
    approve(2);
    const rollback = run(name, { task: 'After rollback' });
    assert.equal(rollback.version, 2);
    const repeat = correct(rollback);
    const [third, second] = show().proposals;
    assert.equal(third.monitoring.incidents, 0);
    assert.equal(third.active, false);
    assert.equal(second.state, 'reopened');
    assert.equal(second.monitoring.runs, 2);
    assert.equal(second.monitoring.incidents, 2);
    assert.equal(second.active, true);
    stage(4, repeat, 2);
    ok(flows('try', name, '--version', '4', '--limit', '5'));
    const replay = show().proposals[0].replay;
    const unchanged = replay.trials.find(item => item.corrected);
    assert.deepEqual([unchanged.status, unchanged.same, replay.ready], ['completed', true, false]);
    assert.match(flows('approve', name, '--version', '4').error.message, /replay/);
});
