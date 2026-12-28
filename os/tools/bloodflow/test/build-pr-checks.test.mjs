import assert from 'node:assert/strict';
import { test } from 'node:test';
import { add, calls, env, git, github, messages, origin, pullRequest, reviewed, run, script } from './world.mjs';

env.MINUTE_SECONDS = '0.01';
add('build-pr');
const make = (text) => `echo ${text} > app.txt; git add --all; git commit --quiet -m 'Say ${text}'`;
const built = { outcome: 'built', blocker: '', title: 'Change the app', body: '## Verification\n`test -f app.txt`: passed.', summary: 'It is two now.' };

test('a check that fails on GitHub stops a new pull request before the review, and the message says how to go on', () => {
    github((state) => { state.ci = ['FAILURE']; });
    script('builder', { sh: make('two'), answer: built });
    run('build-pr', { task: 'Make it two.' });
    const said = messages().at(-1);
    assert.match(said, /^BLOCKED \| demo#1 \|[^]*Checks failed on GitHub\.\n- CI \/ test: https:\/\/github\.com\/me\/demo\/actions\/runs\/7\/job\/9/);
    assert.match(said, /To correct it with a new run: .*bloodflow run build-pr --data '{"project":"demo","pr":1,/);
    assert.deepEqual([github().log, calls('reviewer').length], [['create 1'], 0]);
});

test('a check that fails during the review leaves a draft', () => {
    github((state) => { state.ci = ['SUCCESS']; });
    script('builder', { sh: make('two'), answer: built });
    script('reviewer', { sh: `sed -i.old 's/"SUCCESS"/"FAILURE"/' "$WORLD/github.json"`, answer: reviewed() });
    run('build-pr', { task: 'Make it two.' });
    assert.match(messages().at(-1), /^BLOCKED \| demo#2 \|[^]*Checks failed on GitHub\.\n- CI \/ test: /);
    assert.deepEqual([github().pulls.at(-1).isDraft, github().log.at(-1)], [true, 'create 2']);
});

test('a fix passes only with checks that ended for the pushed commit, on an open pull request with no conflict', () => {
    // The builder needs time, so the pull request can close after the run read it.
    const close = `sed -i.old 's/"OPEN"/"CLOSED"/g' "$WORLD/github.json"; `;
    for (const [change, why, sh = ''] of [
        [(state) => { state.ci = ['PENDING']; }, /Checks did not end on GitHub in 45 minutes\.\n- CI \/ test: /],
        [(state, pull, head) => { pull.headOid = head; }, /The pull request is at the commit [0-9a-f]{40}, and this run pushed /],
        [(state, pull) => { pull.mergeable = 'CONFLICTING'; }, /has a conflict with main/],
        [() => {}, /The pull request is closed\./, close],
    ]) {
        const { number, head } = pullRequest(`fix-${github().pulls.length}`, { 'app.txt': 'two\n' });
        github((state) => { state.ci = ['SUCCESS']; });
        github((state) => change(state, state.pulls.at(-1), head));
        script('builder', { sh: `${sh}${make('three')}`, answer: built });
        const { detail } = run('build-pr', { task: 'Say three.', pr: number });
        assert.match(detail, why);
        const now = git(origin, 'rev-parse', `fix-${number - 1}`);
        assert.ok(sh ? now === head && detail.includes('This run pushed nothing.') : detail.includes(`Pushed: \`${now}\``), detail);
    }
});
