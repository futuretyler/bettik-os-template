import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { add, calls, flows, github, messages, post, pullRequest, root, run, script } from './world.mjs';

add('pr-watch');
// The stand-in for the fix run. The script `child.sh` of a test does its work and prints its output.
writeFileSync(join(root, 'build-pr.blood'), `namespace workflow

@derive(std.Json)
@std.Json(deny_unknown_fields)
pub struct Input { project: str, task: str, base: str = "", pr: u64 = 0, draft: bool = false, large: bool = false }

@derive(std.Json)
@std.Json(rename_all: "camelCase")
pub struct Output { number: u64, url: str, branch: str, head: str, ready: bool, summary: str, report_path: str }

pub fn run(input: Input, mut f: flow.Flow) -> Output fails { flow.Stop } {
    let ran = f.command(flow.Command { name: "work", program: "/bin/sh", args: ["-e", "${join(root, 'child.sh')}"], stdin: input.task.clone() })?
    if ran.code != 0 { fail flow.failed(ran.stderr.trim()) }
    Output { number: input.pr, url: "", branch: "", head: ran.stdout.trim(), ready: true, summary: "I changed the line.", report_path: "" }
}
`);
assert.equal(flows('add', 'build-pr', '--file', join(root, 'build-pr.blood')).code, 0);
assert.equal(flows('approve', 'build-pr', '--version', '1').code, 0);
const child = (text) => writeFileSync(join(root, 'child.sh'), text);
const tasks = () => flows('list', 'build-pr').out.runs.map(({ id }) => flows('inspect', id).out.run.input).reverse();
const thread = (id, ...comments) => ({ id, isResolved: false, path: 'app.txt', line: 1, comments });
const reply = (to, text, waits = false) => ({ post: to.id, text, waits_for_fix: waits });
const judged = (fix, ...replies) => ({ answer: { summary: 'One defect.', fix, replies, question: '' } });
/** A watch with 0 days handles what is there, and ends when it has nothing more to do. */
const watch = (pr) => run('pr-watch', { pr, days: 0, autoMerge: false });
const heads = (from) => messages().slice(from).map((text) => text.split('\n')[0]);

test('the answers that wait go out after the fix with its commit, and the new commit is called ready', () => {
    const bot = post('review-bot', 'This line is wrong.', { bot: true }), person = post('alice', 'Is it fast?', { association: 'MEMBER' });
    const { number, head, folder } = pullRequest('one', { 'app.txt': 'two\n' }, { threads: [thread('thread-1', bot)], comments: [person], mergeable: 'CONFLICTING' });
    const log = join(root, 'log-at-fix.json');
    child(`cp "$WORLD/github.json" ${log}; cd ${folder}; echo three > app.txt; git commit --quiet --all --message fix; git push --quiet origin one
        node -e 'const { readFileSync, writeFileSync } = require("fs"), f = process.env.WORLD + "/github.json", s = JSON.parse(readFileSync(f)); s.pulls[0].mergeable = "MERGEABLE"; writeFileSync(f, JSON.stringify(s))'
        git rev-parse HEAD`);
    script('watcher', judged('Correct app.txt:1.', reply(bot, 'You are right, it is fixed.', true), reply(person, 'Yes.')));
    const { output } = watch(number);

    assert.deepEqual(tasks(), [{ project: 'demo', task: `# Fix the pull request demo#${number}\n\nCorrect app.txt:1.`, pr: number }]);
    assert.deepEqual(JSON.parse(readFileSync(log)).log, [`comment ${number}`], 'nobody hears of a fix before it exists');
    assert.deepEqual(github().log, [`comment ${number}`, 'reply thread-1', 'resolve thread-1']);
    const fixed = github().heads.at(-1);
    assert.notEqual(fixed, head);
    assert.match(github().pulls[0].threads[0].comments.at(-1).body, new RegExp(`^You are right, it is fixed\\.\n\nCommit: ${fixed.slice(0, 10)}\n\n<!-- pr-watch `));
    assert.match(calls('watcher')[0].prompt, /## Conflict with the base branch\nYes/);
    assert.deepEqual(heads(0), [`READY TO MERGE | demo#${number} | Change one`, `WATCH ENDED | demo#${number} | still open after 0 days`]);
    assert.ok(messages()[0].includes(`Commit: ${fixed.slice(0, 10)}. Fix runs: 1. Answers: 2.`));
    assert.deepEqual([output.fixes, output.replies], [1, 2]);
});

test('after a fix that failed the user gets the reason, and no answer says that it is fixed', () => {
    const bot = post('review-bot', 'This line is wrong.', { bot: true }), person = post('alice', 'Why this name?', { association: 'MEMBER' });
    const asked = calls().length, from = messages().length, log = github().log.length;
    const { number } = pullRequest('two', { 'app.txt': 'two\n' }, { threads: [thread('thread-2', bot, person)] });
    child('echo "The checks failed two times." >&2; exit 1');
    script('watcher', judged('Correct app.txt:1.', reply(person, 'It is the name of the file.'), reply(bot, 'It is fixed.', true)));
    assert.equal(watch(number).status, 'completed');
    assert.deepEqual(heads(from), [`NEEDS YOU | demo#${number} | Change two`, `WATCH ENDED | demo#${number} | still open after 0 days`], 'an open thread is not ready');
    assert.match(messages().at(-2), /The fix failed\.[^]*Reason: The checks failed two times\.\nThe run: .*bin\/bloodflow inspect /);
    assert.deepEqual(github().log.slice(log), ['reply thread-2'], 'the other answer does not close the thread');
    assert.equal(calls().length, asked + 1, 'the same comment starts no second try');
});

test('a fix that starts after the ready message tells the user to wait, also together with a question', async () => {
    const { number, folder } = pullRequest('three', { 'app.txt': 'two\n' }), from = messages().length;
    child(`cd ${folder}; echo more >> app.txt; git commit --quiet --all --message fix; git push --quiet origin three; git rev-parse HEAD`);
    const second = judged('Correct app.txt:2.');
    second.answer.question = 'Is the old name still in use?';
    script('watcher', judged('Correct app.txt:1.'), second);
    const { id } = run('pr-watch', { autoMerge: false, pr: number }, '--detach');
    const until = async (count) => {
        for (let tries = 0; messages().length < from + count; tries++) {
            assert.ok(tries < 200, messages().slice(from).join('\n\n'));
            await delay(100);
        }
    };
    const say = (text) => github((state) => state.pulls[number - 1].comments.push(post('alice', text, { association: 'MEMBER' })));
    try {
        await until(1);
        say('This loses data.');
        await until(3);
        say('This loses data too.');
        await until(5);
    } finally { flows('cancel', id); }
    const [ready, wait, ask] = ['READY TO MERGE', 'NOT READY', 'NEEDS YOU'].map((state) => `${state} | demo#${number} | Change three`);
    assert.deepEqual(heads(from), [ready, wait, ready, ask, ready]);
    assert.match(messages()[from + 1], /\nOne defect\.\nDo not merge yet\. A fix is at work/);
    assert.match(messages()[from + 3], /\nIs the old name still in use\?\nDo not merge yet\. A fix is at work/);
});
