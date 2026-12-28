// When the watch calls a commit ready to merge, and when it takes that back.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { add, calls, commit, env, flows, git, github, left, messages, os, post, pullRequest, root, run, script } from './world.mjs';

env.MINUTE_SECONDS = '0.05';
add('pr-watch');
// The stand-in for the fix run. The script `child.sh` of a test does its work and prints the new commit.
writeFileSync(join(root, 'build-pr.blood'), `namespace workflow
@derive(std.Json)
pub struct Input { project: str, task: str, pr: u64 }
@derive(std.Json)
pub struct Output { head: str, summary: str }
pub fn run(input: Input, mut f: flow.Flow) -> Output fails { flow.Stop } {
    let ran = f.command(flow.Command { name: "work", program: "/bin/sh", args: ["-e", "${join(root, 'child.sh')}"] })?
    if ran.code != 0 { fail flow.failed(ran.stderr.trim()) }
    Output { head: ran.stdout.trim(), summary: "Done." }
}
`);
assert.equal(flows('add', 'build-pr', '--file', join(root, 'build-pr.blood')).code, 0);
assert.equal(flows('approve', 'build-pr', '--version', '1').code, 0);
const child = (text) => writeFileSync(join(root, 'child.sh'), text);
const judged = (more) => ({ answer: { summary: 'I looked at it.', fix: '', replies: [], question: '', ...more } });
const comment = (text) => post('alice', text, { association: 'MEMBER' });
const READY = 'READY TO MERGE', WAIT = 'NOT READY', ASKS = 'NEEDS YOU';

/** Starts a watch. `after` changes GitHub and gives the state in each message so far, when the watch has nothing more to do. */
async function watched(branch, more, play) {
    const made = pullRequest(branch, { 'app.txt': 'two\n' }, more), from = messages().length;
    // Publish the new Git head and its comment together. Until then a poll must see the old pair.
    github(state => { state.pulls[made.number - 1].headOid = made.head; });
    const { id } = run('pr-watch', { autoMerge: false, pr: made.number }, '--detach');
    const waits = () => flows('inspect', id).out.run.steps.filter(({ name }) => name === 'wait-for-change').length;
    const after = async (edit, before = waits()) => {
        if (edit) github(state => {
            const pull = state.pulls[made.number - 1];
            edit(pull, state);
            delete pull.headOid;
        });
        for (const end = Date.now() + 15_000; waits() === before; await delay(50)) assert.ok(Date.now() < end, `The watch did not go on. ${messages().slice(from).join('\n\n')}`);
        return messages().slice(from).map((text) => text.split(' | ')[0]);
    };
    const push = (text) => (commit(made.folder, { 'app.txt': text }), git(made.folder, 'push', '--quiet', 'origin', branch));
    try { await play({ ...made, id, after, push, first: await after(undefined, 0) }); } finally { flows('cancel', id); }
}

test('a fix for a newer commit takes the last READY TO MERGE back one time', async () => {
    await watched('one', {}, async ({ id, first, after, folder, push }) => {
        assert.deepEqual(first, [READY]);
        child(`cd ${folder}; echo more >> app.txt; git commit --quiet --all --message fix; git push --quiet origin one; git rev-parse HEAD`);
        // A second comment comes while the agent works on the first one, so a second fix follows.
        const write = `node -e 'const { readFileSync, writeFileSync } = require("fs"), f = process.env.WORLD + "/github.json", s = JSON.parse(readFileSync(f)); s.pulls[0].comments.push(${JSON.stringify(comment('This too.'))}); writeFileSync(f, JSON.stringify(s))'`;
        script('watcher', { sh: write, ...judged({ fix: 'Correct app.txt:1.' }) }, judged({ fix: 'Correct app.txt:2.' }));
        assert.deepEqual(await after((pull) => { push('three\n'); pull.comments.push(comment('This loses data.')); }), [READY, WAIT, READY]);
        assert.equal(left(), 0);
        const caught = os('learn', 'list').out.pending.filter(item => item.run === id);
        assert.deepEqual(caught.map(item => item.source), ['human-review', 'human-review']);
    });
});

test('after a fix that failed, no READY TO MERGE comes until the next commit and a new look at the comment', async () => {
    const asked = comment('This loses data.'), from = calls('watcher').length;
    child('exit 1');
    script('watcher', judged({ fix: 'Correct app.txt:1.' }), judged({ replies: [{ post: asked.id, text: 'It is correct now.', waits_for_fix: false }] }));
    await watched('two', { comments: [asked] }, async ({ first, after, push }) => {
        assert.deepEqual(first, [ASKS]);
        assert.deepEqual(await after(() => push('three\n')), [ASKS, READY]);
    });
    assert.deepEqual(calls('watcher').slice(from).map(({ prompt }) => prompt.includes(`### Post \`${asked.id}\``)), [true, true]);
});

test('the user can close the thread of a fix that failed, and then the same commit is ready', async () => {
    const wrong = comment('This line is wrong.'), asked = comment('Is it fast?');
    child('exit 1');
    script('watcher', judged({ fix: 'Correct app.txt:1.', replies: [{ post: wrong.id, text: 'It is correct now.', waits_for_fix: true }, { post: asked.id, text: 'Yes.', waits_for_fix: false }] }));
    await watched('five', { threads: [{ id: 'thread-1', isResolved: false, path: 'app.txt', line: 1, comments: [wrong] }], comments: [asked] }, async ({ first, after }) => {
        assert.deepEqual(first, [ASKS]);
        assert.deepEqual(await after((pull) => { pull.threads[0].isResolved = true; }), [ASKS, READY]);
    });
});

test('a check that a person starts again can fail again, and the same commit is ready when it passes', async () => {
    script('watcher', ...Array(2).fill(judged({ question: 'The runner had no disk. Start the check again?' })));
    await watched('three', {}, async ({ first, after }) => {
        assert.deepEqual(first, [READY]);
        const check = (end) => after((_, state) => { state.ci = [end]; });
        assert.deepEqual(await check('FAILURE'), [READY, ASKS]);
        assert.deepEqual(await check('PENDING'), [READY, ASKS]);
        assert.deepEqual(await check('FAILURE'), [READY, ASKS, ASKS]);
        assert.deepEqual(await check('SUCCESS'), [READY, ASKS, ASKS, READY]);
    });
});

test('a merge state that GitHub knows late does not delay READY TO MERGE for half a day', async () => {
    await watched('four', { mergeable: 'UNKNOWN' }, async ({ first, after }) => {
        assert.deepEqual(first, []);
        assert.deepEqual(await after((pull) => { pull.mergeable = 'MERGEABLE'; }), [READY]);
    });
});
