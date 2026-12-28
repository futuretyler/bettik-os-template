import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as decision from '../../decision/index.mjs';

test('Snapshot WebAssembly decision boundary exports typed decisions and rejects invalid inputs', () => {
    assert.equal(typeof decision.snapshotGithubIdentity, 'function');
    assert.equal(typeof decision.snapshotCheckoutReady, 'function');
    assert.equal(typeof decision.snapshotRunAuthorized, 'function');
    assert.equal(typeof decision.snapshotFastPath, 'function');
    assert.equal(typeof decision.snapshotBaseCheck, 'function');
    assert.equal(typeof decision.snapshotPublishAction, 'function');

    // GitHub identity checks
    const validIdentity = {
        hasToken: true, loginMatches: true, userIdMatches: true, repoIdMatches: true,
        fullNameMatches: true, ownerIdMatches: true, isPrivate: true, visibilityPrivate: true,
        notArchived: true, defaultBranchMain: true, canPush: true,
    };
    assert.equal(decision.snapshotGithubIdentity(validIdentity), 'allow');
    assert.equal(decision.snapshotGithubIdentity({ ...validIdentity, hasToken: false }), 'missing_token');
    assert.equal(decision.snapshotGithubIdentity({ ...validIdentity, loginMatches: false }), 'wrong_account');
    assert.equal(decision.snapshotGithubIdentity({ ...validIdentity, userIdMatches: false }), 'wrong_account');
    for (const key of ['repoIdMatches', 'fullNameMatches', 'ownerIdMatches', 'isPrivate', 'visibilityPrivate', 'notArchived', 'defaultBranchMain', 'canPush']) {
        assert.equal(decision.snapshotGithubIdentity({ ...validIdentity, [key]: false }), 'wrong_repository', key);
    }

    // Checkout readiness
    const validTree = {
        isHomeRoot: true, onMain: true, noConflicts: true,
        hasSensitiveFile: false, hasExternalLink: false, hasSpecialFile: false, hasFiles: true,
    };
    assert.equal(decision.snapshotCheckoutReady(validTree), 'allow');
    assert.equal(decision.snapshotCheckoutReady({ ...validTree, onMain: false }), 'deny_checkout');
    assert.equal(decision.snapshotCheckoutReady({ ...validTree, hasSensitiveFile: true }), 'deny_sensitive_file');
    assert.equal(decision.snapshotCheckoutReady({ ...validTree, hasExternalLink: true }), 'deny_external_link');
    assert.equal(decision.snapshotCheckoutReady({ ...validTree, hasSpecialFile: true }), 'deny_special_file');
    assert.equal(decision.snapshotCheckoutReady({ ...validTree, hasFiles: false }), 'deny_empty');

    // Run authorization
    const validRun = {
        hasRunEnv: true, isFirstStep: true, runFound: true, isSnapshotWorkflow: true,
        isRunning: true, isLiveRun: true, stepOpen: true, descriptionMatches: true,
        targetIsHome: true, isActiveApprovedVersion: true, requestMatches: true,
    };
    assert.equal(decision.snapshotRunAuthorized(validRun), 'allow');
    assert.equal(decision.snapshotRunAuthorized({ ...validRun, hasRunEnv: false }), 'deny_missing_env');
    assert.equal(decision.snapshotRunAuthorized({ ...validRun, isFirstStep: false }), 'deny_missing_env');
    for (const key of ['runFound', 'isSnapshotWorkflow', 'isRunning', 'isLiveRun', 'stepOpen', 'descriptionMatches', 'targetIsHome', 'isActiveApprovedVersion', 'requestMatches']) {
        assert.equal(decision.snapshotRunAuthorized({ ...validRun, [key]: false }), 'deny_unapproved_run', key);
    }

    // Fast path & base divergence & publish actions
    assert.equal(decision.snapshotFastPath({ publish: true, hasSavedState: true, treeMatchesSaved: true, tipMatchesSavedHead: true }), 'skip_fetch_unchanged');
    assert.equal(decision.snapshotFastPath({ publish: false, hasSavedState: true, treeMatchesSaved: true, tipMatchesSavedHead: true }), 'fetch_and_diff');
    assert.equal(decision.snapshotBaseCheck({ hasSavedState: true, headMatchesSaved: true }), 'allow');
    assert.equal(decision.snapshotBaseCheck({ hasSavedState: true, headMatchesPending: true }), 'allow');
    assert.equal(decision.snapshotBaseCheck({ hasSavedState: true, headMatchesSaved: false, headMatchesPending: false, remoteTreeOnLocalMain: true }), 'deny_diverged');
    assert.equal(decision.snapshotBaseCheck({ hasSavedState: false, remoteTreeOnLocalMain: true }), 'allow');
    assert.equal(decision.snapshotBaseCheck({ hasSavedState: false, remoteTreeOnLocalMain: false }), 'deny_diverged');

    assert.equal(decision.snapshotPublishAction({ publish: false, hasChanges: false, baseOk: false }), 'preview_unchanged');
    assert.equal(decision.snapshotPublishAction({ publish: true, hasChanges: false, baseOk: false }), 'record_unchanged');
    assert.equal(decision.snapshotPublishAction({ publish: false, hasChanges: true, baseOk: false }), 'deny_diverged');
    assert.equal(decision.snapshotPublishAction({ publish: false, hasChanges: true, baseOk: true }), 'preview_ready');
    assert.equal(decision.snapshotPublishAction({ publish: true, hasChanges: true, baseOk: true }), 'publish');

    assert.throws(() => decision.snapshotBaseCheck({ hasSavedState: 'yes' }));
});

test('Machine preflight & cache-cleanup WebAssembly boundary exports typed decisions and matches reference policy', () => {
    assert.equal(typeof decision.machineLimitsValid, 'function');
    assert.equal(typeof decision.machinePreflight, 'function');
    assert.equal(typeof decision.cachePathEligible, 'function');
    assert.equal(typeof decision.cacheEntryProtection, 'function');
    assert.equal(typeof decision.decideCacheClean, 'function');

    // Limits validation
    assert.equal(decision.machineLimitsValid({
        hasAllKeys: true, noExtraKeys: true, allPositiveInts: true, stopFreeGiB: 10, warnFreeGiB: 30, maxWorkers: 2, anySymlink: false,
    }), 'allow');
    assert.equal(decision.machineLimitsValid({
        hasAllKeys: true, noExtraKeys: true, allPositiveInts: true, stopFreeGiB: 30, warnFreeGiB: 30, maxWorkers: 2, anySymlink: false,
    }), 'deny_invalid_range');
    assert.equal(decision.machineLimitsValid({
        hasAllKeys: true, noExtraKeys: true, allPositiveInts: true, stopFreeGiB: 10, warnFreeGiB: 30, maxWorkers: 2, anySymlink: true,
    }), 'deny_symlink');

    // Exhaustive differential check for machinePreflight
    for (const pressure of ['normal', 'warning', 'critical', 'unknown']) {
        for (const belowStopDisk of [false, true]) {
            for (const belowWarnDisk of [false, true]) {
                if (belowStopDisk && !belowWarnDisk) continue;
                for (const maxWorkers of [1, 2, 4]) {
                    const actual = decision.machinePreflight({ belowStopDisk, belowWarnDisk, pressure, maxWorkers });
                    const isStop = belowStopDisk || pressure === 'critical';
                    const isCaution = !isStop && (belowWarnDisk || pressure !== 'normal');
                    const expectedState = isStop ? 'stop' : isCaution ? 'caution' : 'ready';
                    const expectedWorkers = isStop ? 0 : isCaution ? 1 : maxWorkers;
                    assert.deepEqual(actual, { state: expectedState, workers: expectedWorkers });
                }
            }
        }
    }

    // Cache cleanup gate
    const okClean = {
        pathEligible: true, hasConfirm: true, confirmMatches: true,
        idleCheckOk: true, inUse: false, gitProtectedBefore: false,
        gitProtectedAfter: false, treeProtected: false, treeChangedDuringRemove: false,
    };
    assert.equal(decision.decideCacheClean(okClean), 'remove');
    assert.equal(decision.decideCacheClean({ ...okClean, hasConfirm: false }), 'preview');
    assert.equal(decision.decideCacheClean({ ...okClean, confirmMatches: false }), 'deny_confirm_mismatch');
    assert.equal(decision.decideCacheClean({ ...okClean, inUse: true }), 'deny_in_use');
    assert.equal(decision.decideCacheClean({ ...okClean, idleCheckOk: false }), 'deny_idle_check_failed');
    assert.equal(decision.decideCacheClean({ ...okClean, gitProtectedBefore: true }), 'deny_protected');
    assert.equal(decision.decideCacheClean({ ...okClean, gitProtectedAfter: true }), 'deny_protected_after_recheck');
    assert.equal(decision.decideCacheClean({ ...okClean, treeChangedDuringRemove: true }), 'deny_changed_during_remove');
    assert.equal(decision.decideCacheClean({ ...okClean, pathEligible: false }), 'deny_path');

    assert.throws(() => decision.machinePreflight({ belowStopDisk: false, belowWarnDisk: false, pressure: 'bogus', maxWorkers: 2 }));
});

test('Python decision bridge serves snapshot and machine safety decisions', () => {
    const toolsHome = fileURLToPath(new URL('../../home', import.meta.url));
    const py = spawnSync('python3', ['-c', `
import sys, json
sys.path.insert(0, ${JSON.stringify(toolsHome)})
import decision_client
out = [
    decision_client.decide('snapshotBaseCheck', {'hasSavedState': True, 'headMatchesSaved': False, 'headMatchesPending': True, 'remoteTreeOnLocalMain': False}),
    decision_client.decide('machinePreflight', {'belowStopDisk': False, 'belowWarnDisk': True, 'pressure': 'normal', 'maxWorkers': 4}),
    decision_client.decide('decideCacheClean', {'pathEligible': True, 'hasConfirm': False, 'confirmMatches': False, 'idleCheckOk': True, 'inUse': False, 'gitProtectedBefore': False, 'gitProtectedAfter': False, 'treeProtected': False, 'treeChangedDuringRemove': False}),
]
print(json.dumps(out))
`], { encoding: 'utf8' });
    assert.equal(py.status, 0, py.stderr);
    assert.deepEqual(JSON.parse(py.stdout), ['allow', { state: 'caution', workers: 1 }, 'preview']);
});
