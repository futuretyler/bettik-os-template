import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { add, calls, env, flows, os, pullRequest, root, script } from './world.mjs';
import * as decision from '../../decision/index.mjs';

env.T3CODE_THREAD_ID = 'launch-owner';
add('plan-delivery');
add('build-pr');
add('pr-watch');

const ok = result => { assert.equal(result.code, 0, JSON.stringify(result)); return result.out; };
const task = (action, ...args) => os('task', action, ...args.map(String));

test('Phase 1 WebAssembly launch decision boundary exports typed decisions and rejects invalid inputs', () => {
    assert.equal(typeof decision.launchAccessMode, 'function');
    assert.equal(typeof decision.resourceKey, 'function');
    assert.equal(typeof decision.decideRequestKey, 'function');
    assert.equal(typeof decision.decideTaskLaunch, 'function');
    assert.equal(typeof decision.parentAuthorized, 'function');
    assert.equal(typeof decision.launchAuthorize, 'function');

    // Workflow access mode matrix (differential against host rules)
    assert.equal(decision.launchAccessMode('manual', { post: false, trial: false, fresh: false, cancel: false }), 'manual');
    for (const wf of ['plan-delivery', 'split-task', 'review-task', 'verify-deploy']) {
        assert.equal(decision.launchAccessMode(wf, { post: true, trial: false, fresh: false, cancel: false }), 'read', wf);
    }
    assert.equal(decision.launchAccessMode('pr-review', { post: false }), 'read');
    assert.equal(decision.launchAccessMode('pr-review', { post: true }), 'write');
    assert.equal(decision.launchAccessMode('pr-watch', {}), 'write');
    assert.equal(decision.launchAccessMode('build-pr', {}), 'write');
    assert.equal(decision.launchAccessMode('snapshot-home', {}), 'write');
    assert.equal(decision.launchAccessMode('build-pr', { trial: true, fresh: false }), null);
    assert.equal(decision.launchAccessMode('build-pr', { trial: true, fresh: true }), 'read');
    assert.equal(decision.launchAccessMode('plan-delivery', { cancel: true }), 'manage');
    assert.equal(decision.launchAccessMode('build-pr', { trial: true, fresh: false, cancel: true }), null);
    assert.equal(decision.launchAccessMode('build-pr', { trial: true, fresh: true, cancel: true }), 'manage');

    // Resource key strategy
    assert.equal(decision.resourceKey('pr-watch', true), 'pull_request');
    assert.equal(decision.resourceKey('build-pr', true), 'pull_request');
    assert.equal(decision.resourceKey('build-pr', false), 'task_text');
    assert.equal(decision.resourceKey('pr-watch', false), 'full_input');
    assert.equal(decision.resourceKey('plan-delivery', true), 'full_input');

    // Request key reuse and conflict
    assert.equal(decision.decideRequestKey({ hasRequest: false }), 'create');
    assert.equal(decision.decideRequestKey({ hasRequest: true, validKey: false }), 'invalid_key');
    assert.equal(decision.decideRequestKey({ hasRequest: true, validKey: true, found: false }), 'create');
    assert.equal(decision.decideRequestKey({
        hasRequest: true, validKey: true, found: true, sameWorkflow: true, sameInput: true, sameReplyTo: true,
    }), 'reuse');
    for (const field of ['sameWorkflow', 'sameInput', 'sameReplyTo']) {
        assert.equal(decision.decideRequestKey({
            hasRequest: true, validKey: true, found: true, sameWorkflow: true, sameInput: true, sameReplyTo: true,
            [field]: false,
        }), 'conflict', field);
    }

    // Task launch decision
    assert.equal(decision.decideTaskLaunch('draft', 'build'), 'not_approved');
    assert.equal(decision.decideTaskLaunch('failed', 'workflow'), 'needs_retry');
    for (const state of ['working', 'review', 'done']) {
        assert.equal(decision.decideTaskLaunch(state, 'build'), 'already_started', state);
    }
    assert.equal(decision.decideTaskLaunch('approved', 'manual'), 'start_manual');
    assert.equal(decision.decideTaskLaunch('approved', 'build'), 'start_workflow');
    assert.equal(decision.decideTaskLaunch('approved', 'workflow'), 'start_workflow');

    // Parent watcher authorization
    assert.equal(decision.parentAuthorized('plan-delivery', { hasParent: false }), true);
    const validParent = {
        hasParent: true, parentFound: true, sameTarget: true, parentIsWatcher: true,
        parentRunning: true, stepOpen: true, stepIsFix: true, samePayload: true, samePr: true,
    };
    assert.equal(decision.parentAuthorized('build-pr', validParent), true);
    assert.equal(decision.parentAuthorized('pr-watch', validParent), false);
    for (const field of Object.keys(validParent).filter(k => k !== 'hasParent')) {
        assert.equal(decision.parentAuthorized('build-pr', { ...validParent, [field]: false }), false, field);
    }

    // Unified launch authorization
    assert.equal(decision.launchAuthorize('build-pr', { trial: true }), 'allow_trial');
    assert.equal(decision.launchAuthorize('build-pr', { activeDuplicate: true }), 'deny_duplicate');
    assert.equal(decision.launchAuthorize('build-pr', { parent: { hasParent: true } }), 'deny_parent_scope');
    assert.equal(decision.launchAuthorize('build-pr', { isTaskRequest: true, taskFound: false }), 'deny_task_not_found');
    assert.equal(decision.launchAuthorize('build-pr', {
        isTaskRequest: true, taskFound: true, taskAttemptMatches: false, taskWorkflowMatches: true, taskPayloadMatches: true,
    }), 'deny_task_conflict');
    assert.equal(decision.launchAuthorize('build-pr', {
        isTaskRequest: true, taskFound: true, taskAttemptMatches: true, taskWorkflowMatches: true, taskPayloadMatches: true,
        taskStartDenied: true,
    }), 'deny_task_start');
    assert.equal(decision.launchAuthorize('build-pr', {
        isTaskRequest: true, taskFound: true, taskAttemptMatches: true, taskWorkflowMatches: true, taskPayloadMatches: true,
    }), 'allow_queued');
    assert.equal(decision.launchAuthorize('pr-watch', { projectClaimed: true }), 'deny_queue_watch');
    assert.equal(decision.launchAuthorize('plan-delivery', { projectClaimed: true }), 'allow_direct');
    assert.equal(decision.launchAuthorize('build-pr', { matchingTaskFound: true, matchingTaskStartDenied: true }), 'deny_task_start');
    assert.equal(decision.launchAuthorize('build-pr', { matchingTaskFound: true, matchingTaskStartDenied: false }), 'deny_queue_task');
    assert.equal(decision.launchAuthorize('build-pr', { generatedTaskFile: true }), 'deny_queue_split');
    assert.equal(decision.launchAuthorize('build-pr', { projectClaimed: true }), 'deny_queue_target');
    assert.equal(decision.launchAuthorize('build-pr', { hasOpenBuildTask: true }), 'deny_queue_target');
    assert.equal(decision.launchAuthorize('build-pr', { parent: validParent, projectClaimed: true, hasOpenBuildTask: true }), 'allow_watcher_fix');
    assert.equal(decision.launchAuthorize('build-pr', {}), 'allow_direct_checked');

    // Rejects invalid types
    assert.throws(() => decision.decideRequestKey({ hasRequest: 'yes' }));
    assert.throws(() => decision.decideTaskLaunch('unknown', 'build'));
    assert.throws(() => decision.resourceKey('build-pr', 1));
    assert.throws(() => decision.launchAuthorize('build-pr', { trial: 'false' }));
});

test('request key rejects changed workflow or reply-to and reuses identical request', () => {
    const first = flows('run', 'plan-delivery', '--data', '{"project":"demo","task":"Check key"}', '--request', 'req-key-1', '--reply-to', 'thread-a');
    assert.ok(first.out.run, JSON.stringify(first));
    const before = calls().length;
    const retry = flows('run', 'plan-delivery', '--data', '{"project":"demo","task":"Check key"}', '--request', 'req-key-1', '--reply-to', 'thread-a');
    assert.equal(retry.out.outcome, 'existing');
    assert.equal(retry.out.run.id, first.out.run.id);
    assert.equal(calls().length, before);

    const diffReply = flows('run', 'plan-delivery', '--data', '{"project":"demo","task":"Check key"}', '--request', 'req-key-1', '--reply-to', 'thread-b');
    assert.equal(diffReply.error.reason, 'conflict');
    const diffFlow = flows('run', 'build-pr', '--data', '{"project":"demo","task":"Check key"}', '--request', 'req-key-1', '--reply-to', 'thread-a');
    assert.equal(diffFlow.error.reason, 'conflict');
    const badKey = flows('run', 'plan-delivery', '--data', '{"project":"demo","task":"Check key"}', '--request', ' bad key ');
    assert.equal(badKey.error.reason, 'invalid_request');
});

test('direct launch cannot bypass queue for claimed projects, generated task files, or wrong task attempt/payload', () => {
    ok(os('claim', 'demo'));
    const pr = pullRequest('guard-launch', { 'app.txt': 'v1\n' });
    // Direct pr-watch on claimed project must fail with queue_required
    const directWatch = flows('run', 'pr-watch', '--data', JSON.stringify({ project: 'demo', pr: pr.number }));
    assert.equal(directWatch.error.reason, 'queue_required');

    // Generated task file under work/projects/.../tasks/ cannot run directly
    const tasksDir = join(env.PERSONAL_HOME, 'work/projects/demo/tasks');
    mkdirSync(tasksDir, { recursive: true });
    const generated = join(tasksDir, '01-unit.md');
    writeFileSync(generated, '# Generated unit\n\nVerify with test -f app.txt.\n');
    const directGenerated = flows('run', 'build-pr', '--data', JSON.stringify({ project: 'demo', task: generated }));
    assert.equal(directGenerated.error.reason, 'queue_required');
    assert.match(directGenerated.error.message, /split to finish/);

    // Queued task attempt and payload mismatch
    const added = ok(task('add', 'demo', '--title', 'Attempt test', '--done', 'Run test -f app.txt', '--workflow', 'plan-delivery'));
    ok(task('approve', added.id));
    const wrongAttempt = flows('run', 'plan-delivery', '--data', JSON.stringify({ project: 'demo', task: 'Attempt test\n\n## Done when\nRun test -f app.txt' }),
        '--request', `task:${added.id}:2`);
    assert.equal(wrongAttempt.error.reason, 'conflict');
    const wrongWorkflow = flows('run', 'build-pr', '--data', JSON.stringify({ project: 'demo', task: 'Attempt test\n\n## Done when\nRun test -f app.txt' }),
        '--request', `task:${added.id}:1`);
    assert.equal(wrongWorkflow.error.reason, 'conflict');
    const wrongPayload = flows('run', 'plan-delivery', '--data', JSON.stringify({ project: 'demo', task: 'Different body' }),
        '--request', `task:${added.id}:1`);
    assert.equal(wrongPayload.error.reason, 'conflict');

    // Active duplicate build-pr / pr-watch conflict on same PR even with different instructions
    const db = new DatabaseSync(join(env.PERSONAL_BLOODFLOW_HOME, 'bloodflow.sqlite'));
    try {
        db.exec(`INSERT INTO runs(id, workflow, version, input, status, started_at)
                 VALUES ('active-fix-1', 'build-pr', 1, '${JSON.stringify({ project: 'demo', pr: pr.number, task: 'Fix A' })}', 'running', CURRENT_TIMESTAMP);
                 INSERT INTO home_runs(run, target, actor, resource, parent)
                 VALUES ('active-fix-1', 'demo', 'launch-owner', 'build-pr:${pr.number}', NULL);`);
    } finally {
        db.close();
    }
    const dupFix = flows('run', 'build-pr', '--data', JSON.stringify({ project: 'demo', pr: pr.number, task: 'Fix B' }));
    assert.equal(dupFix.error.reason, 'duplicate');
});

test('watcher parent authorization rejects mismatched PR, payload, or non-build child', () => {
    const db = new DatabaseSync(join(env.PERSONAL_BLOODFLOW_HOME, 'bloodflow.sqlite'));
    const recordedInput = JSON.stringify({ project: 'demo', task: '# Fix the pull request demo#42\n\nFix bug.', pr: 42 });
    const stepRequest = JSON.stringify({
        kind: 'command', name: 'fix', program: 'bloodflow',
        args: ['run', 'build-pr', '--request', 'fix:watch-run-1:1', '--data', recordedInput],
    });
    try {
        db.exec(`INSERT INTO runs(id, workflow, version, input, status, started_at)
                 VALUES ('watch-run-1', 'pr-watch', 1, '{"project":"demo","pr":42}', 'running', CURRENT_TIMESTAMP);
                 INSERT INTO home_runs(run, target, actor, resource, parent)
                 VALUES ('watch-run-1', 'demo', 'launch-owner', 'pr-watch:42', NULL);
                 INSERT INTO steps(run, position, request, result, started_at)
                 VALUES ('watch-run-1', 0, '${stepRequest.replace(/'/g, "''")}', NULL, CURRENT_TIMESTAMP);`);
    } finally {
        db.close();
    }
    const prevRun = env.BLOODFLOW_RUN_ID;
    const prevStep = env.BLOODFLOW_STEP;
    env.BLOODFLOW_RUN_ID = 'watch-run-1';
    env.BLOODFLOW_STEP = '1';
    try {
        // Different payload rejected
        const badPayload = flows('run', 'build-pr', '--data', JSON.stringify({ project: 'demo', task: 'Hijacked', pr: 42 }));
        assert.equal(badPayload.error.reason, 'scope');
        // Different PR rejected
        const badPr = flows('run', 'build-pr', '--data', JSON.stringify({ project: 'demo', task: '# Fix the pull request demo#42\n\nFix bug.', pr: 99 }));
        assert.equal(badPr.error.reason, 'scope');
        // Non-build child rejected
        const badFlow = flows('run', 'plan-delivery', '--data', JSON.stringify({ project: 'demo', task: 'Not a build' }));
        assert.equal(badFlow.error.reason, 'scope');
        // Wrong step index rejected
        env.BLOODFLOW_STEP = '2';
        const badStep = flows('run', 'build-pr', '--data', recordedInput);
        assert.equal(badStep.error.reason, 'scope');
    } finally {
        if (prevRun) env.BLOODFLOW_RUN_ID = prevRun; else delete env.BLOODFLOW_RUN_ID;
        if (prevStep) env.BLOODFLOW_STEP = prevStep; else delete env.BLOODFLOW_STEP;
    }
});
