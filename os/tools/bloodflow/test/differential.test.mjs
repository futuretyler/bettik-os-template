import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as d from '../../decision/index.mjs';

// Exhaustive differential checks comparing migrated Blood WebAssembly decisions
// against independent reference specifications of the original host policies
// across all four migration phases.

test('Phase 1 differential: workflow access mode, request keys, parent auth and launch authorization', () => {
    const refAccess = (wf, { post, trial, fresh, cancel }) => {
        if (trial && !fresh) return null;
        if (cancel) return 'manage';
        if (trial) return 'read';
        if (wf === 'manual') return 'manual';
        if (['plan-delivery', 'split-task', 'review-task', 'verify-deploy'].includes(wf)) return 'read';
        if (wf === 'pr-review' && !post) return 'read';
        return 'write';
    };
    const workflows = ['manual', 'plan-delivery', 'split-task', 'review-task', 'verify-deploy', 'pr-review', 'pr-watch', 'build-pr', 'snapshot-home'];
    let cases = 0;
    for (const wf of workflows) {
        for (let m = 0; m < 16; m++) {
            const opts = { post: !!(m & 1), trial: !!(m & 2), fresh: !!(m & 4), cancel: !!(m & 8) };
            assert.equal(d.launchAccessMode(wf, opts), refAccess(wf, opts), `${wf} ${JSON.stringify(opts)}`);
            cases++;
        }
    }
    assert.equal(cases, 9 * 16);

    // Exhaustive request key matrix (2^6 = 64 combinations)
    for (let m = 0; m < 64; m++) {
        const f = {
            hasRequest: !!(m & 1), validKey: !!(m & 2), found: !!(m & 4),
            sameWorkflow: !!(m & 8), sameInput: !!(m & 16), sameReplyTo: !!(m & 32),
        };
        const expected = !f.hasRequest ? 'create'
            : !f.validKey ? 'invalid_key'
            : !f.found ? 'create'
            : (f.sameWorkflow && f.sameInput && f.sameReplyTo) ? 'reuse' : 'conflict';
        assert.equal(d.decideRequestKey(f), expected, JSON.stringify(f));
    }

    // Exhaustive launch authorization across key workflows & queue/parent combinations
    for (const wf of ['plan-delivery', 'pr-watch', 'build-pr']) {
        for (let m = 0; m < 128; m++) {
            const trial = !!(m & 1), activeDuplicate = !!(m & 2), hasParent = !!(m & 4), parentValid = !!(m & 8);
            const projectClaimed = !!(m & 16), matchingTaskFound = !!(m & 32), generatedTaskFile = !!(m & 64);
            const parent = hasParent ? {
                hasParent: true, parentFound: parentValid, sameTarget: parentValid, parentIsWatcher: parentValid,
                parentRunning: parentValid, stepOpen: parentValid, stepIsFix: parentValid,
                samePayload: parentValid, samePr: parentValid,
            } : { hasParent: false };
            const actual = d.launchAuthorize(wf, {
                trial, activeDuplicate, parent, projectClaimed, matchingTaskFound, generatedTaskFile,
            });
            const expected = trial ? 'allow_trial'
                : activeDuplicate ? 'deny_duplicate'
                : (hasParent && (!parentValid || wf !== 'build-pr')) ? 'deny_parent_scope'
                : (wf === 'pr-watch' && projectClaimed) ? 'deny_queue_watch'
                : wf !== 'build-pr' ? 'allow_direct'
                : matchingTaskFound ? 'deny_queue_task'
                : generatedTaskFile ? 'deny_queue_split'
                : (!hasParent && projectClaimed) ? 'deny_queue_target'
                : hasParent ? 'allow_watcher_fix' : 'allow_direct_checked';
            assert.equal(actual, expected, `${wf} mask=${m}`);
        }
    }
});

test('Phase 2 differential: signals, prevention layers, proposal actions and rollback reopening', () => {
    // Exhaustive post signal matrix (2^7 = 128)
    for (let m = 0; m < 128; m++) {
        const f = {
            trusted: !!(m & 1), mine: !!(m & 2), hasId: !!(m & 4), hasTextType: !!(m & 8),
            hasBody: !!(m & 16), changesRequested: !!(m & 32), isBot: !!(m & 64),
        };
        const expected = (!f.trusted || f.mine || !f.hasId || !f.hasTextType || (!f.hasBody && !f.changesRequested))
            ? null : (f.isBot ? 'agent-review' : 'human-review');
        assert.equal(d.postSignal(f), expected, JSON.stringify(f));
    }

    // Exhaustive prevention layer x skip bitmask (5 * 32 = 160)
    const layers = d.PREVENTION_LAYERS;
    for (let li = 0; li < layers.length; li++) {
        const required = layers.slice(0, li);
        for (let mask = 0; mask < 32; mask++) {
            const skips = layers.filter((_, i) => !!(mask & (1 << i)));
            const res = d.checkPreventionLayer(layers[li], skips);
            const unexpected = skips.some(k => !required.includes(k));
            const missing = required.find(k => !skips.includes(k)) ?? null;
            if (unexpected) assert.deepEqual(res, { ok: false, reason: 'unexpected_skip', missing: null });
            else if (missing) assert.deepEqual(res, { ok: false, reason: 'missing_skip', missing });
            else assert.deepEqual(res, { ok: true, reason: null, missing: null });
        }
    }

    // Exhaustive proposal state x action x flags
    const states = ['proposed', 'approved', 'shipped', 'reopened', 'deferred', 'rejected', 'superseded'];
    const actions = ['approve', 'defer', 'reject', 'finish'];
    for (const state of states) {
        for (const act of actions) {
            for (let m = 0; m < 16; m++) {
                const opts = { isWorkflow: !!(m & 1), hasReason: !!(m & 2), hasRef: !!(m & 4), hasProof: !!(m & 8) };
                const actual = d.decideProposalAction(state, act, opts);
                let expected;
                if (act === 'finish') {
                    if (opts.isWorkflow) expected = { state, reason: 'bloodflow_only_ship' };
                    else if (state !== 'approved') expected = { state, reason: 'needs_approval' };
                    else if (!opts.hasRef) expected = { state, reason: 'missing_ref' };
                    else if (!opts.hasProof) expected = { state, reason: 'missing_proof' };
                    else expected = { state: 'shipped', reason: null };
                } else if (act === 'approve') {
                    if (opts.isWorkflow) expected = { state, reason: 'use_bloodflow_approve' };
                    else if (state !== 'proposed') expected = { state, reason: 'already_decided' };
                    else expected = { state: 'approved', reason: null };
                } else {
                    if (!['proposed', 'approved', 'reopened'].includes(state)) expected = { state, reason: 'already_decided' };
                    else if (!opts.hasReason) expected = { state, reason: 'missing_reason' };
                    else expected = { state: act === 'defer' ? 'deferred' : 'rejected', reason: null };
                }
                assert.deepEqual(actual, expected, `${state} ${act} ${JSON.stringify(opts)}`);
            }
        }
    }

    // Exhaustive rollback version attribution (runVersion 1..4, fixVersion 1..4, nextVersion none/2..5)
    for (let rv = 1; rv <= 4; rv++) {
        for (let fv = 1; fv <= 4; fv++) {
            for (const nv of [null, 2, 3, 4, 5]) {
                const actual = d.versionAttributedToFix({
                    runVersion: rv, fixVersion: fv, hasNextVersion: nv !== null, nextVersion: nv ?? 0,
                });
                const expected = rv >= fv && (nv === null || rv < nv);
                assert.equal(actual, expected, `rv=${rv} fv=${fv} nv=${nv}`);
            }
        }
    }
});

test('Phase 3 differential: CI aggregation, polling, push, ready-pr and reply decisions', () => {
    // CI aggregation (2^4 = 16)
    for (let m = 0; m < 16; m++) {
        const f = { hasPending: !!(m & 1), hasFailed: !!(m & 2), hasPassed: !!(m & 4), hasNextPage: !!(m & 8) };
        const expected = (f.hasPending || f.hasNextPage) ? 'pending'
            : f.hasFailed ? 'failed'
            : f.hasPassed ? 'passed' : 'missing';
        assert.equal(d.aggregateCi(f), expected);
    }

    // Push safety (2^9 = 512)
    for (let m = 0; m < 512; m++) {
        const f = {
            sameRepo: !!(m & 1), validBranch: !!(m & 2), validCommit: !!(m & 4), validWas: !!(m & 8),
            isBaseBranch: !!(m & 16), remoteMatchesCommit: !!(m & 32), remoteMatchesWas: !!(m & 64),
            hasWas: !!(m & 128), isAncestor: !!(m & 256),
        };
        const expected = !f.sameRepo ? 'deny_wrong_repo'
            : !f.validBranch ? 'deny_invalid_branch'
            : (!f.validCommit || !f.validWas) ? 'deny_invalid_commit'
            : f.isBaseBranch ? 'deny_base_branch'
            : f.remoteMatchesCommit ? 'already_complete'
            : !f.remoteMatchesWas ? 'deny_branch_moved'
            : (f.hasWas && !f.isAncestor) ? 'deny_history_changed' : 'execute';
        assert.equal(d.decidePush(f), expected);
    }

    // Ready PR (states x ci x mergeable x bool flags)
    for (const pullState of ['open', 'closed', 'merged']) {
        for (const ci of ['missing', 'pending', 'failed', 'passed']) {
            for (const mergeable of ['mergeable', 'conflicting', 'unknown']) {
                for (let m = 0; m < 16; m++) {
                    const f = {
                        pullState, ci, mergeable,
                        sameHead: !!(m & 1), isFork: !!(m & 2), sameAuthor: !!(m & 4), isDraft: !!(m & 8),
                    };
                    const expected = pullState !== 'open' ? 'deny_not_open'
                        : !f.sameHead ? 'deny_head_changed'
                        : (ci === 'failed' || ci === 'pending') ? 'deny_checks'
                        : (f.isFork || !f.sameAuthor) ? 'deny_not_owner'
                        : mergeable === 'conflicting' ? 'deny_conflicting'
                        : mergeable === 'unknown' ? 'deny_merge_unknown'
                        : f.isDraft ? 'mark_ready' : 'already_ready';
                    assert.equal(d.decideReadyPull(f), expected);
                }
            }
        }
    }

    // Reply & resolve (2^5 = 32)
    for (let m = 0; m < 32; m++) {
        const f = {
            threadFound: !!(m & 1), sameRepo: !!(m & 2), markerPresent: !!(m & 4),
            wantResolve: !!(m & 8), alreadyResolved: !!(m & 16),
        };
        const expected = (!f.threadFound || !f.sameRepo) ? 'deny_outside_repo'
            : (!f.markerPresent && f.wantResolve && !f.alreadyResolved) ? 'reply_and_resolve'
            : !f.markerPresent ? 'reply_only'
            : (f.wantResolve && !f.alreadyResolved) ? 'resolve_only' : 'noop';
        assert.equal(d.decideReply(f), expected);
    }
});

test('Phase 4 differential: effective pause and governance transitions across all scopes and ownership states', () => {
    for (let m = 0; m < 8; m++) {
        const f = { projectPaused: !!(m & 1), globalPaused: !!(m & 2), isException: !!(m & 4) };
        const expected = f.projectPaused ? 'project' : (f.globalPaused && !f.isException) ? 'global' : 'none';
        assert.equal(d.effectivePause(f), expected);
    }

    for (const scope of ['manual', 'read', 'all']) {
        for (const paused of [false, true]) {
            for (const [hasOwner, isOwner] of [[false, false], [true, true], [true, false]]) {
                const ownedByOther = hasOwner && !isOwner;
                // Claim without --from
                assert.equal(d.decideGovernance('claim', { scope, paused, hasOwner, isOwner }),
                    ownedByOther ? 'deny_owned' : isOwner ? 'noop' : 'set_owner');
                // Pause & Resume
                assert.equal(d.decideGovernance('pause', { scope, paused, hasOwner, isOwner }),
                    ownedByOther ? 'deny_owned' : 'set_project_pause');
                assert.equal(d.decideGovernance('resume', { scope, paused, hasOwner, isOwner }),
                    ownedByOther ? 'deny_owned' : 'clear_project_pause');
                // Scope change
                assert.equal(d.decideGovernance('scope', { scope, paused, hasOwner, isOwner, validScope: true }),
                    ownedByOther ? 'deny_owned' : 'set_scope');
                assert.equal(d.decideGovernance('scope', { scope, paused, hasOwner, isOwner, validScope: false }),
                    ownedByOther ? 'deny_owned' : 'deny_invalid_scope');
                // Handoff
                for (const hasDest of [false, true]) {
                    for (const hasNote of [false, true]) {
                        const expected = ownedByOther ? 'deny_owned'
                            : (!hasOwner || !hasDest || !hasNote) ? 'deny_handoff_args' : 'transfer_owner';
                        assert.equal(d.decideGovernance('handoff', {
                            scope, paused, hasOwner, isOwner, hasDestination: hasDest, hasNote,
                        }), expected);
                    }
                }
            }
        }
    }
});
