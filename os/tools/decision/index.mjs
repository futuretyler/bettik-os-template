// Matches decision/bindings.blood. Send only enums, counts and flags, never task text or credentials.
import { loadEngine } from './build.mjs';
import { Fault } from '../bloodflow/src/fault.mjs';

let instance;
function engine() {
    try { return instance ??= loadEngine(); }
    catch (error) { throw new Fault('decision_engine', error.message); }
}
const states = ['draft', 'approved', 'working', 'review', 'failed', 'done'];
const actions = ['approve', 'revise', 'depend', 'block', 'unblock', 'start', 'retry', 'finish', 'succeed', 'fail'];
const kinds = ['manual', 'build', 'workflow'];
const scopes = ['manual', 'read', 'all'];
const modes = ['manual', 'read', 'write', 'manage'];
const reasons = [null, 'conflict', 'not_approved', 'duplicate', 'scope', 'blocked', 'waiting', 'paused',
    'pending', 'missing_merge', 'changed', 'review', 'owned', 'capacity'];

function index(names, value) {
    const i = names.indexOf(value);
    if (i < 0) throw new TypeError('Unknown decision input.');
    return i;
}
function flag(value) {
    if (typeof value !== 'boolean') throw new TypeError('Expected a boolean decision input.');
    return value;
}
function denial(code) {
    const reason = reasons[-code];
    if (!reason) throw new Error('Invalid queue decision.');
    return reason;
}

export function taskKind(workflow) {
    if (workflow === 'manual') return 'manual';
    return workflow === 'build-pr' ? 'build' : 'workflow';
}

export function authorize(scope, mode, { owned, paused }) {
    const code = engine().authorize(index(scopes, scope), index(modes, mode), flag(owned), flag(paused));
    return code === 0 ? null : denial(code);
}

export function transition(state, action, {
    kind, blocked = false, waiting = false, paused = false, restricted = false,
    merged = false, hasMerge = false, sameHead = false, reviewed = false,
}) {
    const code = engine().transition(index(states, state), index(actions, action), index(kinds, kind),
        flag(blocked), flag(waiting), flag(paused), flag(restricted), flag(merged), flag(hasMerge), flag(sameHead), flag(reviewed));
    return states[code - 1] ? { state: states[code - 1], reason: null } : { state, reason: denial(code) };
}

export function readiness(state, { kind, blocked = false, waiting = false, paused = false, restricted = false, reviewed = false }) {
    const code = engine().readiness(index(states, state), index(kinds, kind),
        flag(blocked), flag(waiting), flag(paused), flag(restricted), flag(reviewed));
    if (code === 1 || code === 0) return { ready: code === 1, reason: null };
    return { ready: false, reason: denial(code) };
}

export function dispatchable(kind, ready, owned) {
    return engine().dispatchable(index(kinds, kind), flag(ready), flag(owned)) === 1;
}

function count(value) {
    if (!Number.isInteger(value) || value < 0 || value > 0x7fffffff) throw new TypeError('Invalid count.');
    return value;
}

export function slots(active, maximum) {
    return engine().slots(count(active), count(maximum));
}

export function admitAgent(role, readOnly, active, maximum) {
    const code = engine().agent(flag(readOnly), role === 'builder' || role === 'builder_fallback', count(active), count(maximum));
    return code === 0 ? null : denial(code);
}

function action(names, code) {
    if (!names[code]) throw new Error('Invalid execution decision.');
    return names[code];
}

const recoveryActions = ['wait', 'collect', 'retry', 'inspect'];
export function recover({ finished, driver = false, worker = false, starting = false, readOnly = false, force = false }) {
    const code = engine().recovery(flag(finished), flag(driver), flag(worker), flag(starting), flag(readOnly), flag(force));
    return action(recoveryActions, code);
}

const runStates = ['running', 'waiting', 'stuck', 'completed', 'failed', 'unknown'];
const runEvents = ['claim', 'answer', 'cancel', 'fault', 'wait', 'completed', 'failed', 'unknown'];
const replies = ['bad_input', 'step', 'done', 'failed'];
const runModes = ['prepare', 'live', 'trial'];
const replyActions = ['create', 'invalid_input', 'drift', 'request', 'completed', 'failed', 'unknown'];
const stepKinds = ['command', 'agent', 'write', 'message', 'ask', 'sleep'];
const stepActions = ['wait', 'write', 'sleep', 'launch', 'attach', 'reuse', 'simulate', 'simulate_message',
    'missing_answer', 'unsafe', 'missing_command', 'unrestricted', 'need_fresh', 'foreign_session', 'deliver'];
const jobActions = ['collect', 'retry', 'inspect', 'exhausted'];

export function initialRun(workflow, source = null) {
    const past = source === null ? 0 : index(runStates, source.status) + 1;
    const code = engine().run_start(past, source?.workflow === workflow);
    return code === -1 ? null : action(runStates, code - 1);
}

export function changeRun(run, event, { busy = false, currentQuestion = false } = {}) {
    const code = engine().run_change(index(runStates, run.status), index(runEvents, event), run.ended_at !== null,
        flag(busy), flag(currentQuestion));
    if (code < 0) return { reason: action(['conflict', 'busy'], -code - 1) };
    return { status: action(runStates, code - 1), ended: engine().run_ended(code - 1) === 1 };
}

export function programReply(reply, mode, recorded = 0, open) {
    const code = engine().program_reply(index(replies, reply.state), index(runModes, mode), count(reply.at),
        count(recorded), !!open, open?.request === reply.text);
    return action(replyActions, code);
}

export function stepAction(kind, { open, trial, matched, readOnly, restricted, fresh, foreignSession }) {
    const code = engine().step_action(index(stepKinds, kind), flag(open), flag(trial), flag(matched),
        flag(readOnly), flag(restricted), flag(fresh), flag(foreignSession));
    return action(stepActions, code);
}

export function jobAction({ finished, readOnly, open, force, retried }) {
    return action(jobActions, engine().job_action(flag(finished), flag(readOnly), flag(open), flag(force), flag(retried)));
}

const deliveries = ['ineligible', 'missed', 'sending', 'uncertain', 'sent'];
const retryActions = ['invalid_arguments', 'not_found', 'already_sent', 'busy', 'unknown_outcome', 'confirmed', 'missing_client', 'send'];

export function messageAction({ addressed, client, open }) {
    return action(['no_address', 'no_client', 'launch', 'attach'], engine().message_action(flag(addressed), flag(client), flag(open)));
}

export function threadAction({ known, pending, retry, pauses }) {
    return action(['unavailable', 'blocked', 'wait', 'send'], engine().thread_action(flag(known), flag(pending), flag(retry), count(pauses)));
}

export function messageResult(result) {
    return action(deliveries, engine().message_result(result !== null, result === null ? 0 : count(result.code), flag(result?.late ?? false)));
}

export function messageStatus({ trial, addressed, failed, uncertain, receipt }, {
    finished = false, driver = false, worker = false, starting = false, code,
} = {}) {
    const saved = receipt === null ? 0 : index(deliveries, receipt);
    if (receipt !== null && saved === 0) throw new TypeError('Invalid delivery receipt.');
    return action(deliveries, engine().message_status(flag(trial), flag(addressed), flag(failed), flag(uncertain),
        saved, flag(finished), flag(driver), flag(worker), flag(starting), finished ? count(code) : 0));
}

export function retryMessage(status, { sent = false, unsent = false, client }) {
    const code = engine().retry_message(index(deliveries, status), flag(sent), flag(unsent), flag(client));
    const result = action(retryActions, code);
    const receipt = engine().retry_receipt(code);
    return { action: result, receipt: receipt === 0 ? null : action(deliveries, receipt) };
}

const grades = [null, 'pass', 'fail'];
const scores = [
    { verdict: 'missing' }, { verdict: 'incomplete' }, { verdict: 'unjudged' }, { verdict: 'pass', method: 'unchanged' },
    { verdict: 'pass', method: 'automatic' }, { verdict: 'fail', method: 'automatic' },
    { verdict: 'pass', method: 'review' }, { verdict: 'fail', method: 'review' },
];
const trialStatus = status => status === null ? 0 : index(runStates, status) + 1;

export function includeCase(linked, protectedCase) {
    return engine().include_case(flag(linked), flag(protectedCase)) === 1;
}

export function controlLimit(sources) {
    return engine().control_limit(count(sources));
}

export function expectationAction(original, existing, reason) {
    return action(['already_passes', 'create', 'replace', 'need_reason', 'no_rule'],
        engine().expectation(flag(original), flag(existing), flag(reason)));
}

export function trialScore(status, unchangedControl, automatic, review) {
    const code = engine().trial_score(trialStatus(status), flag(unchangedControl), index(grades, automatic), index(grades, review));
    return { ...action(scores, code) };
}

function checkedPasses(total, passed) {
    if (count(passed) > count(total)) throw new TypeError('More passes than checks.');
    return passed;
}

export function replayAction(corrected, same, checks, passed) {
    return action(['control', 'passed', 'blocked'],
        engine().replay_result(flag(corrected), flag(same), checks, checkedPasses(checks, passed)));
}

export function judgment(status, latest, same, selection) {
    const code = engine().judgment(trialStatus(status), flag(latest), flag(same),
        index(['missing', 'automatic', 'reviewed', 'open'], selection));
    return action(['incomplete', 'stale', 'unchanged', 'select_case', 'automatic', 'already_judged', 'record'], code);
}

export function candidateDecision({ previous, unclassified, superseded, uncovered, required, passed }) {
    const facts = [flag(unclassified), flag(superseded), required, checkedPasses(required, passed)];
    const ready = engine().evidence_ready(...facts) === 1;
    const code = engine().approval(flag(previous), unclassified, superseded, flag(uncovered), required, passed);
    const reason = code > 0 ? action(['rollback', 'no_cases', 'eligible'], code - 1)
        : action(['classify', 'superseded', 'missing_proposal', 'replay_required'], -code - 1);
    return { ready, approval: { eligible: code > 0, reason } };
}

const workflows = ['review-task', 'verify-deploy', 'pr-review', 'pr-watch', 'build-pr', 'other'];
const taskReviewStatuses = ['absent', 'pass', 'flag', 'blocked', 'other'];
const verdicts = ['absent', 'verified', 'failed', 'not_verified', 'approve', 'request_changes', 'incomplete', 'other'];
const watchStates = ['absent', 'merged', 'closed', 'expired', 'other'];
const reviewStates = ['missing_commit', 'valid_build', 'valid_review', 'missing_review', 'rejected_review', 'stale_approval', 'different_commit'];
const headUpdates = ['ignore', 'keep_stale', 'update'];
const pullStates = ['absent', 'open', 'closed', 'merged', 'other'];

function workflowIndex(name) {
    if (typeof name !== 'string') throw new TypeError('Expected a workflow name.');
    const i = workflows.indexOf(name);
    return i < 0 ? workflows.length - 1 : i;
}

function fieldIndex(names, value) {
    if (value === null || value === undefined) return 0;
    if (typeof value !== 'string') return names.length - 1;
    const i = names.indexOf(value);
    return i < 0 ? names.length - 1 : i;
}

function outcomeIndices(output) {
    const object = output && typeof output === 'object' ? output : null;
    return [
        fieldIndex(taskReviewStatuses, object?.status),
        fieldIndex(verdicts, object?.verdict),
        fieldIndex(watchStates, object?.state),
    ];
}

export function workflowAdvances(workflow, status, output) {
    return engine().workflow_advances(workflowIndex(workflow), index(runStates, status), ...outcomeIndices(output)) === 1;
}

export function settlementAction(workflow, status, output) {
    return action(['fail', 'succeed'], engine().settlement_action(workflowIndex(workflow), index(runStates, status), ...outcomeIndices(output)));
}

export function initialReviewState(hasCommit, { status = null, corrective = false, sameCommit = false } = {}) {
    return action(reviewStates, engine().initial_review_state(flag(hasCommit), trialStatus(status), flag(corrective), flag(sameCommit)));
}

export function applyReview(current, { status = null, verdict = null, sameCommit = false, stale = false } = {}) {
    return action(reviewStates, engine().apply_review(index(reviewStates, current), trialStatus(status),
        fieldIndex(verdicts, verdict), flag(sameCommit), flag(stale)));
}

export function reviewValidity(hasCommit, build = {}, review = {}) {
    return action(reviewStates, engine().review_validity(
        flag(hasCommit),
        trialStatus(build.status ?? null), flag(build.corrective ?? false), flag(build.sameCommit ?? false),
        trialStatus(review.status ?? null), fieldIndex(verdicts, review.verdict), flag(review.sameCommit ?? false), flag(review.stale ?? false),
    ));
}

export function reviewValid(state) {
    return engine().review_valid(index(reviewStates, state)) === 1;
}

export function headUpdate(workflow, status, output, { hasPr, hasHead, stale = false }) {
    return action(headUpdates, engine().head_update(workflowIndex(workflow), index(runStates, status),
        ...outcomeIndices(output), flag(hasPr), flag(hasHead), flag(stale)));
}

export function taskNeedsReview(state, kind, sameHead, reviewState) {
    return engine().task_needs_review(index(states, state), index(kinds, kind), flag(sameHead), index(reviewStates, reviewState)) === 1;
}

export function finishBuild(state, {
    hasPr = false, samePr = false, pullState = null, hasMergeCommit = false,
    hasTaskHead = false, hasPullHead = false, sameHead = false,
}, reviewState) {
    const code = engine().finish_build(index(states, state), flag(hasPr), flag(samePr), fieldIndex(pullStates, pullState),
        flag(hasMergeCommit), flag(hasTaskHead), flag(hasPullHead), flag(sameHead), index(reviewStates, reviewState));
    return states[code - 1] ? { state: states[code - 1], reason: null } : { state, reason: denial(code) };
}

const launchWorkflows = ['manual', 'plan-delivery', 'split-task', 'review-task', 'verify-deploy', 'pr-review', 'pr-watch', 'build-pr', 'other'];
const resourceKeys = ['pull_request', 'task_text', 'full_input'];
const requestKeyDecisions = ['create', 'reuse', 'invalid_key', 'conflict'];
const taskLaunchDecisions = ['not_approved', 'needs_retry', 'already_started', 'start_manual', 'start_workflow'];
const launchDecisions = [
    'allow_trial', 'allow_queued', 'allow_direct', 'allow_direct_checked', 'allow_watcher_fix',
    'deny_duplicate', 'deny_parent_scope', 'deny_task_not_found', 'deny_task_conflict',
    'deny_task_start', 'deny_queue_watch', 'deny_queue_task', 'deny_queue_split', 'deny_queue_target',
];

function launchWorkflowIndex(name) {
    if (typeof name !== 'string') throw new TypeError('Expected a workflow name.');
    const i = launchWorkflows.indexOf(name);
    return i < 0 ? launchWorkflows.length - 1 : i;
}

export function launchAccessMode(workflow, { post = false, trial = false, fresh = false, cancel = false } = {}) {
    const code = engine().launch_access_mode(launchWorkflowIndex(workflow), flag(post), flag(trial), flag(fresh), flag(cancel));
    if (code === 0) return null;
    return action(modes, code - 1);
}

export function resourceKey(workflow, hasPr) {
    return action(resourceKeys, engine().resource_key(launchWorkflowIndex(workflow), flag(hasPr)));
}

export function decideRequestKey({
    hasRequest = false, validKey = false, found = false,
    sameWorkflow = false, sameInput = false, sameReplyTo = false,
} = {}) {
    const code = engine().decide_request_key(
        flag(hasRequest), flag(validKey), flag(found),
        flag(sameWorkflow), flag(sameInput), flag(sameReplyTo),
    );
    return action(requestKeyDecisions, code);
}

export function decideTaskLaunch(state, kind) {
    return action(taskLaunchDecisions, engine().decide_task_launch(index(states, state), index(kinds, kind)));
}

export function parentAuthorized(workflow, {
    hasParent = false, parentFound = false, sameTarget = false, parentIsWatcher = false,
    parentRunning = false, stepOpen = false, stepIsFix = false, samePayload = false, samePr = false,
} = {}) {
    return engine().parent_authorized(
        launchWorkflowIndex(workflow),
        flag(hasParent), flag(parentFound), flag(sameTarget), flag(parentIsWatcher),
        flag(parentRunning), flag(stepOpen), flag(stepIsFix), flag(samePayload), flag(samePr),
    ) === 1;
}

export function launchAuthorize(workflow, {
    trial = false, activeDuplicate = false, parent = {},
    isTaskRequest = false, taskFound = false, taskAttemptMatches = false,
    taskWorkflowMatches = false, taskPayloadMatches = false, taskStartDenied = false,
    projectClaimed = false, matchingTaskFound = false, matchingTaskStartDenied = false,
    generatedTaskFile = false, hasOpenBuildTask = false,
} = {}) {
    const code = engine().launch_authorize(
        launchWorkflowIndex(workflow), flag(trial), flag(activeDuplicate),
        flag(parent.hasParent ?? false), flag(parent.parentFound ?? false), flag(parent.sameTarget ?? false),
        flag(parent.parentIsWatcher ?? false), flag(parent.parentRunning ?? false), flag(parent.stepOpen ?? false),
        flag(parent.stepIsFix ?? false), flag(parent.samePayload ?? false), flag(parent.samePr ?? false),
        flag(isTaskRequest), flag(taskFound), flag(taskAttemptMatches),
        flag(taskWorkflowMatches), flag(taskPayloadMatches), flag(taskStartDenied),
        flag(projectClaimed), flag(matchingTaskFound), flag(matchingTaskStartDenied),
        flag(generatedTaskFile), flag(hasOpenBuildTask),
    );
    return action(launchDecisions, code);
}

export function allowBuildIntake(isBuild, fromSplit, hasDuplicate) {
    const code = engine().allow_build_intake(flag(isBuild), flag(fromSplit), flag(hasDuplicate));
    return code === 0 ? null : denial(code);
}

const signalKinds = [null, 'agent-review', 'human-review', 'after-merge'];
const findingLevels = ['blocker', 'should_fix', 'follow_up', 'nit', 'other'];
const findingStates = ['pending', 'recorded', 'dismissed'];
const triageActions = ['classify', 'dismiss'];
const triageDecisions = ['confirm_pending', 'tag_existing', 'dismiss', 'extra_fields_rejected', 'already_checked'];
const attachDecisions = ['none', 'attach', 'step_needs_run', 'unknown_run', 'trial_rejected', 'missing_target', 'target_mismatch', 'missing_step'];
const eventRecordDecisions = ['create', 'reuse', 'conflict'];
const cursorDecisions = ['advance', 'local_rejected', 'cursor_changed', 'invalid_position'];
export const PREVENTION_LAYERS = ['codebase', 'static-analysis', 'verification', 'bloodflow', 'prose'];
const proposalStates = ['proposed', 'approved', 'shipped', 'reopened', 'deferred', 'rejected', 'superseded'];
const proposalActions = ['approve', 'defer', 'reject', 'finish', 'bloodflow_ship'];
const proposalEligibilities = [
    'eligible', 'missing_target', 'need_workflow_version', 'already_approved',
    'need_linked_correction', 'workflow_only_bloodflow', 'no_confirmed_evidence', 'open_proposal_exists',
];
const proposalDenials = [
    null, 'bloodflow_only_ship', 'needs_approval', 'missing_ref', 'missing_proof',
    'use_bloodflow_approve', 'already_decided', 'missing_reason',
];
const incidentBuckets = ['after_merge', 'before_merge', 'other'];
const retestDecisions = ['record', 'unconfirmed_finding', 'use_eval_judge', 'invalid_verdict'];

export function postSignal({
    trusted = false, mine = false, hasId = false, hasTextType = false,
    hasBody = false, changesRequested = false, isBot = false,
} = {}) {
    const code = engine().post_signal(
        flag(trusted), flag(mine), flag(hasId), flag(hasTextType),
        flag(hasBody), flag(changesRequested), flag(isBot),
    );
    return signalKinds[code] ?? null;
}

export function reviewFindingSignal(noError, level) {
    const i = typeof level === 'string' ? findingLevels.indexOf(level) : -1;
    const levelIdx = i < 0 ? findingLevels.length - 1 : i;
    const code = engine().review_finding_signal(flag(noError), levelIdx);
    return signalKinds[code] ?? null;
}

export function settledSignal(workflow, {
    trial = false, status, outputMatch = false, checkFailed = false, validCheck = false,
}) {
    const code = engine().settled_signal(
        launchWorkflowIndex(workflow), flag(trial), index(runStates, status),
        flag(outputMatch), flag(checkFailed), flag(validCheck),
    );
    return signalKinds[code] ?? null;
}

export function attachRunEvidence({
    hasRun = false, runFound = false, isTrial = false, hasTarget = false,
    sameTarget = false, hasStep = false, stepFound = false,
} = {}) {
    return action(attachDecisions, engine().attach_run_evidence(
        flag(hasRun), flag(runFound), flag(isTrial), flag(hasTarget),
        flag(sameTarget), flag(hasStep), flag(stepFound),
    ));
}

export function recordEventAction({
    existingFound = false, sameTarget = false, sameCategory = false,
    sameSource = false, sameRun = false, sameStep = false,
} = {}) {
    return action(eventRecordDecisions, engine().record_event_action(
        flag(existingFound), flag(sameTarget), flag(sameCategory),
        flag(sameSource), flag(sameRun), flag(sameStep),
    ));
}

export function triageFinding(state, hasCategory, act, hasExtraFields) {
    return action(triageDecisions, engine().triage_finding(
        index(findingStates, state), flag(hasCategory), index(triageActions, act), flag(hasExtraFields),
    ));
}

export function reviewCursorDue({ isLocal = false, hasRow = false, hasMore = false, elapsedDay = false } = {}) {
    return engine().review_cursor_due(flag(isLocal), flag(hasRow), flag(hasMore), flag(elapsedDay)) === 1;
}

export function advanceReviewCursor({
    isLocal = false, matchesFrom = false, validThrough = false,
    geFrom = false, more = false, eqFrom = false,
} = {}) {
    return action(cursorDecisions, engine().advance_review_cursor(
        flag(isLocal), flag(matchesFrom), flag(validThrough), flag(geFrom), flag(more), flag(eqFrom),
    ));
}

export function checkPreventionLayer(layer, skipLayers = []) {
    const layerIdx = index(PREVENTION_LAYERS, layer);
    let mask = 0, duplicate = false, unknown = false;
    for (const key of skipLayers) {
        const bit = PREVENTION_LAYERS.indexOf(key);
        if (bit < 0) { unknown = true; continue; }
        if (mask & (1 << bit)) duplicate = true;
        mask |= (1 << bit);
    }
    const code = engine().check_prevention_layer(layerIdx, mask, duplicate, unknown);
    if (code === 0) return { ok: true, reason: null, missing: null };
    if (code === -1) return { ok: false, reason: 'unexpected_skip', missing: null };
    return { ok: false, reason: 'missing_skip', missing: action(PREVENTION_LAYERS, code - 1) };
}

export function proposalEligibility({
    layer, hasTarget = false, hasWorkflow = false, hasVersion = false,
    versionApproved = false, hasLinkedCorrection = false,
    hasConfirmedEvidence = false, hasOpenProposal = false,
}) {
    return action(proposalEligibilities, engine().proposal_eligibility(
        index(PREVENTION_LAYERS, layer), flag(hasTarget), flag(hasWorkflow), flag(hasVersion),
        flag(versionApproved), flag(hasLinkedCorrection), flag(hasConfirmedEvidence), flag(hasOpenProposal),
    ));
}

export function decideProposalAction(state, act, {
    isWorkflow = false, hasReason = false, hasRef = false, hasProof = false,
} = {}) {
    const code = engine().decide_proposal_action(
        index(proposalStates, state), index(proposalActions, act),
        flag(isWorkflow), flag(hasReason), flag(hasRef), flag(hasProof),
    );
    if (code > 0) return { state: action(proposalStates, code - 1), reason: null };
    return { state, reason: action(proposalDenials, -code) };
}

export function shouldSupersedeShipped({ sameScope, sameCategory, sameWorkflow, differentId, state }) {
    return engine().should_supersede_shipped(
        flag(sameScope), flag(sameCategory), flag(sameWorkflow), flag(differentId), index(proposalStates, state),
    ) === 1;
}

export function shouldSupersedeCandidate({ sameWorkflow, state, sharesCorrection, differentVersion }) {
    return engine().should_supersede_candidate(
        flag(sameWorkflow), index(proposalStates, state), flag(sharesCorrection), flag(differentVersion),
    ) === 1;
}

export function shouldReopenFix({
    state, hasShipped = false, sameCategory = false, targetInScope = false,
    incidentAfterShipped = false, incidentAfterDecision = false,
    isWorkflowFix = false, sameWorkflow = false, hasRunVersion = false,
    runVersion = 0, fixVersion = 0, hasNextVersion = false, nextVersion = 0,
}) {
    return engine().should_reopen_fix(
        index(proposalStates, state), flag(hasShipped), flag(sameCategory), flag(targetInScope),
        flag(incidentAfterShipped), flag(incidentAfterDecision), flag(isWorkflowFix), flag(sameWorkflow),
        flag(hasRunVersion), count(runVersion), count(fixVersion), flag(hasNextVersion), count(nextVersion),
    ) === 1;
}

export function versionAttributedToFix({ runVersion, fixVersion, hasNextVersion = false, nextVersion = 0 }) {
    return engine().version_attributed_to_fix(
        count(runVersion), count(fixVersion), flag(hasNextVersion), count(nextVersion),
    ) === 1;
}

export function findingClosedByFix({ sameCategory, targetInScope, isWorkflowFix, linkedExample, shippedGeIncident }) {
    return engine().finding_closed_by_fix(
        flag(sameCategory), flag(targetInScope), flag(isWorkflowFix), flag(linkedExample), flag(shippedGeIncident),
    ) === 1;
}

export function isRecurring(distinctIncidents) {
    return engine().is_recurring(count(distinctIncidents)) === 1;
}

export function workflowFlagged(openFindings) {
    return engine().workflow_flagged(count(openFindings)) === 1;
}

export function classNeedsAttention(escaped, recentIncidents) {
    return engine().class_needs_attention(flag(escaped), count(recentIncidents)) === 1;
}

export function learningThresholds({ recentIncidents = 0, openWorkflowFindings = 0, escaped = false } = {}) {
    return {
        recurring: isRecurring(recentIncidents),
        workflowFlagged: workflowFlagged(openWorkflowFindings),
        classAttention: classNeedsAttention(escaped, recentIncidents),
    };
}

export function findingNeedsTriage(state, hasCategory) {
    return engine().finding_needs_triage(index(findingStates, state), flag(hasCategory)) === 1;
}

export function proposalNeedsAttention(state) {
    return engine().proposal_needs_attention(index(proposalStates, state)) === 1;
}

export function lessonPriority({ hasReopened = false, escaped = false, attention = false, openCount = 0 } = {}) {
    return engine().lesson_priority(flag(hasReopened), flag(escaped), flag(attention), count(openCount));
}

export function isLearningEvidence(isTrial, state, hasCategory) {
    return engine().is_learning_evidence(flag(isTrial), index(findingStates, state), flag(hasCategory)) === 1;
}

export function scorecardRepeatAfterFix({
    isTrial = false, incidentAfterShipped = false, targetInScope = false,
    isWorkflowFix = false, hasCausalRun = false, sameWorkflow = false,
    runVersion = 0, fixVersion = 0,
} = {}) {
    return engine().scorecard_repeat_after_fix(
        flag(isTrial), flag(incidentAfterShipped), flag(targetInScope),
        flag(isWorkflowFix), flag(hasCausalRun), flag(sameWorkflow),
        count(runVersion), count(fixVersion),
    ) === 1;
}

export function scorecardWorkflowFixLive({
    isTrial = false, sameWorkflow = false, runStartedAfterShipped = false,
    runVersion = 0, fixVersion = 0,
} = {}) {
    return engine().scorecard_workflow_fix_live(
        flag(isTrial), flag(sameWorkflow), flag(runStartedAfterShipped),
        count(runVersion), count(fixVersion),
    ) === 1;
}

export function scorecardIncidentBucket(hasAfterMerge, hasReview) {
    return action(incidentBuckets, engine().scorecard_incident_bucket(flag(hasAfterMerge), flag(hasReview)));
}

export function canRecordRetest(findingConfirmed, hasCorrection, validVerdict) {
    return action(retestDecisions, engine().can_record_retest(flag(findingConfirmed), flag(hasCorrection), flag(validVerdict)));
}

const ciStatuses = ['missing', 'pending', 'failed', 'passed'];
const checkStates = ['pending', 'failed', 'passed', 'skipped'];
const mergeableStates = ['mergeable', 'conflicting', 'unknown', 'other'];
const waitUntils = ['change', 'checks'];
const pollOutcomes = ['continue', 'done', 'timeout'];
const pushDecisions = [
    'execute', 'already_complete', 'deny_wrong_repo', 'deny_invalid_branch',
    'deny_invalid_commit', 'deny_base_branch', 'deny_branch_moved', 'deny_history_changed',
];
const openPullDecisions = ['create', 'reuse_existing', 'conflict_foreign'];
const readyDecisions = [
    'mark_ready', 'already_ready', 'deny_not_open', 'deny_head_changed',
    'deny_checks', 'deny_not_owner', 'deny_conflicting', 'deny_merge_unknown',
];
const replyDecisions = ['noop', 'reply_only', 'resolve_only', 'reply_and_resolve', 'deny_outside_repo'];
const accountSafeties = ['allow', 'deny_work_boundary', 'deny_missing_config'];

export function checkRunState(status, conclusion) {
    const s = String(status ?? '').toLowerCase() === 'completed' ? 0 : 1;
    const cRaw = String(conclusion ?? '').toLowerCase();
    const c = cRaw === 'success' ? 0 : cRaw === 'neutral' ? 1 : cRaw === 'skipped' ? 2 : 3;
    return action(checkStates, engine().check_run_state(s, c));
}

export function statusContextState(state) {
    const sRaw = String(state ?? '').toLowerCase();
    const s = sRaw === 'success' ? 0 : sRaw === 'pending' ? 1 : sRaw === 'expected' ? 2 : 3;
    return action(checkStates, engine().status_context_state(s));
}

export function aggregateCi({ hasPending = false, hasFailed = false, hasPassed = false, hasNextPage = false } = {}) {
    return action(ciStatuses, engine().aggregate_ci(flag(hasPending), flag(hasFailed), flag(hasPassed), flag(hasNextPage)));
}

export function pullMergeableRetry(pullState, mergeable, attemptsLeft) {
    return engine().pull_mergeable_retry(
        fieldIndex(pullStates, pullState), index(mergeableStates, mergeable), count(attemptsLeft),
    ) === 1;
}

export function postTrust({ isBot = false, inAllowedBots = false, trustedAssociation = false } = {}) {
    return engine().post_trust(flag(isBot), flag(inAllowedBots), flag(trustedAssociation)) === 1;
}

export function postIsMine(sameAccount, hasWorkflowMark) {
    return engine().post_is_mine(flag(sameAccount), flag(hasWorkflowMark)) === 1;
}

export function includeReviewPost({ hasBody = false, isApproved = false, isChangesRequested = false } = {}) {
    return engine().include_review_post(flag(hasBody), flag(isApproved), flag(isChangesRequested)) === 1;
}

export function pollStep({
    until, printChanged = false, pullState, sameHead = false,
    ci = 'missing', priorQuiet = 0, timedOut = false,
}) {
    const u = index(waitUntils, until);
    const ps = fieldIndex(pullStates, pullState);
    const c = index(ciStatuses, ci);
    const q = count(priorQuiet);
    const outcome = action(pollOutcomes, engine().poll_step_outcome(u, flag(printChanged), ps, flag(sameHead), c, q, flag(timedOut)));
    const quiet = engine().poll_step_quiet(u, flag(printChanged), ps, flag(sameHead), c, q, flag(timedOut));
    return { outcome, quiet };
}

export function waitFaultAction(faults, timedOut) {
    return action(['retry', 'abort'], engine().wait_fault_action(count(faults), flag(timedOut)));
}

export function decidePush({
    sameRepo = false, validBranch = false, validCommit = false, validWas = false,
    isBaseBranch = false, remoteMatchesCommit = false, remoteMatchesWas = false,
    hasWas = false, isAncestor = false,
} = {}) {
    return action(pushDecisions, engine().decide_push(
        flag(sameRepo), flag(validBranch), flag(validCommit), flag(validWas),
        flag(isBaseBranch), flag(remoteMatchesCommit), flag(remoteMatchesWas),
        flag(hasWas), flag(isAncestor),
    ));
}

export function verifyPush(remoteMatchesCommit) {
    return action(['confirmed', 'unverified'], engine().verify_push(flag(remoteMatchesCommit)));
}

export function decideOpenPull({ rowCount = 0, firstOpen = false, markerMatches = false } = {}) {
    return action(openPullDecisions, engine().decide_open_pull(count(rowCount), flag(firstOpen), flag(markerMatches)));
}

export function decideReadyPull({
    pullState, sameHead = false, ci, isFork = false,
    sameAuthor = false, mergeable, isDraft = false,
}) {
    return action(readyDecisions, engine().decide_ready_pull(
        fieldIndex(pullStates, pullState), flag(sameHead), index(ciStatuses, ci),
        flag(isFork), flag(sameAuthor), index(mergeableStates, mergeable), flag(isDraft),
    ));
}

export function decideMergePull({
    pullState, sameHead, ci, isFork, sameAuthor, mergeable, isDraft,
    sameBase, hasMerge, clean, reviewOk, threadsClear, reviewNeeded,
}) {
    return action(['merge', 'already_merged', 'changed', 'not_ready', 'blocked', 'review_needed'],
        engine().decide_merge_pull(
            fieldIndex(pullStates, pullState), flag(sameHead), index(ciStatuses, ci),
            flag(isFork), flag(sameAuthor), index(mergeableStates, mergeable), flag(isDraft),
            flag(sameBase), flag(hasMerge), flag(clean), flag(reviewOk), flag(threadsClear), flag(reviewNeeded),
        ));
}

export function decideComment(markerPresentByAccount) {
    return action(['post', 'already_posted'], engine().decide_comment(flag(markerPresentByAccount)));
}

export function decideReply({
    threadFound = false, sameRepo = false, markerPresent = false,
    wantResolve = false, alreadyResolved = false,
} = {}) {
    return action(replyDecisions, engine().decide_reply(
        flag(threadFound), flag(sameRepo), flag(markerPresent), flag(wantResolve), flag(alreadyResolved),
    ));
}

export function accountBoundary({ isWorkOwner = false, isWorkAccount = false, hasRepo = false, hasAccount = false } = {}) {
    return action(accountSafeties, engine().account_boundary(
        flag(isWorkOwner), flag(isWorkAccount), flag(hasRepo), flag(hasAccount),
    ));
}

const pauseSources = ['none', 'project', 'global'];
const governanceActions = ['limit', 'pause_all', 'resume_all', 'claim', 'handoff', 'scope', 'pause', 'resume'];
const governanceDecisions = [
    'set_limit', 'set_global_pause', 'clear_global_pause', 'set_owner',
    'transfer_owner', 'noop', 'set_scope', 'set_project_pause',
    'clear_project_pause', 'deny_invalid_limit', 'deny_except_only_pause_all',
    'deny_owned', 'deny_takeover_evidence', 'deny_handoff_args', 'deny_invalid_scope',
];
const setupGovernanceDecisions = ['allow', 'deny_not_home', 'deny_not_thread', 'deny_reserved_name', 'deny_owns_other', 'deny_owned'];

export function effectivePause({ projectPaused = false, globalPaused = false, isException = false } = {}) {
    return action(pauseSources, engine().effective_pause(flag(projectPaused), flag(globalPaused), flag(isException)));
}

export function decideGovernance(act, {
    scope = 'all', paused = false, hasOwner = false, isOwner = false,
    hasFrom = false, fromMatchesOwner = false, hasDestination = false,
    hasNote = false, hasExcept = false, validScope = false,
    validLimit = false, limitValue = 0,
} = {}) {
    return action(governanceDecisions, engine().decide_governance(
        index(governanceActions, act), index(scopes, scope), flag(paused), flag(hasOwner), flag(isOwner),
        flag(hasFrom), flag(fromMatchesOwner), flag(hasDestination), flag(hasNote), flag(hasExcept),
        flag(validScope), flag(validLimit), count(limitValue),
    ));
}

export function decideSetupGovernance({
    inHome = false, isT3Thread = false, isReservedAll = false,
    ownsOtherProject = false, existingProject = false, ownedByOther = false,
} = {}) {
    return action(setupGovernanceDecisions, engine().decide_setup_governance(
        flag(inHome), flag(isT3Thread), flag(isReservedAll),
        flag(ownsOtherProject), flag(existingProject), flag(ownedByOther),
    ));
}

const snapshotIdentities = ['allow', 'missing_token', 'wrong_account', 'wrong_repository'];
const snapshotTrees = ['allow', 'deny_checkout', 'deny_sensitive_file', 'deny_external_link', 'deny_special_file', 'deny_empty'];
const snapshotRuns = ['allow', 'deny_missing_env', 'deny_unapproved_run'];
const snapshotPublishActions = ['preview_unchanged', 'record_unchanged', 'deny_diverged', 'preview_ready', 'publish'];
const limitsDecisions = ['allow', 'deny_symlink', 'deny_invalid_values', 'deny_invalid_range'];
const memoryPressures = ['normal', 'warning', 'critical', 'unknown'];
const preflightStates = ['ready', 'caution', 'stop'];
const cacheProtections = ['clean', 'other_owner_or_volume', 'nested_repo', 'manifest', 'protected_data', 'link_or_special', 'git_tracked', 'not_git_ignored'];
const cacheCleanDecisions = [
    'preview', 'remove', 'deny_path', 'deny_protected', 'deny_confirm_mismatch',
    'deny_idle_check_failed', 'deny_in_use', 'deny_protected_after_recheck', 'deny_changed_during_remove',
];

export function snapshotGithubIdentity({
    hasToken = false, loginMatches = false, userIdMatches = false, repoIdMatches = false,
    fullNameMatches = false, ownerIdMatches = false, isPrivate = false, visibilityPrivate = false,
    notArchived = false, defaultBranchMain = false, canPush = false,
} = {}) {
    return action(snapshotIdentities, engine().snapshot_github_identity(
        flag(hasToken), flag(loginMatches), flag(userIdMatches), flag(repoIdMatches),
        flag(fullNameMatches), flag(ownerIdMatches), flag(isPrivate), flag(visibilityPrivate),
        flag(notArchived), flag(defaultBranchMain), flag(canPush),
    ));
}

export function snapshotCheckoutReady({
    isHomeRoot = false, onMain = false, noConflicts = false,
    hasSensitiveFile = false, hasExternalLink = false, hasSpecialFile = false, hasFiles = false,
} = {}) {
    return action(snapshotTrees, engine().snapshot_checkout_ready(
        flag(isHomeRoot), flag(onMain), flag(noConflicts),
        flag(hasSensitiveFile), flag(hasExternalLink), flag(hasSpecialFile), flag(hasFiles),
    ));
}

export function snapshotRunAuthorized({
    hasRunEnv = false, isFirstStep = false, runFound = false, isSnapshotWorkflow = false,
    isRunning = false, isLiveRun = false, stepOpen = false, descriptionMatches = false,
    targetIsHome = false, isActiveApprovedVersion = false, requestMatches = false,
} = {}) {
    return action(snapshotRuns, engine().snapshot_run_authorized(
        flag(hasRunEnv), flag(isFirstStep), flag(runFound), flag(isSnapshotWorkflow),
        flag(isRunning), flag(isLiveRun), flag(stepOpen), flag(descriptionMatches),
        flag(targetIsHome), flag(isActiveApprovedVersion), flag(requestMatches),
    ));
}

export function snapshotFastPath({
    publish = false, hasSavedState = false, treeMatchesSaved = false, tipMatchesSavedHead = false,
} = {}) {
    return action(['skip_fetch_unchanged', 'fetch_and_diff'], engine().snapshot_fast_path(
        flag(publish), flag(hasSavedState), flag(treeMatchesSaved), flag(tipMatchesSavedHead),
    ));
}

export function snapshotBaseCheck({
    hasSavedState = false, headMatchesSaved = false, headMatchesPending = false, remoteTreeOnLocalMain = false,
} = {}) {
    return action(['allow', 'deny_diverged'], engine().snapshot_base_check(
        flag(hasSavedState), flag(headMatchesSaved), flag(headMatchesPending), flag(remoteTreeOnLocalMain),
    ));
}

export function snapshotPublishAction({ publish = false, hasChanges = false, baseOk = false } = {}) {
    return action(snapshotPublishActions, engine().snapshot_publish_action(
        flag(publish), flag(hasChanges), flag(baseOk),
    ));
}

export function machineLimitsValid({
    hasAllKeys = false, noExtraKeys = false, allPositiveInts = false,
    stopFreeGiB = 0, warnFreeGiB = 0, maxWorkers = 0, anySymlink = false,
} = {}) {
    return action(limitsDecisions, engine().machine_limits_valid(
        flag(hasAllKeys), flag(noExtraKeys), flag(allPositiveInts),
        count(stopFreeGiB), count(warnFreeGiB), count(maxWorkers), flag(anySymlink),
    ));
}

export function machinePreflight({ belowStopDisk = false, belowWarnDisk = false, pressure, maxWorkers = 1 }) {
    const p = index(memoryPressures, pressure);
    const w = count(maxWorkers);
    const state = action(preflightStates, engine().machine_preflight_state(flag(belowStopDisk), flag(belowWarnDisk), p, w));
    const workers = engine().machine_preflight_workers(flag(belowStopDisk), flag(belowWarnDisk), p, w);
    return { state, workers };
}

export function cachePathEligible({
    isRelative = false, canonicalStr = false, isDisposableKind = false,
    hasTraversalOrGit = false, insideTrackedKind = false,
} = {}) {
    return engine().cache_path_eligible(
        flag(isRelative), flag(canonicalStr), flag(isDisposableKind),
        flag(hasTraversalOrGit), flag(insideTrackedKind),
    ) === 1;
}

export function cacheEntryProtection({
    sameDevice = true, sameOwner = true, isCacheKind = true, isManifest = false,
    isProtectedData = false, isDir = false, isPlainSingleLinkFile = true,
    isNestedRepo = false, isGitTracked = false, isGitIgnored = true,
} = {}) {
    return action(cacheProtections, engine().cache_entry_protection(
        flag(sameDevice), flag(sameOwner), flag(isCacheKind), flag(isManifest),
        flag(isProtectedData), flag(isDir), flag(isPlainSingleLinkFile),
        flag(isNestedRepo), flag(isGitTracked), flag(isGitIgnored),
    ));
}

export function decideCacheClean({
    pathEligible = false, hasConfirm = false, confirmMatches = false,
    idleCheckOk = false, inUse = false, gitProtectedBefore = false,
    gitProtectedAfter = false, treeProtected = false, treeChangedDuringRemove = false,
} = {}) {
    return action(cacheCleanDecisions, engine().decide_cache_clean(
        flag(pathEligible), flag(hasConfirm), flag(confirmMatches),
        flag(idleCheckOk), flag(inUse), flag(gitProtectedBefore),
        flag(gitProtectedAfter), flag(treeProtected), flag(treeChangedDuringRemove),
    ));
}

const toolObligations = [
    'reviewer_diff_inspection', 'claimed_command', 'post_edit_verification',
    'task_file_coverage', 'new_external_endpoint', 'external_auth_blocker',
];
const receiptEvidences = [
    'trace_unavailable', 'missing', 'failed', 'unmatched_source', 'stale_before_edit', 'matched_authoritative',
];
const verifyModes = ['audit_warn', 'enforce'];
const verifyActions = [
    'pass', 'warn', 'warn_trace_unavailable', 'retry_require_tool',
    'reject_fabricated', 'block_no_tool', 'block_no_trace', 'escalate_human',
];
const auditStatuses = ['clean', 'warnings', 'trace_unavailable', 'blocked'];

export function decideToolVerify({
    obligation, evidence, toolAvailable = true, retries = 0, maxRetries = 1, mode = 'audit_warn',
}) {
    return action(verifyActions, engine().decide_tool_verify(
        index(toolObligations, obligation),
        index(receiptEvidences, evidence),
        flag(toolAvailable),
        count(retries),
        count(maxRetries),
        index(verifyModes, mode),
    ));
}

export function auditStepSummary({ totalChecks = 0, warnings = 0, traceUnavailable = 0, blocking = 0 } = {}) {
    return action(auditStatuses, engine().audit_step_summary(
        count(totalChecks), count(warnings), count(traceUnavailable), count(blocking),
    ));
}
