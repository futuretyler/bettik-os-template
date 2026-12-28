import assert from 'node:assert/strict';
import { test } from 'node:test';
import { add, first, github, messages, os, pullRequest, run, script } from './world.mjs';

add('pr-watch');

test('the watcher merges our ready head with green or absent CI and ends the watch', () => {
    for (const ci of ['SUCCESS', null]) {
        github(state => { state.ci = [ci]; });
        const { number, head } = pullRequest('ready-' + ci, { 'app.txt': 'ready' });
        const result = run('pr-watch', { pr: number, days: 0 });
        assert.equal(result.output?.state, 'merged', result.detail ?? 'expected automatic merge');
        assert.match(messages().at(-1), /^MERGED /);
        assert.equal(github().log.at(-1), `merge ${number} ${head}`);
        const retry = os('merge-pr', 'demo', String(number), head, 'main');
        assert.equal(retry.code, 0, retry.error ?? 'idempotent retry');
        assert.equal(github().log.filter(s => s.startsWith('merge ' + number + ' ')).length, 1);
    }
});

test('merge rechecks the head, base, owner, reviews, threads, CI and GitHub merge state', () => {
    const { number, head } = pullRequest('guard', { 'app.txt': 'guard' });
    const merge = () => os('merge-pr', 'demo', String(number), head, 'main');
    const before = github().log.length;
    const original = github().pulls.at(-1);
    for (const [changes, ci = 'SUCCESS'] of [
        [{}, 'PENDING'], [{}, 'FAILURE'], [{ isDraft: true }], [{ state: 'CLOSED' }],
        [{ author: 'other' }], [{ isCrossRepository: true }], [{ mergeable: 'CONFLICTING' }],
        [{ moreThreads: true }], [{ mergeable: 'UNKNOWN' }], [{ mergeStateStatus: 'BLOCKED' }], [{ mergeStateStatus: 'BEHIND' }],
        [{ reviewDecision: 'CHANGES_REQUESTED' }], [{ reviewDecision: 'REVIEW_REQUIRED' }],
        [{ threads: [{ id: 'open', isResolved: false, comments: [] }] }],
        [{ base: 'guard' }], [{ headOid: first }], [{ movedTo: first }],
    ]) {
        github(state => { state.ci = [ci]; state.pulls[number - 1] = { ...original, ...changes }; });
        assert.notEqual(merge().code, 0, JSON.stringify([changes, ci]));
        assert.equal(github().log.length, before);
    }
});

test('a green watch cannot merge a fork, a foreign PR or a changed head', () => {
    for (const more of [{ isCrossRepository: true }, { author: 'other' }, { movedTo: first }]) {
        const { number } = pullRequest('other-' + Object.keys(more)[0], { 'app.txt': 'other' }, more);
        const before = github().log.length;
        const result = run('pr-watch', { pr: number, days: 0 });
        assert.equal(result.output?.state, 'expired');
        assert.equal(github().log.length, before);
        if (more.movedTo) assert.match(messages().at(-2), /MERGE NOT CONFIRMED.*[\s\S]*Head changed during merge/);
    }
});

test('a rerun resolving the only CI failure lets the watch merge that head', () => {
    github(state => { state.ci = ['FAILURE']; });
    const { number, head } = pullRequest('rerun', { 'app.txt': 'retry' });
    script('watcher', {
        sh: `sed -i.old 's/"FAILURE"/"SUCCESS"/g' "$WORLD/github.json"`,
        answer: { summary: 'The runner was offline.', question: 'Retry the job?', replies: [], fix: '' },
    });
    const result = run('pr-watch', { pr: number, days: 0 });
    assert.equal(result.output?.state, 'merged');
    assert.equal(github().log.at(-1), `merge ${number} ${head}`);
});
