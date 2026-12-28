import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkout, commit, env, git, os, osIn, project, root } from './world.mjs';

const setup = (...args) => osIn(env.PERSONAL_HOME, 'setup', ...args);
const brief = ['--goal', 'Print a sample', '--done', 'Two proofs match', '--state', 'Paper chosen',
    '--next', 'Print two proofs', '--next', 'Compare them'];
const folder = name => join(env.PERSONAL_HOME, 'work/projects', name);
const notes = name => ['project', 'punchlist', 'log'].map(file => readFileSync(join(folder(name), file + '.md'), 'utf8'));
function ok(result) {
    assert.equal(result.code, 0, result.error);
    return result.out;
}
function repo(name) {
    const path = join(root, name);
    git(root, 'init', '--quiet', path);
    commit(path, { 'notes.md': name });
    return path;
}

test('setup needs a home thread and a concrete brief before it creates anything', () => {
    env.T3CODE_THREAD_ID = '';
    assert.match(setup('no-thread', ...brief).error, /T3/);
    env.T3CODE_THREAD_ID = ' padded ';
    assert.match(setup('padded', ...brief).error, /T3/);
    env.T3CODE_THREAD_ID = 'wrong-place';
    assert.match(osIn(checkout, 'setup', 'outside', ...brief).error, /bettik-os/);
    assert.match(setup('incomplete', '--goal', 'Get started').error, /--done/);
    assert.match(setup('blank', ...brief, '--next', '  ').error, /--next/);
    assert.deepEqual(ok(os('list', '--json')).map(p => p.name), ['demo']);
});

test('a notes-only project has a durable owner and a real first punchlist, without starting work', () => {
    env.T3CODE_THREAD_ID = 'paper-thread';
    const preview = ok(setup('paper', '--preview'));
    assert.equal(preview.exists, false);
    assert.deepEqual(preview.repositories, []);
    assert.equal(existsSync(folder('paper')), false);
    ok(setup('paper', ...brief));
    const [page, list, log] = notes('paper');
    assert.match(page, /Print a sample/);
    assert.match(page, /Paper chosen/);
    assert.match(page, /Two proofs match/);
    assert.match(list, /- \[ \] Print two proofs\n- \[ \] Compare them/);
    assert.match(log, /\d{4}-\d{2}-\d{2}.*Paper chosen/s);
    const before = ok(os('status', 'paper', '--json'));
    assert.equal(before.projects[0].owner, 'paper-thread');
    assert.deepEqual([before.runs, before.tasks], [[], []]);
    appendFileSync(join(folder('paper'), 'punchlist.md'), '\nKeep this edit.\n');
    const changed = notes('paper');
    ok(setup('paper', ...brief));
    assert.deepEqual(notes('paper'), changed);
    assert.deepEqual(ok(os('status', 'paper', '--json')).history, before.history);
    assert.match(setup('another', ...brief).error, /paper/);
    assert.equal(existsSync(folder('another')), false);
    env.T3CODE_THREAD_ID = 'second-thread';
    assert.match(setup('paper', ...brief).error, /paper-thread/);
    assert.deepEqual(notes('paper'), changed);
    env.T3CODE_THREAD_ID = 'paper-thread';
    ok(os('handoff', 'paper', 'second-thread', '--note', 'First proof complete.'));
    env.T3CODE_THREAD_ID = 'second-thread';
    ok(setup('paper'));
    assert.equal(ok(os('status', 'paper', '--json')).projects[0].handoff, 'First proof complete.');
    assert.deepEqual(notes('paper'), changed);
});

test('preview checks selected Git repositories and setup registers them once in the shared project', () => {
    env.T3CODE_THREAD_ID = 'design-thread';
    const front = repo('Paper Shop'), back = repo('Press');
    appendFileSync(join(front, 'notes.md'), 'Uncommitted proof');
    const requests = ['--repo', 'shop', front, '--repo', 'press', back];
    const t3 = join(root, 'fake-t3'), calls = join(root, 'registrations');
    writeFileSync(t3, '#!/bin/sh\nprintf "%s\\n" "$*" >> "$WORLD/registrations"\n', { mode: 0o755 });
    env.T3CODE_CLI_PATH = t3;
    const preview = ok(setup('design', '--preview', ...requests));
    assert.equal(existsSync(calls), false);
    assert.equal(existsSync(folder('design')), false);
    const shop = preview.repositories.find(item => item.name === 'design:shop');
    assert.equal(shop.checkout, front);
    assert.match(shop.status, /notes.md/);
    assert.equal(shop.head, git(front, 'rev-parse', 'HEAD'));
    ok(setup('design', ...brief, ...requests));
    ok(setup('design', ...brief, ...requests));
    assert.equal(ok(os('project', 'design:shop')).folder, folder('design'));
    assert.equal(ok(os('project', 'design:press')).folder, folder('design'));
    assert.equal(ok(os('locate', front)).name, 'design:shop');
    assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n').sort(), [front, back].map(path => 'project add ' + path).sort());
    assert.match(git(front, 'status', '--short'), /notes.md/);
    assert.equal(ok(setup('design', '--preview')).repositories.length, 2);
    assert.equal(ok(os('status', 'design', '--json')).projects[0].owner, 'design-thread');
    env.T3CODE_THREAD_ID = 'unrelated';
    const other = repo('Other');
    assert.match(setup('design', '--repo', 'new', other).error, /design-thread/);
    assert.match(os('add', other, '--project', 'design', '--name', 'new').error, /design-thread/);
    assert.equal(existsSync(join(folder('design'), 'repos/new')), false);
});

test('a conflicting or work checkout prevents the whole setup before registration', () => {
    env.T3CODE_THREAD_ID = 'safety-thread';
    const local = repo('Allowed'), work = repo('Other workspace');
    git(work, 'remote', 'add', 'origin', 'git@github.com:Acme-Corp/private.git');
    const start = (...rest) => setup('mixed', ...brief, '--repo', 'first', local, ...rest);
    assert.match(start('--repo', 'second', work).error, /work repository/);
    assert.match(start('--repo', 'second', checkout).error, /demo/);
    assert.match(start('--repo', 'first', work).error, /first/);
    assert.match(start('--repo', 'twice', local).error, /duplicate|already/i);
    assert.equal(existsSync(folder('mixed')), false);
    assert.match(setup('../escape', ...brief).error, /names/);
    assert.equal(ok(os('status', 'demo', '--json')).projects[0].owner, null);
});

test('a lost T3 registration can be repaired without duplicating the project or replacing its notes', () => {
    env.T3CODE_THREAD_ID = 'retry-thread';
    const dir = join(root, 'New Shop');
    git(root, 'init', '--quiet', dir);
    git(dir, 'remote', 'add', 'origin', 'git@github.com:me/Demo.git');
    const args = ['shop', '--repo', 'app', dir];
    assert.equal(ok(setup(...args, '--preview')).repositories[0].head, null);
    env.T3CODE_CLI_PATH = '/usr/bin/false';
    assert.match(ok(setup(...args, ...brief)), /T3 Code did not take/);
    const saved = notes('shop');
    const helper = 'credential.https://github.com.helper';
    git(dir, 'config', '--unset-all', helper);
    assert.match(os('doctor').error, /does not use the login/);
    const t3 = join(root, 'reconnect-t3');
    writeFileSync(t3, '#!/bin/sh\nprintf "%s\\n" "$*" > "$WORLD/repaired"\n', { mode: 0o755 });
    env.T3CODE_CLI_PATH = t3;
    ok(os('add', dir, '--project', 'shop', '--name', 'app'));
    assert.equal(readFileSync(join(root, 'repaired'), 'utf8').trim(), 'project add ' + dir);
    assert.match(git(dir, 'config', '--local', '--get-all', helper), /--user me/);
    assert.deepEqual(notes('shop'), saved);
    assert.equal(ok(os('status', 'shop', '--json')).projects[0].repositories.length, 1);
});

test('an existing project keeps its notes and a linked note cannot become the handoff destination', () => {
    env.T3CODE_THREAD_ID = 'adopt';
    const old = notes('demo');
    ok(setup('demo'));
    assert.deepEqual(notes('demo'), old);
    assert.equal(ok(os('status', 'demo', '--json')).projects[0].owner, 'adopt');
    env.T3CODE_THREAD_ID = 'bad-link';
    ok(os('create', 'unsafe'));
    const path = join(folder('unsafe'), 'log.md');
    renameSync(path, path + '.old');
    symlinkSync(join(project, 'log.md'), path);
    assert.notEqual(setup('unsafe').code, 0);
    assert.equal(ok(os('status', 'unsafe', '--json')).projects[0].owner, null);
});
