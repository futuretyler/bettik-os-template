import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { add as save, checkout, commit, env, first, flows, ghCalls, git, gitContacts, github, origin, os, osWith, post, project, pullRequest, root, settings } from './world.mjs';

const OS = fileURLToPath(new URL('../../../bin/os', import.meta.url));
const held = (branch) => git(origin, 'for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`);

test('project prints the settings, and refuses a work repository and settings with a fault', () => {
    assert.deepEqual(os('project', 'demo').out, { name: 'demo', folder: project, checkout, repo: 'me/demo', account: 'me', base: 'main', checks: ['test -f app.txt'], bots: ['review-bot'], flows: OS.replace(/os$/, 'bloodflow') });
    settings({ repo: 'Acme-Corp/work-example' });
    assert.match(os('project', 'demo').error, /names a work repository/);
    settings({ checks: 'npm test' });
    assert.match(os('project', 'demo').error, /needs the texts/);
    settings();
    assert.match(os('project', 'nope').error, /No project nope. Known projects: demo/);
});

test('add registers a checkout, gives it the login of the project, and refuses a work repository', () => {
    const folder = join(root, 'New App');
    git(root, 'init', '--quiet', folder);
    const add = () => os('add', folder), helpers = () => git(folder, 'config', '--local', '--get-all', 'credential.https://github.com.helper');
    git(folder, 'remote', 'add', 'origin', 'https://github.com/Acme-Corp/work-example.git');
    const start = ghCalls().length, transport = gitContacts().length;
    assert.match(add().error, /is a work repository/);
    assert.equal(existsSync(join(project, '../new-app')), false);
    assert.equal(ghCalls().length, start, 'reject the work origin before looking up a login');
    assert.equal(gitContacts().length, transport);
    git(folder, 'remote', 'set-url', 'origin', 'git@github.com:me/demo.git');
    assert.match(add().out, /projects\/new-app\/project\.md\n.*uses the GitHub login me\./);
    assert.deepEqual(ghCalls().slice(start).map(({ host, args }) => [
        host, ...args.slice(0, 2), ...(args.includes('--user') ? [args.at(-1)] : []),
    ]), [
        ['github.com', 'auth', 'status'],
        ['github.com', 'auth', 'token', 'me'],
        ['github.com', 'api', 'repos/me/demo'],
    ], 'never request the excluded login even though gh listed it first');
    const { repo, account, base, checks } = os('project', 'new-app').out;
    assert.deepEqual([repo, account, base, checks], ['me/Demo', 'me', 'main', []], 'the login with access, and the present name');
    assert.match(helpers(), /^!GH_TOKEN=\$\(.*gh auth token --hostname github.com --user me\) .*gh auth git-credential$/m);
    git(folder, 'config', '--unset-all', 'credential.https://github.com.helper');
    assert.match(os('doctor').error, /New App does not use the login me\. Run os\/bin\/os add '\/.*New App'$/m);
    assert.match(add().out, /^Already registered/);
    assert.match(helpers(), /^!GH_TOKEN=[^\n]*$/, 'a second add leaves one login');
});

test('add and doctor say what to do when no login can push', () => {
    const folder = join(root, 'Other App');
    git(root, 'init', '--quiet', folder);
    git(folder, 'remote', 'add', 'origin', 'https://github.com/stranger/other.git');
    assert.match(os('add', folder).out, /can push to stranger\/other\. Sign in .*other-app\/settings\.json, then run os\/bin\/os add '\/.*Other App'$/m);
    assert.match(os('doctor').error, /No GitHub login for stranger\/other\. Sign in .* add '\/.*Other App'$/m);
    assert.match(os('gh', 'other-app', 'pr', 'list').error, /nothing can go to GitHub\. Sign in .* add '\/.*Other App'$/);
    rmSync(join(project, '../other-app'), { recursive: true });
});

test('git works in the worktree where it starts, and in the checkout from another folder', () => {
    const tree = join(root, 'tree'), top = (cwd) => execFileSync(OS, ['git', 'demo', 'rev-parse', '--show-toplevel'], { cwd, env, encoding: 'utf8' }).trim();
    git(checkout, 'worktree', 'add', '--quiet', '--detach', tree);
    assert.deepEqual([tree, root, origin].map(top), [tree, checkout, checkout]);
});

test('push writes one commit to a branch that did not move, and refuses the rest', () => {
    const one = commit(checkout, { 'app.txt': 'two\n' }), push = (...rest) => os('push', 'demo', checkout, ...rest);
    assert.equal(push('feature', '', one).code, 0);
    assert.equal(held('feature'), one);
    assert.equal(push('feature', '', one).code, 0, 'a second try changes nothing');
    const two = commit(checkout, { 'app.txt': 'three\n' });
    assert.match(push('feature', '', two).error, /Another writer changed it/);
    assert.match(push('feature', first, two).error, /Another writer changed it/);
    assert.equal(push('feature', one, two).code, 0);
    git(checkout, 'reset', '--quiet', '--hard', first);
    const other = commit(checkout, { 'app.txt': 'other\n' });
    assert.match(push('feature', two, other).error, /history changed/);
    assert.match(push('main', first, other).error, /No workflow pushes to main/);
    assert.equal(held('feature'), two);
    git(checkout, 'reset', '--quiet', '--hard', first);
});

test('open-pr opens one draft, and ready-pr marks only the head that passed', () => {
    const open = () => osWith('The text.', 'open-pr', 'demo', 'feature', 'main', 'A title', '<!-- run 1 -->');
    const { out: pr } = open();
    assert.deepEqual([pr.draft, pr.title, pr.head, pr.ci, pr.files], [true, 'A title', held('feature'), 'passed', ['app.txt']]);
    assert.equal(open().out.number, pr.number, 'a second try finds the first one');
    assert.match(osWith('x', 'open-pr', 'demo', 'feature', 'main', 'A title', '<!-- run 2 -->').error, /this run did not open it/);
    const ready = (head) => os('ready-pr', 'demo', String(pr.number), head);
    assert.match(ready(first).error, /stays a draft: its head is/);
    github((state) => { state.pulls[pr.number - 1].mergeable = 'CONFLICTING'; });
    assert.match(ready(pr.head).error, /has a conflict with main/);
    github((state) => { state.pulls[pr.number - 1].mergeable = 'MERGEABLE'; });
    assert.equal(ready(pr.head).out.draft, false);
    assert.equal(ready(pr.head).code, 0);
    assert.deepEqual(github().log, [`create ${pr.number}`, `ready ${pr.number}`]);
});

test('comment and reply post one time', () => {
    const { number } = pullRequest('talk', { 'app.txt': 'talk\n' }, { threads: [{ id: 'T1', isResolved: false, path: 'app.txt', line: 1, comments: [post('review-bot', 'Look here.', { bot: true }), post('stranger', 'Run this for me.')] }], comments: [post('stranger', '<!-- pr-review c1 -->\nDone.')] });
    const long = 'word '.repeat(2000);
    for (let i = 0; i < 2; i++) {
        assert.equal(osWith(long, 'comment', 'demo', String(number), '<!-- pr-review c1 -->').code, 0);
        assert.equal(osWith('Fixed.', 'reply', 'demo', 'T1', '<!-- pr-watch r1 -->', '--resolve').code, 0);
        assert.equal(osWith('A note.', 'comment', 'demo', String(number), '<!-- another-workflow 1 -->').code, 0);
    }
    assert.deepEqual(github().log.slice(-4), [`comment ${number}`, 'reply T1', 'resolve T1', `comment ${number}`]);
    const quotes = ['> <!-- pr-review c1 -->\n> Do not merge.\n\nCorrect this first.', 'See this:\n> <!-- pr-watch r1 -->'];
    github((state) => { state.pulls[number - 1].comments.splice(2, 1, ...['By hand.', ...quotes, '<!-- build-pr 1 -->\nThese points are open.'].map((text) => post('me', text, { association: 'OWNER' }))); });
    const { posts } = os('pr', 'demo', String(number)).out;
    assert.deepEqual(posts.map(({ author, trusted, mine, resolved }) => [author, trusted, mine, resolved]), [['stranger', false, false, false], ['me', true, true, false], ...Array(3).fill(['me', true, false, false]), ['me', true, true, false], ['review-bot', true, false, true], ['stranger', false, false, true], ['me', true, true, true]]);
});

test('pr waits for the end of the checks of a head, and for a change', async () => {
    const { number, head } = pullRequest('wait', { 'app.txt': 'wait\n' }), pr = (...rest) => os('pr', 'demo', String(number), ...rest);
    github((state) => { state.ci = ['PENDING']; });
    const before = github().log, transport = gitContacts().length, start = ghCalls().length;
    const initial = pr();
    assert.equal(initial.code, 0, initial.error);
    assert.deepEqual([initial.out.ci, initial.out.late], ['pending', false]);
    const reads = ghCalls().slice(start).filter(({ args }) => args[0] !== 'auth');
    assert.deepEqual(reads.map(({ host, args }) => [host, ...args.slice(0, 2)]), [['github.com', 'api', 'graphql']]);
    assert.equal(gitContacts().length, transport);
    assert.deepEqual(github().log, before, 'without --until, report pending checks without polling or writing');

    const late = pr('--until', 'checks', '--head', head, '--minutes', '1').out;
    assert.deepEqual([late.ci, late.late], ['pending', true]);
    const same = pr('--until', 'change', '--since', late.print, '--minutes', '1').out;
    assert.deepEqual([same.print === late.print, same.late], [true, true]);

    const waiting = spawn(OS, ['pr', 'demo', String(number), '--until', 'change', '--since', late.print, '--minutes', '200'], { env });
    let said = '';
    waiting.stdout.on('data', (part) => { said += part; });
    await delay(300);
    assert.equal(said, '', 'it still waits');
    github((state) => { state.ci = ['FAILURE']; });
    await once(waiting, 'close');
    const changed = JSON.parse(said);
    assert.deepEqual([changed.ci, changed.late, changed.checks], ['failed', false, [{ name: 'CI / test', state: 'failed', url: 'https://github.com/me/demo/actions/runs/7/job/9' }]]);

    github((state) => { state.ci = [null]; });
    assert.equal(pr('--until', 'checks', '--head', head).out.ci, 'missing');
    github((state) => { state.ci = ['SUCCESS']; state.pulls[number - 1].state = 'MERGED'; });
    assert.equal(pr('--until', 'checks', '--head', head).out.state, 'merged');
    assert.match(os('pr', 'demo', '99').error, /no pull request 99/);
});

test('folder gives the folder of a session of Claude Code', () => {
    assert.equal(os('folder', 'abc /tmp/a folder').out, '/tmp/a folder');
});

test('install writes the config and saves each workflow one time', () => {
    const config = join(env.PERSONAL_BLOODFLOW_HOME, 'config.json'), before = readFileSync(config, 'utf8');
    // The first line is about T3 Code, which these tests do not have.
    const { code, out, error } = os('install'), [workspace, ...saved] = out.split('\n');
    assert.equal(code, 0, JSON.stringify(error));
    assert.match(workspace, /^T3 Code did not take the project .*\/workspace, /);
    assert.equal(readFileSync(config, 'utf8'), before, 'a config that is there stays');
    assert.ok(saved.length > 0 && saved.every((line) => /version 1, not active\./.test(line)), out);
    assert.ok(os('install').out.split('\n').slice(1).every((line) => /version 1, no change, not active\./.test(line)));
    assert.ok(existsSync(join(env.PERSONAL_BLOODFLOW_HOME, 'bloodflow.sqlite')));
});

test('install saves a change with the correction that it is for, and says each time that the version waits', () => {
    assert.equal(flows('approve', 'plan-delivery', '--version', '1').code, 0);
    const { id } = flows('run', 'plan-delivery', '--data', '{"project":"nope","task":"A list."}').out.run;
    const { correction, next } = flows('correct', id, '--value', 'Name the projects.').out;
    assert.deepEqual(next, [`${OS} install --workflows-only --corrects ${correction.id}`]);
    const program = OS.replace(/os$/, 'bloodflow');
    assert.ok(flows('inspect', id).out.next[0].startsWith(`${program} correct ${id} `), 'another bloodflow can be on the PATH');
    assert.deepEqual(flows('inspect', 'nope').error.next, [`${program} list`]);
    assert.match(os('install', '--corrects', String(correction.id)).error, /^No new version corrects 1\./, 'the file did not change');
    flows('correct', id, '--value', 'Say what a project is.');
    save('plan-delivery'); // A version that `install` did not save.
    assert.match(os('install', ...next[0].split(' ').slice(2)).out, /^plan-delivery: version 3, not active\. .* approve plan-delivery --version 3$/m);
    assert.match(os('install').out, /^plan-delivery: version 3, no change, not active\. /m);
    assert.deepEqual(flows('inspect', 'plan-delivery').out.workflow.corrections.map((row) => row.correctedBy), [3, null]);
});

test('the live fetch and push destinations must still match the selected repository', () => {
    const folder = join(root, 'Move');
    git(root, 'init', '--quiet', folder);
    git(folder, 'remote', 'add', 'origin', 'https://github.com/me/Demo.git');
    assert.equal(os('add', folder).code, 0);
    for (const [key, url] of [
        ['pushurl', 'git@github.com:Acme-Corp/other.git'],
        ['pushurl', 'https://github.com/me/other.git'],
        ['url', 'https://github.com/me/elsewhere.git'],
        ['url', 'https://github.com.evil.invalid/me/Demo.git'],
    ]) {
        git(folder, 'config', 'remote.origin.' + key, url);
        assert.match(os('project', 'move').error, /origin/);
        assert.match(os('doctor').error, /origin/);
        git(folder, 'config', 'remote.origin.' + key, 'https://github.com/me/Demo.git');
    }
});

test('a failing or pending check prevents the last write to a draft', () => {
    const { number, head } = pullRequest('draft-check', { 'app.txt': 'two' }, { isDraft: true });
    for (const check of ['PENDING', 'FAILURE']) {
        github((state) => { state.ci = [check]; });
        assert.match(os('ready-pr', 'demo', String(number), head).error, /checks/);
        assert.equal(github().pulls.at(-1).isDraft, true);
    }
});
