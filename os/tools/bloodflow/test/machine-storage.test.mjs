import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import {
    closeSync, existsSync, linkSync, lutimesSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync,
    statSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { env, os, root } from './world.mjs';

// A relocated home must not inspect the operator's system-wide temp or simulator roots.
const launcher = fileURLToPath(new URL('../../../bin/os', import.meta.url));
const saved = join(env.PERSONAL_BLOODFLOW_HOME, 'machine-history.json');
let user;
beforeEach(() => {
    user = mkdtempSync(join(root, 'local user-'));
    env.HOME = user;
    rmSync(saved, { force: true });
});
const mac = (...args) => os('machine', ...args, '--json');
function file(name, bytes = 8_192) {
    const path = join(user, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, Buffer.alloc(bytes, 1));
    return path;
}

test('history is read-only, with one private sample per local day and growth ranked in bytes', () => {
    file('.cache/blood/obj/private-name');
    const empty = mac('history');
    assert.equal(empty.code, 0, empty.error);
    assert.deepEqual(empty.out.samples, []);
    assert.equal(existsSync(saved), false);
    const first = mac('record');
    assert.equal(first.code, 0, first.error);
    assert.equal(first.out.recorded, true);
    const [sample] = first.out.samples;
    assert.match(sample.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(sample.availableBytes > 0);
    assert.ok(sample.sizes.blood > 0);
    assert.equal(sample.sizes.npx, 0);
    assert.equal(statSync(saved).mode & 0o077, 0);
    const contents = readFileSync(saved, 'utf8');
    assert.doesNotMatch(contents, /local user|private-name|\/Users\/|sessionId/);
    file('.cache/blood/obj/second', 262_144);
    file('.npm/_npx/0123456789abcdef/node_modules/example/index.js');
    assert.equal(mac('record').out.recorded, false);
    assert.equal(readFileSync(saved, 'utf8'), contents);

    const yesterday = new Date(sample.date);
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    writeFileSync(saved, contents.replace(sample.date, yesterday.toISOString().slice(0, 10)));
    const second = mac('record');
    assert.equal(second.code, 0, second.error);
    const history = mac('history');
    assert.equal(history.out.samples.length, 2);
    assert.deepEqual(history.out.changes.map(row => row.category), ['blood', 'npx']);
    assert.equal(history.out.changes[0].changeBytes, history.out.samples[1].sizes.blood - sample.sizes.blood);
    assert.match(os('machine', 'history').out, /Blood/);
    assert.notEqual(mac('history', '/tmp').code, 0);
});

test('concurrent checks retain just one new sample and the previous 29 days', async () => {
    const days = Array.from({ length: 30 }, (_, i) => ({
        date: '2020-06-' + String(i + 1).padStart(2, '0'), availableBytes: i, sizes: { npx: 0 },
    }));
    writeFileSync(saved, JSON.stringify(days));
    const record = async () => {
        const { stdout } = await promisify(execFile)(launcher, ['machine', 'record', '--json'], { env });
        return JSON.parse(stdout);
    };
    const results = await Promise.all([record(), record()]);
    assert.equal(results.filter(result => result.recorded).length, 1);
    const { samples } = mac('history').out;
    assert.deepEqual(samples.slice(0, -1), days.slice(1));
    assert.ok(results.every(row => JSON.stringify(row.samples) === JSON.stringify(samples)));
});

test('history refuses linked or malformed state, incomplete scans and paused writes fail safely', () => {
    const outside = file('not-history', 128);
    symlinkSync(outside, saved);
    assert.notEqual(mac('record').code, 0);
    assert.equal(statSync(outside).size, 128);
    rmSync(saved);
    const corrupt = '[{"date":"bad","sizes":{"private-name":99}}]';
    writeFileSync(saved, corrupt);
    for (const cmd of ['history', 'record']) {
        const result = mac(cmd);
        assert.notEqual(result.code, 0);
        assert.doesNotMatch(result.error, /private-name|Traceback/);
        assert.equal(readFileSync(saved, 'utf8'), corrupt);
    }
    rmSync(saved);
    assert.equal(os('pause', 'all').code, 0);
    try {
        assert.match(mac('record').error, /paused/);
        assert.equal(existsSync(saved), false);
    } finally {
        assert.equal(os('resume', 'all').code, 0);
    }
    mkdirSync(join(user, '.cache'));
    symlinkSync(dirname(outside), join(user, '.cache/uv'));
    const recorded = mac('record');
    assert.equal(recorded.code, 0, recorded.error);
    assert.equal(recorded.out.samples[0].sizes.uv, null);
    assert.match(os('machine', 'history').out, /incomplete scan.*uv/i);
});

test('history distinguishes free space changes from incomplete or unchanged categories', () => {
    writeFileSync(saved, JSON.stringify([
        { date: '2026-01-01', availableBytes: 16_777_216, sizes: { uv: null, brew: 8_192, npx: 0 } },
        { date: '2026-01-04', availableBytes: 12_582_912, sizes: { uv: 8_192, brew: 8_192, npx: null } },
    ]));
    assert.deepEqual(mac('history').out.changes, []);
    const report = os('machine', 'history').out;
    assert.match(report, /free space.*-4\.0 MiB/i);
    assert.match(report, /incomplete scan.*2026-01-01.*uv/i);
    assert.match(report, /incomplete scan.*2026-01-04.*npx/i);
});

function age(path, days) {
    const when = new Date(Date.now() - days * 86_400_000);
    utimesSync(path, when, when);
}

test('shared downloads include only old Homebrew artifacts and never expose package names', () => {
    const base = 'Library/Caches/Homebrew/downloads/';
    const download = key => file(base + key.repeat(64) + '--private-name.tar.gz');
    const old = download('d');
    age(old, 121);
    age(download('f'), 119);
    age(file(base + 'unknown-file'), 180);
    age(file(base + 'e'.repeat(64) + '--partial.incomplete'), 180);
    const shared = download('a');
    linkSync(shared, join(user, 'second-link'));
    age(shared, 140);
    symlinkSync(old, join(user, base + 'b'.repeat(64) + '--link'));
    const result = mac('stale');
    assert.equal(result.code, 0, result.error);
    const downloads = result.out.entries.filter(r => r.category === 'brew');
    assert.equal(downloads.length, 1);
    assert.ok(downloads[0].allocatedBytes > 0);
    assert.ok(downloads[0].ageDays >= 120);
    assert.doesNotMatch(JSON.stringify(downloads), /private-name|unknown-file/);
    assert.ok(existsSync(old) && existsSync(shared));
});

test('stale review checks nested activity, protects active work and excludes arbitrary locations', () => {
    const cache = join(user, '.npm/_npx');
    function npx(key, days) {
        const base = '.npm/_npx/' + key;
        const child = file(base + '/node_modules/pkg/tool.js');
        const manifest = file(base + '/package.json');
        for (const p of [child, dirname(child), dirname(dirname(child)), manifest, dirname(manifest)]) age(p, days);
        return child;
    }
    const old = npx('aaaaaaaaaaaaaaaa', 45);
    const fresh = npx('bbbbbbbbbbbbbbbb', 45);
    writeFileSync(fresh, 'changed');
    npx('cccccccccccccccc', 10);
    npx('not-a-cache-key', 45);
    symlinkSync(dirname(old), join(cache, 'dddddddddddddddd'));
    npx('eeeeeeeeeeeeeeee', 45);
    const redirected = join(cache, 'eeeeeeeeeeeeeeee');
    const manifest = join(redirected, 'package.json');
    rmSync(manifest);
    symlinkSync(file('elsewhere/package.json'), manifest);
    lutimesSync(manifest, 1, 1);
    age(redirected, 45);
    const scratch = file('.codex/.tmp/git-aabbcc/edited-output');
    age(scratch, 4);
    age(dirname(scratch), 4);
    const tracked = file('.codex/.tmp/git-ddeeff/.git/HEAD');
    for (const path of [tracked, dirname(tracked), dirname(dirname(tracked))]) age(path, 6);
    file('.codex/sessions/permanent/session.jsonl');
    const result = mac('stale');
    assert.equal(result.code, 0, result.error);
    const { entries } = result.out;
    assert.equal(entries.filter(r => r.category === 'npx').length, 1);
    const idle = entries.find(r => r.category === 'npx');
    assert.equal(idle.key, 'aaaaaaaaaaaaaaaa');
    assert.ok(idle.allocatedBytes > 0);
    assert.ok(idle.ageDays >= 44);
    assert.equal(entries.filter(r => r.category === 'codexTemp').length, 2);
    assert.ok(entries.some(r => /repository/i.test(r.protection)));
    assert.doesNotMatch(JSON.stringify(result.out), /edited-output|private-name|not-a-cache-key|session.jsonl/);
    if (process.platform === 'darwin') {
        assert.equal(idle.protection, null);
        const handle = openSync(old, 'r');
        try {
            const held = mac('stale');
            assert.match(held.out.entries.find(r => r.category === 'npx').protection, /in use/);
        } finally {
            closeSync(handle);
        }
    }
    assert.notEqual(mac('stale', '--confirm', 'anything').code, 0);
    assert.notEqual(mac('stale', cache).code, 0);
    assert.ok(existsSync(old) && existsSync(scratch) && existsSync(tracked));
});

test('keep bare Git metadata, private files and links out of scratch suggestions, skip empty trees', () => {
    const base = '.codex/.tmp/';
    for (const member of ['git-bare/HEAD', 'git-bare/refs/ref', 'git-bare/objects/a',
                          'plugins-secret/signing.pem', 'git-scratch/content', 'git-linked/file']) {
        const leaf = file(base + member);
        for (const p of [leaf, dirname(leaf), join(user, base, member.split('/')[0])]) age(p, 7);
    }
    const linked = join(user, base, 'git-linked');
    linkSync(join(linked, 'file'), join(user, 'shared-link'));
    age(linked, 7);
    mkdirSync(join(user, base, 'git-empty'));
    age(join(user, base, 'git-empty'), 7);
    const result = mac('stale');
    assert.equal(result.code, 0, result.error);
    const rows = result.out.entries.filter(row => row.category === 'codexTemp');
    const key = dir => 'inode-' + statSync(join(user, base, dir)).ino;
    for (const name of ['git-bare', 'plugins-secret', 'git-linked']) {
        assert.ok(rows.find(row => row.key === key(name))?.protection, name);
    }
    assert.ok(!rows.some(row => row.key === key('git-empty')));
    assert.doesNotMatch(JSON.stringify(rows), /signing|git-bare|plugins-secret/);
});

// Feed the Mac-only roots to the real CLI without touching the operator's browser or scratchpads.
function fixture(action, noHandles = false) {
    const result = spawnSync('/usr/bin/python3', ['-B', '-c', `
import sys, runpy
from pathlib import Path
sys.path.insert(0, str(Path(sys.argv[1]).parents[1] / 'tools/home'))
import machine_history
machine_history.roots = lambda: {"temporary": Path.home() / "T", "claudeTemp": Path.home() / "agent"}
import stale
stale.open_files = lambda: ${noHandles ? 'None' : 'set()'}
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name='__main__')
`, launcher, 'machine', action, '--json'], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
}

test('count temporary profiles separately, exclude clones, and keep locked browsers and agent projects', () => {
    function profile(name, locked = false) {
        const base = 'T/' + name;
        for (const member of ['Default/Preferences', 'Local State', 'Default/History', 'Last Version']) {
            age(file(base + '/' + member), 4);
        }
        if (locked) symlinkSync('gone', join(user, base, 'SingletonLock'));
        age(join(user, base, 'Default'), 4);
        age(join(user, base), 4);
        return name;
    }
    const unlocked = profile('tmp.unlocked');
    const locked = profile('tmp.locked', true);
    profile('Personal Profile');
    file('T/unrelated.tmp', 1_048_576);
    file('X/com.google.Chrome.code_sign_clone/application', 1_048_576);
    const scratch = file('agent/-private-name/session/scratchpad/notes.md');
    age(scratch, 5);
    age(dirname(scratch), 5);
    const report = fixture('record');
    assert.ok(report.samples[0].sizes.temporary > 0 && report.samples[0].sizes.temporary < 1_048_576);
    const review = fixture('stale');
    assert.equal(review.entries.length, 3);
    assert.match(review.entries.find(r => r.key === locked).protection, /lock/i);
    assert.equal(review.entries.find(r => r.key === unlocked).protection, null);
    assert.doesNotMatch(JSON.stringify(review), /private-name|Personal Profile|notes.md/);
    const uncertain = fixture('stale', true);
    assert.ok(uncertain.warnings.length && uncertain.entries.every(r => r.protection));
});
