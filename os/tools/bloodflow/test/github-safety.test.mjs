import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as decision from '../../decision/index.mjs';
import { checkout, commit, env, first, git, github, origin, os, osWith, post, pullRequest } from './world.mjs';

const held = (branch) => git(origin, 'for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`);

test('Phase 3 WebAssembly GitHub safety boundary exports typed decisions and rejects invalid inputs', () => {
    assert.equal(typeof decision.aggregateCi, 'function');
    assert.equal(typeof decision.checkRunState, 'function');
    assert.equal(typeof decision.statusContextState, 'function');
    assert.equal(typeof decision.pollStep, 'function');
    assert.equal(typeof decision.waitFaultAction, 'function');
    assert.equal(typeof decision.decidePush, 'function');
    assert.equal(typeof decision.verifyPush, 'function');
    assert.equal(typeof decision.decideOpenPull, 'function');
    assert.equal(typeof decision.decideReadyPull, 'function');
    assert.equal(typeof decision.decideComment, 'function');
    assert.equal(typeof decision.decideReply, 'function');
    assert.equal(typeof decision.postTrust, 'function');
    assert.equal(typeof decision.accountBoundary, 'function');

    // CI status aggregation: paginated >100 checks ALWAYS reads pending, never passed
    assert.equal(decision.aggregateCi({ hasPending: false, hasFailed: false, hasPassed: true, hasNextPage: true }), 'pending');
    assert.equal(decision.aggregateCi({ hasPending: true, hasFailed: true, hasPassed: true, hasNextPage: false }), 'pending');
    assert.equal(decision.aggregateCi({ hasPending: false, hasFailed: true, hasPassed: true, hasNextPage: false }), 'failed');
    assert.equal(decision.aggregateCi({ hasPending: false, hasFailed: false, hasPassed: true, hasNextPage: false }), 'passed');
    assert.equal(decision.aggregateCi({ hasPending: false, hasFailed: false, hasPassed: false, hasNextPage: false }), 'missing');

    // Individual check states
    assert.equal(decision.checkRunState('completed', 'success'), 'passed');
    assert.equal(decision.checkRunState('completed', 'neutral'), 'skipped');
    assert.equal(decision.checkRunState('completed', 'skipped'), 'skipped');
    assert.equal(decision.checkRunState('completed', 'failure'), 'failed');
    assert.equal(decision.checkRunState('in_progress', 'success'), 'pending');
    assert.equal(decision.statusContextState('success'), 'passed');
    assert.equal(decision.statusContextState('pending'), 'pending');
    assert.equal(decision.statusContextState('expected'), 'pending');
    assert.equal(decision.statusContextState('failure'), 'failed');

    // Polling completion and stabilization
    assert.deepEqual(decision.pollStep({
        until: 'change', printChanged: false, pullState: 'open', sameHead: true, ci: 'passed', priorQuiet: 0, timedOut: false,
    }), { outcome: 'continue', quiet: 0 });
    assert.deepEqual(decision.pollStep({
        until: 'change', printChanged: true, pullState: 'open', sameHead: true, ci: 'passed', priorQuiet: 0, timedOut: false,
    }), { outcome: 'done', quiet: 0 });
    assert.deepEqual(decision.pollStep({
        until: 'checks', printChanged: false, pullState: 'merged', sameHead: true, ci: 'pending', priorQuiet: 0, timedOut: false,
    }), { outcome: 'done', quiet: 0 });
    assert.deepEqual(decision.pollStep({
        until: 'checks', printChanged: false, pullState: 'open', sameHead: true, ci: 'passed', priorQuiet: 0, timedOut: false,
    }), { outcome: 'continue', quiet: 1 });
    assert.deepEqual(decision.pollStep({
        until: 'checks', printChanged: false, pullState: 'open', sameHead: true, ci: 'passed', priorQuiet: 1, timedOut: false,
    }), { outcome: 'done', quiet: 2 });
    // Missing checks or different head require 6 quiet polls before settling
    assert.deepEqual(decision.pollStep({
        until: 'checks', printChanged: false, pullState: 'open', sameHead: true, ci: 'missing', priorQuiet: 4, timedOut: false,
    }), { outcome: 'continue', quiet: 5 });
    assert.deepEqual(decision.pollStep({
        until: 'checks', printChanged: false, pullState: 'open', sameHead: true, ci: 'missing', priorQuiet: 5, timedOut: false,
    }), { outcome: 'done', quiet: 6 });
    assert.deepEqual(decision.pollStep({
        until: 'checks', printChanged: false, pullState: 'open', sameHead: true, ci: 'pending', priorQuiet: 4, timedOut: false,
    }), { outcome: 'continue', quiet: 0 });
    assert.deepEqual(decision.pollStep({
        until: 'checks', printChanged: false, pullState: 'open', sameHead: true, ci: 'pending', priorQuiet: 0, timedOut: true,
    }), { outcome: 'timeout', quiet: 0 });

    assert.equal(decision.waitFaultAction(9, false), 'retry');
    assert.equal(decision.waitFaultAction(10, false), 'abort');
    assert.equal(decision.waitFaultAction(1, true), 'abort');

    // Push safety
    const safePush = {
        sameRepo: true, validBranch: true, validCommit: true, validWas: true,
        isBaseBranch: false, remoteMatchesCommit: false, remoteMatchesWas: true,
        hasWas: true, isAncestor: true,
    };
    assert.equal(decision.decidePush(safePush), 'execute');
    assert.equal(decision.decidePush({ ...safePush, remoteMatchesCommit: true, remoteMatchesWas: false }), 'already_complete');
    assert.equal(decision.decidePush({ ...safePush, isBaseBranch: true }), 'deny_base_branch');
    assert.equal(decision.decidePush({ ...safePush, remoteMatchesWas: false }), 'deny_branch_moved');
    assert.equal(decision.decidePush({ ...safePush, isAncestor: false }), 'deny_history_changed');
    assert.equal(decision.decidePush({ ...safePush, hasWas: false, isAncestor: false }), 'execute');
    assert.equal(decision.decidePush({ ...safePush, sameRepo: false }), 'deny_wrong_repo');
    assert.equal(decision.verifyPush(true), 'confirmed');
    assert.equal(decision.verifyPush(false), 'unverified');

    // Open PR
    assert.equal(decision.decideOpenPull({ rowCount: 0 }), 'create');
    assert.equal(decision.decideOpenPull({ rowCount: 1, firstOpen: true, markerMatches: true }), 'reuse_existing');
    assert.equal(decision.decideOpenPull({ rowCount: 1, firstOpen: false, markerMatches: true }), 'conflict_foreign');
    assert.equal(decision.decideOpenPull({ rowCount: 1, firstOpen: true, markerMatches: false }), 'conflict_foreign');
    assert.equal(decision.decideOpenPull({ rowCount: 2, firstOpen: true, markerMatches: true }), 'conflict_foreign');

    // Ready PR
    const safeReady = {
        pullState: 'open', sameHead: true, ci: 'passed', isFork: false,
        sameAuthor: true, mergeable: 'mergeable', isDraft: true,
    };
    assert.equal(decision.decideReadyPull(safeReady), 'mark_ready');
    assert.equal(decision.decideReadyPull({ ...safeReady, isDraft: false }), 'already_ready');
    assert.equal(decision.decideReadyPull({ ...safeReady, ci: 'missing' }), 'mark_ready');
    assert.equal(decision.decideReadyPull({ ...safeReady, pullState: 'closed' }), 'deny_not_open');
    assert.equal(decision.decideReadyPull({ ...safeReady, sameHead: false }), 'deny_head_changed');
    assert.equal(decision.decideReadyPull({ ...safeReady, ci: 'pending' }), 'deny_checks');
    assert.equal(decision.decideReadyPull({ ...safeReady, ci: 'failed' }), 'deny_checks');
    assert.equal(decision.decideReadyPull({ ...safeReady, isFork: true }), 'deny_not_owner');
    assert.equal(decision.decideReadyPull({ ...safeReady, sameAuthor: false }), 'deny_not_owner');
    assert.equal(decision.decideReadyPull({ ...safeReady, mergeable: 'conflicting' }), 'deny_conflicting');
    assert.equal(decision.decideReadyPull({ ...safeReady, mergeable: 'unknown' }), 'deny_merge_unknown');

    // Comment & reply idempotency + partial failure resolve-only
    assert.equal(decision.decideComment(false), 'post');
    assert.equal(decision.decideComment(true), 'already_posted');
    assert.equal(decision.decideReply({ threadFound: false, sameRepo: true }), 'deny_outside_repo');
    assert.equal(decision.decideReply({ threadFound: true, sameRepo: false }), 'deny_outside_repo');
    assert.equal(decision.decideReply({ threadFound: true, sameRepo: true, markerPresent: false, wantResolve: true, alreadyResolved: false }), 'reply_and_resolve');
    assert.equal(decision.decideReply({ threadFound: true, sameRepo: true, markerPresent: false, wantResolve: false, alreadyResolved: false }), 'reply_only');
    assert.equal(decision.decideReply({ threadFound: true, sameRepo: true, markerPresent: true, wantResolve: true, alreadyResolved: false }), 'resolve_only');
    assert.equal(decision.decideReply({ threadFound: true, sameRepo: true, markerPresent: true, wantResolve: true, alreadyResolved: true }), 'noop');

    // Account & trust boundaries
    assert.equal(decision.accountBoundary({ isWorkOwner: true, isWorkAccount: false, hasRepo: true, hasAccount: true }), 'deny_work_boundary');
    assert.equal(decision.accountBoundary({ isWorkOwner: false, isWorkAccount: true, hasRepo: true, hasAccount: true }), 'deny_work_boundary');
    assert.equal(decision.accountBoundary({ isWorkOwner: false, isWorkAccount: false, hasRepo: false, hasAccount: true }), 'deny_missing_config');
    assert.equal(decision.accountBoundary({ isWorkOwner: false, isWorkAccount: false, hasRepo: true, hasAccount: true }), 'allow');
    assert.equal(decision.postTrust({ isBot: true, inAllowedBots: true, trustedAssociation: false }), true);
    assert.equal(decision.postTrust({ isBot: true, inAllowedBots: false, trustedAssociation: true }), false);
    assert.equal(decision.postTrust({ isBot: false, inAllowedBots: false, trustedAssociation: true }), true);

    assert.throws(() => decision.decideReadyPull({ ...safeReady, mergeable: 'bogus' }));
    assert.throws(() => decision.decideOpenPull({ rowCount: -1 }));
});

test('Python decision bridge round-trips typed GitHub safety decisions without side effects', () => {
    const toolsHome = fileURLToPath(new URL('../../home', import.meta.url));
    const py = spawnSync('python3', ['-c', `
import sys, json
sys.path.insert(0, ${JSON.stringify(toolsHome)})
import decision_client
out = [
    decision_client.decide('aggregateCi', {'hasPending': False, 'hasFailed': False, 'hasPassed': True, 'hasNextPage': True}),
    decision_client.decide('decidePush', {'sameRepo': True, 'validBranch': True, 'validCommit': True, 'validWas': True, 'isBaseBranch': True, 'remoteMatchesCommit': False, 'remoteMatchesWas': True, 'hasWas': False, 'isAncestor': False}),
    decision_client.decide('decideReply', {'threadFound': True, 'sameRepo': True, 'markerPresent': True, 'wantResolve': True, 'alreadyResolved': False}),
]
print(json.dumps(out))
`], { encoding: 'utf8', env });
    assert.equal(py.status, 0, py.stderr);
    assert.deepEqual(JSON.parse(py.stdout), ['pending', 'deny_base_branch', 'resolve_only']);
});

test('reply retry after partial failure resolves the thread without posting a duplicate reply', () => {
    const { number } = pullRequest('partial-reply', { 'app.txt': 'partial\n' }, {
        threads: [{
            id: 'T-partial', isResolved: false, path: 'app.txt', line: 1,
            comments: [
                post('review-bot', 'Fix this.', { bot: true }),
                // Simulate a previous attempt whose reply landed on GitHub before resolve failed
                post('me', 'Fixed.\n\n<!-- pr-watch partial-1 -->', { association: 'OWNER' }),
            ],
        }],
    });
    const before = github().log.length;
    const retry = osWith('Fixed.', 'reply', 'demo', 'T-partial', '<!-- pr-watch partial-1 -->', '--resolve');
    assert.equal(retry.code, 0, JSON.stringify(retry));
    assert.deepEqual(github().log.slice(before), ['resolve T-partial']);
    // Second retry is a complete noop
    const again = osWith('Fixed.', 'reply', 'demo', 'T-partial', '<!-- pr-watch partial-1 -->', '--resolve');
    assert.equal(again.code, 0);
    assert.deepEqual(github().log.slice(before), ['resolve T-partial']);
    assert.ok(number > 0);
});

test('ready-pr rejects unknown merge state, foreign PRs, and stale heads while remaining idempotent', () => {
    const c1 = commit(checkout, { 'app.txt': 'r1\n' });
    assert.equal(os('push', 'demo', checkout, 'ready-branch', '', c1).code, 0);
    const { out: pr } = osWith('Body.', 'open-pr', 'demo', 'ready-branch', 'main', 'Ready test', '<!-- run-ready -->');
    github(state => { state.pulls[pr.number - 1].mergeable = 'UNKNOWN'; });
    assert.match(os('ready-pr', 'demo', String(pr.number), c1).error, /merge state/);
    github(state => { state.pulls[pr.number - 1].mergeable = 'MERGEABLE'; state.pulls[pr.number - 1].isCrossRepository = true; });
    assert.match(os('ready-pr', 'demo', String(pr.number), c1).error, /not your pull request/);
    github(state => { state.pulls[pr.number - 1].isCrossRepository = false; });
    assert.equal(os('ready-pr', 'demo', String(pr.number), c1).out.draft, false);
    // Retrying ready-pr on already-ready PR with same head is idempotent and does not call gh pr ready again
    const before = github().log.length;
    assert.equal(os('ready-pr', 'demo', String(pr.number), c1).out.draft, false);
    assert.equal(github().log.length, before);
    // Clean up checkout HEAD
    git(checkout, 'reset', '--quiet', '--hard', first);
    assert.equal(held('ready-branch'), c1);
});
