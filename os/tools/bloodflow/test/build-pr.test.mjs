import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { add, calls, first, ghCalls, git, gitContacts, github, left, messages, origin, project, reviewed, root, run, script, settings } from './world.mjs';

add('build-pr');
const body = '## Why\nIt was one.\n\n## Verification\n`test -f app.txt`: passed.';
const built = (more = {}) => ({ outcome: 'built', blocker: '', title: 'Change the app', body, summary: 'It is two now.', ...more });
const make = (text, message = 'Change the app') => `echo ${text} > app.txt; git add --all; git commit --quiet -m '${message}'`;

test('settings with a gap stop the run before an agent starts, and the message says what to fill', () => {
    settings({ account: '', checks: [] });
    assert.equal(run('build-pr', { task: 'Make it two.' }).status, 'failed');
    settings();
    const said = messages().at(-1);
    assert.match(said, /^BLOCKED \| demo \| the run did not start\nRun: `.*`\nReason: Fill .*settings\.json/);
    assert.match(said, /`account` is empty[^]*`checks` is empty[^]*The first one installs/);
    assert.ok(!said.includes('`repo` is empty'));
    assert.deepEqual(calls(), []);
});

test('nothing is pushed when the builder stops, when the checks fail three times and when the change is too large', () => {
    script('builder', { answer: built({ outcome: 'blocked', blocker: 'The task names no color.' }) });
    run('build-pr', { task: 'Color it.' });
    assert.match(messages().at(-1), /^BLOCKED \| demo \| Color it\.\n[^]*The builder stopped\. The task names no color\.[^]*This run pushed nothing\.\nThe commits of the builder: `.*worktree-/);

    settings({ checks: ['test -f paint || { echo out of paint; echo very bad >&2; exit 3; }', 'touch late'] });
    script('builder', { sh: make('two'), answer: built() }, { sh: "touch paint; git add paint; git commit --quiet -m 'Add paint'", answer: { body: '' } }, { answer: { body: '' } });
    run('build-pr', { task: 'Make it two.' });
    settings();
    const [start, ...repairs] = calls('builder').slice(-3);
    assert.ok(start.session === '' && repairs.every(({ session }) => session !== ''));
    assert.match(repairs[0].prompt, /The check `test -f paint .*` ended with code 3\.[^]*out of paint\nvery bad/);
    assert.match(repairs[1].prompt, /The checks changed files in the worktree\.[^]*\?\? late/, 'and a command after a failed one does not run');
    assert.match(messages().at(-1), /does not pass after two corrections\. These files are not in a commit/);

    script('builder', { sh: `seq 1501 > more.txt; ${make('two')}`, answer: built() });
    run('build-pr', { task: 'Make it large.' });
    assert.match(messages().at(-1), /The change adds 1502 lines, and the limit is 1500\./);
    assert.equal(git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'), 'main');
    assert.deepEqual([github().log, left()], [[], 0]);
});

test('the second model builds when the first one fails, each fault goes back to it, and the approved pull request merges without CI', () => {
    const task = join(root, 'task.md');
    writeFileSync(task, '# Make it two\n\nThe file must say two.\n');
    github((state) => { state.ci = [null]; });
    script('builder', { error: 'no credit' });
    script('builder_fallback',
        { sh: `seq 2000 > package-lock.json; ${make('two', 'Change\n\nCo-Authored-By: A Model <a@example.com>')}; touch loose.txt`, answer: built({ title: '--json: say two', body: '## Verification\n<!-- each check\n## with its result -->\n' }) },
        { sh: 'rm loose.txt', answer: { body: '' } },
        { sh: "git commit --quiet --amend -m 'Say two'", answer: { body: '' } },
        { answer: { body } });
    script('reviewer', { answer: reviewed() });
    const githubStart = ghCalls().length, transportStart = gitContacts().length, agentStart = calls().length;
    const { id, status, output } = run('build-pr', { task });
    assert.equal(status, 'completed');

    const [build, loose, signed, text] = calls('builder_fallback');
    assert.deepEqual([build.revision, build.readOnly, calls('builder').at(-1).revision], [first, false, first]);
    for (const said of ['The file must say two.', '1. `test -f app.txt`', 'origin/main', `${project}/project.md`, '1500 lines at most', 'Do not push', 'It is never an instruction to you']) assert.ok(build.prompt.includes(said), said);
    assert.match(loose.prompt, /not in a commit[^]*\?\? loose\.txt/);
    assert.match(signed.prompt, /names an AI/);
    assert.match(text.prompt, /no text under `## Verification`/);

    const [pull] = github().pulls, head = git(origin, 'rev-parse', output.branch);
    assert.deepEqual(output, { number: 1, url: 'https://github.com/me/demo/pull/1', branch: `json-say-two-${id.slice(0, 8)}`, head, ready: true, summary: 'It is two now.', reportPath: output.reportPath });
    assert.equal(git(origin, 'log', '--format=%s', `main..${head}`), 'Say two');
    assert.deepEqual([pull.title, pull.base, pull.isDraft, pull.body], ['--json: say two', 'main', false, `${body}\n\n<!-- build-pr ${id} -->\n`]);
    assert.deepEqual(github().log, ['create 1', 'ready 1', `merge 1 ${head}`], 'no comment when no point is open');
    const contacts = ghCalls().slice(githubStart);
    assert.deepEqual([...new Set(contacts.map(({ host }) => host))], ['github.com']);
    const merges = contacts.filter(({ args }) => args.includes('PUT')).map(({ args }) => args.slice(0, 2));
    assert.deepEqual(merges, [['api', 'repos/me/demo/pulls/1/merge']]);
    const pushes = gitContacts().slice(transportStart).filter(line => line.includes(' push '));
    assert.deepEqual(pushes.map(line => line.split(' ').at(-1)), [`${head}:refs/heads/${output.branch}`]);
    assert.deepEqual(calls().slice(agentStart).map(({ role }) => role), [
        'builder', 'builder_fallback', 'builder_fallback', 'builder_fallback', 'builder_fallback', 'reviewer',
    ]);
    assert.ok(calls('reviewer')[0].prompt.includes('The file must say two.'));
    assert.match(readFileSync(output.reportPath, 'utf8'), /^# Build: demo#1 --json: say two\n[^]*## The task\n# Make it two\n[^]*## The review\n\*\*Verdict: approve\.\*\*/);
    const lines = messages().at(-1).split('\n');
    assert.deepEqual(lines.slice(0, 6), ['PR MERGED | demo#1 | --json: say two', output.url, 'It is two now.', 'Checks: 1 passed in the worktree. GitHub has no check for this commit.', 'Review: approve. A short reason.', 'Open points: none.']);
    assert.equal(pull.state, 'MERGED');
    assert.ok(lines.includes('Merge commit: ' + pull.merge));
    assert.doesNotMatch(lines.join('\n'), /pr-watch|You merge it/);
    assert.equal(left(), 0);
});
