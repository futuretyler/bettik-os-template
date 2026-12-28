import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startRun } from '../src/engine.mjs';
import { openStore } from '../src/store.mjs';
import { bloodflow, calls, client, configure, file, folder, here, home, lines, ok, root, runJudge } from './harness.mjs';

ok('add', 'judge', '--file', here('judge.blood'));
ok('approve', 'judge', '--version', '1');

test('a run does each step, and keeps its request and its result', () => {
    const { run } = runJudge('a sunny day', '--reply-to', 'thread-7');
    assert.equal(run.status, 'completed');
    assert.deepEqual(run.output, { good: true, reason: 'read 25 characters', sent: true });
    assert.equal(readFileSync(join(folder, 'verdict.txt'), 'utf8'), 'good: true\n');
    assert.deepEqual(run.steps.map((step) => [step.step, step.kind, step.name, step.done]), [
        [1, 'command', 'read-file', true], [2, 'agent', 'judge', true], [3, 'write', 'save-verdict', true], [4, 'command', 'count', true], [5, 'message', 'tell-caller', true],
    ]);
    const { step } = ok('inspect', run.id, '--step', '2');
    assert.equal(step.request.prompt, 'Is this good? a sunny day');
    assert.equal(step.result.model, 'test');
    const [asked, told] = lines(calls).slice(-2).map((line) => JSON.parse(line));
    assert.equal(asked.schema.properties.good.description, 'True when the text is good.');
    assert.equal(asked.readOnly, true);
    assert.deepEqual(told, { to: 'thread-7', text: 'good: true. read 25 characters' });
});

test('a run with no reply address sends nothing and still completes', () => {
    const before = lines(calls).length;
    const { run } = runJudge('rain');
    assert.deepEqual([run.output.good, run.output.sent], [false, false]);
    assert.equal(lines(calls).length, before + 1);
});

test('an agent that fails is a result that the workflow decides about', () => {
    const { run } = runJudge('crash');
    assert.equal(run.status, 'completed');
    assert.match(run.output.reason, /^no verdict: The client ended with code 3\. the client crashed$/);
});

test('the workflow can end a run as failed, and the exit code says so', () => {
    const { code, out } = bloodflow('run', 'judge', '--data', JSON.stringify({ file: join(root, 'absent.txt'), folder }));
    assert.equal(code, 1);
    assert.equal(out.run.status, 'failed');
    assert.match(out.run.detail, /cannot be read: .*No such file/);
});

test('a run has its title before a process works on it', () => {
    const store = openStore(home);
    const id = startRun({ store, home }, 'judge', JSON.stringify({ file: 'text.txt', folder }));
    assert.equal(store.run(id).title, 'Judge text.txt');
});

test('an input of the wrong shape starts nothing', () => {
    const before = ok('list').runs.length;
    const { code, error } = bloodflow('run', 'judge', '--data', '{"file": 7}');
    assert.equal(code, 2);
    assert.match(error.message, /field `file`: expected str/);
    assert.equal(ok('list').runs.length, before);
});

test('a role with no client stops the run, and the run goes on after the config names one', () => {
    configure({ messages: client });
    const { code, out } = bloodflow('run', 'judge', '--data', JSON.stringify({ file: file('text.txt', 'sunny'), folder }));
    configure({ agents: { default: client }, messages: client });
    assert.equal(code, 1);
    assert.equal(out.run.status, 'stuck');
    assert.match(out.run.detail, /names no client for the agent role judge/);
    assert.equal(ok('resume', out.run.id).run.output.good, true);
    configure({ agents: { judge: client }, messages: client });
});

test('a file that cannot be written stops the run, and the run goes on after the cause is gone', () => {
    const blocked = join(root, 'blocked'), path = join(blocked, 'verdict.txt');
    mkdirSync(path, { recursive: true });
    const { code, out, error } = bloodflow('run', 'judge', '--data', JSON.stringify({ file: file('text.txt', 'sunny'), folder: blocked }));
    assert.deepEqual([code, out.run.status, error], [1, 'stuck', undefined]);
    assert.match(out.run.detail, /Couldn't write .*verdict\.txt\. EISDIR/);
    rmSync(path, { recursive: true });
    assert.equal(ok('resume', out.run.id).run.status, 'completed');
    assert.equal(readFileSync(path, 'utf8'), 'good: true\n');
});

test('wrong commands name the fault and the way on', () => {
    assert.match(bloodflow('fly').error.message, /Unknown command fly/);
    assert.equal(bloodflow('run', 'absent').error.reason, 'not_found');
    assert.equal(bloodflow('try', 'judge', '--version', '1').code, 2);
    assert.match(bloodflow('correct', 'x').error.message, /--value is missing/);
    assert.match(bloodflow('run', 'judge', '--dta', 'x').error.message, /--dta/);
});

test('the workflow in the README compiles and runs', () => {
    const [, source] = /```blood\n([\s\S]*?)```/.exec(readFileSync(here('../README.md'), 'utf8'));
    ok('add', 'explain-build', '--file', file('explain-build.blood', source));
    ok('approve', 'explain-build', '--version', '1');
    configure({ agents: { watcher: client }, messages: client });
    const { run } = ok('run', 'explain-build', '--data', JSON.stringify({ log: file('build.log', 'ok\ncrash\n') }));
    configure({ agents: { judge: client }, messages: client });
    assert.deepEqual(run.output, { cause: 'unclear', summary: 'No answer: The client ended with code 3. the client crashed' });
});

test('normal calls keep the configured client. A fresh trial needs a restricted client', () => {
    configure({ agents: { judge: { command: client.command } } });
    const { run } = runJudge('sunny');
    assert.equal(run.status, 'completed');
    assert.equal(JSON.parse(lines(calls).at(-1)).restricted, false);
    const before = lines(calls).length;
    const candidate = readFileSync(here('judge.blood'), 'utf8').replace('Is this good?', 'Recheck this.');
    const { version } = ok('add', 'judge', '--file', file('repeat.blood', candidate));
    const [trial] = ok('try', 'judge', '--runs', run.id, '--version', String(version.number), '--fresh').trials;
    assert.equal(trial.status, 'unknown');
    assert.match(trial.detail, /restricted/i);
    assert.equal(lines(calls).length, before);
    configure({ agents: { judge: client }, messages: client });
    const [fresh] = ok('try', 'judge', '--runs', run.id, '--version', String(version.number), '--fresh').trials;
    assert.equal(fresh.status, 'completed');
    assert.equal(JSON.parse(lines(calls).at(-1)).restricted, true);
});
