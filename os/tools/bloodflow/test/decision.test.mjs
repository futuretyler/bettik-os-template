import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { admitAgent, authorize, changeRun, dispatchable, jobAction, programReply, readiness, recover, slots, stepAction, transition } from '../../decision/index.mjs';
import { messageResult, messageStatus, retryMessage, threadAction } from '../../decision/index.mjs';
import { candidateDecision, controlLimit, expectationAction, includeCase, judgment, replayAction, trialScore } from '../../decision/index.mjs';
import {
    applyReview, finishBuild, headUpdate, initialReviewState, reviewValid, reviewValidity,
    settlementAction, taskNeedsReview, workflowAdvances,
} from '../../decision/index.mjs';

const states = ['draft', 'approved', 'working', 'review', 'failed', 'done'];
const kinds = ['manual', 'workflow', 'build'];
const merge = { merged: true, hasMerge: true, sameHead: true, reviewed: true };

test('only permitted queue actions change a task, including on retry and repeated approval', () => {
    const allowed = {
        approve: { draft: 'approved', approved: 'approved' },
        revise: { draft: 'draft', approved: 'draft', failed: 'draft' },
        depend: { draft: 'draft' },
        block: { draft: 'draft', approved: 'approved' },
        unblock: { draft: 'draft', approved: 'approved' },
        retry: { failed: 'approved' },
    };
    for (const kind of kinds) {
        const actions = {
            ...allowed,
            succeed: kind === 'manual' ? {} : { working: 'review' },
            fail: kind === 'manual' ? {} : { working: 'failed' },
            finish: kind === 'manual' ? { working: 'done' } : { review: 'done' },
        };
        for (const [action, next] of Object.entries(actions)) {
            for (const state of states) {
                const facts = kind === 'build' && action === 'finish' ? { kind, ...merge } : { kind };
                const expected = next[state] ? { state: next[state], reason: null } : { state, reason: 'conflict' };
                assert.deepEqual(transition(state, action, facts), expected, [kind, state, action].join(' '));
            }
        }
    }
});

test('starting requires approval, scope, no blocker, finished prerequisites and an unpaused project', () => {
    for (const kind of kinds) {
        for (const state of states) {
            const reason = state === 'draft' ? 'not_approved' : state === 'approved' ? null : 'duplicate';
            assert.deepEqual(transition(state, 'start', { kind }), { state: reason ? state : 'working', reason });
        }
        for (const flag of ['restricted', 'blocked', 'waiting', 'paused']) {
            assert.deepEqual(transition('approved', 'start', { kind, [flag]: true }),
                { state: 'approved', reason: flag === 'restricted' ? 'scope' : flag }, `${kind} ${flag}`);
        }
    }
});

test('a build stays in review if any one piece of merge evidence is missing', () => {
    const reasons = { merged: 'pending', hasMerge: 'missing_merge', sameHead: 'changed', reviewed: 'review' };
    for (const [flag, reason] of Object.entries(reasons)) {
        const facts = { kind: 'build', ...merge, [flag]: false };
        assert.deepEqual(transition('review', 'finish', facts), { state: 'review', reason }, flag);
    }
});

test('management respects ownership but can still lift a pause or change scope', () => {
    const scopes = { all: ['manual', 'read', 'write', 'manage'], read: ['manual', 'read', 'manage'], manual: ['manual', 'manage'] };
    for (const [scope, allowed] of Object.entries(scopes)) {
        for (const mode of scopes.all) {
            assert.equal(authorize(scope, mode, { owned: false, paused: false }), allowed.includes(mode) ? null : 'scope');
            if (!allowed.includes(mode)) continue;
            assert.equal(authorize(scope, mode, { owned: true, paused: false }), 'owned');
            assert.equal(authorize(scope, mode, { owned: false, paused: true }), mode === 'manage' ? null : 'paused');
        }
    }
});

test('the decision boundary rejects unknown names and nonboolean flags', () => {
    assert.throws(() => transition('ready', 'start', { kind: 'manual' }));
    assert.throws(() => transition('draft', 'publish', { kind: 'manual' }));
    assert.throws(() => transition('approved', 'start', { kind: 'unknown' }));
    assert.throws(() => transition('approved', 'start', { kind: 'build', paused: 'false' }));
    assert.throws(() => authorize('public', 'read', { owned: false, paused: false }));
    assert.throws(() => authorize('all', 'run', { owned: false, paused: false }));
    assert.throws(() => authorize('all', 'write', { owned: 0, paused: false }));
});

test('the board shows the first blocker even on a draft and agrees with start on approved tasks', () => {
    const facts = { kind: 'build', waiting: true, blocked: true, paused: true, restricted: true };
    for (const [key, reason] of [['restricted', 'scope'], ['blocked', 'blocked'], ['waiting', 'waiting'], ['paused', 'paused']]) {
        assert.deepEqual(readiness('draft', facts), { ready: false, reason });
        assert.deepEqual(readiness('approved', facts), { ready: false, reason });
        assert.equal(transition('approved', 'start', facts).reason, reason);
        facts[key] = false;
    }
    assert.deepEqual(readiness('approved', facts), { ready: true, reason: null });
    assert.deepEqual(readiness('review', facts), { ready: false, reason: 'review' });
    assert.deepEqual(readiness('review', { ...facts, reviewed: true }), { ready: false, reason: null });
    assert.deepEqual(readiness('review', { kind: 'workflow' }), { ready: false, reason: null });
});

test('dispatch skips manual, unready and foreign tasks, and an agent must still have a slot when it starts', () => {
    assert.equal(dispatchable('manual', true, false), false);
    assert.equal(dispatchable('build', true, true), false);
    assert.equal(dispatchable('workflow', false, false), false);
    assert.equal(dispatchable('workflow', true, false), true);
    assert.equal(slots(3, 2), 0);
    assert.equal(slots(1, 3), 2);
    assert.equal(admitAgent('reviewer', true, 1, 2), null);
    assert.equal(admitAgent('reviewer', false, 0, 2), 'scope');
    assert.equal(admitAgent('builder', false, 1, 2), null);
    assert.equal(admitAgent('builder_fallback', false, 2, 2), 'capacity');
    assert.equal(admitAgent('planner', true, 3, 2), 'capacity');
    assert.throws(() => slots(-1, 2));
    assert.throws(() => slots(2 ** 32, 2));
    assert.throws(() => admitAgent('other', 'true', 0, 1));
});

test('job recovery passes evidence and retry permission separately through WebAssembly', () => {
    assert.equal(recover({ finished: true, driver: true, force: true }), 'collect');
    assert.equal(recover({ finished: false, worker: true, force: true }), 'wait');
    assert.equal(recover({ finished: false }), 'inspect');
    assert.equal(recover({ finished: false, readOnly: true }), 'retry');
    assert.throws(() => recover({ finished: false, force: 'false' }));
});

test('execution decisions reject invalid facts and keep a mismatched open request from launching', () => {
    const reply = { state: 'step', at: 2, text: 'request' };
    assert.equal(programReply(reply, 'live', 2, { request: 'changed' }), 'drift');
    assert.equal(programReply(reply, 'trial', 2, { request: 'request' }), 'request');
    assert.throws(() => programReply({ ...reply, at: 2 ** 32 }, 'live', 0));
    assert.throws(() => programReply({ ...reply, state: 'unexpected' }, 'live'));
    assert.throws(() => stepAction('unexpected', {}));
    assert.throws(() => jobAction({ finished: false, readOnly: false, open: true, force: 'false', retried: false }));
    assert.deepEqual(changeRun({ status: 'running', ended_at: 'closed' }, 'claim'), { reason: 'conflict' });
});

test('a receipt crosses the decision boundary without client text or unchecked confirmation flags', () => {
    const message = { trial: false, addressed: true, failed: true, uncertain: false, receipt: 'sending' };
    assert.equal(messageStatus(message, { starting: true }), 'sending');
    assert.equal(messageStatus(message, { finished: true, code: 75 }), 'uncertain');
    assert.equal(messageStatus(message, { finished: true, code: 0 }), 'sent');
    assert.equal(messageResult(null), 'uncertain');
    assert.equal(messageResult({ code: 0, late: true }), 'uncertain');
    assert.deepEqual(retryMessage('uncertain', { client: true }), { action: 'unknown_outcome', receipt: null });
    assert.deepEqual(retryMessage('uncertain', { client: true, unsent: true }), { action: 'send', receipt: 'sending' });
    assert.throws(() => retryMessage('uncertain', { client: true, unsent: 'false' }));
    assert.throws(() => messageStatus({ ...message, receipt: 'invalid' }));
    assert.throws(() => messageStatus(message, { finished: true }));
    assert.throws(() => messageResult({ code: 2 ** 32 }));
    assert.throws(() => threadAction({ known: true, pending: true, retry: false, pauses: -1 }));
});

test('only an explicit build writes the cache, and changed rules cannot use a stale engine', t => {
    const dir = mkdtempSync(join(tmpdir(), 'decision-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    cpSync(new URL('../../decision/', import.meta.url), dir,
        { recursive: true, filter: file => !file.endsWith('/.blood') });
    const run = (...args) => spawnSync(process.execPath, ['build.mjs', ...args], { cwd: dir, encoding: 'utf8' });
    const missing = run('--check');
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /build\.mjs/);
    assert.equal(existsSync(join(dir, '.blood')), false);
    const build = run();
    assert.equal(build.status, 0, build.stderr);
    assert.equal(run('--check').status, 0);
    for (const name of ['engine.blood', 'execution.blood', 'delivery.blood', 'evaluation.blood', 'outcomes.blood', 'reviews.blood', 'launch.blood', 'learning.blood', 'github.blood', 'governance.blood', 'snapshot.blood', 'machine.blood', 'tool_verify.blood']) {
        appendFileSync(join(dir, name), '\n// changed\n');
        assert.equal(run('--check').status, 1, name);
        assert.equal(run().status, 0);
    }
});

test('replay and approval decisions cross the WebAssembly boundary as checked facts', () => {
    assert.equal(includeCase(false, true), true);
    assert.equal(controlLimit(0), 0);
    assert.equal(controlLimit(2), 5);
    assert.deepEqual(trialScore(null, false, null, null), { verdict: 'missing' });
    assert.deepEqual(trialScore('completed', false, 'pass', 'fail'), { verdict: 'fail', method: 'review' });
    assert.deepEqual(trialScore('completed', false, 'fail', 'pass'), { verdict: 'fail', method: 'automatic' });
    assert.deepEqual(trialScore('completed', true, null, null), { verdict: 'pass', method: 'unchanged' });
    assert.equal(replayAction(true, false, 0, 0), 'blocked');
    assert.equal(replayAction(false, false, 2, 2), 'passed');
    assert.equal(judgment('completed', false, false, 'open'), 'stale');
    assert.equal(expectationAction(false, true, false), 'need_reason');
    const candidate = { previous: false, unclassified: false, superseded: false, uncovered: true, required: 2, passed: 2 };
    assert.deepEqual(candidateDecision(candidate), { ready: true, approval: { eligible: false, reason: 'missing_proposal' } });
    assert.throws(() => trialScore('unrecognized', false, 'pass', null));
    assert.throws(() => trialScore('completed', false, 'match', null));
    assert.throws(() => judgment('completed', true, false, 'perhaps'));
    assert.throws(() => replayAction(false, false, 1, 2));
    assert.throws(() => candidateDecision({ ...candidate, previous: 'false' }));
    assert.throws(() => candidateDecision({ ...candidate, required: 2 ** 32 }));
    assert.throws(() => candidateDecision({ ...candidate, required: 0 }));
});

test('only a prior approval permits rollback through every evidence blocker', () => {
    for (let mask = 0; mask < 16; mask++) {
        const [previous, unclassified, superseded, uncovered] = [1, 2, 4, 8].map(bit => !!(mask & bit));
        for (let required = 0; required <= 3; required++) {
            for (let passed = 0; passed <= required; passed++) {
                const data = { previous, unclassified, superseded, uncovered, required, passed };
                const { ready, approval } = candidateDecision(data);
                const current = !unclassified && !superseded;
                assert.equal(ready, current && required > 0 && passed === required);
                assert.equal(approval.eligible, previous || (current && !uncovered && passed === required));
                assert.equal(approval.reason === 'rollback', previous);
            }
        }
    }
});

test('workflow outcome classification crosses WebAssembly with exact per-workflow semantics', () => {
    const nonCompleted = ['running', 'waiting', 'stuck', 'failed', 'unknown'];
    const allPositive = { status: 'pass', verdict: 'approve', state: 'merged' };
    for (const status of nonCompleted) {
        for (const workflow of ['review-task', 'verify-deploy', 'pr-review', 'pr-watch', 'build-pr', 'plan-delivery']) {
            assert.equal(workflowAdvances(workflow, status, allPositive), false, `${workflow} ${status}`);
            assert.equal(settlementAction(workflow, status, allPositive), 'fail', `${workflow} ${status}`);
        }
    }

    assert.equal(workflowAdvances('review-task', 'completed', { status: 'pass' }), true);
    assert.equal(settlementAction('review-task', 'completed', { status: 'pass' }), 'succeed');
    for (const output of [null, undefined, {}, { status: 'flag' }, { status: 'blocked' }, { status: 'other' }, { verdict: 'approve', state: 'merged' }]) {
        assert.equal(workflowAdvances('review-task', 'completed', output), false);
        assert.equal(settlementAction('review-task', 'completed', output), 'fail');
    }

    assert.equal(workflowAdvances('verify-deploy', 'completed', { verdict: 'verified' }), true);
    for (const output of [null, {}, { verdict: 'failed' }, { verdict: 'not_verified' }, { verdict: 'approve' }, { status: 'pass' }]) {
        assert.equal(workflowAdvances('verify-deploy', 'completed', output), false);
    }

    assert.equal(workflowAdvances('pr-review', 'completed', { verdict: 'approve' }), true);
    for (const output of [null, {}, { verdict: 'request_changes' }, { verdict: 'incomplete' }, { verdict: 'verified' }, { status: 'pass' }]) {
        assert.equal(workflowAdvances('pr-review', 'completed', output), false);
    }

    assert.equal(workflowAdvances('pr-watch', 'completed', { state: 'merged' }), true);
    for (const output of [null, {}, { state: 'closed' }, { state: 'expired' }, { verdict: 'approve' }]) {
        assert.equal(workflowAdvances('pr-watch', 'completed', output), false);
    }

    for (const workflow of ['build-pr', 'plan-delivery', 'split-task', 'snapshot-home', 'custom-flow']) {
        assert.equal(workflowAdvances(workflow, 'completed', null), true);
        assert.equal(workflowAdvances(workflow, 'completed', { status: 'published' }), true);
        assert.equal(settlementAction(workflow, 'completed', {}), 'succeed');
    }

    assert.throws(() => workflowAdvances(null, 'completed', {}));
    assert.throws(() => workflowAdvances('pr-review', 'unexpected', { verdict: 'approve' }));
});

test('PR review validity, head updates, watcher need and merge completion cross WebAssembly as checked facts', () => {
    const original = { status: 'completed', corrective: false, sameCommit: true };
    const corrective = { status: 'completed', corrective: true, sameCommit: true };
    assert.equal(initialReviewState(true, original), 'valid_build');
    assert.equal(reviewValid('valid_build'), true);
    assert.equal(initialReviewState(false, original), 'missing_commit');
    assert.equal(initialReviewState(true, corrective), 'missing_review');
    assert.equal(reviewValid('missing_review'), false);

    assert.equal(reviewValidity(true, original, { status: 'completed', verdict: 'request_changes', sameCommit: true }), 'rejected_review');
    assert.equal(reviewValidity(true, corrective, { status: 'completed', verdict: 'approve', sameCommit: false }), 'different_commit');
    assert.equal(reviewValidity(true, original, { status: 'completed', verdict: 'approve', sameCommit: true, stale: true }), 'stale_approval');
    assert.equal(reviewValidity(true, corrective, { status: 'completed', verdict: 'approve', sameCommit: true, stale: false }), 'valid_review');
    assert.equal(reviewValid('valid_review'), true);

    const rejected = applyReview('valid_build', { status: 'completed', verdict: 'request_changes', sameCommit: true });
    assert.equal(rejected, 'rejected_review');
    assert.equal(applyReview(rejected, { status: 'completed', verdict: 'approve', sameCommit: true, stale: true }), 'rejected_review');
    assert.equal(applyReview(rejected, { status: 'completed', verdict: 'approve', sameCommit: true, stale: false }), 'valid_review');

    assert.equal(headUpdate('build-pr', 'completed', {}, { hasPr: true, hasHead: true, stale: false }), 'update');
    assert.equal(headUpdate('pr-review', 'completed', { verdict: 'approve' }, { hasPr: true, hasHead: true, stale: false }), 'update');
    assert.equal(headUpdate('pr-review', 'completed', { verdict: 'approve' }, { hasPr: true, hasHead: true, stale: true }), 'keep_stale');
    assert.equal(headUpdate('pr-review', 'completed', { verdict: 'request_changes' }, { hasPr: true, hasHead: true, stale: false }), 'ignore');
    assert.equal(headUpdate('pr-watch', 'completed', { state: 'merged' }, { hasPr: true, hasHead: true, stale: false }), 'ignore');

    assert.equal(taskNeedsReview('review', 'build', true, 'valid_build'), false);
    assert.equal(taskNeedsReview('review', 'build', true, 'valid_review'), false);
    assert.equal(taskNeedsReview('review', 'build', false, 'valid_build'), true);
    assert.equal(taskNeedsReview('review', 'build', true, 'rejected_review'), true);
    assert.equal(taskNeedsReview('done', 'build', false, 'missing_review'), false);
    assert.equal(taskNeedsReview('review', 'workflow', false, 'missing_review'), false);

    const merged = { hasPr: true, samePr: true, pullState: 'merged', hasMergeCommit: true, hasTaskHead: true, hasPullHead: true, sameHead: true };
    assert.deepEqual(finishBuild('review', merged, 'valid_review'), { state: 'done', reason: null });
    assert.deepEqual(finishBuild('working', merged, 'valid_review'), { state: 'working', reason: 'conflict' });
    assert.deepEqual(finishBuild('review', { ...merged, pullState: 'open' }, 'valid_review'), { state: 'review', reason: 'pending' });
    assert.deepEqual(finishBuild('review', { ...merged, hasMergeCommit: false }, 'valid_review'), { state: 'review', reason: 'missing_merge' });
    assert.deepEqual(finishBuild('review', { ...merged, sameHead: false }, 'valid_review'), { state: 'review', reason: 'changed' });
    assert.deepEqual(finishBuild('review', merged, 'stale_approval'), { state: 'review', reason: 'review' });
    assert.deepEqual(finishBuild('review', merged, 'different_commit'), { state: 'review', reason: 'review' });

    assert.throws(() => initialReviewState('true', original));
    assert.throws(() => applyReview('unknown_state', { status: 'completed', verdict: 'approve', sameCommit: true }));
    assert.throws(() => headUpdate('pr-review', 'completed', { verdict: 'approve' }, { hasPr: 'yes', hasHead: true, stale: false }));
    assert.throws(() => taskNeedsReview('review', 'build', 'true', 'valid_review'));
    assert.throws(() => finishBuild('review', { ...merged, sameHead: 1 }, 'valid_review'));
});
