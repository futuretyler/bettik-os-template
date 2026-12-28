import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as decision from '../../decision/index.mjs';
import { add, env, flows, os } from './world.mjs';

const ok = result => { assert.equal(result.code, 0, JSON.stringify(result)); return result.out; };

test('Phase 4 WebAssembly governance boundary exports typed decisions and reuses permission rules', () => {
    assert.equal(typeof decision.effectivePause, 'function');
    assert.equal(typeof decision.decideGovernance, 'function');
    assert.equal(typeof decision.decideSetupGovernance, 'function');

    // Effective pause precedence & exception isolation
    assert.equal(decision.effectivePause({ projectPaused: true, globalPaused: true, isException: true }), 'project');
    assert.equal(decision.effectivePause({ projectPaused: true, globalPaused: false, isException: false }), 'project');
    assert.equal(decision.effectivePause({ projectPaused: false, globalPaused: true, isException: false }), 'global');
    assert.equal(decision.effectivePause({ projectPaused: false, globalPaused: true, isException: true }), 'none');
    assert.equal(decision.effectivePause({ projectPaused: false, globalPaused: false, isException: false }), 'none');

    // Limit validation
    assert.equal(decision.decideGovernance('limit', { validLimit: true, limitValue: 1 }), 'set_limit');
    assert.equal(decision.decideGovernance('limit', { validLimit: true, limitValue: 100 }), 'set_limit');
    assert.equal(decision.decideGovernance('limit', { validLimit: true, limitValue: 0 }), 'deny_invalid_limit');
    assert.equal(decision.decideGovernance('limit', { validLimit: true, limitValue: 101 }), 'deny_invalid_limit');
    assert.equal(decision.decideGovernance('limit', { validLimit: false, limitValue: 2 }), 'deny_invalid_limit');

    // Global pause / resume
    assert.equal(decision.decideGovernance('pause_all', { hasExcept: false }), 'set_global_pause');
    assert.equal(decision.decideGovernance('pause_all', { hasExcept: true }), 'set_global_pause');
    assert.equal(decision.decideGovernance('resume_all', { hasExcept: false }), 'clear_global_pause');
    assert.equal(decision.decideGovernance('resume_all', { hasExcept: true }), 'deny_except_only_pause_all');
    assert.equal(decision.decideGovernance('pause', { hasExcept: true, scope: 'all' }), 'deny_except_only_pause_all');

    // Claims: initial, repeated same actor, foreign blocked, takeover with/without evidence
    assert.equal(decision.decideGovernance('claim', { scope: 'all', hasOwner: false, isOwner: false }), 'set_owner');
    assert.equal(decision.decideGovernance('claim', { scope: 'all', hasOwner: true, isOwner: true }), 'noop');
    assert.equal(decision.decideGovernance('claim', { scope: 'all', hasOwner: true, isOwner: false }), 'deny_owned');
    assert.equal(decision.decideGovernance('claim', {
        scope: 'all', hasOwner: true, isOwner: false, hasFrom: true, fromMatchesOwner: false, hasNote: true,
    }), 'deny_takeover_evidence');
    assert.equal(decision.decideGovernance('claim', {
        scope: 'all', hasOwner: true, isOwner: false, hasFrom: true, fromMatchesOwner: true, hasNote: false,
    }), 'deny_takeover_evidence');
    assert.equal(decision.decideGovernance('claim', {
        scope: 'all', hasOwner: true, isOwner: false, hasFrom: true, fromMatchesOwner: true, hasNote: true,
    }), 'transfer_owner');
    assert.equal(decision.decideGovernance('claim', {
        scope: 'all', hasOwner: true, isOwner: true, hasFrom: true, fromMatchesOwner: true, hasNote: true,
    }), 'noop');

    // Handoff requires ownership, destination and note
    assert.equal(decision.decideGovernance('handoff', {
        scope: 'all', hasOwner: false, isOwner: false, hasDestination: true, hasNote: true,
    }), 'deny_handoff_args');
    assert.equal(decision.decideGovernance('handoff', {
        scope: 'all', hasOwner: true, isOwner: false, hasDestination: true, hasNote: true,
    }), 'deny_owned');
    assert.equal(decision.decideGovernance('handoff', {
        scope: 'all', hasOwner: true, isOwner: true, hasDestination: false, hasNote: true,
    }), 'deny_handoff_args');
    assert.equal(decision.decideGovernance('handoff', {
        scope: 'all', hasOwner: true, isOwner: true, hasDestination: true, hasNote: false,
    }), 'deny_handoff_args');
    assert.equal(decision.decideGovernance('handoff', {
        scope: 'all', hasOwner: true, isOwner: true, hasDestination: true, hasNote: true,
    }), 'transfer_owner');

    // Scope, pause, resume: owner retains manage ability even while paused & manual scope!
    assert.equal(decision.decideGovernance('scope', {
        scope: 'manual', paused: true, hasOwner: true, isOwner: true, validScope: true,
    }), 'set_scope');
    assert.equal(decision.decideGovernance('scope', {
        scope: 'all', paused: false, hasOwner: true, isOwner: true, validScope: false,
    }), 'deny_invalid_scope');
    assert.equal(decision.decideGovernance('scope', {
        scope: 'all', paused: false, hasOwner: true, isOwner: false, validScope: true,
    }), 'deny_owned');
    assert.equal(decision.decideGovernance('pause', {
        scope: 'manual', paused: false, hasOwner: true, isOwner: true,
    }), 'set_project_pause');
    assert.equal(decision.decideGovernance('resume', {
        scope: 'manual', paused: true, hasOwner: true, isOwner: true,
    }), 'clear_project_pause');
    assert.equal(decision.decideGovernance('resume', {
        scope: 'manual', paused: true, hasOwner: true, isOwner: false,
    }), 'deny_owned');

    // Setup governance
    assert.equal(decision.decideSetupGovernance({ inHome: false }), 'deny_not_home');
    assert.equal(decision.decideSetupGovernance({ inHome: true, isT3Thread: false }), 'deny_not_thread');
    assert.equal(decision.decideSetupGovernance({ inHome: true, isT3Thread: true, isReservedAll: true }), 'deny_reserved_name');
    assert.equal(decision.decideSetupGovernance({ inHome: true, isT3Thread: true, ownsOtherProject: true }), 'deny_owns_other');
    assert.equal(decision.decideSetupGovernance({
        inHome: true, isT3Thread: true, existingProject: true, ownedByOther: true,
    }), 'deny_owned');
    assert.equal(decision.decideSetupGovernance({ inHome: true, isT3Thread: true }), 'allow');

    assert.throws(() => decision.decideGovernance('unknown', {}));
    assert.throws(() => decision.effectivePause({ projectPaused: 'yes', globalPaused: false, isException: false }));
});

test('CLI project governance enforces ownership transfer, pause preservation and owner recovery under restrictions', () => {
    env.T3CODE_THREAD_ID = 'gov-a';
    add('plan-delivery');
    ok(os('create', 'alpha'));
    ok(os('create', 'beta'));
    ok(os('claim', 'alpha'));
    ok(os('claim', 'beta'));

    // Restrict alpha to manual and pause individually + globally except beta
    ok(os('scope', 'alpha', 'manual'));
    ok(os('pause', 'alpha', '--reason', 'Individual hold'));
    ok(os('pause', 'all', '--except', 'beta', '--reason', 'Global freeze'));

    // Global resume preserves alpha's individual pause
    ok(os('resume', 'all'));
    const statusAfterGlobal = ok(os('status', '--json'));
    const alpha = statusAfterGlobal.projects.find(p => p.name === 'alpha');
    const beta = statusAfterGlobal.projects.find(p => p.name === 'beta');
    assert.equal(alpha.paused, 'Individual hold');
    assert.equal(beta.paused, null);

    // Foreign actor cannot lift pause, change scope, or handoff
    env.T3CODE_THREAD_ID = 'gov-b';
    assert.notEqual(os('resume', 'alpha').code, 0);
    assert.notEqual(os('scope', 'alpha', 'all').code, 0);
    assert.notEqual(os('handoff', 'alpha', 'gov-b', '--note', 'steal').code, 0);

    // Owner retains ability to lift pause and widen scope even while paused & manual
    env.T3CODE_THREAD_ID = 'gov-a';
    ok(os('resume', 'alpha'));
    ok(os('scope', 'alpha', 'all'));

    // Handoff transfers sole ownership; previous owner loses governance & launch access immediately
    ok(os('handoff', 'alpha', 'gov-b', '--note', 'Transferring to gov-b'));
    assert.notEqual(os('pause', 'alpha').code, 0);
    assert.equal(flows('run', 'plan-delivery', '--data', '{"project":"alpha","task":"Check"}').error.reason, 'owned');

    env.T3CODE_THREAD_ID = 'gov-b';
    ok(os('pause', 'alpha', '--reason', 'New owner hold'));
    ok(os('resume', 'alpha'));
    assert.equal(ok(os('status', 'alpha', '--json')).projects[0].owner, 'gov-b');
});
