// Persistent JSON-lines bridge allowing Python host code (os/bin/os) to call
// the compiled Blood WebAssembly decision engine with zero extra dependencies
// and without duplicating policy. Accepts only allowlisted decision functions
// with typed enums, counts and flags.
import { createInterface } from 'node:readline';
import * as decision from './index.mjs';

const ALLOWLIST = new Set([
    'aggregateCi',
    'checkRunState',
    'statusContextState',
    'pullMergeableRetry',
    'postTrust',
    'postIsMine',
    'includeReviewPost',
    'pollStep',
    'waitFaultAction',
    'decidePush',
    'verifyPush',
    'decideOpenPull',
    'decideReadyPull',
    'decideMergePull',
    'decideComment',
    'decideReply',
    'accountBoundary',
    'decideSetupGovernance',
    'snapshotGithubIdentity',
    'snapshotCheckoutReady',
    'snapshotRunAuthorized',
    'snapshotFastPath',
    'snapshotBaseCheck',
    'snapshotPublishAction',
    'machineLimitsValid',
    'machinePreflight',
    'cachePathEligible',
    'cacheEntryProtection',
    'decideCacheClean',
    'decideToolVerify',
    'auditStepSummary',
]);

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => {
    if (!line.trim()) return;
    try {
        const { fn, args } = JSON.parse(line);
        if (typeof fn !== 'string' || !ALLOWLIST.has(fn) || !Array.isArray(args)) {
            throw new TypeError(`Disallowed or malformed decision call: ${String(fn)}`);
        }
        const value = decision[fn](...args);
        process.stdout.write(JSON.stringify({ ok: true, value }) + '\n');
    } catch (error) {
        process.stdout.write(JSON.stringify({ ok: false, error: error?.message ?? String(error) }) + '\n');
    }
});
