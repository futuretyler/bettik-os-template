import assert from 'node:assert/strict';
import { test } from 'node:test';
import { add, calls, finding, git, github, left, messages, origin, reviewed, run, script } from './world.mjs';

add('build-pr');
const built = { outcome: 'built', blocker: '', title: 'Change the app', body: '## Verification\n`test -f app.txt`: passed.', summary: 'It is two now.' };
const fixed = { records: [{ number: 1, result: 'fixed', reason: 'It says three.', proof: 'I ran it.' }], body: '' };
const make = (text) => `echo ${text} > app.txt; git add --all; git commit --quiet -m 'Say ${text}'`;

test('a review that is not complete is no approval', () => {
    const half = { answer: { ...reviewed(), complete: false } };
    script('builder', { sh: make('two'), answer: built }, { sh: make('two'), answer: built }, { sh: make('three'), answer: fixed });
    script('reviewer', half, { answer: reviewed(finding('should_fix', 'Say more')) }, half);
    run('build-pr', { task: 'Make it two.' });
    assert.match(messages().at(-1), /The review is not complete\. A short reason\./);
    run('build-pr', { task: 'Make it two.' });
    assert.match(messages().at(-1), /The review of the correction is not complete\. A short reason\./);
    assert.deepEqual(github().log, ['create 1', 'create 2'], 'both stay a draft');
});

test('a correction must follow the reviewed commit, and a Blocker in it ends the run with a draft', () => {
    script('reviewer', { answer: reviewed(finding('should_fix', 'Say more')) }, { answer: reviewed(finding('blocker', 'Now it breaks'), finding('blocker', 'Now it leaks', { file: '' })) });
    script('builder', { sh: make('two'), answer: built },
        { sh: "echo three > app.txt; git commit --quiet --all --amend -m 'Say three'", answer: fixed },
        { sh: `git reset --quiet --hard 'HEAD@{1}'; ${make('three')}`, answer: { body: '' } });
    const { status } = run('build-pr', { task: 'Make it two.' });
    const pull = github().pulls.at(-1);
    assert.match(calls('builder').at(-1).prompt, /the history changed/);
    assert.equal(git(origin, 'log', '--format=%s', `main..${pull.head}`), 'Say three\nSay two', 'the correction is a new commit');
    assert.deepEqual([status, pull.isDraft, left()], ['failed', true, 0]);
    assert.match(messages().at(-1), /found a Blocker in the correction[^]*- Now it breaks\n- Now it leaks/);
});

test('a correction that fails leaves the points open and pushes nothing, and draft leaves a draft', () => {
    script('reviewer', { answer: reviewed(finding('should_fix', 'Say more')) });
    script('builder', { sh: make('two'), answer: built }, { sh: make('three'), error: 'no credit' });
    const { output } = run('build-pr', { task: 'Make it two.', draft: true });
    const pull = github().pulls.at(-1);
    assert.deepEqual([output.ready, pull.isDraft, git(origin, 'log', '--format=%s', `main..${pull.head}`)], [false, true, 'Say two']);
    assert.match(pull.comments[0].body, /Left open: The correction did not end\. no credit/);
    assert.match(messages().at(-1), /^DRAFT READY \|/);
});

test('a finding in a file stays open when there is only a new text', () => {
    script('reviewer', { answer: reviewed(finding('should_fix', 'Say more')) });
    script('builder', { sh: make('two'), answer: built }, { answer: { ...fixed, body: `${built.body}\nMore words.` } });
    run('build-pr', { task: 'Make it two.' });
    assert.match(messages().at(-1), /corrected 0 of the 1 findings[^]*Open points: 1\./);
});

test('a draft closed during review cannot receive a second push', () => {
    const close = `node -e 'const fs=require("node:fs"), file=process.env.WORLD+"/github.json", state=JSON.parse(fs.readFileSync(file)); state.pulls.at(-1).state="CLOSED"; fs.writeFileSync(file,JSON.stringify(state))'`;
    script('builder', { sh: make('two'), answer: built }, { sh: make('three') + '; ' + close, answer: fixed });
    script('reviewer', { answer: reviewed(finding('should_fix', 'Say more')) });
    const result = run('build-pr', { task: 'Adjust a draft' });
    const branch = github().pulls.at(-1).head;
    assert.equal(git(origin, 'show', branch + ':app.txt'), 'two');
    assert.match(result.detail, /closed/);
});
