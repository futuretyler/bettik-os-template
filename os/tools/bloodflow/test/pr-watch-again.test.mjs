import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { add, calls, flows, github, post, pullRequest, run, script } from './world.mjs';

add('pr-watch');
const answer = (to, text) => ({ answer: { summary: 'I looked at it.', fix: '', replies: [{ post: to.id, text, waits_for_fix: false }], question: '' } });

test('a comment that follows an answer in a closed thread gets a look', async () => {
    const wrong = post('alice', 'This line is wrong.', { association: 'MEMBER' }), no = post('alice', 'No, look at line 2.', { association: 'MEMBER' });
    const { number } = pullRequest('one', { 'app.txt': 'two\n' }, {
        isDraft: true, threads: [{ id: 'thread-1', isResolved: false, path: 'app.txt', line: 1, comments: [wrong] }, { id: 'thread-2', isResolved: true, path: 'app.txt', line: 1, comments: [post('alice', 'A person closed this.', { association: 'MEMBER' })] }],
    });
    script('watcher', answer(wrong, 'The line is right.'), { answer: { summary: 'Line 2 is right too.', fix: '', replies: [], question: '' } }, { answer: { summary: 'No.', fix: '', replies: [], question: '' } });
    const { id } = run('pr-watch', { pr: number }, '--detach');
    try {
        const looks = async (count) => {
            for (let tries = 0; calls('watcher').length < count || flows('inspect', id).out.run.steps.at(-1).name !== 'wait-for-change'; tries++) {
                assert.ok(tries < 100, `Look ${count} did not come.`);
                await delay(100);
            }
        };
        await looks(1);
        github((state) => state.pulls[0].threads[0].comments.push(no));
        await looks(2);
        github((state) => Object.assign(state.pulls[0].threads[0].comments[0], { body: 'It deletes line 2.', lastEditedAt: '2099-01-01T00:00:00Z' }));
        await looks(3);
    } finally { flows('cancel', id); }
    assert.deepEqual(github().log, ['reply thread-1', 'resolve thread-1']);
    const [first, second, edited, ...more] = calls('watcher').map(({ prompt }) => prompt);
    assert.deepEqual(more, []);
    assert.ok(edited.includes(`### Post \`${wrong.id}\`\nalice, thread, app.txt:1, in a closed thread\n\nIt deletes line 2.`));
    assert.ok(!first.includes('`post-3`') && second.includes(`### Post \`${no.id}\`\nalice, thread, app.txt:1, in a closed thread\n\nNo, look at line 2.`), second);
});

test('a comment that comes while the agent works is not lost when the answer closes the thread', () => {
    const wrong = post('alice', 'This line is wrong.', { association: 'MEMBER' }), late = post('alice', 'Line 2 is wrong too.', { association: 'MEMBER' });
    const { number } = pullRequest('three', { 'app.txt': 'two\n' }, { isDraft: true, threads: [{ id: 'thread-3', isResolved: false, path: 'app.txt', line: 1, comments: [wrong] }] });
    const write = `node -e 'const { readFileSync, writeFileSync } = require("fs"), f = process.env.WORLD + "/github.json", s = JSON.parse(readFileSync(f)); s.pulls.at(-1).threads[0].comments.push(${JSON.stringify(late)}); writeFileSync(f, JSON.stringify(s))'`;
    script('watcher', { sh: write, ...answer(wrong, 'The line is right.') }, answer(late, 'You are right.'));
    const from = calls('watcher').length;
    run('pr-watch', { pr: number, days: 0 });
    const looks = calls('watcher').slice(from).map(({ prompt }) => [wrong, late].map(({ id }) => prompt.includes(`### Post \`${id}\``)));
    assert.deepEqual(looks, [[true, false], [false, true]]);
});

test('a second watch answers only what the first one did not answer', () => {
    const asked = post('alice', 'Is it fast?', { association: 'MEMBER' });
    const { number } = pullRequest('two', { 'app.txt': 'two\n' }, { comments: [asked] }), from = calls('watcher').length;
    script('watcher', answer(asked, 'Yes.'), answer(asked, 'It is small too.'));
    const watch = () => (run('pr-watch', { pr: number, days: 0, autoMerge: false }), calls('watcher').length - from);
    assert.deepEqual([watch(), watch()], [1, 1]);
    github((state) => Object.assign(state.pulls[number - 1].comments[0], { body: 'Is it small?', lastEditedAt: '2026-01-02T00:00:00Z' }));
    assert.equal(watch(), 2, 'an edited comment is new');
});
