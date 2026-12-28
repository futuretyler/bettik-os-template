import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { scorecards } from '../../home/scorecard.mjs';
import { env, os } from './world.mjs';

env.TZ = 'America/New_York';
function ok(result) {
    assert.equal(result.code, 0, JSON.stringify(result.error));
    return result.out;
}
const score = (...args) => ok(os('scorecard', '--week', '2026-W10', '--json', ...args));
const monday = '2026-03-02T05:00:00.000Z', saturday = '2026-03-07T10:00:00.000Z';
const prior = '2026-03-02T04:59:59.999Z', sunday = '2026-03-09T03:59:59.999Z';

test('the weekly report compares local ISO weeks and counts real attempts, linked returns and answered questions', () => {
    ok(os('status', '--json'));
    const db = new DatabaseSync(join(env.PERSONAL_BLOODFLOW_HOME, 'bloodflow.sqlite'));
    try {
        for (const name of ['verify-deploy', 'pr-review', 'snapshot-home']) {
            db.prepare("INSERT INTO versions VALUES (?,1,'','',x'00','','',?)").run(name, prior);
        }
        const run = (id, time, status, result, task = null, name = 'verify-deploy', project = 'demo:app', source = null) => {
            db.prepare(`INSERT INTO runs(id,workflow,version,input,source_run,status,output,started_at,ended_at,detail)
                VALUES (?,?,1,?,?,?,?,?,?,?)`).run(id, name, JSON.stringify({ project }), source, status,
                JSON.stringify(result), time, time, id === 'cancel' ? 'A person cancelled the run.' : null);
            if (task) db.prepare("INSERT INTO requests VALUES (?,?)").run('task:' + task, id);
        };
        run('old', prior, 'completed', { verdict: 'verified' });
        run('failed', monday, 'completed', { verdict: 'not_verified' }, '1:1');
        run('retry', saturday, 'completed', { verdict: 'verified' }, '1:2');
        run('first', sunday, 'completed', { verdict: 'verified' }, '2:1');
        run('next', '2026-03-09T04:00:00.000Z', 'failed', null);
        run('cancel', saturday, 'failed', null);
        run('trial', saturday, 'completed', { verdict: 'verified' }, null, 'verify-deploy', 'demo:app', 'failed');
        run('snapshot', saturday, 'completed', {}, null, 'snapshot-home', 'bettik-os');
        run('different', saturday, 'completed', { verdict: 'request_changes' }, null, 'pr-review', 'other');
        for (const [id, last, attempts] of [[1, 'retry', 2], [2, 'first', 1]]) {
            db.prepare(`INSERT INTO home_tasks(id,target,title,criteria,workflow,input,state,attempts,run)
                VALUES (?,'demo:app','Check','See proof','verify-deploy','{}','done',?,?)`).run(id, attempts, last);
            db.prepare(`INSERT INTO home_history(project,actor,action,note,at)
                VALUES ('demo','me','finish',?,'2026-03-09 03:59:59')`).run(String(id));
        }
        const step = (id, n, kind, result) => db.prepare("INSERT INTO steps VALUES (?,?,?,?,NULL,?,?)")
            .run(id, n, JSON.stringify({ kind, role: 'verifier' }), JSON.stringify(result), saturday, saturday);
        step('failed', 0, 'ask', { answer: 'do not print the answer' });
        step('retry', 0, 'agent', { model: 'example' });
        step('retry', 1, 'agent', { model: 'example' });
        step('first', 0, 'agent', { model: 'example' });
        step('trial', 0, 'agent', { model: 'unexpected' });
        step('different', 0, 'agent', { model: 'hidden@example.com' });
        db.prepare(`INSERT INTO home_proposals(category,target,layer,skipped,solution,test,workflow,version,state,proposed_at,actor,shipped_at)
            VALUES ('proof','*','bloodflow','{}','Match','Check','verify-deploy',1,'shipped',?,'me',?)`).run(monday, monday);
        function finding(event, id, source, state = 'recorded') {
            const { lastInsertRowid } = db.prepare("INSERT INTO corrections(run,text,created_at) VALUES (?,'Private note',?)").run(id, saturday);
            db.prepare(`INSERT INTO home_findings(event,target,source,correction,category,state,occurred_at,actor)
                VALUES (?,'demo:app',?,?,'proof',?,?,'me')`).run(event, source, lastInsertRowid, state, saturday);
        }
        finding('review', 'retry', 'human-review');
        finding('same-incident', 'retry', 'agent-review');
        finding('escaped', 'first', 'after-merge');
        finding('unchecked', 'failed', 'agent-review', 'pending');
        finding('ignored', 'old', 'after-merge', 'dismissed');
    } finally { db.close(); }
    const result = score('demo');
    const { current, previous } = result;
    assert.equal(current.week, '2026-W10');
    assert.equal(current.from, monday);
    assert.equal(current.until, '2026-03-09T04:00:00.000Z');
    assert.equal(previous.week, '2026-W09');
    assert.deepEqual([current.runs, previous.runs, score().current.runs], [3, 1, 4]);
    assert.deepEqual([current.beforeMerge, current.afterMerge], [1, 1]);
    assert.deepEqual(current.firstAttempt, { passed: 1, total: 2 });
    assert.deepEqual(current.recurrence, { incidents: 2, eligible: 2 });
    assert.deepEqual(current.repeats, { repeated: 2, incidents: 2 });
    assert.deepEqual(current.interventions, { answers: 1, corrections: 1, completed: 2 });
    assert.deepEqual(current.workflows, [{ workflow: 'verify-deploy', version: 1, runs: 3, advanced: 2, corrected: 2 }]);
    assert.deepEqual(current.models, [{ role: 'verifier', model: 'example', calls: 3, errors: 0, runs: 2, advanced: 2 }]);
    assert.doesNotMatch(JSON.stringify(result), /Private note|print the answer|unexpected/);
    assert.doesNotMatch(JSON.stringify(score()), /hidden@example/);
    assert.match(ok(os('scorecard', 'demo', '--week', '2026-W10')), /First attempt.*50%.*1\/2/i);
});

test('cross-layer returns respect project and date, and do not require a workflow', () => {
    ok(os('status', '--json'));
    const monday = '2026-03-10T00:00:00Z', saturday = '2026-03-14T12:00:00Z', sunday = '2026-03-15T12:00:00Z';
    const db = new DatabaseSync(join(env.PERSONAL_BLOODFLOW_HOME, 'bloodflow.sqlite'));
    try {
        db.prepare(`INSERT INTO home_proposals(category,target,layer,skipped,solution,test,state,proposed_at,actor,shipped_at)
            VALUES ('format','demo:app','verification','{}','Match','Check','shipped',?,'me',?)`).run(monday, saturday);
        const add = db.prepare(`INSERT INTO home_findings(event,target,source,category,state,occurred_at,actor)
            VALUES (?,?,'chat','format','recorded',?,'me')`);
        add.run('before', 'demo:app', monday);
        add.run('after', 'demo:app', sunday);
        add.run('sibling', 'demo:site', sunday);
    } finally { db.close(); }
    assert.deepEqual(ok(os('scorecard', 'demo', '--week', '2026-W11', '--json')).current.repeats, { repeated: 1, incidents: 3 });
    assert.match(ok(os('scorecard', 'demo', '--week', '2026-W11')), /Other incidents\s+3/);
});

test('old private project labels stay out of the project selector', () => {
    ok(os('status', '--json'));
    const db = new DatabaseSync(join(env.PERSONAL_BLOODFLOW_HOME, 'bloodflow.sqlite'));
    try {
        db.exec('BEGIN');
        db.prepare(`INSERT INTO home_findings(event,target,source,category,state,occurred_at,actor)
            VALUES ('legacy',?,'chat','format','recorded',?,'me')`).run('private@example.com', saturday);
        const data = scorecards(db, Date.parse('2026-03-16T14:00:00Z'));
        assert.doesNotMatch(JSON.stringify(data.projects), /private@example/);
        assert.ok(data.report('2026-W10').current.other > 0, 'still count the observation');
    } finally { db.exec('ROLLBACK'); db.close(); }
});

test('empty weeks, ISO year boundaries and invalid weeks have explicit results', () => {
    const empty = ok(os('scorecard', '--week', '2021-W01', '--json'));
    assert.equal(empty.previous.week, '2020-W53');
    assert.equal(empty.current.firstAttempt.total, 0);
    assert.match(ok(os('scorecard', '--week', '2021-W01')), /No project activity/);
    for (const week of ['2025-W53', '2025-W00', '2025-W1', 'bad']) assert.notEqual(os('scorecard', '--week', week).code, 0);
});
