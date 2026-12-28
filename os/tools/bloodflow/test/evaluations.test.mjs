import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { env, flows, osIn, root, run } from './world.mjs';

const name = 'regression';
const file = join(root, name + '.blood');
const home = (...args) => osIn(env.PERSONAL_HOME, ...args.map(String));
const evaluate = (...args) => home('eval', ...args);
function ok({ code, out, error }) {
    assert.equal(code, 0, JSON.stringify(error));
    return out;
}
function version(summary, correction) {
    writeFileSync(file, `namespace workflow
@derive(std.Json)
pub struct Input { project: str, task: str }
@derive(std.Json)
pub struct Output { summary: str }
pub fn run(input: Input, mut f: flow.Flow) -> Output fails { flow.Stop } {
    Output { summary: "${summary} \${input.task}" }
}
`);
    return ok(flows('add', name, '--file', file, ...correction ? ['--corrects', String(correction)] : [])).version.number;
}
const approve = number => flows('approve', name, '--version', String(number));
const check = number => ok(evaluate('check', name, '--version', number));
const replay = (number, ...ids) => ok(flows('try', name, '--version', String(number),
    ...ids.length ? ['--runs', ids.join(',')] : [])).trials;
const judge = (id, grade, ...more) => evaluate('judge', id, grade, '--reason', 'Read the saved report and compared its proof.', ...more);

test('a project correction without a replay keeps successive checks without closing or duplicating the finding', () => {
    const item = ok(home('learn', 'record', '--project', 'demo', '--category', 'contrast', '--event', 'contrast-1',
        '--value', 'Labels must be readable at minimum brightness.'));
    const retest = (...args) => evaluate('retest', item.id, ...args);
    assert.match(retest('pass', '--ref', 'print-1').error, /reason/);
    assert.match(retest('pass', '--ref', 'print-1', '--reason', 'token=abcdefghijklmnop').error, /secret/);
    ok(retest('fail', '--ref', 'print-1', '--reason', 'Two labels disappeared.'));
    ok(retest('pass', '--ref', 'print-2', '--reason', 'All twelve labels were legible.'));
    const [row] = ok(evaluate('list'));
    assert.equal(row.finding, item.id);
    assert.deepEqual(row.retests.map(record => [record.ref, record.verdict]), [['print-1', 'fail'], ['print-2', 'pass']]);
    assert.equal(ok(home('learn', 'show', 'contrast')).open, 1);
});

test('a changed answer must satisfy the correction, and the saved case protects subsequent releases', () => {
    const first = version('Before');
    assert.deepEqual(check(first).approval, { eligible: true, reason: 'no_cases' });
    ok(approve(first));
    assert.deepEqual([check(1).required, check(1).ready], [false, false], 'no case is not evidence of success');
    const original = run(name, { task: 'print' });
    const correction = ok(home('learn', 'record', '--event', 'missed', '--run', original.id,
        '--category', 'proof', '--value', 'Show proof before the task.')).correction;
    const [example] = ok(evaluate('list', name));
    assert.equal(example.expected, 'Show proof before the task.');
    assert.equal(example.correction, correction);
    const expect = json => evaluate('expect', correction, '--path', '/summary', '--equals', json);
    assert.match(expect('"Before print"').error, /original/);
    assert.match(expect('"token=abcdefghijklmnop"').error, /secret/);
    assert.match(expect('"bad').error, /JSON/);
    const partial = version('Partial', correction);
    const [rejected] = replay(partial);
    ok(judge(rejected.run, 'fail'));
    ok(expect('"Partial print"'));
    assert.equal(check(partial).ready, false, 'adding a matching assertion must not erase a rejected trial');
    assert.equal(check(partial).trials[0].cases[0].method, 'review');
    // A fresh trial passes the new check, but a proposal is still required for this category.
    replay(partial);
    const measured = check(partial);
    assert.equal(measured.ready, true);
    assert.deepEqual(measured.approval, { eligible: false, reason: 'missing_proposal' });
    assert.match(approve(partial).error.message, /proposal/);
    assert.match(expect('"Proof print"').error, /already/);
    ok(evaluate('expect', correction, '--path', '/summary', '--equals', '"Proof print"', '--replace-reason', 'Require the full proof.'));
    assert.equal(ok(evaluate('list', name))[0].revisions, 1);
    const change = summary => {
        const number = version(summary, correction);
        ok(home('learn', 'propose', 'proof', '--layer', 'bloodflow', '--workflow', name, '--version', number,
            '--skip', 'codebase=From a client.', '--skip', 'static-analysis=Runtime only.', '--skip', 'verification=Check each report.',
            '--change', 'Show proof.', '--check', 'Proof precedes the task.'));
        return number;
    };
    const wrong = change('Unrelated');
    assert.deepEqual(check(partial).approval, { eligible: false, reason: 'superseded' });
    const [failed] = replay(wrong);
    const [trial] = check(wrong).trials;
    assert.equal(trial.same, false);
    assert.equal(trial.cases[0].verdict, 'fail');
    assert.match(judge(failed.run, 'pass').error, /automatic/);
    assert.match(approve(wrong).error.message, /eval/);
    assert.deepEqual(check(wrong).approval, { eligible: false, reason: 'replay_required' });
    const fixed = change('Proof');
    replay(fixed);
    assert.equal(check(fixed).ready, true);
    assert.deepEqual(check(fixed).approval, { eligible: true, reason: 'eligible' });
    assert.equal(ok(flows('list', name)).workflows[0].activeVersion, first, 'a passing check never activates a version');
    ok(approve(fixed));
    // Push the original out of the recent control window. No --corrects on this version.
    for (let n = 0; n < 6; n++) run(name, { task: 'new-' + n });
    const regression = version('Unrelated');
    const before = check(regression);
    assert.equal(before.trials.length, 6);
    assert.ok(before.command.includes(original.id));
    assert.match(approve(regression).error.message, /replay/);
    replay(regression, ...before.trials.map(item => item.source));
    assert.equal(check(regression).trials.find(item => item.source === original.id).cases[0].verdict, 'fail');
    assert.match(approve(regression).error.message, /eval/);
    assert.deepEqual(check(1).approval, { eligible: true, reason: 'rollback' });
    ok(approve(1)); // A previously approved rollback stays available.
    assert.equal(ok(evaluate('list', name)).length, 1);
});
