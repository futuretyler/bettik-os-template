import assert from 'node:assert/strict';
import { closeSync, existsSync, linkSync, mkdirSync, openSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { checkout, env, git, os, project, root, settings } from './world.mjs';

const fleet = join(env.PERSONAL_HOME, 'fleet');
const local = join(fleet, 'local.json');

test('preflight reads this Mac’s limits and signals when a build should wait', t => {
    t.after(() => rmSync(local, { force: true }));
    const initial = os('machine', 'preflight', '--json');
    assert.equal(initial.code, initial.out.state === 'stop' ? 1 : 0, initial.error);
    assert.deepEqual(initial.out.limits, { warnFreeGiB: 30, stopFreeGiB: 10, maxWorkers: 2 });
    const { availableBytes, totalBytes } = initial.out.disk;
    assert.ok(availableBytes >= 0 && availableBytes <= totalBytes && totalBytes > 0);
    const aboveCapacity = Math.ceil(totalBytes / 2 ** 30) + 1;
    mkdirSync(fleet, { recursive: true });
    writeFileSync(local, JSON.stringify({ stopFreeGiB: aboveCapacity, warnFreeGiB: aboveCapacity + 1 }));
    const blocked = os('machine', 'preflight', 'demo', '--json');
    assert.equal(blocked.code, 1, blocked.error);
    assert.equal(blocked.out.state, 'stop');
    assert.equal(blocked.out.workers, 0);
    assert.equal(blocked.out.limits.maxWorkers, 2);
    assert.match(blocked.out.reasons.join(' '), /disk/i);
    assert.equal(os('machine', '--json').code, 0, 'status remains available when a build should wait');
});

function file(path, contents = 'x') {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
}

test('audit ranks personal rebuilds once and protects tracked files without entering other checkouts or links', t => {
    const folder = join(checkout, 'examples');
    t.after(() => {
        git(checkout, 'reset', '--quiet', '--', 'examples');
        rmSync(folder, { recursive: true, force: true });
    });
    file(join(folder, '.gitignore'), '.next/\nnode_modules/\n.npm/\nbuild/\n');
    file(join(folder, 'my app/.next/cache/data'), Buffer.alloc(128 * 1024, 1));
    file(join(folder, 'node_modules/pkg/dist/data'), Buffer.alloc(32 * 1024, 2));
    file(join(folder, '.npm/_cacache/file'));
    file(join(folder, 'build/source'));
    git(checkout, 'add', '-f', 'examples/build/source');
    file(join(folder, 'nested/.git/config'));
    file(join(folder, 'nested/dist/leak'));
    file(join(root, 'unregistered/target/file'));
    symlinkSync(join(root, 'unregistered'), join(folder, '.venv'));
    const index = join(checkout, '.git/index');
    const before = statSync(index).mtimeMs;
    const { code, out, error } = os('machine', 'audit', '--json');
    assert.equal(code, 0, error);
    assert.deepEqual(out.repositories, ['demo']);
    assert.deepEqual(out.entries.map(row => row.path).sort(), [
        'examples/.npm/_cacache', 'examples/build', 'examples/my app/.next', 'examples/node_modules',
    ]);
    assert.equal(out.entries[0].path, 'examples/my app/.next');
    assert.ok(out.entries[0].allocatedBytes >= 128 * 1024);
    assert.equal(out.entries[0].kind, 'build');
    assert.equal(out.entries[0].canPreview, false);
    assert.equal(out.entries.find(row => row.path.endsWith('_cacache')).canPreview, true);
    assert.equal(out.entries.find(row => row.path.endsWith('node_modules')).kind, 'dependencies');
    assert.equal(out.entries.find(row => row.path.endsWith('_cacache')).kind, 'cache');
    assert.match(out.entries.find(row => row.path === 'examples/build').protection, /tracked/);
    assert.equal(statSync(index).mtimeMs, before);
    assert.equal(readFileSync(join(folder, 'build/source'), 'utf8'), 'x');
    assert.equal(existsSync(join(folder, 'my app/.next/cache/data')), true);
});

test('audit rejects a redirected registration and cannot lose tracked files to a different Git index', t => {
    const record = join(project, 'checkout');
    const redirected = join(root, 'redirected');
    const folder = join(checkout, 'safeguards');
    t.after(() => {
        delete env.GIT_INDEX_FILE;
        writeFileSync(record, checkout + '\n');
        git(checkout, 'reset', '--quiet', '--', 'safeguards');
        rmSync(folder, { recursive: true, force: true });
    });
    symlinkSync(checkout, redirected);
    writeFileSync(record, redirected + '\n');
    assert.notEqual(os('machine', 'audit', 'demo', '--json').code, 0);
    writeFileSync(record, checkout + '\n');
    file(join(folder, '.gitignore'), '.pytest_cache/\n.mypy_cache/\n.ruff_cache/\n');
    file(join(folder, '.pytest_cache/source'));
    git(checkout, 'add', '-f', 'safeguards/.pytest_cache/source');
    file(join(folder, '.mypy_cache/data'));
    linkSync(join(folder, '.mypy_cache/data'), join(folder, 'peer'));
    file(join(folder, '.ruff_cache/.env'));
    env.GIT_INDEX_FILE = join(root, 'other-index');
    const { out, code, error } = os('machine', 'audit', 'demo', '--json');
    assert.equal(code, 0, error);
    const find = suffix => out.entries.find(row => row.path.endsWith(suffix));
    assert.match(find('.pytest_cache').protection, /tracked/);
    assert.equal(find('.mypy_cache').allocatedBytes, 0);
    assert.ok(out.entries.every(row => row.protection && !row.canPreview));
    assert.match(os('machine', 'clean', 'demo', 'safeguards/.pytest_cache').error, /tracked/);
});

test('audit accepts only registered personal checkouts, including named repositories', t => {
    const other = join(root, 'prints');
    git(root, 'init', '--quiet', other);
    assert.equal(os('create', 'art').code, 0);
    assert.equal(os('add', other, '--project', 'art', '--name', 'shop').code, 0);
    t.after(() => {
        settings();
        rmSync(join(env.PERSONAL_HOME, 'work/projects/art'), { recursive: true });
    });
    file(join(other, 'target/debug/result'));
    const result = os('machine', 'audit', 'art:shop', '--json');
    assert.equal(result.code, 0, result.error);
    assert.deepEqual(result.out.repositories, ['art:shop']);
    assert.equal(result.out.entries[0].path, 'target');
    assert.match(result.out.entries[0].protection, /ignored/);
    assert.notEqual(os('machine', 'audit', 'art').code, 0, 'notes alone grant no access');
    assert.notEqual(os('machine', 'audit', other).code, 0, 'no arbitrary paths');
    settings({ repo: 'somebody/other' });
    assert.notEqual(os('machine', 'audit', 'demo').code, 0);
    const partial = os('machine', 'audit', '--json');
    assert.deepEqual(partial.out.repositories, ['art:shop']);
    assert.ok(partial.out.warnings.some(message => message.includes('demo')));
});

test('old managed worktrees are review hints only, limited to the selected Git project', t => {
    const managed = join(env.PERSONAL_BLOODFLOW_HOME, 'worktrees');
    const old = join(managed, 'demo-old');
    const fresh = join(managed, 'demo-fresh');
    const outside = join(root, 'other-worktree');
    const previous = new Date(Date.now() - 8 * 86400_000);
    for (const folder of [old, fresh, outside]) {
        git(checkout, 'worktree', 'add', '--quiet', '--detach', folder, 'HEAD');
        t.after(() => git(checkout, 'worktree', 'remove', '--force', folder));
        if (folder !== fresh) utimesSync(folder, previous, previous);
    }
    mkdirSync(join(managed, 'unregistered'));
    utimesSync(join(managed, 'unregistered'), previous, previous);
    const { out, code, error } = os('machine', 'audit', 'demo', '--json');
    assert.equal(code, 0, error);
    assert.deepEqual(out.worktrees.map(row => row.path), [old]);
    assert.equal(out.worktrees[0].target, 'demo');
    assert.ok(out.worktrees[0].ageDays >= 7);
    assert.ok(existsSync(join(old, '.git')));
});

test('cleanup previews one ignored cache, rechecks the reviewed files and honors project pauses', { skip: process.platform !== 'darwin' }, t => {
    const folder = join(checkout, 'tools');
    const path = 'tools/.pytest_cache', item = join(checkout, path, 'v/cache/nodeids');
    const command = (...extra) => os('machine', 'clean', 'demo', path, '--json', ...extra);
    file(join(folder, '.gitignore'), '.pytest_cache/\n');
    file(item, 'old');
    t.after(() => rmSync(folder, { force: true, recursive: true }));
    const preview = command();
    assert.equal(preview.code, 0, preview.error);
    assert.equal(preview.out.removed, false);
    assert.equal(readFileSync(item, 'utf8'), 'old');
    assert.match(preview.out.confirm, /^[0-9a-f]{16}$/);
    file(item, 'new');
    assert.match(command('--confirm', preview.out.confirm).error, /changed|preview/i);
    const { confirm } = command().out;
    const held = openSync(item, 'r');
    try {
        assert.match(command('--confirm', confirm).error, /in use/);
    } finally {
        closeSync(held);
    }
    // A server may have closed every file while still serving this project.
    const original = process.cwd();
    try {
        process.chdir(folder);
        assert.match(command('--confirm', confirm).error, /in use/);
    } finally {
        process.chdir(original);
    }
    assert.equal(os('pause', 'demo').code, 0);
    try {
        assert.match(command('--confirm', confirm).error, /paused/);
        assert.equal(readFileSync(item, 'utf8'), 'new');
    } finally {
        assert.equal(os('resume', 'demo').code, 0);
    }
    const approved = command('--confirm', confirm);
    assert.equal(approved.code, 0, approved.error);
    assert.equal(approved.out.removed, true);
    assert.equal(existsSync(join(checkout, path)), false);
    assert.equal(readFileSync(join(folder, '.gitignore'), 'utf8'), '.pytest_cache/\n');
});

test('cleanup refuses links, tracked or private data, nested repositories, broad paths and dependency trees', t => {
    const folder = join(checkout, 'protected');
    t.after(() => {
        git(checkout, 'reset', '--quiet', '--', 'protected');
        rmSync(folder, { force: true, recursive: true });
    });
    file(join(folder, '.gitignore'), '.pytest_cache/\n.ruff_cache/\nnode_modules/\n.mypy_cache/\n');
    file(join(folder, '.pytest_cache/data'));
    git(checkout, 'add', '-f', 'protected/.pytest_cache/data');
    file(join(folder, '.ruff_cache/.env.local'), 'private-data');
    file(join(folder, 'another/.ruff_cache/pyproject.toml'));
    file(join(folder, 'node_modules/module/index.js'));
    file(join(folder, 'nested/.git/config'));
    file(join(folder, 'nested/.pytest_cache/data'));
    symlinkSync(root, join(folder, 'escape'));
    symlinkSync(root, join(folder, '.mypy_cache'));
    file(join(folder, 'other/.pytest_cache/data'));
    symlinkSync(root, join(folder, 'other/.pytest_cache/link'));
    for (const path of ['.', '.git', '../.pytest_cache', root, 'protected/.pytest_cache', 'protected/.ruff_cache',
        'protected/.mypy_cache', 'protected/node_modules', 'protected/escape/.pytest_cache', 'protected/other/.pytest_cache',
        'protected/nested/.pytest_cache', 'protected/another/.ruff_cache']) {
        const result = os('machine', 'clean', 'demo', path, '--json');
        assert.notEqual(result.code, 0, path);
        assert.doesNotMatch(result.error, /private-data|Traceback/);
    }
    assert.equal(readFileSync(join(folder, '.pytest_cache/data'), 'utf8'), 'x');
    assert.equal(readFileSync(join(folder, '.ruff_cache/.env.local'), 'utf8'), 'private-data');
});

test('the full Mac sample reports swap activity and ranks processes without names or arguments', { skip: process.platform !== 'darwin' }, () => {
    const { code, out, error } = os('machine', 'status', '--json');
    assert.equal(code, 0, error);
    assert.ok(out.memory.physicalBytes > 0);
    assert.ok(out.memory.swapUsedBytes >= 0 && out.memory.swapUsedBytes !== null);
    assert.ok(out.memory.sampleSeconds > 0);
    assert.ok(Number.isFinite(out.memory.swapOutBytes) && Number.isFinite(out.memory.swapInBytes));
    for (const column of ['cpuPercent', 'residentBytes']) {
        const rows = out.processes[column];
        assert.ok(rows.length > 0 && rows.length <= 3);
        for (const [i, row] of rows.entries()) {
            assert.deepEqual(Object.keys(row).sort(), ['cpuPercent', 'pid', 'residentBytes']);
            assert.ok(row.pid > 0 && row[column] >= 0);
            if (i) assert.ok(rows[i - 1][column] >= row[column]);
        }
    }
    assert.ok(!('processes' in os('machine', 'preflight', '--json').out));
});

test('local policy warns early, rejects broken settings and never reads a linked override', t => {
    mkdirSync(fleet, { recursive: true });
    t.after(() => rmSync(local, { force: true }));
    writeFileSync(local, JSON.stringify({ warnFreeGiB: 1_000_000, stopFreeGiB: 1, maxWorkers: 4 }));
    const warning = os('machine', 'preflight', '--json').out;
    if (warning.memory.pressure !== 'critical' && warning.disk.availableBytes >= 2 ** 30) {
        assert.equal(warning.state, 'caution');
        assert.equal(warning.workers, 1);
    }
    for (const bad of [{ stopFreeGiB: 35 }, { maxWorkers: false }, { maxWorkers: -1 }, { extra: 'sensitive' }]) {
        writeFileSync(local, JSON.stringify(bad));
        const failed = os('machine', 'preflight');
        assert.notEqual(failed.code, 0);
        assert.doesNotMatch(failed.error, /sensitive/);
    }
    rmSync(local);
    symlinkSync('defaults.json', local);
    assert.match(os('machine', 'preflight').error, /link/);
});
