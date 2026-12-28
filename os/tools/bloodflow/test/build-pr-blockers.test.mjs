import assert from 'node:assert/strict';
import { test } from 'node:test';
import { add, calls, finding, github, left, messages, reviewed, run, script } from './world.mjs';

add('build-pr');
const secret = `ghp_${'a1B2'.repeat(10)}`;
const make = (text, file) => `echo ${text} > ${file}; git add --all; git commit --quiet -m 'Say ${text}'`;
const record = (number, result) => ({ number, result, reason: `Reason ${number}.`, proof: result === 'fixed' ? 'I ran it.' : '' });
/** Builds a pull request that must stay a draft, and gives the message about it. */
function stopped(blockers, correction, ...second) {
    script('builder', { sh: make('two', 'app.txt'), answer: { outcome: 'built', blocker: '', title: 'Change the app', body: `## Verification\n\`test -f app.txt\`: passed with ${secret}.`, summary: 'It is two now.' } }, correction);
    script('reviewer', { answer: reviewed(...blockers) }, ...second);
    const { status } = run('build-pr', { task: 'Make it two.' });
    const pull = github().pulls.at(-1);
    assert.deepEqual([status, pull.isDraft, left(), github().log.includes(`ready ${pull.number}`)], ['failed', true, 0, false]);
    assert.ok(pull.body.includes('passed with [removed].'), pull.body);
    return messages().at(-1);
}

test('a Blocker that the second review still finds stops the run, also in a file that the correction did not change', () => {
    const said = stopped([finding('blocker', 'It breaks', { file: 'app.txt:1' })], { sh: make('three', 'other.txt'), answer: { records: [record(1, 'fixed')], body: '' } },
        { answer: reviewed(finding('blocker', 'It still breaks', { file: 'app.txt:3' })) });
    assert.match(said, /The second review found a Blocker[^]*- It still breaks/);
    assert.match(calls('reviewer').at(-1).prompt, /When an earlier finding is still true, give it again/);
});

test('a Blocker with no file stays open with only a new text, and a Blocker of the second review can be the same one', () => {
    const wide = finding('blocker', 'Old rows are lost', { file: '' }), words = `## Verification\n\`test -f app.txt\`: passed with ${secret}.\nMore words.`;
    assert.match(stopped([wide], { answer: { records: [record(1, 'fixed')], body: words } }), /- Old rows are lost: The builder says that it is fixed, and there is no new commit\./);
    const said = stopped([wide], { sh: make('three', 'other.txt'), answer: { records: [record(1, 'fixed')], body: '' } }, { answer: reviewed(finding('blocker', 'Old rows are still lost')) });
    assert.match(said, /The second review found a Blocker[^]*- Old rows are still lost/);
});

test('the message about an open Blocker says that nobody read the new commits', () => {
    const said = stopped([finding('blocker', 'It breaks'), finding('blocker', 'It leaks')], { sh: make('three', 'app.txt'), answer: { records: [record(1, 'fixed'), record(2, 'rejected')], body: '' } });
    assert.match(said, /so you decide[^]*No review read its new commits\.\n- It leaks: Reason 2\./);
});

// The last test of this file: GitHub takes no push after it.
test('a push of the correction that fails is not reported as the commit that was pushed before', () => {
    const refuse = `printf '#!/bin/sh\\nexit 1\\n' > "$WORLD/origin.git/hooks/pre-receive"; chmod +x "$WORLD/origin.git/hooks/pre-receive"`;
    const said = stopped([finding('blocker', 'It breaks')], { sh: `${make('three', 'app.txt')}; ${refuse}`, answer: { records: [record(1, 'fixed')], body: '' } });
    assert.match(said, /The push to the branch `[^`]+` is not confirmed\./);
});
