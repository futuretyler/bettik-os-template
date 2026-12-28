import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const home = fileURLToPath(new URL('../../../../', import.meta.url));

// Run a relocated copy with no user skills and no project database.
function installation(t) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'personal-skills-')));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const folder = join(root, 'personal home');
    for (const file of ['AGENTS.md', 'README.md', '.agents', '.claude', 'os/registry', 'os/bin/os', 'os/tools/home']) {
        cpSync(join(home, file), join(folder, file), { recursive: true, verbatimSymlinks: true });
    }
    const run = (...args) => spawnSync(join(folder, 'os/bin/os'), args, {
        cwd: root, encoding: 'utf8', env: { HOME: root, PATH: process.env.PATH, PYTHONDONTWRITEBYTECODE: '1' },
    });
    return { folder, root, run };
}

test('the personal catalog resolves both project skill paths and every local guide after relocation', t => {
    const { folder, root, run } = installation(t);
    const other = join(root, '.agents/skills/code-review');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'SKILL.md'), 'Unrelated global copy');
    const result = run('skills', '--json');
    assert.equal(result.status, 0, result.stderr);
    const rows = JSON.parse(result.stdout);
    const names = rows.map(row => row.name);
    for (const name of ['home', 'machine-health', 'coding-standards', 'code-review', 'technical-writing', 'cw-scribe']) assert.ok(names.includes(name), name);
    const forbidden = [/~\/(?:\.codex|\.agents|\.claude)\/skills/i, /\/Users\//i];
    const homeCfgPath = join(home, 'fleet/home.json');
    if (existsSync(homeCfgPath)) {
        const cfg = JSON.parse(readFileSync(homeCfgPath, 'utf8'));
        for (const account of cfg.workAccounts ?? []) forbidden.push(new RegExp(account.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
        for (const dir of cfg.workFolders ?? []) {
            const leaf = dir.split('/').filter(Boolean).at(-1);
            if (leaf && leaf.length > 3 && leaf !== '.bloodflow') forbidden.push(new RegExp(leaf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
        }
    }
    for (const { name, path } of rows) {
        assert.equal(realpathSync(join(folder, '.claude/skills', name, 'SKILL.md')), path);
        assert.equal(path, join(folder, '.agents/skills', name, 'SKILL.md'));
        for (const file of readdirSync(dirname(path), { recursive: true }).filter(item => item.endsWith('.md'))) {
            const source = join(dirname(path), file);
            const content = readFileSync(source, 'utf8');
            for (const pattern of forbidden) assert.doesNotMatch(content, pattern, source);
            for (const [, link] of content.matchAll(/\]\(([^)\s]+)\)/g)) {
                if (/^(https?:|#)/.test(link)) continue;
                const target = realpathSync(resolve(dirname(source), link.split('#')[0]));
                assert.ok(target.startsWith(folder + '/'), source + ' links outside the personal home');
            }
        }
    }
    const reviewer = rows.find(row => row.name === 'code-review');
    assert.doesNotMatch(reviewer.description, /^["']/);
    assert.equal(run('skills', 'code-review').stdout.trim(), reviewer.path);
    assert.notEqual(run('skills', '../home').status, 0);
});

test('a misplaced skill or external guide stops resolution without touching the other copy', t => {
    const { folder, root, run } = installation(t);
    const outside = join(root, 'another installation');
    mkdirSync(outside);
    writeFileSync(join(outside, 'SKILL.md'), 'Private text');
    const link = join(folder, '.claude/skills/home');
    unlinkSync(link);
    symlinkSync(outside, link);
    const broken = run('skills', 'home');
    assert.notEqual(broken.status, 0);
    assert.match(broken.stderr, /home/);
    assert.equal(realpathSync(link), outside);
    unlinkSync(link);
    symlinkSync('../../.agents/skills/home', link);
    const guide = join(folder, '.agents/skills/home/references/setup.md');
    unlinkSync(guide);
    symlinkSync(join(outside, 'SKILL.md'), guide);
    const result = run('skills', '--json');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /setup.md/);
    assert.doesNotMatch(result.stderr + result.stdout, /Private text/);
});
