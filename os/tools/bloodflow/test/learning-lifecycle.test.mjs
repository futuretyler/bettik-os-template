import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as decision from '../../decision/index.mjs';
import { summarizeLearning } from '../../home/ledger.mjs';
import { learningBoard } from '../../workflow-tui/src/domain/learning.ts';

test('Phase 2 WebAssembly learning decision boundary exports typed decisions and rejects invalid inputs', () => {
    assert.equal(typeof decision.postSignal, 'function');
    assert.equal(typeof decision.reviewFindingSignal, 'function');
    assert.equal(typeof decision.settledSignal, 'function');
    assert.equal(typeof decision.attachRunEvidence, 'function');
    assert.equal(typeof decision.recordEventAction, 'function');
    assert.equal(typeof decision.triageFinding, 'function');
    assert.equal(typeof decision.reviewCursorDue, 'function');
    assert.equal(typeof decision.advanceReviewCursor, 'function');
    assert.equal(typeof decision.checkPreventionLayer, 'function');
    assert.equal(typeof decision.proposalEligibility, 'function');
    assert.equal(typeof decision.decideProposalAction, 'function');
    assert.equal(typeof decision.shouldSupersedeShipped, 'function');
    assert.equal(typeof decision.shouldSupersedeCandidate, 'function');
    assert.equal(typeof decision.shouldReopenFix, 'function');
    assert.equal(typeof decision.versionAttributedToFix, 'function');
    assert.equal(typeof decision.findingClosedByFix, 'function');
    assert.equal(typeof decision.scorecardRepeatAfterFix, 'function');
    assert.equal(typeof decision.scorecardWorkflowFixLive, 'function');
    assert.equal(typeof decision.scorecardIncidentBucket, 'function');
    assert.equal(typeof decision.learningThresholds, 'function');
    assert.equal(typeof decision.lessonPriority, 'function');
    assert.equal(typeof decision.canRecordRetest, 'function');

    // Signal qualification: untrusted, own, or empty non-CR posts never qualify
    assert.equal(decision.postSignal({
        trusted: true, mine: false, hasId: true, hasTextType: true, hasBody: true, changesRequested: false, isBot: false,
    }), 'human-review');
    assert.equal(decision.postSignal({
        trusted: true, mine: false, hasId: true, hasTextType: true, hasBody: false, changesRequested: true, isBot: true,
    }), 'agent-review');
    assert.equal(decision.postSignal({
        trusted: false, mine: false, hasId: true, hasTextType: true, hasBody: true, changesRequested: false, isBot: false,
    }), null);
    assert.equal(decision.postSignal({
        trusted: true, mine: true, hasId: true, hasTextType: true, hasBody: true, changesRequested: false, isBot: false,
    }), null);
    assert.equal(decision.postSignal({
        trusted: true, mine: false, hasId: true, hasTextType: true, hasBody: false, changesRequested: false, isBot: false,
    }), null);

    // Review finding signals
    for (const level of ['blocker', 'should_fix', 'follow_up', 'nit']) {
        assert.equal(decision.reviewFindingSignal(true, level), 'agent-review', level);
        assert.equal(decision.reviewFindingSignal(false, level), null, level);
    }
    assert.equal(decision.reviewFindingSignal(true, 'other'), null);

    // Settled workflow signals reject trials and non-completed runs
    assert.equal(decision.settledSignal('review-task', {
        trial: false, status: 'completed', outputMatch: true, checkFailed: true, validCheck: true,
    }), 'agent-review');
    assert.equal(decision.settledSignal('verify-deploy', {
        trial: false, status: 'completed', outputMatch: true, checkFailed: true, validCheck: true,
    }), 'after-merge');
    assert.equal(decision.settledSignal('verify-deploy', {
        trial: true, status: 'completed', outputMatch: true, checkFailed: true, validCheck: true,
    }), null);
    assert.equal(decision.settledSignal('review-task', {
        trial: false, status: 'failed', outputMatch: true, checkFailed: true, validCheck: true,
    }), null);

    // Run attachment rejects replay trials
    assert.equal(decision.attachRunEvidence({ hasRun: false, hasStep: false }), 'none');
    assert.equal(decision.attachRunEvidence({ hasRun: false, hasStep: true }), 'step_needs_run');
    assert.equal(decision.attachRunEvidence({ hasRun: true, runFound: false }), 'unknown_run');
    assert.equal(decision.attachRunEvidence({ hasRun: true, runFound: true, isTrial: true }), 'trial_rejected');
    assert.equal(decision.attachRunEvidence({ hasRun: true, runFound: true, isTrial: false, hasTarget: false }), 'missing_target');
    assert.equal(decision.attachRunEvidence({
        hasRun: true, runFound: true, isTrial: false, hasTarget: true, sameTarget: false,
    }), 'target_mismatch');
    assert.equal(decision.attachRunEvidence({
        hasRun: true, runFound: true, isTrial: false, hasTarget: true, sameTarget: true, hasStep: true, stepFound: false,
    }), 'missing_step');
    assert.equal(decision.attachRunEvidence({
        hasRun: true, runFound: true, isTrial: false, hasTarget: true, sameTarget: true, hasStep: true, stepFound: true,
    }), 'attach');

    // Duplicate event recording
    assert.equal(decision.recordEventAction({ existingFound: false }), 'create');
    assert.equal(decision.recordEventAction({
        existingFound: true, sameTarget: true, sameCategory: true, sameSource: true, sameRun: true, sameStep: true,
    }), 'reuse');
    assert.equal(decision.recordEventAction({
        existingFound: true, sameTarget: true, sameCategory: false, sameSource: true, sameRun: true, sameStep: true,
    }), 'conflict');

    // Triage transitions: unconfirmed pending cannot skip triage; classified recorded cannot re-triage
    assert.equal(decision.triageFinding('pending', false, 'classify', false), 'confirm_pending');
    assert.equal(decision.triageFinding('pending', false, 'dismiss', false), 'dismiss');
    assert.equal(decision.triageFinding('recorded', false, 'classify', false), 'tag_existing');
    assert.equal(decision.triageFinding('recorded', false, 'classify', true), 'extra_fields_rejected');
    assert.equal(decision.triageFinding('recorded', true, 'classify', false), 'already_checked');
    assert.equal(decision.triageFinding('dismissed', false, 'classify', false), 'already_checked');

    // Prevention layers require every stronger layer to be skipped and forbid weaker/duplicate skips
    assert.deepEqual(decision.checkPreventionLayer('codebase', []), { ok: true, reason: null, missing: null });
    assert.deepEqual(decision.checkPreventionLayer('verification', ['codebase']), { ok: false, reason: 'missing_skip', missing: 'static-analysis' });
    assert.deepEqual(decision.checkPreventionLayer('verification', ['codebase', 'static-analysis']), { ok: true, reason: null, missing: null });
    assert.deepEqual(decision.checkPreventionLayer('verification', ['codebase', 'static-analysis', 'prose']), { ok: false, reason: 'unexpected_skip', missing: null });
    assert.deepEqual(decision.checkPreventionLayer('verification', ['codebase', 'codebase', 'static-analysis']), { ok: false, reason: 'unexpected_skip', missing: null });

    // Proposal eligibility
    assert.equal(decision.proposalEligibility({
        layer: 'codebase', hasTarget: true, hasConfirmedEvidence: true,
    }), 'eligible');
    assert.equal(decision.proposalEligibility({
        layer: 'codebase', hasTarget: true, hasWorkflow: true, hasConfirmedEvidence: true,
    }), 'workflow_only_bloodflow');
    assert.equal(decision.proposalEligibility({
        layer: 'bloodflow', hasTarget: true, hasWorkflow: true, hasVersion: true, versionApproved: true,
        hasLinkedCorrection: true, hasConfirmedEvidence: true,
    }), 'already_approved');
    assert.equal(decision.proposalEligibility({
        layer: 'bloodflow', hasTarget: true, hasWorkflow: true, hasVersion: true, versionApproved: false,
        hasLinkedCorrection: false, hasConfirmedEvidence: true,
    }), 'need_linked_correction');
    assert.equal(decision.proposalEligibility({
        layer: 'codebase', hasTarget: true, hasConfirmedEvidence: true, hasOpenProposal: true,
    }), 'open_proposal_exists');

    // Proposal transitions: cannot ship without approval & proof; bloodflow ships only via bloodflow approval
    assert.deepEqual(decision.decideProposalAction('proposed', 'finish', { isWorkflow: false, hasRef: true, hasProof: true }),
        { state: 'proposed', reason: 'needs_approval' });
    assert.deepEqual(decision.decideProposalAction('approved', 'finish', { isWorkflow: false, hasRef: true, hasProof: false }),
        { state: 'approved', reason: 'missing_proof' });
    assert.deepEqual(decision.decideProposalAction('approved', 'finish', { isWorkflow: true, hasRef: true, hasProof: true }),
        { state: 'approved', reason: 'bloodflow_only_ship' });
    assert.deepEqual(decision.decideProposalAction('approved', 'finish', { isWorkflow: false, hasRef: true, hasProof: true }),
        { state: 'shipped', reason: null });
    assert.deepEqual(decision.decideProposalAction('proposed', 'approve', { isWorkflow: true }),
        { state: 'proposed', reason: 'use_bloodflow_approve' });
    assert.deepEqual(decision.decideProposalAction('proposed', 'approve', { isWorkflow: false }),
        { state: 'approved', reason: null });
    assert.deepEqual(decision.decideProposalAction('reopened', 'defer', { isWorkflow: false, hasReason: true }),
        { state: 'deferred', reason: null });
    assert.deepEqual(decision.decideProposalAction('shipped', 'reject', { isWorkflow: false, hasReason: true }),
        { state: 'shipped', reason: 'already_decided' });

    // Reopening and rollback version attribution
    const baseReopen = {
        state: 'shipped', hasShipped: true, sameCategory: true, targetInScope: true,
        incidentAfterShipped: true, incidentAfterDecision: true, isWorkflowFix: false,
    };
    assert.equal(decision.shouldReopenFix(baseReopen), true);
    assert.equal(decision.shouldReopenFix({ ...baseReopen, incidentAfterShipped: false }), false);
    assert.equal(decision.shouldReopenFix({ ...baseReopen, incidentAfterDecision: false }), false);
    assert.equal(decision.shouldReopenFix({ ...baseReopen, state: 'superseded' }), false);
    // Workflow fix superseded by v3 MUST reopen when rolled back to v2 and v2 fails
    assert.equal(decision.shouldReopenFix({
        ...baseReopen, state: 'superseded', isWorkflowFix: true, sameWorkflow: true,
        hasRunVersion: true, runVersion: 2, fixVersion: 2, hasNextVersion: true, nextVersion: 3,
    }), true);
    // And v3 fix does NOT reopen for a v2 incident after rollback
    assert.equal(decision.shouldReopenFix({
        ...baseReopen, state: 'shipped', isWorkflowFix: true, sameWorkflow: true,
        hasRunVersion: true, runVersion: 2, fixVersion: 3, hasNextVersion: false, nextVersion: 0,
    }), false);

    // Thresholds & shared dashboard/CLI agreement
    assert.deepEqual(decision.learningThresholds({ recentIncidents: 2, openWorkflowFindings: 3, escaped: false }),
        { recurring: true, workflowFlagged: true, classAttention: true });
    assert.deepEqual(decision.learningThresholds({ recentIncidents: 1, openWorkflowFindings: 2, escaped: false }),
        { recurring: false, workflowFlagged: false, classAttention: false });
    assert.deepEqual(decision.learningThresholds({ recentIncidents: 0, openWorkflowFindings: 0, escaped: true }),
        { recurring: false, workflowFlagged: false, classAttention: true });

    // Scorecard incident bucket & repeat rules
    assert.equal(decision.scorecardIncidentBucket(true, true), 'after_merge');
    assert.equal(decision.scorecardIncidentBucket(false, true), 'before_merge');
    assert.equal(decision.scorecardIncidentBucket(false, false), 'other');
    assert.equal(decision.scorecardRepeatAfterFix({
        isTrial: true, incidentAfterShipped: true, targetInScope: true, isWorkflowFix: false,
    }), false);

    // Invalid inputs rejected
    assert.throws(() => decision.triageFinding('unknown', false, 'classify', false));
    assert.throws(() => decision.checkPreventionLayer('unknown', []));
    assert.throws(() => decision.shouldReopenFix({ ...baseReopen, runVersion: -1 }));
});

test('CLI summarizeLearning and TUI learningBoard agree on recurrence, escalation and attention', () => {
    const nowMs = Date.parse('2026-12-27T12:00:00.000Z');
    const entries = [
        { id: 1, at: '2026-12-26T10:00:00.000Z', target: 'demo', source: 'chat', state: 'recorded', category: 'dup-bug', note: 'first', run: 'r1', step: 1, workflow: 'build-pr', observedIn: null, observedStep: null, item: null, correction: 1, closedBy: null },
        // Duplicate finding on same run must NOT make it recurring (only 1 distinct incident)
        { id: 2, at: '2026-12-26T10:05:00.000Z', target: 'demo', source: 'chat', state: 'recorded', category: 'dup-bug', note: 'dup', run: 'r1', step: 2, workflow: 'build-pr', observedIn: null, observedStep: null, item: null, correction: 2, closedBy: null },
        // Pending observation must NEVER count as recorded or recurring
        { id: 3, at: '2026-12-26T11:00:00.000Z', target: 'demo', source: 'agent-review', state: 'pending', category: null, note: '', run: 'r2', step: 1, workflow: 'build-pr', observedIn: 'r2', observedStep: 1, item: 1, correction: null, closedBy: null },
        // Third open finding on build-pr triggers workflow escalation (>= 3)
        { id: 4, at: '2026-12-26T12:00:00.000Z', target: 'demo', source: 'after-merge', state: 'recorded', category: 'escaped-bug', note: 'escaped', run: 'r3', step: 1, workflow: 'build-pr', observedIn: null, observedStep: null, item: null, correction: 3, closedBy: null },
    ];
    const cli = summarizeLearning(entries, nowMs);
    const tui = learningBoard({ legacy: 0, entries, proposals: [] }, null, nowMs);

    const cliDup = cli.classes.find(c => c.category === 'dup-bug');
    const tuiDup = tui.rows.find(r => r.title === 'dup-bug');
    assert.equal(cliDup.incidents, 1);
    assert.equal(cliDup.recurring, false);
    assert.equal(tuiDup.incidents, 1);
    assert.equal(tuiDup.recurring, false);

    assert.deepEqual(cli.workflows, [{ workflow: 'build-pr', open: 3 }]);
    // Both dup-bug and escaped-bug belong to flagged workflow build-pr, so TUI marks attention=true
    assert.equal(tuiDup.attention, true);
    const tuiEscaped = tui.rows.find(r => r.title === 'escaped-bug');
    assert.equal(tuiEscaped.escaped, true);
    assert.equal(tuiEscaped.attention, true);
    assert.equal(tui.pending, 1);
});
