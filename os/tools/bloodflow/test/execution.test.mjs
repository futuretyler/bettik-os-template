import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openStore } from '../src/store.mjs';
import { bloodflow, calls, file, folder, here, home, lines, ok } from './harness.mjs';

test('trial creation rejects unfinished sources inside the store and checks the entire batch before starting', t => {
    const store = openStore(home);
    t.after(() => store.close());
    const workflow = 'sources';
    store.addVersion(workflow, { source: '', description: '', program: Buffer.from([]), sha256: '', toolchain: '' }, []);
    const options = { workflow, version: 1, input: '{}' };
    store.addRun({ ...options, id: 'ready' });
    store.settle('ready', 'completed');
    store.addRun({ ...options, id: 'pending' });
    assert.equal(bloodflow('try', workflow, '--version', '1', '--runs', 'ready,pending').error.reason, 'invalid_arguments');
    assert.deepEqual(store.runs({ trialsOf: 'ready', limit: 1 }), []);
    assert.throws(() => store.addRun({ ...options, id: 'trial', sourceRun: 'pending' }), { reason: 'invalid_arguments' });
    assert.deepEqual(store.runs({ trialsOf: 'pending', limit: 1 }), []);
});

test('a waiting run keeps its version when the new version rejects its input', () => {
    ok('add', 'patience', '--file', here('patience.blood'));
    ok('approve', 'patience', '--version', '1');
    const input = JSON.stringify({ folder, seconds: '0', rest: 0 });
    const { run } = ok('run', 'patience', '--data', input);
    assert.equal(run.status, 'waiting');

    const source = readFileSync(here('patience.blood'), 'utf8').replace('struct Input {', 'struct Input { required: str,');
    ok('add', 'patience', '--file', file('changed.blood', source));
    ok('approve', 'patience', '--version', '2');
    assert.equal(bloodflow('run', 'patience', '--data', input).error.reason, 'invalid_input');
    assert.deepEqual(ok('list', 'patience').runs.map(row => row.id), [run.id]);

    const { run: done } = ok('answer', run.id, '--step', '3', '--value', 'yes');
    assert.equal(done.version, 1);
    assert.deepEqual(done.output, { said: 'slept', answer: 'yes' });
    const { trials: [trial] } = ok('try', 'patience', '--version', '2', '--runs', run.id);
    assert.equal(trial.status, 'unknown');
    assert.deepEqual(ok('inspect', trial.run).run.steps, []);
    assert.deepEqual(lines(join(folder, 'starts.txt')), ['start']);
});

test('a fresh trial consumes identical requests in order without repeating their effects', () => {
    const source = `namespace workflow
@derive(std.Json)
pub struct Input { folder: str }
@derive(std.Json)
pub struct Output { first: str, second: str }
pub fn run(input: Input, mut f: flow.Flow) -> Output fails { flow.Stop } {
    let step = flow.Command { name: "count", program: "/bin/sh", directory: input.folder.clone(),
        args: ["-c", "echo mark >> marks.txt; wc -l < marks.txt"] }
    let first = f.command(step)?
    let second = f.command(step)?
    Output { first: first.stdout.trim(), second: second.stdout.trim() }
}`;
    ok('add', 'repeat', '--file', file('repeat.blood', source));
    ok('approve', 'repeat', '--version', '1');
    const { run } = ok('run', 'repeat', '--data', JSON.stringify({ folder }));
    const { trials: [trial] } = ok('try', 'repeat', '--version', '1', '--runs', run.id, '--fresh');
    const replay = ok('inspect', trial.run).run;
    assert.equal(replay.status, 'completed');
    assert.deepEqual(replay.steps.map(step => step.reusedStep), [1, 2]);
    assert.deepEqual(replay.output, { first: '1', second: '2' });
    assert.deepEqual(lines(join(folder, 'marks.txt')), ['mark', 'mark']);
});

test('a fresh trial can only continue an agent session that it started itself', () => {
    const source = readFileSync(here('judge.blood'), 'utf8');
    ok('add', 'sessions', '--file', here('judge.blood'));
    ok('approve', 'sessions', '--version', '1');
    const { run } = ok('run', 'sessions', '--data', JSON.stringify({ file: file('sample', 'sunny'), folder }));
    const follow = source.replace('.Done { value, .. } => (value.good, value.reason.clone()),', `.Done { value, session, .. } => {
            let _ = f.agent<Verdict>(flow.Agent { name: "follow", role: "judge", title: "Follow up",
                prompt: "Check again", session: session.clone(), read_only: true })?
            (value.good, value.reason.clone())
        },`);
    const trial = candidate => {
        const { version } = ok('add', 'sessions', '--file', file('follow.blood', candidate));
        return ok('try', 'sessions', '--version', String(version.number), '--runs', run.id, '--fresh').trials[0];
    };
    const before = lines(calls).length;
    const reused = trial(follow);
    assert.equal(reused.status, 'unknown');
    assert.match(reused.detail, /session of the past run/);
    assert.equal(lines(calls).length, before);

    const fresh = trial(follow.replace('Is this good?', 'Reconsider this.'));
    assert.equal(fresh.status, 'completed');
    const requests = lines(calls).slice(before).map(line => JSON.parse(line));
    assert.deepEqual(requests.map(r => [r.restricted, r.session]), [[true, ''], [true, 'session-1']]);
});

test('an answer and its run transition commit together, and a late failure cannot overwrite completion', t => {
    ok('add', 'confirm', '--file', here('patience.blood'));
    ok('approve', 'confirm', '--version', '1');
    const { run } = ok('run', 'confirm', '--data', JSON.stringify({ folder, seconds: '0', rest: 0 }));
    const db = new DatabaseSync(join(home, 'bloodflow.sqlite'));
    t.after(() => db.close());
    db.exec(`CREATE TRIGGER interrupt_answer BEFORE UPDATE OF status ON runs WHEN OLD.status='waiting'
        BEGIN SELECT RAISE(ABORT, 'interrupted answer'); END`);
    const submit = ['answer', run.id, '--step', '3', '--value', 'yes'];
    assert.notEqual(bloodflow(...submit).code, 0);
    db.exec('DROP TRIGGER interrupt_answer');
    const { run: pending } = ok('inspect', run.id);
    assert.equal(pending.status, 'waiting');
    assert.equal(pending.steps.at(-1).done, false);
    assert.equal(ok(...submit).run.output.answer, 'yes');
    const store = openStore(home);
    t.after(() => store.close());
    assert.throws(() => store.settle(run.id, 'failed'), { reason: 'conflict' });
    assert.equal(store.run(run.id).status, 'completed');
});
