import assert from 'node:assert/strict';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { bloodflow, calls, client, configure, folder, here, home, lines, ok, runJudge } from './harness.mjs';

ok('add', 'judge', '--file', here('judge.blood'));
ok('approve', 'judge', '--version', '1');

test('retry a missed delivery without repeating the work or changing the replay record', () => {
    configure({ agents: { judge: client }, messages: { command: ['/usr/bin/false'] } });
    const { run, next } = runJudge('sunny', '--reply-to', 'original');
    assert.equal(run.status, 'completed');
    assert.equal(run.output.sent, false);
    assert.match(next.join(' '), /redeliver .* --step 5/);
    assert.equal(ok('missed').messages[0].run, run.id);
    assert.equal(bloodflow('redeliver', run.id, '--step', '5').code, 1);
    assert.equal(ok('missed').messages[0].attempts, 1);
    configure({ agents: { judge: client }, messages: client });
    const before = lines(calls).length;
    assert.equal(ok('redeliver', run.id, '--step', '5').outcome, 'sent');
    assert.equal(ok('redeliver', run.id, '--step', '5').outcome, 'already_sent');
    assert.equal(lines(calls).length, before + 1);
    assert.equal(JSON.parse(lines(calls).at(-1)).to, 'original');
    assert.equal(JSON.parse(lines(calls).at(-1)).retry, true);
    assert.equal(lines(join(folder, 'count.txt')).length, 1);
    assert.deepEqual(ok('missed').messages, []);
    assert.equal(ok('inspect', run.id, '--step', '5').step.result.sent, false);
    assert.equal(bloodflow('redeliver', run.id, '--step', '3').code, 1);
    const silent = runJudge('local only').run;
    assert.deepEqual(ok('missed').messages, []);
    assert.equal(bloodflow('redeliver', silent.id, '--step', '5').code, 1);
});

test('an uncertain delivery needs a decision and can be acknowledged without another send', () => {
    configure({ agents: { judge: client }, messages: { command: ['/bin/sh', '-c', 'exit 75'] } });
    const { run } = runJudge('sunny', '--reply-to', 'original');
    assert.equal(ok('missed').messages[0].status, 'uncertain');
    assert.doesNotMatch(ok('inspect', run.id).next.join(' '), /redeliver/);
    assert.equal(bloodflow('redeliver', run.id, '--step', '5').error.reason, 'unknown_outcome');
    configure({ agents: { judge: client }, messages: client });
    const before = lines(calls).length;
    assert.equal(ok('redeliver', run.id, '--step', '5', '--confirm-sent').outcome, 'confirmed');
    assert.equal(lines(calls).length, before);
    assert.deepEqual(ok('missed').messages, []);
});

test('a retry with an uncertain result needs fresh confirmation even after a prior confirmation', () => {
    configure({ agents: { judge: client }, messages: { command: ['/bin/sh', '-c', 'exit 75'] } });
    const { run } = runJudge('sunny', '--reply-to', 'original');
    const retry = ['redeliver', run.id, '--step', '5'];
    assert.equal(bloodflow(...retry, '--confirm-sent', '--confirm-unsent').error.reason, 'invalid_arguments');
    assert.equal(bloodflow(...retry, '--confirm-unsent').error.reason, 'delivery_failed');
    assert.equal(bloodflow(...retry).error.reason, 'unknown_outcome');
    configure({ agents: { judge: client }, messages: client });
    const before = lines(calls).length;
    assert.equal(ok(...retry, '--confirm-unsent').outcome, 'sent');
    assert.equal(ok(...retry, '--confirm-unsent').outcome, 'already_sent');
    assert.equal(lines(calls).length, before + 1);
    const [trial] = ok('try', 'judge', '--version', '1', '--runs', run.id).trials;
    assert.equal(bloodflow('redeliver', trial.run, '--step', '5', '--confirm-unsent').error.reason, 'not_found');
    assert.equal(lines(calls).length, before + 1);
});

test('confirmation records success without first reserving a sender', t => {
    configure({ agents: { judge: client } });
    const { run } = runJudge('sunny', '--reply-to', 'original');
    const retry = ['redeliver', run.id, '--step', '5'];
    assert.equal(bloodflow(...retry).error.reason, 'missing_client');
    const db = new DatabaseSync(join(home, 'bloodflow.sqlite'));
    t.after(() => { db.exec('DROP TRIGGER forbid_sender'); db.close(); });
    db.exec(`CREATE TRIGGER forbid_sender BEFORE UPDATE ON deliveries WHEN NEW.status='sending'
        BEGIN SELECT RAISE(ABORT, 'cannot reserve a sender'); END`);
    assert.equal(ok(...retry, '--confirm-sent').outcome, 'confirmed');
    assert.equal(ok(...retry).outcome, 'already_sent');
});

function interruptOriginal(t) {
    configure({ agents: { judge: client }, messages: client });
    const db = new DatabaseSync(join(home, 'bloodflow.sqlite'));
    t.after(() => db.close());
    // Fail after the client exits, before its result reaches the step.
    db.exec(`CREATE TRIGGER interrupt_message BEFORE UPDATE OF result ON steps WHEN json_extract(OLD.request,'$.kind')='message'
        BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
    try { assert.equal(bloodflow('run', 'judge', '--data', JSON.stringify({ file: here('judge.blood'), folder }), '--reply-to', 'original').code, 1); }
    finally { db.exec('DROP TRIGGER interrupt_message'); }
    const { id } = ok('list', 'judge').runs[0];
    assert.equal(ok('inspect', id).run.status, 'stuck');
    return id;
}

test('resume collects an original send even after the client configuration is removed', t => {
    const id = interruptOriginal(t);
    const before = lines(calls).length;
    configure({ agents: { judge: client } });
    const { run } = ok('resume', id);
    assert.equal(run.output.sent, true);
    assert.deepEqual(run.missed, []);
    assert.equal(lines(calls).length, before);
});

test('force cannot resend a message whose original exit code was lost', t => {
    const id = interruptOriginal(t);
    unlinkSync(join(home, 'jobs', `${id}-5`, 'code'));
    const before = lines(calls).length;
    const { run } = ok('resume', id, '--force');
    assert.equal(run.output.sent, false);
    assert.equal(run.missed[0].status, 'uncertain');
    assert.equal(bloodflow('redeliver', id, '--step', '5').error.reason, 'unknown_outcome');
    assert.equal(ok('redeliver', id, '--step', '5', '--confirm-sent').outcome, 'confirmed');
    assert.equal(lines(calls).length, before);
});

test('an interrupted legacy retry needs confirmation when its sender left no receipt', t => {
    configure({ agents: { judge: client }, messages: { command: ['/usr/bin/false'] } });
    const { run } = runJudge('sunny', '--reply-to', 'original');
    const db = new DatabaseSync(join(home, 'bloodflow.sqlite'));
    t.after(() => db.close());
    db.prepare("INSERT INTO deliveries VALUES (?,4,1,'sending',999999,'2001-01-01T00:00:00.000Z')").run(run.id);
    const retry = ['redeliver', run.id, '--step', '5'];
    assert.equal(bloodflow(...retry).error.reason, 'unknown_outcome');
    const dir = join(home, 'jobs', `deliver-${run.id}-4`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'code'), '0\n');
    assert.equal(ok(...retry, '--confirm-unsent').outcome, 'already_sent');
    assert.equal(db.prepare('SELECT status FROM deliveries WHERE run=?').get(run.id).status, 'sent');
});
