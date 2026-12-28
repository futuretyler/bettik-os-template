import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { add, calls, checkout, commit, git, github, left, messages, os, project, root, run, script } from './world.mjs';

add('plan-delivery');
const flowsPath = fileURLToPath(new URL('../../../bin/bloodflow', import.meta.url));
const step = (name, more = {}) => ({ step: name, goal: `Goal of ${name}`, how: 'Change app.txt:\n\n| Case | Result |\n| --- | --- |', falsifiable_done: 'grep two app.txt', expected_load: 'One user.', failure_and_rollout: 'Nothing is lost.', activation_order: 'independent', ...more });
const plan = (more = {}) => ({ summary: 'Say two.', starting_point: 'app.txt says one.', options: ['Say three'], recommendation: 'Say two in app.txt.', questions: ['Which colour? Blue.'], risks: ['A reader wants one'], steps: [step('Add two'), step('Remove one')], ...more });

test('a plan gives one report and one message, and changes nothing else', () => {
    // The base branch moves on GitHub, and the checkout stays at the old commit.
    const person = join(root, 'person');
    git(root, 'clone', '--quiet', join(root, 'origin.git'), person);
    commit(person, { 'new.txt': 'new\n' });
    git(person, 'push', '--quiet', 'origin', 'main');
    const before = git(checkout, 'rev-parse', 'HEAD');
    const file = join(root, 'task.md');
    writeFileSync(file, '# Say two\n\nThe app says one.\n');
    script('planner', { sh: 'test -f new.txt', answer: plan() });
    const { status, output, detail } = run('plan-delivery', { task: file, milestones: true });
    assert.equal(status, 'completed', detail);
    assert.deepEqual([output.title, output.summary, output.steps], ['Say two', 'Say two.', 2]);
    const [{ prompt, readOnly }] = calls('planner');
    assert.equal(readOnly, true);
    for (const part of ['The app says one.', 'Change nothing', join(project, 'project.md'), 'Put the step that proves the hardest part first', 'Put no secret']) assert.ok(prompt.includes(part), part);
    const report = readFileSync(output.reportPath, 'utf8');
    assert.match(report, /^# Plan: Say two\n[^]*\n\nSay two\.\n\n## Starting point\napp\.txt says one\.\n\n## Options\n- Say three\n\n## Recommendation\nSay two in app\.txt\.\n\n## Open questions\n- Which colour\? Blue\.\n\n## Risks\n- A reader wants one\n\n## Steps\n### 1\. Add two\n\nGoal of Add two\n\nChange app\.txt:\n\n\| Case \| Result \|\n\| --- \| --- \|\n\n- \*\*Done when:\*\* grep two app\.txt\n[^]*### 2\. Remove one\n/);
    assert.deepEqual(messages(), [`PLAN READY | demo | Say two\nSay two.\nRecommendation: Say two in app.txt.\nSteps (2): Add two -> Remove one\nReport: ${output.reportPath}\nTo make a task of each step: ${flowsPath} run split-task --data '{"project":"demo","task":"${output.reportPath}"}' --reply-to caller --detach`]);
    assert.deepEqual(github().log, []);
    assert.equal(git(checkout, 'rev-parse', 'HEAD'), before);
});

test('a plan with a missing part gets one retry in the same session', () => {
    script('planner', { answer: plan({ summary: '', starting_point: '', recommendation: ' ', steps: [step('Add\ntwo', { goal: '', how: ' ', expected_load: 'One\ntwo' })] }) }, { answer: plan() });
    const { status, output } = run('plan-delivery', { task: 'Say two' });
    assert.equal(status, 'completed');
    const [first, retry] = calls('planner').slice(-2);
    assert.ok(!first.prompt.includes('hardest part'));
    assert.equal(retry.session, output.session);
    for (const error of ['`summary` is empty', '`starting_point` is empty', '`recommendation` is empty', '`step` of step 1 has more than one line', '`goal` of step 1 is empty', '`how` of step 1 is empty', '`expected_load` of step 1 has more than one line']) assert.ok(retry.prompt.includes(error), error);
});

test('a plan that stays wrong, an agent that fails and an empty task end with a reason and no report', () => {
    const reports = () => readdirSync(join(project, 'reports'));
    const before = reports();
    const failed = (task) => {
        assert.equal(run('plan-delivery', { task }).status, 'failed');
        return messages().at(-1);
    };
    script('planner', { answer: plan({ steps: [] }) }, { answer: plan({ steps: [] }) }, { error: 'no credit' });
    assert.match(failed('Fail'), /^PLAN FAILED \| demo \| Fail\nRun: `.*`\nReason: The plan still has errors after one retry:\n- `steps` is empty\.[^]*\nSession: `/);
    assert.match(failed('Fail'), /Reason: The planning agent failed\. no credit/);
    assert.match(failed(' '), /Reason: The task is empty/);
    assert.deepEqual(reports(), before);
    assert.equal(left(), 0);
});

test('a notes-only project can plan research without a repository or GitHub', () => {
    assert.equal(os('create', 'research', '--goal', 'Find sources').code, 0);
    script('planner', { sh: 'test -f project.md', answer: plan() });
    const result = run('plan-delivery', { project: 'research', task: 'Find three sources' });
    assert.equal(result.status, 'completed', result.detail);
    const call = calls('planner').at(-1);
    assert.equal(call.revision, '');
    assert.doesNotMatch(call.prompt, /origin\/|pull request with/);
    assert.match(result.output.reportPath, /projects\/research\/reports/);
    assert.doesNotMatch(messages().at(-1), /split-task/);
});
