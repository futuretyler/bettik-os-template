// The workflow here allows one fix run, so the test does not need ten. All else is the real file.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { calls, flows, messages, post, pullRequest, root, run, script } from './world.mjs';

const source = readFileSync(new URL('../workflows/pr-watch.blood', import.meta.url), 'utf8'), limit = 'const MAX_FIXES: u64 = 10';
assert.ok(source.includes(limit));
const save = (name, text) => {
    writeFileSync(join(root, `${name}.blood`), text);
    const { code, error } = flows('add', name, '--file', join(root, `${name}.blood`));
    assert.equal(code, 0, JSON.stringify(error));
    assert.equal(flows('approve', name, '--version', '1').code, 0);
};
save('pr-watch', source.replace(limit, 'const MAX_FIXES: u64 = 1'));
// The stand-in for the fix run. It writes a new comment, as a review bot does after a push.
save('build-pr', `namespace workflow
@derive(std.Json)
pub struct Input { project: str, task: str, pr: u64 }
@derive(std.Json)
pub struct Output { head: str, summary: str }
pub fn run(input: Input, mut f: flow.Flow) -> Output fails { flow.Stop } {
    let _ = f.command(flow.Command { name: "work", program: "/bin/sh", args: ["-e", "${join(root, 'child.sh')}"] })?
    Output { head: "0123456789abcdef", summary: "Done." }
}
`);
const comment = (text) => post('alice', text, { association: 'MEMBER' });

test('after the last fix run the watch starts no agent and only tells what is new', () => {
    const { number } = pullRequest('one', { 'app.txt': 'two\n' }, { comments: [comment('The line is wrong.')] });
    writeFileSync(join(root, 'child.sh'), `node -e 'const { readFileSync, writeFileSync } = require("fs"), f = process.env.WORLD + "/github.json", s = JSON.parse(readFileSync(f)); s.pulls[0].comments.push(${JSON.stringify(comment('One more thing.'))}); writeFileSync(f, JSON.stringify(s))'`);
    script('watcher', { answer: { summary: 'One defect.', fix: 'Correct it.', replies: [], question: '' } });
    assert.equal(run('pr-watch', { pr: number, days: 0 }).output.fixes, 1);
    assert.equal(calls('watcher').length, 1);
    assert.deepEqual(messages().map((text) => text.split('\n')[0]), [`NEEDS YOU | demo#${number} | Change one`, `READY TO MERGE | demo#${number} | Change one`, `WATCH ENDED | demo#${number} | still open after 0 days`]);
    assert.match(messages()[0], /- alice wrote a comment\nNobody handled this\. The watch is at its limit/);
    assert.match(messages()[1], /Before the merge, look at each NEEDS YOU message/);
});
