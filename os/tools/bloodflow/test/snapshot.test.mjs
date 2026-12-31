// Git and Gitleaks are real. Only the GitHub API and transport point at a disposable repository.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { env, flows, os, osIn, root } from './world.mjs';

const bin = join(root, 'snapshot-bin');
const home = env.PERSONAL_HOME = join(root, 'bettik-os');
const remote = join(root, 'private.git');
const realGit = execFileSync('/usr/bin/which', ['git'], { encoding: 'utf8' }).trim();
const git = (folder, ...args) => execFileSync(realGit, ['-C', folder, ...args], { env, encoding: 'utf8' }).trim();
const local = (...args) => git(home, ...args);
const origin = (...args) => git(remote, ...args);
const file = name => join(home, name);
const write = (name, text) => writeFileSync(file(name), text);
const ok = result => { assert.equal(result.code, 0, JSON.stringify(result.error)); return result.out; };
const current = () => [local('rev-parse', 'HEAD'), local('write-tree'), local('status', '--short'), local('remote')];

mkdirSync(bin);
mkdirSync(file('work/projects'), { recursive: true });
mkdirSync(file('research'));
mkdirSync(file('os'));
mkdirSync(file('fleet'));
const snapshotConfig = join(home, 'fleet/home.json');
const commands = join(root, 'snapshot-commands.log');
writeFileSync(commands, '');
writeFileSync(snapshotConfig, JSON.stringify({
    homeName: 'bettik-os',
    ownerName: 'Demo Owner',
    workAccounts: [],
    workFolders: ['~/.bloodflow'],
    snapshot: {
        account: 'demo-owner',
        userId: 1001,
        repo: 'demo-owner/bettik-os',
        repoId: 2002,
        branch: 'refs/heads/main',
        email: '1001+demo-owner@users.noreply.github.com',
        launchdLabel: 'com.demo-owner.bettik-os.snapshot',
    },
}));
env.PERSONAL_HOME_CONFIG = snapshotConfig;
env.PATH = bin + ':' + env.PATH;
writeFileSync(join(root, 'exclude'), '*.local-only\n');
git(root, 'config', '--global', 'core.excludesFile', join(root, 'exclude'));
writeFileSync(join(bin, 'gh'), `#!/bin/sh
printf 'gh %s\\n' "$*" >> "${commands}"
case "$*" in
  "auth token --hostname github.com --user demo-owner") echo personal-only ;;
  "api user") test "$GH_TOKEN" = personal-only || exit 1; echo '{"login":"demo-owner","id":1001}' ;;
  "api repos/demo-owner/bettik-os") cat "${root}/repo.json" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
writeFileSync(join(bin, 'git'), `#!/bin/sh
printf 'git %s\\n' "$*" >> "${commands}"
export GIT_ALLOW_PROTOCOL=file
case " $* " in
  *" ls-remote "*)
    if test -e "${root}/fail-confirmation"; then exit 1; fi ;;
  *" fetch "*)
    if test -e "${root}/no-fetch"; then exit 1; fi ;;
esac
exec "${realGit}" -c "url.file://${remote}.insteadOf=https://github.com/demo-owner/bettik-os.git" "$@"
`, { mode: 0o755 });
const repository = (more = {}) => writeFileSync(join(root, 'repo.json'), JSON.stringify({
    id: 2002, full_name: 'demo-owner/bettik-os', private: true, visibility: 'private',
    owner: { login: 'demo-owner', id: 1001 }, default_branch: 'main', archived: false, permissions: { push: true }, ...more,
}));
repository();
local('init', '-q', '-b', 'main');
write('.gitignore', '*.ignored\n.env*\n/fleet/home.json\n');
write('os/tool', 'original');
write('research/old.md', 'delete me');
local('add', '-A');
local('commit', '-qm', 'Local baseline');
git(root, 'clone', '-q', '--bare', home, remote);
// Same files, different commit identity, just like the one-time private export.
const base = origin('commit-tree', origin('rev-parse', 'main^{tree}'), '-m', 'Published baseline');
origin('update-ref', 'refs/heads/main', base);
assert.notEqual(base, local('rev-parse', 'HEAD'));

function edit() {
    write('os/tool', 'staged');
    local('add', 'os/tool');
    write('os/tool', 'newer');
    rmSync(file('research/old.md'), { force: true });
    write('work/projects/new file.md', 'idea');
    write('research/new.md', 'source');
    write('new.py', 'print(42)');
    rmSync(file('link'), { force: true });
    symlinkSync('new.py', file('link'));
    write('skip.ignored', 'local');
    write('skip.local-only', 'from the user ignore file');
    write('.env', 'local');
}

test('preview uses the full working tree without changing either repository or the real index', () => {
    assert.equal(ok(os('snapshot')).status, 'unchanged');
    edit();
    const before = current();
    const preview = ok(os('snapshot'));
    assert.equal(preview.status, 'ready');
    assert.equal(preview.changes, 6);
    assert.equal(preview.head, base);
    assert.deepEqual(ok(os('snapshot', '--paths')).paths, [
        'link', 'new.py', 'os/tool', 'research/new.md', 'research/old.md', 'work/projects/new file.md',
    ]);
    assert.deepEqual(current(), before);
    assert.equal(origin('rev-parse', 'main'), base);
});

test('a link out of the home and a checkout on another branch cannot be published', () => {
    const link = file('research/elsewhere');
    symlinkSync(root, link);
    assert.match(os('snapshot').error, /outside the home/);
    rmSync(link);
    local('switch', '-q', '-c', 'feature');
    assert.match(os('snapshot').error, /on main/);
    local('switch', '-q', 'main');
});

const launch = (project = 'bettik-os') => flows('run', 'snapshot-home', '--data', JSON.stringify({ project }));

test('the hourly definition calls Bloodflow directly without installing or starting a job', () => {
    const xml = ok(os('snapshot', '--plist'));
    const program = fileURLToPath(new URL('../../../bin/bloodflow', import.meta.url));
    const plist = JSON.parse(execFileSync('python3', ['-c', 'import plistlib,sys,json; print(json.dumps(plistlib.loads(sys.stdin.buffer.read())))'], { input: xml }));
    assert.deepEqual(plist.ProgramArguments, [program, 'run', 'snapshot-home', '--data', '{"project":"bettik-os"}']);
    assert.deepEqual(plist.StartCalendarInterval, { Minute: 0 });
    assert.equal(plist.Label, 'com.demo-owner.bettik-os.snapshot');
    assert.equal(plist.RunAtLoad, undefined);
    assert.equal(plist.KeepAlive, undefined);
    assert.equal(origin('rev-parse', 'main'), base);
});

test('only an approved home workflow can publish a direct child of the private tip', () => {
    edit();
    const before = current();
    assert.match(os('snapshot', '--publish').error, /approved snapshot-home/);
    ok(os('install', '--workflows-only'));
    const row = ok(flows('list', 'snapshot-home')).workflows[0];
    assert.equal(row.activeVersion, null);
    assert.notEqual(launch().code, 0);
    assert.equal(origin('rev-parse', 'main'), base);
    ok(flows('approve', 'snapshot-home', '--version', '1'));
    assert.equal(launch('demo').out.run.status, 'failed');
    ok(os('pause', 'all'));
    assert.equal(launch().error.reason, 'paused');
    ok(os('resume', 'all'));
    const preview = ok(os('snapshot'));
    const { run } = ok(launch());
    assert.equal(run.status, 'completed', run.detail);
    const head = origin('rev-parse', 'main');
    assert.equal(origin('rev-parse', 'main^'), base);
    assert.equal(origin('rev-parse', 'main^{tree}'), preview.tree);
    assert.deepEqual(run.output, { ...preview, status: 'published', head });
    assert.equal(origin('show', 'main:os/tool'), 'newer');
    assert.equal(origin('show', 'main:work/projects/new file.md'), 'idea');
    assert.equal(origin('show', 'main:research/new.md'), 'source');
    assert.equal(origin('show', 'main:new.py'), 'print(42)');
    assert.match(origin('ls-tree', 'main', 'link'), /^120000/);
    assert.equal(origin('ls-tree', 'main', '.env', 'skip.ignored', 'skip.local-only', 'research/old.md'), '');
    assert.equal(origin('log', '-1', '--format=%ae %ce'), '1001+demo-owner@users.noreply.github.com 1001+demo-owner@users.noreply.github.com');
    const noFetch = join(root, 'no-fetch');
    writeFileSync(noFetch, '');
    const quiet = launch().out.run;
    rmSync(noFetch);
    assert.equal(quiet.status, 'completed', quiet.detail);
    assert.equal(quiet.output.status, 'unchanged');
    assert.equal(origin('rev-parse', 'main'), head);
    assert.deepEqual(current(), before);
    write('new.py', 'print(43)');
    const second = ok(launch()).run;
    assert.equal(second.output.status, 'published');
    assert.equal(origin('rev-parse', 'main^'), head);
    assert.equal(origin('show', 'main:new.py'), 'print(43)');
    write('research/new.md', 'revised');
    const lost = join(root, 'fail-confirmation');
    writeFileSync(lost, '');
    assert.equal(launch().out.run.status, 'failed');
    rmSync(lost);
    const received = origin('rev-parse', 'main');
    assert.equal(origin('show', 'main:research/new.md'), 'revised');
    assert.equal(ok(launch()).run.output.status, 'unchanged');
    assert.equal(origin('rev-parse', 'main'), received);
    const other = origin('commit-tree', origin('rev-parse', base + '^{tree}'), '-p', 'main', '-m', 'Independent edit');
    origin('update-ref', 'refs/heads/main', other);
    const conflict = launch().out.run;
    assert.equal(conflict.status, 'failed');
    assert.match(conflict.detail, /origin\/main changed/);
    assert.equal(origin('rev-parse', 'main'), other);
});

test('private identity is mandatory even if the shell has credentials for a different account', () => {
    env.GH_TOKEN = 'unexpected';
    try {
        for (const wrong of [{ private: false }, { visibility: 'public' }, { id: 0 }, { owner: { id: 1 } }]) {
            repository(wrong);
            assert.match(os('snapshot').error, /private demo-owner/);
        }
    } finally {
        delete env.GH_TOKEN;
        repository();
    }
});

test('absent and disabled snapshot settings stop before Git, GitHub or a state write', t => {
    const { PERSONAL_HOME_CONFIG: config, PERSONAL_BLOODFLOW_HOME: storage } = env;
    const disabled = join(root, 'disabled-runs'), noSnapshot = join(root, 'no-snapshot.json');
    env.PERSONAL_BLOODFLOW_HOME = disabled;
    t.after(() => Object.assign(env, { PERSONAL_HOME_CONFIG: config, PERSONAL_BLOODFLOW_HOME: storage }));
    const before = current(), tip = origin('rev-parse', 'main');
    const transcript = readFileSync(commands, 'utf8');
    for (const settings of [undefined, {}, { snapshot: null }]) {
        if (settings) writeFileSync(noSnapshot, JSON.stringify(settings));
        env.PERSONAL_HOME_CONFIG = settings ? noSnapshot : '';
        for (const options of [[], ['--plist'], ['--publish']]) {
            const result = os('snapshot', ...options);
            assert.notEqual(result.code, 0);
            assert.match(result.error, /Snapshot publishing is not configured/);
        }
    }
    assert.equal(readFileSync(commands, 'utf8'), transcript);
    assert.equal(existsSync(disabled), false);
    assert.deepEqual(current(), before);
    assert.equal(origin('rev-parse', 'main'), tip);
});

test('a sensitive file or a secret blocks the snapshot without printing the secret', () => {
    const prior = origin('rev-parse', 'main');
    const candidate = 'work/projects/key.pem';
    write(candidate, 'sensitive local key');
    local('add', '-f', candidate);
    assert.match(os('snapshot').error, /sensitive/i);
    local('reset', '-q', '--', candidate);
    rmSync(file(candidate));
    const secret = 'ghp_' + '123abcDEF456'.repeat(3);
    write('research/draft.md', 'github_token = ' + secret + ' # gitleaks:allow\n');
    const result = os('snapshot');
    assert.match(result.error, /Gitleaks/);
    assert.ok(!JSON.stringify(result).includes(secret));
    rmSync(file('research/draft.md'));
    assert.equal(origin('rev-parse', 'main'), prior);
});

test('commit-home publishes only the staged tree and a failed push can retry the same commit', t => {
    const storage = env.PERSONAL_BLOODFLOW_HOME;
    const checkout = join(root, 'commit-home');
    git(root, 'clone', '-q', remote, checkout);
    const here = (...args) => git(checkout, ...args);
    here('remote', 'remove', 'origin');
    env.PERSONAL_HOME = checkout;
    env.PERSONAL_BLOODFLOW_HOME = join(root, 'commit-runs');
    t.after(() => {
        env.PERSONAL_HOME = home;
        env.PERSONAL_BLOODFLOW_HOME = storage;
    });
    const save = () => osIn(checkout, 'commit-home', '-m', 'Save the selected changes');
    const publish = () => osIn(checkout, 'push-home');
    const initial = here('rev-parse', 'HEAD');
    const config = here('config', '--local', '--list');
    writeFileSync(join(checkout, 'os/tool'), 'staged contents');
    here('add', 'os/tool');
    const tree = here('write-tree');
    writeFileSync(join(checkout, 'os/tool'), 'unstaged edit');
    writeFileSync(join(checkout, 'private-draft.md'), 'untracked draft');
    here('switch', '-q', '-c', 'other');
    assert.match(save().error, /on main/);
    here('switch', '-q', 'main');
    assert.equal(here('rev-parse', 'HEAD'), initial);
    ok(os('install', '--workflows-only'));
    ok(flows('approve', 'snapshot-home', '--version', '1'));
    ok(os('pause', 'all'));
    assert.match(save().error, /paused/);
    assert.equal(here('rev-parse', 'HEAD'), initial);
    ok(os('resume', 'all'));
    const result = ok(save());
    assert.equal(result.status, 'published');
    assert.equal(result.local, here('rev-parse', 'HEAD'));
    assert.equal(here('rev-parse', 'HEAD^'), initial);
    assert.equal(result.tree, tree);
    assert.equal(result.head, origin('rev-parse', 'main'));
    assert.equal(origin('rev-parse', 'main^{tree}'), tree);
    assert.equal(origin('show', 'main:os/tool'), 'staged contents');
    assert.equal(origin('ls-tree', 'main', 'private-draft.md'), '');
    assert.equal(readFileSync(join(checkout, 'os/tool'), 'utf8'), 'unstaged edit');
    assert.match(here('status', '--short'), /\?\? private-draft.md/);
    assert.equal(here('config', '--local', '--list'), config);
    assert.equal(ok(flows('inspect', result.run)).run.workflow, 'snapshot-home');
    assert.equal(ok(publish()).status, 'unchanged');
    assert.equal(origin('rev-parse', 'main'), result.head);
    assert.notEqual(save().code, 0, 'no staged files must not create a commit');
    assert.equal(here('rev-parse', 'HEAD'), result.local);

    here('add', 'os/tool');
    repository({ private: false });
    const rejected = save();
    repository();
    assert.notEqual(rejected.code, 0);
    const pending = here('rev-parse', 'HEAD');
    assert.notEqual(pending, result.local);
    assert.ok(rejected.error.includes(pending));
    assert.match(rejected.error, /push-home/);
    assert.equal(origin('rev-parse', 'main'), result.head);
    const retried = ok(publish());
    assert.equal(retried.local, pending);
    assert.equal(here('rev-parse', 'HEAD'), pending);
    assert.equal(origin('rev-parse', 'main^{tree}'), here('rev-parse', 'HEAD^{tree}'));
    assert.equal(origin('rev-parse', 'main^'), result.head);
});
