import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import {
    add, commit, env, finding, flows, ghCalls, git, github, messages, os, pullRequest, reviewed, script,
} from './world.mjs';

env.T3CODE_THREAD_ID = 'primary';
const task = (action, ...args) => os('task', action, ...args.map(String));
const ok = result => { assert.equal(result.code, 0, JSON.stringify(result)); return result.out; };
const show = id => ok(task('show', id));
const reviewNeeded = (pr) => ok(os('pr', 'demo', String(pr), '--until', 'change', '--minutes', '0')).review_needed;

for (const name of ['build-pr', 'pr-review', 'pr-watch', 'review-task', 'verify-deploy']) add(name);

const buildAnswer = (title, summary, body = '## Why\nNeeded.\n\n## Verification\nChecks passed.') => ({
    outcome: 'built', blocker: '', title, summary, body,
});

function reviewTaskAnswer(notDone = 'pass') {
    const command = (ref, detail = 'ok') => ({ kind: 'command', ref, detail });
    const file = (ref) => ({ kind: 'file', ref, detail: 'Present.' });
    const searches = [command('gh pr list'), command('git grep two'), command('git log --grep two')];
    return {
        one_pull_request: true,
        checks: [
            { id: 'problem-real', result: 'pass', summary: 'Real.', evidence: [file('app.txt:1')] },
            { id: 'not-done', result: notDone, summary: 'Checked.', evidence: notDone === 'pass' ? searches : [file('app.txt:1')] },
            { id: 'still-wanted', result: 'pass', summary: 'Wanted.', evidence: [command('cat project.md')] },
            { id: 'buildable', result: 'pass', summary: 'Buildable.', evidence: [command('cat task.md')] },
        ],
    };
}

function verifyAnswer(result, commitId = '') {
    return {
        build: { found: result === 'passed', commit: commitId, evidence: result === 'passed' ? 'Matches build.' : '' },
        checks: [{ number: 1, result, command: 'test -f app.txt', saw: result, evidence: result === 'passed' ? 'app.txt exists' : '' }],
        summary: `Verification ${result}.`,
    };
}

test('unsuccessful outcomes across review-task, pr-review, pr-watch and verify-deploy fail tasks and agree with scorecard', () => {
    ok(os('claim', 'demo'));

    // 1. review-task: flag fails -> retry -> pass advances and unblocks dependent task.
    const reviewTask = ok(task('add', 'demo', '--title', 'Check task', '--done', 'Verify review passes', '--workflow', 'review-task')).id;
    const follower = ok(task('add', 'demo', '--title', 'Follow up', '--done', 'Follow up done', '--need', reviewTask)).id;
    ok(task('approve', reviewTask));
    ok(task('approve', follower));
    script('task_reviewer', { answer: reviewTaskAnswer('fail') });
    assert.equal(ok(task('start', reviewTask)).state, 'failed');
    assert.equal(show(follower).ready, false);
    ok(task('retry', reviewTask, '--reason', 'Re-check after clarifying scope.'));
    script('task_reviewer', { answer: reviewTaskAnswer('pass') });
    assert.equal(ok(task('start', reviewTask)).state, 'review');
    ok(task('finish', reviewTask, '--proof', 'Task review passed.'));
    assert.equal(show(follower).ready, true);

    // 2. pr-review: request_changes and incomplete fail -> retry -> approve advances.
    const pr = pullRequest('outcomes-review', { 'app.txt': 'review\n' });
    const reviewItem = ok(task('add', 'demo', '--title', 'Review PR', '--done', 'Approve PR', '--workflow', 'pr-review', '--pr', pr.number)).id;
    ok(task('approve', reviewItem));
    script('reviewer', { answer: reviewed(finding('blocker', 'Broken path')) });
    assert.equal(ok(task('start', reviewItem)).state, 'failed');
    ok(task('retry', reviewItem, '--reason', 'Retrying review.'));
    script('reviewer', { answer: { ...reviewed(), complete: false } });
    assert.equal(ok(task('start', reviewItem)).state, 'failed');
    ok(task('retry', reviewItem, '--reason', 'Retrying after incomplete review.'));
    script('reviewer', { answer: reviewed() });
    assert.equal(ok(task('start', reviewItem)).state, 'review');

    // 3. pr-watch: closed fails -> retry on merged PR advances.
    const closedPr = pullRequest('outcomes-closed', { 'app.txt': 'closed\n' }, { state: 'CLOSED' });
    const watchClosed = ok(task('add', 'demo', '--title', 'Watch closed', '--done', 'Confirm merge', '--workflow', 'pr-watch', '--pr', closedPr.number)).id;
    ok(task('approve', watchClosed));
    assert.equal(ok(task('start', watchClosed)).state, 'failed');
    github(state => { state.pulls[closedPr.number - 1].state = 'MERGED'; });
    ok(task('retry', watchClosed, '--reason', 'PR reopened and merged.'));
    assert.equal(ok(task('start', watchClosed)).state, 'review');

    // 4. verify-deploy: not_verified fails -> retry -> verified advances.
    const verifyItem = ok(task('add', 'demo', '--title', 'Verify deploy', '--done', 'App file is present', '--workflow', 'verify-deploy')).id;
    ok(task('approve', verifyItem));
    script('verifier', { answer: verifyAnswer('not_verified') });
    assert.equal(ok(task('start', verifyItem)).state, 'failed');
    ok(task('retry', verifyItem, '--reason', 'Deploy finished, verify again.'));
    script('verifier', { answer: verifyAnswer('passed') });
    assert.equal(ok(task('start', verifyItem)).state, 'review');

    // Queue and scorecard must agree about which completed runs advanced.
    const week = ok(os('scorecard', 'demo', '--week', 'current', '--json')).current;
    assert.deepEqual(week.firstAttempt, { passed: 0, total: 4 }, 'all four tasks failed their first attempt');
    const byWorkflow = Object.fromEntries(week.workflows.map(row => [row.workflow, [row.advanced, row.runs]]));
    assert.deepEqual(byWorkflow, {
        'review-task': [1, 2],
        'pr-review': [1, 3],
        'pr-watch': [1, 2],
        'verify-deploy': [1, 2],
    });
});

test('builds, rejections, re-approvals, corrections, retries, replacement commits and merges follow Blood review validity', () => {
    // Keep these PRs open for later corrections and review changes.
    github(state => { state.mergeStateStatus = 'BLOCKED'; });
    const buildTask = ok(task('add', 'demo', '--title', 'Deliver feature', '--done', 'Run test -f app.txt and see feature', '--workflow', 'build-pr')).id;
    const dependent = ok(task('add', 'demo', '--title', 'Ship follow-on', '--done', 'Verify follow-on', '--need', buildTask)).id;
    ok(task('approve', buildTask));
    ok(task('approve', dependent));

    script('builder', {
        sh: 'echo feature-v1 > app.txt; git add app.txt; git commit -q -m "Feature v1"',
        answer: buildAnswer('Deliver feature', 'Added feature v1.'),
    });
    script('reviewer', { answer: reviewed() });
    const built = ok(task('start', buildTask));
    const pr = built.pr;
    const h1 = built.head;
    assert.equal(built.state, 'review');
    assert.equal(built.reviewedHead, h1);
    assert.equal(built.blocked, null);
    assert.equal(reviewNeeded(pr), false);

    // Subsequent rejected review on H1 invalidates the original build review.
    script('reviewer', { answer: reviewed(finding('blocker', 'Edge case')) });
    ok(flows('run', 'pr-review', '--data', JSON.stringify({ project: 'demo', pr })));
    assert.equal(show(buildTask).reviewedHead, null);
    assert.match(show(buildTask).blocked, /Run pr-review/);
    assert.equal(reviewNeeded(pr), true);
    github(state => Object.assign(state.pulls[pr - 1], { state: 'MERGED', merge: h1 }));
    assert.match(task('finish', buildTask, '--proof', 'Checked.').error, /No passing review/);
    assert.equal(show(dependent).ready, false);
    github(state => Object.assign(state.pulls[pr - 1], { state: 'OPEN', merge: null }));

    // A newer approval on H1 restores validity, then an incomplete review revokes it again.
    script('reviewer', { answer: reviewed() });
    ok(flows('run', 'pr-review', '--data', JSON.stringify({ project: 'demo', pr })));
    assert.equal(show(buildTask).reviewedHead, h1);
    assert.equal(reviewNeeded(pr), false);
    script('reviewer', { answer: { ...reviewed(), complete: false } });
    ok(flows('run', 'pr-review', '--data', JSON.stringify({ project: 'demo', pr })));
    assert.equal(show(buildTask).reviewedHead, null);
    assert.equal(reviewNeeded(pr), true);

    // Corrective build fails once, retries, pushes H2; unreviewed correction stays blocked.
    const fixTask = ok(task('add', 'demo', '--title', 'Fix edge case', '--done', 'Run test -f app.txt and see v2', '--workflow', 'build-pr', '--pr', pr)).id;
    ok(task('approve', fixTask));
    script('builder', { answer: { ...buildAnswer('Fix edge case', 'Blocked', ''), outcome: 'blocked', blocker: 'Need clarification' } });
    assert.equal(ok(task('start', fixTask)).state, 'failed');
    ok(task('retry', fixTask, '--reason', 'Checked worktree, no commits pushed.'));
    script('builder', {
        sh: 'echo feature-v2 > app.txt; git add app.txt; git commit -q -m "Feature v2"',
        answer: buildAnswer('Fix edge case', 'Fixed edge case.', ''),
    });
    const fixed = ok(task('start', fixTask));
    const h2 = fixed.head;
    assert.notEqual(h2, h1);
    assert.equal(show(buildTask).head, h2);
    assert.equal(show(buildTask).reviewedHead, null);
    assert.equal(show(fixTask).reviewedHead, null);
    assert.equal(reviewNeeded(pr), true);

    // Manual replacement commit H3 pushed outside build-pr needs its own approving review.
    const branch = github().pulls[pr - 1].head;
    const manual = pullRequest('manual-helper', { 'app.txt': 'tmp\n' }).folder;
    git(manual, 'fetch', '--quiet', 'origin', branch);
    git(manual, 'checkout', '--quiet', '-B', branch, 'FETCH_HEAD');
    const h3 = commit(manual, { 'app.txt': 'feature-v3\n' }, 'Manual replacement');
    git(manual, 'push', '--quiet', 'origin', branch);
    assert.equal(reviewNeeded(pr), true);

    // A rejected review on H3 keeps task head at H2 and leaves review_needed true.
    script('reviewer', { answer: reviewed(finding('blocker', 'Still wrong')) });
    ok(flows('run', 'pr-review', '--data', JSON.stringify({ project: 'demo', pr })));
    assert.equal(show(buildTask).head, h2);
    assert.equal(reviewNeeded(pr), true);

    // Approving H3 updates both build tasks to H3 and clears review_needed.
    script('reviewer', { answer: reviewed() });
    ok(flows('run', 'pr-review', '--data', JSON.stringify({ project: 'demo', pr })));
    assert.equal(show(buildTask).head, h3);
    assert.equal(show(buildTask).reviewedHead, h3);
    assert.equal(show(fixTask).head, h3);
    assert.equal(show(fixTask).reviewedHead, h3);
    assert.equal(reviewNeeded(pr), false);

    // Merge evidence: missing merge commit fails; confirmed merge finishes both tasks and releases dependent work.
    github(state => Object.assign(state.pulls[pr - 1], { state: 'MERGED', merge: null }));
    assert.match(task('finish', buildTask, '--proof', 'Verified.').error, /merge commit/);
    github(state => Object.assign(state.pulls[pr - 1], { state: 'MERGED', merge: h3 }));
    assert.equal(ok(task('finish', fixTask, '--proof', 'Verified v3.')).state, 'done');
    assert.equal(ok(task('finish', buildTask, '--proof', 'Verified v3.')).state, 'done');
    assert.equal(show(dependent).ready, true);
});

test('stale reviews, reverted heads and replay trials cannot override newer evidence, even without home_build_reviews', () => {
    // Part A: Original build H1 -> rejected -> direct corrective build pushes H2 -> GitHub shows H1.
    // Reproduces the legacy SQL bug where home_build_reviews leaked H1 as reviewed_head.
    const taskA = ok(task('add', 'demo', '--title', 'Stale revert guard', '--done', 'Run test -f app.txt and see guard', '--workflow', 'build-pr')).id;
    ok(task('approve', taskA));
    script('builder', {
        sh: 'echo guard-v1 > app.txt; git add app.txt; git commit -q -m "Guard v1"',
        answer: buildAnswer('Stale revert guard', 'Guard v1.'),
    });
    script('reviewer', { answer: reviewed() });
    const builtA = ok(task('start', taskA));
    const prA = builtA.pr;
    const hA1 = builtA.head;

    // Reject H1, then push corrective H2 directly (as a watcher fix does, with no second build task).
    script('reviewer', { answer: reviewed(finding('blocker', 'Guard gap')) });
    ok(flows('run', 'pr-review', '--data', JSON.stringify({ project: 'demo', pr: prA })));
    const fixA = ok(task('add', 'demo', '--title', 'Fix guard', '--done', 'Run test -f app.txt and see v2', '--workflow', 'build-pr', '--pr', prA)).id;
    ok(task('approve', fixA));
    script('builder', {
        sh: 'echo guard-v2 > app.txt; git add app.txt; git commit -q -m "Guard v2"',
        answer: buildAnswer('Fix guard', 'Guard v2.', ''),
    });
    const hA2 = ok(task('start', fixA)).head;
    // Mark fixA done so only original taskA stays in review (matching a watcher-driven fix with no active fix task).
    const db = new DatabaseSync(join(env.PERSONAL_BLOODFLOW_HOME, 'bloodflow.sqlite'));
    try {
        db.prepare("UPDATE home_tasks SET state='done' WHERE id=?").run(fixA);
    } finally { db.close(); }
    assert.equal(show(taskA).head, hA2);

    // Simulate a revert/stale read showing H1 on GitHub: must still require review!
    github(state => { state.pulls[prA - 1].headOid = hA1; });
    assert.equal(reviewNeeded(prA), true, 'reverted/rejected H1 must not pass review_needed after head moved to H2');
    github(state => { delete state.pulls[prA - 1].headOid; });

    // Part B: Overlapping stale pr-review started on H1 finishes AFTER corrective build moved head to H2.
    const taskB = ok(task('add', 'demo', '--title', 'Stale overlap guard', '--done', 'Run test -f app.txt and see overlap', '--workflow', 'build-pr')).id;
    ok(task('approve', taskB));
    script('builder', {
        sh: 'echo overlap-v1 > app.txt; git add app.txt; git commit -q -m "Overlap v1"',
        answer: buildAnswer('Stale overlap guard', 'Overlap v1.'),
    });
    script('reviewer', { answer: reviewed() });
    const builtB = ok(task('start', taskB));
    const prB = builtB.pr;
    const hB1 = builtB.head;

    // Start pr-review on H1 with post=true so it pauses at ask while holding an approval of H1.
    script('reviewer', { answer: reviewed() });
    const waitingH1 = ok(flows('run', 'pr-review', '--data', JSON.stringify({ project: 'demo', pr: prB, post: true }), '--reply-to', 'primary')).run;
    assert.equal(waitingH1.status, 'waiting');
    const answerH1 = messages().at(-1).match(/bloodflow (answer .*) --value/)[1].split(' ');

    // While waitingH1 is open, corrective build pushes H2 and updates taskB.head to H2.
    const fixB = ok(task('add', 'demo', '--title', 'Fix overlap', '--done', 'Run test -f app.txt and see overlap v2', '--workflow', 'build-pr', '--pr', prB)).id;
    ok(task('approve', fixB));
    script('builder', {
        sh: 'echo overlap-v2 > app.txt; git add app.txt; git commit -q -m "Overlap v2"',
        answer: buildAnswer('Fix overlap', 'Overlap v2.', ''),
    });
    const hB2 = ok(task('start', fixB)).head;
    assert.notEqual(hB2, hB1);
    assert.equal(show(taskB).head, hB2);

    // Now finish the older pr-review on H1 with verdict=approve (answer "no" to posting).
    const staleH1 = ok(flows(...answerH1, '--value', 'no')).run;
    assert.deepEqual([staleH1.status, staleH1.output.verdict, staleH1.output.head], ['completed', 'approve', hB1]);
    // Stale approval of H1 must NOT overwrite taskB.head back to H1 or mark H2 reviewed!
    assert.equal(show(taskB).head, hB2);
    assert.equal(show(taskB).reviewedHead, null);
    assert.equal(show(fixB).head, hB2);
    assert.equal(show(fixB).reviewedHead, null);
    assert.equal(reviewNeeded(prB), true);

    // Part C: Overlapping stale pr-review #1 (approve) on H2 finishes AFTER newer pr-review #2 (request_changes) on H2.
    script('reviewer', { answer: reviewed() });
    const waitingH2 = ok(flows('run', 'pr-review', '--data', JSON.stringify({ project: 'demo', pr: prB, post: true, focus: 'first' }), '--reply-to', 'primary')).run;
    assert.equal(waitingH2.status, 'waiting');
    const answerH2 = messages().at(-1).match(/bloodflow (answer .*) --value/)[1].split(' ');

    script('reviewer', { answer: reviewed(finding('blocker', 'Newer blocker on H2')) });
    const newerReject = ok(flows('run', 'pr-review', '--data', JSON.stringify({ project: 'demo', pr: prB, focus: 'second' }))).run;
    assert.deepEqual([newerReject.status, newerReject.output.verdict, newerReject.output.head], ['completed', 'request_changes', hB2]);

    const staleApproveH2 = ok(flows(...answerH2, '--value', 'no')).run;
    assert.deepEqual([staleApproveH2.status, staleApproveH2.output.verdict, staleApproveH2.output.head], ['completed', 'approve', hB2]);
    // Newer rejection on H2 must still win over older approval that ended later!
    assert.equal(show(taskB).reviewedHead, null);
    assert.equal(show(fixB).reviewedHead, null);
    assert.equal(reviewNeeded(prB), true);
    const start = ghCalls().length;
    github(state => { state.mergeStateStatus = 'CLEAN'; });
    try {
        assert.match(os('merge-pr', 'demo', String(prB), hB2, 'main').error, /The current commit needs a fresh review/);
        assert.equal(github().pulls[prB - 1].state, 'OPEN');
        assert.ok(!ghCalls().slice(start).some(({ args }) => args.includes('PUT')), 'stale approval never attempts a merge');
    } finally {
        github(state => { state.mergeStateStatus = 'BLOCKED'; });
    }
    github(state => Object.assign(state.pulls[prB - 1], { state: 'MERGED', merge: hB2 }));
    assert.match(task('finish', taskB, '--proof', 'Checked.').error, /No passing review/);
    github(state => Object.assign(state.pulls[prB - 1], { state: 'OPEN', merge: null }));

    // Part D: A replay trial of pr-review returning approve never authorizes H2, and legacy DB view is not required.
    const db2 = new DatabaseSync(join(env.PERSONAL_BLOODFLOW_HOME, 'bloodflow.sqlite'));
    try {
        db2.exec('DROP VIEW IF EXISTS home_build_reviews');
        db2.prepare(`INSERT INTO runs(id,workflow,version,input,source_run,status,output,started_at,ended_at)
            VALUES ('trial-approve','pr-review',1,?,?,'completed',?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`)
            .run(JSON.stringify({ project: 'demo', pr: prB }), newerReject.id, JSON.stringify({ verdict: 'approve', head: hB2 }));
    } finally { db2.close(); }
    assert.equal(show(taskB).reviewedHead, null);
    assert.equal(reviewNeeded(prB), true);

    // Fresh approving review on H2 clears review_needed even without home_build_reviews view.
    script('reviewer', { answer: reviewed() });
    ok(flows('run', 'pr-review', '--data', JSON.stringify({ project: 'demo', pr: prB, focus: 'final' })));
    assert.equal(show(taskB).reviewedHead, hB2);
    assert.equal(reviewNeeded(prB), false);
});
