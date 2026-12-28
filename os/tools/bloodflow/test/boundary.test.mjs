import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkout, env, first, flows, git, github, os, osWith, pullRequest, root, settings } from './world.mjs';

test('credentialed wrappers reject a different repository, host or checkout', () => {
    for (const args of [
        ['gh', 'demo', 'pr', 'list', '-R', 'other/repo'],
        ['gh', 'demo', 'pr', 'list', '--repo=another/project'],
        ['gh', 'demo', 'pr', 'view', 'https://github.com/other/repo/pull/4'],
        ['gh', 'demo', 'api', 'repos/other/repo'],
        ['gh', 'demo', 'auth', 'token'],
        ['git', 'demo', '-C', root, 'rev-parse', '--show-toplevel'],
        ['git', 'demo', 'fetch', 'https://github.com/other/repo.git'],
        ['git', 'demo', 'push', 'elsewhere', 'main'],
    ]) assert.match(os(...args).error, /registered|override|account/, args.join(' '));
    const copy = join(root, 'copy');
    git(root, 'init', '--quiet', copy);
    git(copy, 'remote', 'add', 'origin', 'ssh://git@github.com:22/Acme-Corp/project');
    assert.notEqual(os('add', copy).code, 0);
    git(checkout, 'remote', 'set-url', 'origin', 'https://elsewhere.invalid/personal/project');
    settings({ repo: '', account: '' });
    assert.match(os('project', 'demo').error, /origin/);
    git(checkout, 'remote', 'set-url', 'origin', 'https://github.com/me/demo.git');
    settings();
});

test('an inherited host or token cannot choose the login. A review thread must be in the project', () => {
    const previous = { GH_TOKEN: env.GH_TOKEN, GH_HOST: env.GH_HOST };
    env.GH_TOKEN = 'placeholder';
    env.GH_HOST = 'another.invalid';
    try {
        const { number } = pullRequest('talk', { 'app.txt': 'change\n' }, { threads: [
            { id: 'elsewhere', repository: 'other/repo', isResolved: false, path: 'app.txt', line: 1, comments: [] },
        ] });
        assert.equal(os('pr', 'demo', String(number)).out.number, number);
        assert.match(osWith('No', 'reply', 'demo', 'elsewhere', 'marker', '--resolve').error, /repository/);
        assert.deepEqual(github().log, []);
    } finally {
        for (const [key, value] of Object.entries(previous)) value === undefined ? delete env[key] : env[key] = value;
    }
});

test('an empty token must stop before falling back to the active account', () => {
    env.NO_PERSONAL_LOGIN = '1';
    try {
        assert.match(os('gh', 'demo', 'pr', 'list').error, /No token/);
    } finally {
        delete env.NO_PERSONAL_LOGIN;
    }
});

test('a project named all cannot shadow the global pause command', () => {
    assert.match(os('create', 'all').error, /reserved/);
});

test('an alternate personal store must not open a work database, even through a link', () => {
    const previous = { HOME: env.HOME, PERSONAL_BLOODFLOW_HOME: env.PERSONAL_BLOODFLOW_HOME };
    const work = join(root, '.bloodflow');
    mkdirSync(work);
    const link = join(root, 'linked');
    symlinkSync(work, link);
    env.HOME = root;
    env.PERSONAL_BLOODFLOW_HOME = link;
    try {
        assert.notEqual(os('status').code, 0);
        assert.notEqual(flows('list').code, 0);
        assert.equal(existsSync(join(work, 'bloodflow.sqlite')), false);
    } finally {
        Object.assign(env, previous);
    }
});

test('a personal task file cannot point through a link to a work folder', () => {
    const previous = env.HOME;
    env.HOME = root;
    try {
        const folder = join(root, 'Dev', 'work-corp');
        mkdirSync(folder, { recursive: true });
        const file = join(root, 'brief.md');
        writeFileSync(join(folder, 'task.md'), 'Work');
        symlinkSync(join(folder, 'task.md'), file);
        assert.match(os('task', 'add', 'demo', '--title', 'Edit', '--task', file, '--done', 'Test').error, /work folder/);
    } finally {
        env.HOME = previous;
    }
});

test('a task file outside named work directories still follows the owner of its checkout', () => {
    const other = join(root, 'work-checkout');
    git(root, 'init', '--quiet', other);
    git(other, 'remote', 'add', 'origin', 'git@github.com:Acme-Corp/private.git');
    const file = join(other, 'request.md');
    writeFileSync(file, 'Work');
    const add = () => os('task', 'add', 'demo', '--task', file, '--done', 'Test', '--title', 'Test');
    assert.match(add().error, /work repository/);
    git(other, 'remote', 'set-url', 'origin', 'ssh://git@github.com:22/work-bot/private.git');
    assert.match(add().error, /work repository/);
});

test('a protected push has to use valid object IDs and a branch', () => {
    for (const branch of ['refs/heads/main', 'main:other', '--delete']) {
        assert.match(os('push', '--', 'demo', checkout, branch, '', first).error, /branch name/);
    }
    assert.match(os('push', 'demo', checkout, 'feature', '', 'HEAD').error, /commit ID/);
});

test('a project with full scope still rejects an unknown permission mode', () => {
    // The Python launcher calls this internal command before a protected action.
    const cli = fileURLToPath(new URL('../../home/cli.mjs', import.meta.url));
    const guard = mode => spawnSync(process.execPath, [cli, 'guard', 'demo', mode], { env, encoding: 'utf8' });
    assert.equal(guard('write').status, 0);
    const result = guard('writ');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /unknown.*(input|mode)/i);
});

test('review-needed stays read-only when no database exists and rejects invalid arguments', () => {
    const cli = fileURLToPath(new URL('../../home/cli.mjs', import.meta.url));
    const freshHome = join(root, 'empty-review-db');
    mkdirSync(freshHome, { recursive: true });
    const run = (...args) => spawnSync(process.execPath, [cli, 'review-needed', '--', ...args],
        { env: { ...env, PERSONAL_BLOODFLOW_HOME: freshHome }, encoding: 'utf8' });
    const clean = run('demo', '1', first);
    assert.equal(clean.status, 0, clean.stderr);
    assert.equal(clean.stdout.trim(), 'false');
    assert.equal(existsSync(join(freshHome, 'bloodflow.sqlite')), false);
    assert.notEqual(run('demo', '0', first).status, 0);
    assert.notEqual(run('demo', 'abc', first).status, 0);
});
