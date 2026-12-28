import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const hook = fileURLToPath(new URL('../../home/no-desktop-input.py', import.meta.url));

test('the desktop guard blocks focused-window input only for deployment verification agents', (t) => {
    const cwd = mkdtempSync(join(tmpdir(), 'desktop-guard-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const store = join(cwd, 'test.sqlite');
    const db = new DatabaseSync(store);
    db.exec(`
        CREATE TABLE workflow_runs (run_id TEXT, workflow TEXT);
        CREATE TABLE workflow_steps (run_id TEXT, thread_id TEXT, kind TEXT);
        CREATE TABLE orchestration_v2_projection_provider_threads (thread_id TEXT, payload_json TEXT);
        INSERT INTO workflow_runs VALUES ('v','verify-deploy'), ('b','build-pr');
        INSERT INTO workflow_steps VALUES ('v','verify','agent'), ('b','builder','agent');
        INSERT INTO orchestration_v2_projection_provider_threads VALUES ('verify','{"nativeThreadRef":{"nativeId":"session"}}');
    `);
    db.close();
    // Only the guard receives the command. No shell or desktop action runs.
    function check(event, status) {
        const result = spawnSync('python3', [hook], {
            cwd, encoding: 'utf8', input: JSON.stringify({ cwd, ...event }),
            env: { ...process.env, T3_STATE_DB: store, T3CODE_THREAD_ID: '' },
        });
        assert.equal(result.status, status, result.stderr);
        if (status === 2) assert.match(result.stderr, /focused window/);
        else assert.equal(result.stderr, '');
    }
    const tool_input = { command: 'osascript -e "return 0"' };
    check({ thread_id: 'verify', tool_input }, 2);
    writeFileSync(join(cwd, 'helper.py'), 'import pyautogui');
    check({ session_id: 'session', tool_input: { cmd: 'python3 helper.py' } }, 2);
    check({ thread_id: 'verify', tool_input: { command: 'node -e "page.keyboard.press(1)"' } }, 0);
    check({ thread_id: 'builder', tool_input }, 0);
    check({ session_id: 'ordinary', tool_input }, 0);
    check({ thread_id: 'verify', tool_input: { command: 'echo ok\nosascript -e "return 0"' } }, 2);
    check({ thread_id: 'verify', tool_input: { command: 'if true; then osascript -e "return 0"; fi' } }, 2);
    check({ thread_id: 'verify', tool_input: { command: 'if true; then echo osascript; fi' } }, 0);
    check({ thread_id: 'verify', tool_input: { command: 'echo ";" then osascript' } }, 0);
    check({ thread_id: 'verify', tool_input: { command: 'echo ";" && osascript' } }, 2);

    // With no store only an explicit workflow ID distinguishes an automated caller.
    unlinkSync(store);
    check({ thread_id: 'workflow:unknown', tool_input }, 2);
    check({ session_id: 'ordinary', tool_input }, 0);
    assert.equal(existsSync(store), false);
});
