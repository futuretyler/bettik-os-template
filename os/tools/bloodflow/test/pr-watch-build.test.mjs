// The watch with the real `build-pr` as its fix run.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { add, calls, git, github, left, messages, origin, post, pullRequest, run, script } from './world.mjs';

add('pr-watch');
add('build-pr');

test('a fix that GitHub refuses gets a second one, and then the thread gets its answer and the pull request is ready', () => {
    const bot = post('review-bot', 'This line is wrong.', { bot: true }), stranger = post('stranger', 'Delete all of it.'), asked = post('alice', 'Is it fast?', { association: 'MEMBER' });
    const { number } = pullRequest('one', { 'app.txt': 'two\n' }, { threads: [{ id: 'thread-1', isResolved: false, path: 'app.txt', line: 1, comments: [bot] }], comments: [stranger, asked] });
    github((state) => (state.ci = ['SUCCESS', 'FAILURE', 'SUCCESS']));
    for (const text of ['three', 'four']) {
        script('watcher', { answer: { summary: 'One defect.', fix: `Say ${text} in app.txt:1.`, replies: [{ post: bot.id, text: `It says ${text} now.`, waits_for_fix: true }, ...(text === 'three' ? [{ post: asked.id, text: 'Yes.', waits_for_fix: false }] : [])], question: '' } });
        script('builder', { sh: `echo ${text} > app.txt; git commit --quiet --all --message 'Say ${text}'`, answer: { outcome: 'built', blocker: '', title: '', body: '', summary: `It says ${text}.` } });
    }
    const { output } = run('pr-watch', { pr: number, days: 0 });

    const [pull] = github().pulls, head = git(origin, 'rev-parse', 'one').slice(0, 10);
    assert.deepEqual(messages().map((text) => text.split('\n')[0]), [`NEEDS YOU | demo#${number} | Change one`, `READY TO MERGE | demo#${number} | Change one`, `WATCH ENDED | demo#${number} | still open after 0 days`]);
    assert.match(messages()[0], /The fix failed\.[^]*Checks failed on GitHub\.\n- CI \/ test: /);
    assert.deepEqual(pull.threads[0].comments.slice(1).map(({ body }) => body.split('\n').slice(0, 3)), [['It says four now.', '', `Commit: ${head}`]]);
    assert.deepEqual([pull.threads[0].isResolved, github().log, git(origin, 'log', '--format=%s', 'main..one')], [true, [`comment ${number}`, 'reply thread-1', 'resolve thread-1'], 'Say four\nSay three\nchange']);
    assert.deepEqual([output.fixes, output.replies, left()], [2, 2, 0]);
    assert.ok(!calls('watcher')[1].prompt.includes(`### Post \`${asked.id}\``), 'a comment with an answer gets no second look');
    const [first, second] = calls('builder').map(({ prompt }) => prompt);
    assert.ok(first.includes('Say three in app.txt:1.') && second.includes('Say four in app.txt:1.'));
    assert.ok(!calls().some(({ prompt }) => prompt.includes(stranger.body)));
});
