import assert from 'node:assert/strict';
import { test } from 'node:test';
import { add, calls, commit, finding, flows, git, github, left, messages, pullRequest, reviewed, run, script } from './world.mjs';

add('pr-review');

test('a second review looks only at the new commits, and all commits after a rebase or with full', () => {
    const { number, head, folder } = pullRequest('two', { 'app.txt': 'two\n' });
    const review = (input = {}) => {
        script('reviewer', { answer: reviewed() });
        assert.equal(run('pr-review', { pr: number, ...input }).output.verdict, 'approve');
        return calls('reviewer').at(-1).prompt;
    };
    script('reviewer', { answer: reviewed(finding('should_fix', 'Say more')) });
    run('pr-review', { pr: number });
    const next = commit(folder, { 'app.txt': 'three\n' });
    git(folder, 'push', '--quiet', 'origin', 'two');
    const prompt = review();
    assert.ok(prompt.includes(`git diff ${head}..${next}`));
    assert.match(prompt, /Earlier findings\. Check each one again\n- \*\*Say more\*\*/);
    assert.ok(!review({ full: true }).includes(`git diff ${head}`));
    git(folder, 'reset', '--quiet', '--hard', 'origin/main');
    commit(folder, { 'app.txt': 'four\n' });
    git(folder, 'push', '--quiet', '--force', 'origin', 'two');
    assert.ok(!review().includes(`git diff ${next}`));
});

test('a review goes to the pull request only after a yes, and only for the reviewed commit', () => {
    const { number, folder } = pullRequest('four', { 'app.txt': 'two\n' });
    const start = () => {
        script('reviewer', { answer: reviewed(finding('nit', 'A word')) });
        const waiting = run('pr-review', { pr: number, post: true, full: true });
        assert.equal(waiting.status, 'waiting');
        const command = messages().at(-1).match(/bloodflow (answer .*) --value/)[1].split(' ');
        return (value) => flows(...command, '--value', value).out.run;
    };
    assert.equal(start()('no').output.posted, false);
    assert.deepEqual(github().log, []);
    assert.equal(start()('Yes').output.posted, true);
    const [comment] = github().pulls[number - 1].comments;
    assert.match(comment.body, /^<!-- pr-review .* -->\n\*\*Verdict: approve\.\*\*/);
    assert.ok(comment.body.includes('@\u200bsomeone'), 'it calls no person');
    const late = start();
    commit(folder, { 'app.txt': 'three\n' });
    git(folder, 'push', '--quiet', 'origin', 'four');
    assert.match(late('yes').detail, /the pull request changed after the review/);
    assert.equal(github().log.length, 1);
    assert.equal(left(), 0);
});
