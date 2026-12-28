import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { add, calls, checkout, commit, first, github, messages, os, project, pullRequest, root, run, script } from './world.mjs';

add('review-task');
// The checkout has a commit that the remote does not have. The review is about the remote.
commit(checkout, { 'local.txt': 'only here\n' });
const { number } = pullRequest('done', { 'app.txt': 'two\n' }, { state: 'MERGED' });

const command = (ref, detail = 'no match') => ({ kind: 'command', ref, detail });
const file = (ref) => ({ kind: 'file', ref, detail: 'The word is one.' });
const pull = (ref) => ({ kind: 'pull', ref, detail: 'It changes the word.' });
const searches = [command('gh pr list'), command('git grep two'), command('git log --grep two')];
/** An answer whose checks all pass, with changes for single checks. */
const answer = (changes = {}, more = {}) => ({
    one_pull_request: true, ...more,
    checks: Object.entries({ 'problem-real': [file('app.txt:1')], 'not-done': searches, 'still-wanted': [command('cat project.md')], buildable: [command('cat task.md')] })
        .map(([id, evidence]) => ({ id, result: 'pass', summary: `The summary of ${id}.`, evidence, ...changes[id] })),
});

test('a task that passes gives a report and the exact command that builds it, and changes nothing', () => {
    const task = "# Say two\n\nThe app says 'one'. It must say 'two'.";
    script('task_reviewer', { answer: answer({ 'still-wanted': { evidence: [command('cat project.md', 'The goal.\n```\n# No heading'), pull(`#${number} merged`)] } }) });
    const { status, output } = run('review-task', { task });
    assert.deepEqual([status, output.status, output.reason], ['completed', 'pass', '']);
    const [{ prompt, revision, readOnly }] = calls('task_reviewer');
    assert.deepEqual([revision, readOnly], [first, true]);
    for (const part of [task, join(project, 'project.md'), join(project, 'punchlist.md'), '/os/bin/os gh demo pr list']) assert.ok(prompt.includes(part), part);
    const [title, start, report, next, ...rest] = messages().at(-1).split('\n');
    assert.deepEqual([title, start, report, rest], ['TASK OK | demo | Say two', '- buildable: The summary of buildable.', `Report: ${output.reportPath}`, []]);
    // The shell must give the task back as it was, also with quotes in it.
    const said = spawnSync('/bin/sh', ['-c', next.replace(/^Next: \S+/, 'printf "%s\\n"')], { encoding: 'utf8' }).stdout.split('\n');
    assert.deepEqual([said.slice(0, 3), JSON.parse(said[3])], [['run', 'build-pr', '--data'], { project: 'demo', task }]);
    assert.match(readFileSync(output.reportPath, 'utf8'), /^# Task review: Say two\n\n- Verdict: pass\n[^]*## The work fits the goal: pass\n[^]*- pull: `#1 merged`/);
    assert.deepEqual(github().log, []);
});

test('a check that does not pass is a flag, and no secret or e-mail address leaves the run', () => {
    const secrets = [`ghp_${'a1'.repeat(20)}`, `sk_live_${'a1'.repeat(12)}`, `Bearer ${'a1'.repeat(12)}`, 'redis://:a1b2c3@localhost', 'Set-Cookie: sid=a1b2'];
    script('task_reviewer', { answer: answer({
        'not-done': { result: 'fail', summary: 'someone@example.com did it.', evidence: [pull(`#${number} merged`), command('git clone git@github.com:me/demo', `token ${secrets.join(' ')}`)] },
        buildable: { result: 'cannot_verify' },
    }) });
    const { id, output } = run('review-task', { task: 'Say two for someone@example.com' });
    const pending = os('learn', 'list').out.pending.filter(item => item.run === id);
    assert.deepEqual(pending.map(item => [item.source, item.item]), [['agent-review', 2]]);
    assert.deepEqual([output.status, output.reason], ['flag', 'Not passed: not-done (fail), buildable (cannot_verify).']);
    assert.equal(messages().at(-1), `TASK NEEDS WORK | demo | Say two for [removed]\nReason: ${output.reason}\n- not-done: fail. [removed] did it.\n- buildable: cannot_verify. The summary of buildable.\nReport: ${output.reportPath}`);
    const report = readFileSync(output.reportPath, 'utf8');
    for (const part of [...secrets, 'someone@']) assert.ok(!report.includes(part), part);
    assert.ok(report.includes('git@github.com:me/demo'), report);
});

test('wrong evidence goes back one time to the same session, and a large task goes to split-task', () => {
    const path = join(root, 'task.md');
    writeFileSync(path, '# A large task\n\nDo two things.\n');
    script('task_reviewer', { answer: answer({ 'problem-real': { result: 'fail', evidence: [file('local.txt:1')] }, 'still-wanted': { evidence: [pull(`#${number} open`)] } }) }, { answer: answer({}, { one_pull_request: false }) });
    const { id, output } = run('review-task', { task: path });
    assert.equal(os('learn', 'list').out.pending.some(item => item.run === id), false, 'invalidated review evidence was replaced');
    assert.equal(output.status, 'pass');
    const [before, retry] = calls('task_reviewer').slice(-2);
    assert.ok(before.prompt.includes('Do two things.') && retry.session !== '');
    assert.match(retry.prompt, /`problem-real` has a `file` item `local\.txt:1` that is no file at the commit/);
    assert.match(retry.prompt, /`still-wanted` has a `pull` item `#1 open` that has another state on GitHub: merged/);
    assert.ok(messages().at(-1).includes(`run split-task --data '{"project":"demo","task":"${path}"}' --reply-to`));
});

test('evidence that is wrong two times turns a pass into a flag', () => {
    const wrong = answer({
        'problem-real': { evidence: [pull(`#${number} merged`)] }, 'not-done': { evidence: [searches[0], searches[0], searches[1]] },
        'still-wanted': { evidence: [pull('#99 merged')] }, buildable: { evidence: [] },
    });
    script('task_reviewer', { answer: wrong }, { answer: wrong });
    const { output } = run('review-task', { task: 'Say two' });
    assert.equal(output.status, 'flag');
    for (const part of ['`problem-real` passes with no `command` or `file`', '`not-done` passes with 2 different commands', '`#99 merged` that GitHub does not show', '`buildable` has no evidence']) assert.ok(output.reason.includes(part), output.reason);
    assert.match(messages().at(-1), /^TASK NEEDS WORK \| demo \| Say two\nReason: The evidence was wrong two times/);
    assert.match(readFileSync(output.reportPath, 'utf8'), /## Refused by code\n\n- The check/);
});

test('an agent that fails is no pass, and a task that cannot be read starts no agent', () => {
    script('task_reviewer', { error: 'no credit' });
    const { output } = run('review-task', { task: 'Say two' });
    assert.deepEqual([output.status, output.reportPath], ['flag', '']);
    assert.match(messages().at(-1), /^TASK NEEDS WORK \| demo \| Say two\nReason: The review agent failed, so no check has a result\. .*no credit/);

    // The first answer has other faults of form, and the retry gives none.
    const wrong = answer({
        'problem-real': { summary: 'Two\nlines', evidence: [file('./:1')] }, 'not-done': { result: 'fail' },
        'still-wanted': { evidence: [command('cat project.md', ' '), command('two\nlines')] }, buildable: { evidence: Array(11).fill(command('cat task.md')) },
    });
    script('task_reviewer', { answer: { ...wrong, checks: [...wrong.checks, wrong.checks[3]] } }, { error: 'no credit for someone@example.com' });
    const second = run('review-task', { task: 'Say two' }).output;
    assert.deepEqual([second.status, second.reportPath], ['flag', '']);
    for (const text of [second.reason, messages().at(-1)]) assert.ok(text.includes('no credit for [removed]'), text);
    const { prompt } = calls('task_reviewer').at(-1);
    for (const part of [
        '`buildable` is there 2 times', '`problem-real` needs a summary of one line', '`./:1` that is no file', '`not-done` fails with no `pull` or `file`',
        '`cat project.md` that has no `detail`', 'that needs a `ref` of one line', '`buildable` has 11 evidence items',
    ]) assert.ok(prompt.includes(part), part);

    const before = calls().length;
    const blocked = run('review-task', { task: join(root, 'missing.md') });
    assert.deepEqual([blocked.status, blocked.output.status, calls().length], ['completed', 'blocked', before]);
    assert.match(messages().at(-1), /^TASK BLOCKED \| demo \| nothing was reviewed\nReason: The step read-task ended with code 1\.[^]*\nRun: `/);
});
