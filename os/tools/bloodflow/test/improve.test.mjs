import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { bloodflow, calls, file, folder, here, home, lines, ok, runJudge } from './harness.mjs';

const judge = readFileSync(here('judge.blood'), 'utf8');
ok('add', 'judge', '--file', here('judge.blood'));
ok('approve', 'judge', '--version', '1');

test('a workflow with an effect of its own does not compile', () => {
    const start = 'pub fn run(', title = '    f.set_title(';
    for (const [source, why] of [
        [judge.replace('-> Output fails', '-> Output needs { std.sys.Fs } fails'), /service_wiring/],
        [judge.replace(title, `    f.set_title(try { provide { std.sys.Host } { std.sys.Fs.read_text("/etc/hosts")? } } catch { _ => "" })\n${title}`), /service_wiring/],
        [judge.replace(start, `extern service C { fn system(line: std.ffi.CStr) -> i32 = "system"; }\n\n${start}`).replace(title, `    f.set_title(std.json.encode(provide { C } { C.system(c"true") }))\n${title}`), /must declare the `ffi`/],
    ]) {
        const { code, error } = bloodflow('add', 'judge', '--file', file('effect.blood', source));
        assert.equal(code, 1);
        assert.equal(error.reason, 'compile_failed');
        assert.match(error.message, why);
    }
});

test('installation never promotes a workflow, even before its first run', () => {
    const first = ok('add', 'draft', '--file', here('patience.blood')).version;
    assert.equal(first.active, false);
    assert.equal(ok('inspect', 'draft').workflow.activeVersion, null);
    assert.equal(bloodflow('run', 'draft').error.reason, 'not_approved');
    ok('approve', 'draft', '--version', '1');
    const next = ok('add', 'draft', '--file', here('patience.blood')).version;
    assert.equal(next.active, false);
    assert.equal(ok('list', 'draft').workflows[0].activeVersion, 1);
});

test('a correction becomes a version, a trial shows its effect, and an approval makes it active', () => {
    const { run } = runJudge('a grey day');
    assert.equal(run.output.good, false);
    const { correction } = ok('correct', run.id, '--value', 'Grey is good too.');
    const fixed = file('fixed.blood', judge.replace('(value.good, value.reason.clone())', '(value.good || text.stdout.contains("grey"), value.reason.clone())'));
    const { version } = ok('add', 'judge', '--file', fixed, '--corrects', String(correction.id), '--description', 'Grey is good');
    assert.deepEqual(version, { workflow: 'judge', number: 2, active: false });
    assert.equal(runJudge('grey').run.version, 1);

    const did = () => [lines(calls).length, lines(join(folder, 'count.txt')).length, readFileSync(join(folder, 'verdict.txt'), 'utf8')];
    const unchanged = did();
    const { trials: [trial] } = ok('try', 'judge', '--version', '2');
    assert.deepEqual(did(), unchanged, 'a trial changes nothing');
    assert.equal(trial.sourceRun, run.id);
    assert.equal(trial.status, 'completed');
    assert.equal(trial.sameResult, false);
    assert.deepEqual(trial.resultChanges, [{ path: 'output.good', before: false, after: true }]);
    assert.deepEqual(trial.stepChanges.map(({ step, pastStep, name, changes }) => [step, pastStep, name, changes]), [
        [3, 3, 'save-verdict', [{ path: 'text', before: 'good: false\n', after: 'good: true\n' }]],
        [5, 5, 'tell-caller', [{ path: 'text', before: 'good: false. read 24 characters', after: 'good: true. read 24 characters' }]],
    ]);
    assert.equal(trial.corrections[0].text, 'Grey is good too.');

    assert.deepEqual(ok('approve', 'judge', '--version', '2').previousVersion, 1);
    assert.deepEqual([runJudge('grey').run.version, runJudge('grey').run.output.good], [2, true]);
    ok('approve', 'judge', '--version', '1');
    assert.equal(runJudge('grey').run.version, 1);
    assert.equal(ok('source', 'judge', '--version', '2').trim(), readFileSync(fixed, 'utf8').trim());
});

test('a trial does a read-only step again only with --fresh, and never a step that can change something', () => {
    const { run } = runJudge('a sunny day');
    const prompt = file('prompt.blood', judge.replace('Is this good?', 'Is this really good?'));
    const { version: asks } = ok('add', 'judge', '--file', prompt);
    const attempt = (number, ...options) => ok('try', 'judge', '--version', String(number), '--runs', run.id, ...options).trials[0];
    const before = lines(calls).length;
    const unknown = attempt(asks.number);
    assert.equal(unknown.status, 'unknown');
    assert.match(unknown.detail, /no result for the step judge .*--fresh can run it/);
    assert.deepEqual(unknown.stepChanges.map(({ name, changes }) => [name, changes]), [['judge', [{ path: 'prompt', before: 'Is this good? a sunny day', after: 'Is this really good? a sunny day' }]]]);
    assert.equal(lines(calls).length, before);
    const fresh = attempt(asks.number, '--fresh');
    assert.equal(fresh.status, 'completed');
    assert.equal(lines(calls).length, before + 1, 'one agent call and no message');

    const read = file('read.blood', judge.replace('args: [input.file.clone()]', 'args: ["-n", input.file.clone()]'));
    const { version: reads } = ok('add', 'judge', '--file', read);
    for (const flags of [[], ['--fresh']]) {
        const missing = attempt(reads.number, ...flags);
        assert.equal(missing.status, 'unknown');
        assert.match(missing.detail, /step read-file .*saved command result/);
        assert.doesNotMatch(missing.detail, /--fresh/);
    }
    assert.equal(lines(calls).length, before + 1);

    const { version: counts } = ok('add', 'judge', '--file', file('count.blood', judge.replace('echo done', 'echo DONE')));
    const counted = lines(join(folder, 'count.txt')).length;
    const refused = attempt(counts.number, '--fresh');
    assert.match(refused.detail, /step count .*does not run a step that can change something/);
    // The state that a trial has when bloodflow is killed after it saved this step.
    const db = new DatabaseSync(join(home, 'bloodflow.sqlite'));
    db.prepare("UPDATE runs SET status = 'running', ended_at = NULL WHERE id = ?").run(refused.run);
    db.close();
    assert.equal(ok('resume', refused.run, '--force').run.status, 'unknown');
    assert.equal(lines(join(folder, 'count.txt')).length, counted);
});

test('a trial that writes another file does not have the same result', () => {
    const { run } = runJudge('a sunny day');
    const { version } = ok('add', 'judge', '--file', file('text.blood', judge.replace('"good: ${good}\\n"', '"GOOD: ${good}\\n"')));
    const { trials: [trial] } = ok('try', 'judge', '--version', String(version.number), '--runs', run.id);
    assert.deepEqual([trial.status, trial.sameResult, trial.resultChanges, trial.stepChanges.map((step) => step.name)], ['completed', false, [], ['save-verdict']]);
});
