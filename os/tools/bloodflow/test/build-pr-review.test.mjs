import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { add, calls, finding, git, github, left, messages, origin, reviewed, run, script } from './world.mjs';

add('build-pr');
const secret = `ghp_${'a1B2'.repeat(10)}`;
const body = '## Verification\n`test -f app.txt`: passed.';
const built = { outcome: 'built', blocker: '', title: 'Change the app', body: `${body}\nIt logs ${secret}.`, summary: `It is two now, with ${secret}.` };
const make = (text) => `echo ${text} > app.txt; git add --all; git commit --quiet -m 'Say ${text}'`;
const record = (number, result, more = {}) => ({ number, result, reason: `Reason ${number}.`, proof: result === 'fixed' ? `Proof ${number}.` : '', ...more });
/** Builds a pull request, and gives the state of the run and what GitHub has of it. */
function build(input, ...review) {
    script('builder', { sh: make('two'), answer: built });
    script('reviewer', { answer: review[0] });
    for (const entry of review.slice(1)) script(entry.role, entry);
    const before = github().log.length, result = run('build-pr', { task: 'Make it two.', ...input });
    assert.equal(left(), 0);
    const pull = github().pulls.at(-1), said = messages().at(-1), report = readFileSync(said.match(/Report: (.*)/)[1], 'utf8');
    for (const text of [JSON.stringify(pull), said, report]) assert.ok(text.includes('[removed]') && !text.includes(secret), 'no secret goes to GitHub, to the caller or into the report');
    return { ...result, pull, report, log: github().log.slice(before) };
}

test('the builder answers each finding, a second review reads only the new commits, and a comment lists what is open', () => {
    const changed = `${body}\nIt says three.`;
    const { status, pull, report, log } = build({},
        reviewed(finding('blocker', 'It breaks'), finding('nit', 'A word'), finding('should_fix', 'Say more'), finding('follow_up', 'Old trouble', { detail: `It logs ${secret}, and @someone reads it.` })),
        { role: 'builder', sh: make('three'), answer: { records: [record(1, 'fixed')], body: '' } },
        { role: 'builder', answer: { records: [record(1, 'fixed'), record(2, 'rejected')], body: `${changed}\n🤖 Made by a model` } },
        { role: 'builder', answer: { body: `${changed} It logs ${secret}.` } },
        { role: 'reviewer', answer: reviewed(finding('blocker', 'It broke before', { file: 'readme.md' })) });
    const [, pass, again, text] = calls('builder');
    assert.match(pass.prompt, /1\. \*\*It breaks\*\* \(blocker, correctness\) in `app\.txt:1`\n   It breaks when[^]*2\. \*\*Say more\*\* \(should_fix/);
    assert.ok(!pass.prompt.includes('A word') && !pass.prompt.includes('Old trouble'));
    assert.match(again.prompt, /Number 2 has 0 records\./);
    assert.match(text.prompt, /names an AI as an author/);

    const [old, head] = [git(origin, 'rev-parse', `${pull.head}~1`), git(origin, 'rev-parse', pull.head)];
    assert.equal(status, 'failed', 'a blocked review cannot grant approval to a later watch');
    const second = calls('reviewer')[1];
    assert.equal(second.revision, head);
    for (const said of [`git diff ${old}..${head}`, 'Fixed: Reason 1. Proof: Proof 1.', 'Rejected: Reason 2.']) assert.ok(second.prompt.includes(said), said);

    assert.deepEqual(log, ['create 1', 'edit 1', 'comment 1']);
    assert.equal(pull.isDraft, true);

    assert.ok(pull.body.startsWith(`${changed} It logs [removed].\n\n<!-- build-pr `));
    const [comment] = pull.comments;
    assert.match(comment.body, /\*\*Not corrected\*\*\n2\. \*\*Say more\*\*[^]*Rejected: Reason 2\.[^]*\*\*For later\*\*\n- \*\*Old trouble\*\*[^]*\*\*From the review of the correction\*\*\n1\. \*\*It broke before\*\* \(blocker/);
    assert.ok(!comment.body.includes('It breaks**') && comment.body.includes('@\u200bsomeone'), 'it leaves out what is fixed, and it calls no person');
    assert.match(messages().at(-1), /^BLOCKED \| demo#1 \|[^]*Review: request changes\.[^]*corrected 1 of the 2 findings[^]*Review of the correction: request changes\.[^]*Open points: 3\.[^]*stays a draft because the second review found a Blocker/);
    assert.match(report, /## The review\n[^]*## What the builder did with the findings\n[^]*## The review of the correction\n[^]*## Still open\n/);
});

test('a Blocker that the builder does not correct, or only with words, leaves a draft for the user to decide', () => {
    const { status, pull, report, log } = build({},
        reviewed(finding('blocker', 'It breaks'), finding('blocker', 'It leaks')),
        { role: 'builder', answer: { records: [record(1, 'rejected', { reason: `Reason 1. It logs ${secret}.` }), record(2, 'fixed')], body: `${body}\nIt leaks, and it logs ${secret}.` } });
    assert.deepEqual([status, pull.isDraft, log], ['failed', true, ['create 2', 'edit 2']]);
    const said = messages().at(-1);
    assert.match(said, /^BLOCKED \| demo#2 \| Change the app\n[^]*so you decide[^]*- It breaks: Reason 1\. It logs \[removed\]\.\n- It leaks: The builder says that it is fixed, and there is no new commit\./);
    assert.match(said, /Pull request: https:.*\/2\nPushed: `[0-9a-f]{40}` on the branch `change-the-app-[^]*Report: .*\nTo correct it with a new run: .*bloodflow run build-pr --data '{"project":"demo","pr":2,/);
    assert.match(report, /Rejected: Reason 1\./);
});
