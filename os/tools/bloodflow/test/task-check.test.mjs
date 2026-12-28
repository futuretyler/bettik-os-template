import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { taskIssues } from '../../home/task-check.mjs';
import { add, calls, flows, os, root } from './world.mjs';

const task = (...args) => os('task', ...args.map(String));
const ok = result => { assert.equal(result.code, 0, JSON.stringify(result)); return result.out; };
const draft = (title, done, ...args) => ok(task('add', 'demo', '--workflow', 'build-pr', '--title', title, '--done', done, ...args)).id;
const show = id => ok(task('show', id));

test('distinguish a concrete condition from a vague result in a generated task', () => {
    const issues = brief => taskIssues({ brief, title: 'Export the invoice', criteria: 'The invoice contains three rows.', workflow: 'build-pr' });
    const goal = '## Goal\nExport invoice.csv.\n';
    const proof = '\n## Proof\nCommand:\n\n    wc -l invoice.csv\nExpected: 3 rows.';
    assert.deepEqual(issues(goal + '## True at the end\n- The command below fails at the start commit, and it passes when the work is done.' + proof), []);
    assert.ok(issues(goal + '## True at the end\n- The export is done.' + proof).some(issue => issue.code === 'vague'));
    assert.ok(issues('## Goal\nMake it work.' + proof).some(issue => issue.code === 'instructions'));
    for (const text of ['- N/A', 'Expected: 3 rows.\nAfter the deploy: No extra steps.', 'None', '---', '~~~sh\n~~~']) {
        assert.ok(issues(goal + '## Proof\n' + text).some(issue => issue.code === 'verification' || issue.code === 'proof'), text);
    }
});

test('a direct build cannot send unresolved placeholders to a builder', () => {
    add('build-pr');
    const file = join(root, 'empty-proof.md');
    writeFileSync(file, '# Add a column\n## Proof\nTBD');
    const direct = task => flows('run', 'build-pr', '--data', JSON.stringify({ project: 'demo', task }));
    for (const brief of [file, 'Add a column\n\n## Done when\nIt works as expected.', 'FILL-IN: instructions']) {
        const result = direct(brief);
        assert.match(result.error?.message ?? result.out?.run?.detail ?? '', /placeholder|vague/);
    }
    assert.equal(calls().length, 0);
});

test('a brief needs usable instructions, an observable outcome and a verification step before approval', () => {
    const prerequisite = ok(task('add', 'demo', '--title', 'Compare samples', '--done', 'Two proofs match.')).id;
    const id = draft('Save the report', 'It works as expected.', '--task', '## Goal\nFILL-IN: output location\n## Proof\n',
        '--need', prerequisite, '--base', 'next');
    const failed = task('check', id);
    assert.equal(failed.code, 1);
    assert.equal(failed.out.ok, false);
    assert.deepEqual(new Set(failed.out.issues.map(row => row.code)), new Set(['placeholder', 'empty-section', 'vague', 'verification']));
    assert.match(task('approve', id).error, /placeholder/i);
    assert.equal(show(id).state, 'draft');
    ok(task('revise', id, '--done', 'The report contains two rows.', '--task', 'Write the report to output.csv.'));
    assert.match(task('approve', id).error, /verification/i);
    const fixed = ok(task('revise', id, '--done', 'Run wc -l output.csv and expect 2 rows.'));
    assert.equal(fixed.input.base, 'next');
    assert.deepEqual(fixed.needs, [prerequisite]);
    assert.doesNotMatch(fixed.input.task, /works as expected|The report contains/);
    assert.deepEqual(ok(task('check', id)), { id, ok: true, issues: [] });
    ok(task('approve', id));
    assert.deepEqual(show(id).waitingFor, [prerequisite]);
    assert.equal(ok(task('revise', id, '--title', 'Save a new report')).state, 'draft');
    assert.match(task('start', id).error, /approval/);
    assert.equal(calls().length, 0);
});

test('check reads current Markdown without accepting edits, and approval enforces every criterion', () => {
    const file = join(root, 'brief.md');
    const id = (() => {
        writeFileSync(file, '# Export\n\n## Proof\nCommand: npm test\nExpected: two files are listed.');
        return draft('Export both files', 'The export contains both files.', '--task', file);
    })();
    ok(task('approve', id));
    writeFileSync(file, '# Export\n\n## Proof\nCommand: TBD\nExpected: both files.');
    assert.match(task('approve', id).error, /placeholder/i);
    assert.match(task('start', id).error, /changed/);
    assert.equal(ok(os('dispatch')).skipped[0].id, id);
    assert.equal(calls().length, 0);
    writeFileSync(file, '# Export\n\n## Proof\nCommand: npm test\nExpected: both files.');
    assert.equal(task('check', id).out.issues[0].code, 'changed');
    ok(task('approve', id));
    ok(task('revise', id, '--done', 'The export contains both files.\n- Everything is fine.'));
    assert.match(task('approve', id).error, /criterion 2/i);
    assert.equal(show(id).input.task, file);
});

test('manual work, planning and verification use the proof that fits each task', () => {
    const research = ok(task('add', 'demo', '--title', 'Find TODO comments', '--done', 'A report')).id;
    ok(task('approve', research));
    const verify = ok(task('add', 'demo', '--title', 'Check results', '--workflow', 'verify-deploy',
        '--done', 'GET /reports returns 200.\nTBD')).id;
    assert.match(task('approve', verify).error, /placeholder/i);
    ok(task('revise', verify, '--done', 'GET /reports returns 200.\nOpen the page and confirm both files appear.'));
    assert.equal(ok(task('approve', verify)).input.done.length, 2);
    const vague = draft('Fix it', 'All good');
    assert.match(task('approve', vague).error, /instructions|vague/i);
    const bad = ok(task('add', 'demo', '--workflow', 'plan-delivery', '--title', 'Plan the next release', '--done', 'TBD')).id;
    assert.match(task('approve', bad).error, /placeholder/i);
    assert.deepEqual(ok(os('status', '--json')).runs, []);
    assert.equal(calls().length, 0);
});

test('a proof heading, a generic check and an empty command cannot stand in for verification', () => {
    const id = draft('Export the invoice', 'The check passes.');
    assert.match(task('approve', id).error, /criterion|verification/);
    for (const brief of ['## Proof\nN/A', '## Proof\nCommand:\nExpected: invoices appear.', '## Verification\nIt works.']) {
        ok(task('revise', id, '--done', 'The invoice contains three rows.', '--task', 'Write invoice.csv.\n' + brief));
        assert.match(task('approve', id).error, /proof|verification|command/i);
    }
    ok(task('revise', id, '--task', 'Export invoice.csv.\n## Proof\nRun pytest tests/test_invoice.py\nExpected: three rows.'));
    ok(task('approve', id));
    assert.equal(ok(task('check', id)).ok, true);
    ok(task('revise', id, '--task', 'Export invoice.csv.\n## Acceptance criteria\nEverything works.\n## Proof\nRun pytest.'));
    assert.match(task('approve', id).error, /vague/i);
});
