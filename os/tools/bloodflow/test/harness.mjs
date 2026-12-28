// Runs bloodflow through its commands, with real Blood programs, a real database and a test client.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';

export const here = (name) => fileURLToPath(new URL(name, import.meta.url));
export const root = mkdtempSync(join(tmpdir(), 'bloodflow-test-'));
export const home = join(root, 'home'), folder = join(root, 'work'), calls = join(root, 'calls.jsonl');
export const client = { restrictedReplay: true, command: [process.execPath, here('client.mjs'), calls] };

export const command = (args) => [here('../src/cli.mjs'), args, { env: { ...process.env, BLOODFLOW_HOME: home }, encoding: 'utf8' }];
export function bloodflow(...args) {
    const { status, stdout, stderr } = spawnSync(...command(args));
    const parse = (text) => { try { return JSON.parse(text); } catch { return text; } };
    return { code: status, ...(stdout ? { out: parse(stdout) } : {}), ...(stderr ? { error: parse(stderr) } : {}) };
}
export function ok(...args) {
    const { code, out, error } = bloodflow(...args);
    assert.equal(code, 0, JSON.stringify(error ?? out));
    return out;
}
export const file = (name, text) => (writeFileSync(join(root, name), text), join(root, name));
export const lines = (path) => (existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n') : []);
export const configure = (config) => writeFileSync(join(home, 'config.json'), JSON.stringify(config));
export const runJudge = (text, ...options) => ok('run', 'judge', '--data', JSON.stringify({ file: file('text.txt', text), folder }), ...options);

for (const path of [home, folder]) mkdirSync(path);
configure({ agents: { judge: client }, messages: client });
after(() => rmSync(root, { recursive: true, force: true }));
