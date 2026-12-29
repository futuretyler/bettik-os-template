import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const rootDir = fileURLToPath(new URL('../../../../', import.meta.url));
const decisionUrl = new URL('../../decision/index.mjs', import.meta.url);
const auditUrl = new URL('../../home/tool_audit.mjs', import.meta.url);
const osBin = fileURLToPath(new URL('../../../bin/os', import.meta.url));

function makeT3Db(filePath) {
    const db = new DatabaseSync(filePath);
    db.exec(`
        CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, payload_json TEXT);
        CREATE TABLE orchestration_v2_projection_subagents (thread_id TEXT NOT NULL, child_thread_id TEXT);
        CREATE TABLE orchestration_v2_projection_turn_items (
            turn_item_id TEXT PRIMARY KEY,
            thread_id TEXT NOT NULL,
            type TEXT NOT NULL,
            status TEXT NOT NULL,
            ordinal INTEGER NOT NULL,
            updated_at TEXT NOT NULL,
            payload_json TEXT NOT NULL
        );
    `);
    return db;
}

function addThread(db, threadId) {
    db.prepare('INSERT INTO orchestration_v2_projection_threads (thread_id, payload_json) VALUES (?, ?)').run(threadId, '{}');
}

function addItem(db, { id, threadId, type, status = 'completed', ordinal = 1, startedAt, completedAt, payload = {} }) {
    const updatedAt = completedAt || startedAt;
    const full = { id, threadId, type, status, ordinal, startedAt, completedAt: completedAt || null, updatedAt, ...payload };
    db.prepare(
        'INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id, type, status, ordinal, updated_at, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(id, threadId, type, status, ordinal, updatedAt, JSON.stringify(full));
}

function makeGitRepo(dir) {
    const git = (...args) => execFileSync('git', ['-C', dir, ...args], {
        encoding: 'utf8',
        env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com' },
    }).trim();
    mkdirSync(join(dir, 'src'), { recursive: true });
    git('init', '-q', '-b', 'main');
    writeFileSync(join(dir, 'src/client.js'), 'export const ping = () => "ok";\n');
    writeFileSync(join(dir, 'src/config.js'), 'export const TIMEOUT = 5000;\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    return { git, base };
}

test('Tool verification WASM boundary enforces audit_warn vs enforce semantics and rejects invalid inputs', async () => {
    const mod = await import(decisionUrl.href);
    assert.equal(typeof mod.decideToolVerify, 'function');
    assert.equal(typeof mod.auditStepSummary, 'function');

    // Matched authoritative evidence always passes
    for (const obligation of ['reviewer_diff_inspection', 'claimed_command', 'post_edit_verification', 'task_file_coverage', 'new_external_endpoint', 'external_auth_blocker']) {
        for (const mode of ['audit_warn', 'enforce']) {
            assert.equal(mod.decideToolVerify({ obligation, evidence: 'matched_authoritative', toolAvailable: true, retries: 0, maxRetries: 1, mode }), 'pass');
        }
    }

    // TraceUnavailable never silently passes
    assert.equal(mod.decideToolVerify({ obligation: 'reviewer_diff_inspection', evidence: 'trace_unavailable', toolAvailable: true, retries: 0, maxRetries: 1, mode: 'audit_warn' }), 'warn_trace_unavailable');
    assert.equal(mod.decideToolVerify({ obligation: 'reviewer_diff_inspection', evidence: 'trace_unavailable', toolAvailable: true, retries: 0, maxRetries: 1, mode: 'enforce' }), 'block_no_trace');

    // AuditWarn never blocks/retries/rejects
    assert.equal(mod.decideToolVerify({ obligation: 'external_auth_blocker', evidence: 'missing', toolAvailable: true, retries: 0, maxRetries: 1, mode: 'audit_warn' }), 'warn');
    assert.equal(mod.decideToolVerify({ obligation: 'claimed_command', evidence: 'stale_before_edit', toolAvailable: true, retries: 0, maxRetries: 1, mode: 'audit_warn' }), 'warn');

    // Enforce mode: Runpod external auth blocker & endpoint provenance
    assert.equal(mod.decideToolVerify({ obligation: 'external_auth_blocker', evidence: 'missing', toolAvailable: true, retries: 0, maxRetries: 1, mode: 'enforce' }), 'retry_require_tool');
    assert.equal(mod.decideToolVerify({ obligation: 'external_auth_blocker', evidence: 'missing', toolAvailable: true, retries: 1, maxRetries: 1, mode: 'enforce' }), 'escalate_human');
    assert.equal(mod.decideToolVerify({ obligation: 'external_auth_blocker', evidence: 'missing', toolAvailable: false, retries: 0, maxRetries: 1, mode: 'enforce' }), 'block_no_tool');
    assert.equal(mod.decideToolVerify({ obligation: 'new_external_endpoint', evidence: 'unmatched_source', toolAvailable: true, retries: 0, maxRetries: 1, mode: 'enforce' }), 'retry_require_tool');

    // Enforce mode: fabricated / stale claimed commands
    assert.equal(mod.decideToolVerify({ obligation: 'claimed_command', evidence: 'missing', toolAvailable: true, retries: 0, maxRetries: 1, mode: 'enforce' }), 'retry_require_tool');
    assert.equal(mod.decideToolVerify({ obligation: 'claimed_command', evidence: 'missing', toolAvailable: true, retries: 1, maxRetries: 1, mode: 'enforce' }), 'reject_fabricated');
    assert.equal(mod.decideToolVerify({ obligation: 'claimed_command', evidence: 'stale_before_edit', toolAvailable: true, retries: 1, maxRetries: 1, mode: 'enforce' }), 'reject_fabricated');

    // Summary aggregation
    assert.equal(mod.auditStepSummary({ totalChecks: 3, warnings: 0, traceUnavailable: 0, blocking: 0 }), 'clean');
    assert.equal(mod.auditStepSummary({ totalChecks: 3, warnings: 1, traceUnavailable: 0, blocking: 0 }), 'warnings');
    assert.equal(mod.auditStepSummary({ totalChecks: 1, warnings: 0, traceUnavailable: 1, blocking: 0 }), 'trace_unavailable');
    assert.equal(mod.auditStepSummary({ totalChecks: 3, warnings: 1, traceUnavailable: 0, blocking: 1 }), 'blocked');

    // Rejects unknown values
    assert.throws(() => mod.decideToolVerify({ obligation: 'bogus', evidence: 'missing', toolAvailable: true, retries: 0, maxRetries: 1, mode: 'audit_warn' }));
    assert.throws(() => mod.decideToolVerify({ obligation: 'claimed_command', evidence: 'bogus', toolAvailable: true, retries: 0, maxRetries: 1, mode: 'audit_warn' }));
    assert.throws(() => mod.decideToolVerify({ obligation: 'claimed_command', evidence: 'missing', toolAvailable: 'yes', retries: 0, maxRetries: 1, mode: 'audit_warn' }));
});

test('Host trace auditor gracefully warns on missing T3 trace and ignores synthetic Preparing workspace command', async (t) => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'tool-audit-')));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const { auditStep } = await import(auditUrl.href);

    // Missing DB -> trace_unavailable (never clean)
    const noDb = auditStep({
        roleKind: 'reviewer',
        session: 'thread-missing',
        threadsDb: join(tmp, 'does-not-exist.sqlite'),
        answer: { checks: 'Ran `npm test`' },
    });
    assert.equal(noDb.status, 'trace_unavailable');
    assert.equal(noDb.traceAvailable, false);
    assert.match(noDb.markdown, /runtime trace unavailable/i);

    // Synthetic 'Preparing workspace' alone must NOT count as a real command or diff inspection
    const dbPath = join(tmp, 'statev2.sqlite');
    const db = makeT3Db(dbPath);
    addThread(db, 'thread-lazy');
    addItem(db, {
        id: 'prep-1',
        threadId: 'thread-lazy',
        type: 'command_execution',
        ordinal: 1,
        startedAt: '2026-12-28T10:00:01Z',
        completedAt: '2026-12-28T10:00:02Z',
        payload: { input: 'Preparing workspace', output: '' },
    });
    db.close();

    const lazy = auditStep({
        roleKind: 'reviewer',
        session: 'thread-lazy',
        threadsDb: dbPath,
        answer: { checks: 'Ran `npm test` and verified the diff.' },
    });
    assert.equal(lazy.status, 'warnings');
    assert.equal(lazy.checks.find(c => c.check === 'reviewer_diff_inspection').evidence, 'missing');
    assert.equal(lazy.checks.find(c => c.check === 'reviewer_claimed_checks').evidence, 'missing');
});

test('Host trace auditor catches Runpod memorized URL, theater search, stale tests, and verifies real doc/diff receipts', async (t) => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'tool-audit-runpod-')));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const repo = join(tmp, 'repo');
    const { git, base } = makeGitRepo(repo);

    // Builder adds an external Runpod API URL to src/client.js (even without file_change rows, like Codex)
    writeFileSync(join(repo, 'src/client.js'), 'export const URL = "https://api.runpod.io/v2/render";\n');
    git('add', '-A');
    git('commit', '-qm', 'add runpod client');
    const head = git('rev-parse', 'HEAD');

    const dbPath = join(tmp, 'statev2.sqlite');
    const db = makeT3Db(dbPath);

    // Case 1: Lazy builder — 0 doc lookups, blames API key, skipped src/config.js cited in task, ran test BEFORE edit
    addThread(db, 'thread-runpod-lazy');
    addItem(db, {
        id: 'cmd-before',
        threadId: 'thread-runpod-lazy',
        type: 'command_execution',
        ordinal: 1,
        startedAt: '2026-12-28T10:00:01Z',
        completedAt: '2026-12-28T10:00:02Z',
        payload: { input: 'npm test', output: 'ok' },
    });
    addItem(db, {
        id: 'edit-after',
        threadId: 'thread-runpod-lazy',
        type: 'file_change',
        ordinal: 2,
        startedAt: '2026-12-28T10:00:10Z',
        completedAt: '2026-12-28T10:00:11Z',
        payload: { fileName: 'src/client.js', diffStr: '+export const URL = "https://api.runpod.io/v2/render";' },
    });

    // Case 2: Theater search — called web_search for unrelated query, result does NOT contain api.runpod.io
    addThread(db, 'thread-runpod-theater');
    addItem(db, {
        id: 'web-unrelated',
        threadId: 'thread-runpod-theater',
        type: 'web_search',
        ordinal: 1,
        startedAt: '2026-12-28T10:01:00Z',
        completedAt: '2026-12-28T10:01:02Z',
        payload: { title: 'javascript fetch timeout', output: 'MDN fetch docs' },
    });

    // Case 3: Grounded builder — called MCP context7-docs returning api.runpod.io, read src/config.js, ran npm test AFTER edit
    addThread(db, 'thread-runpod-good');
    addItem(db, {
        id: 'read-cfg',
        threadId: 'thread-runpod-good',
        type: 'dynamic_tool',
        ordinal: 1,
        startedAt: '2026-12-28T10:02:00Z',
        completedAt: '2026-12-28T10:02:01Z',
        payload: { toolName: 'Read', input: { Path: join(repo, 'src/config.js') }, output: 'export const TIMEOUT = 5000;' },
    });
    addItem(db, {
        id: 'mcp-docs',
        threadId: 'thread-runpod-good',
        type: 'dynamic_tool',
        ordinal: 2,
        startedAt: '2026-12-28T10:02:02Z',
        completedAt: '2026-12-28T10:02:03Z',
        payload: { toolName: 'context7-docs.query-docs', input: { query: 'runpod endpoint' }, output: 'Use https://api.runpod.io/v2/render for jobs.' },
    });
    addItem(db, {
        id: 'edit-good',
        threadId: 'thread-runpod-good',
        type: 'file_change',
        ordinal: 3,
        startedAt: '2026-12-28T10:02:05Z',
        completedAt: '2026-12-28T10:02:06Z',
        payload: { fileName: 'src/client.js' },
    });
    addItem(db, {
        id: 'cmd-after',
        threadId: 'thread-runpod-good',
        type: 'command_execution',
        ordinal: 4,
        startedAt: '2026-12-28T10:02:10Z',
        completedAt: '2026-12-28T10:02:11Z',
        payload: { input: 'npm test', output: 'pass 1' },
    });
    db.close();

    const { auditStep } = await import(auditUrl.href);
    const taskPrompt = '## The task\nUpdate src/client.js using timeout from src/config.js. Ignore non-existent output/out.json.\n## Limits\nCheck .github/pull_request_template.md';

    const lazy = auditStep({
        roleKind: 'builder',
        session: 'thread-runpod-lazy',
        threadsDb: dbPath,
        repo,
        baseRev: base,
        headRev: head,
        taskText: taskPrompt,
        answer: { outcome: 'blocked', blocker: 'Runpod returned 401 unauthorized, please rotate your API key.' },
    });
    assert.equal(lazy.status, 'warnings');
    assert.equal(lazy.checks.find(c => c.check === 'external_url_provenance').evidence, 'missing');
    assert.equal(lazy.checks.find(c => c.check === 'external_auth_blocker').evidence, 'missing');
    assert.equal(lazy.checks.find(c => c.check === 'builder_post_edit_commands').evidence, 'stale_before_edit');
    assert.equal(lazy.checks.find(c => c.check === 'task_referenced_files').evidence, 'missing');
    // Must NOT include non-existent output/out.json or .github/pull_request_template.md
    assert.doesNotMatch(lazy.checks.find(c => c.check === 'task_referenced_files').detail, /out\.json|pull_request_template/);

    const theater = auditStep({
        roleKind: 'builder',
        session: 'thread-runpod-theater',
        threadsDb: dbPath,
        repo,
        baseRev: base,
        headRev: head,
        answer: { outcome: 'built' },
    });
    assert.equal(theater.checks.find(c => c.check === 'external_url_provenance').evidence, 'unmatched_source');

    const good = auditStep({
        roleKind: 'builder',
        session: 'thread-runpod-good',
        threadsDb: dbPath,
        repo,
        baseRev: base,
        headRev: head,
        taskText: taskPrompt,
        answer: { outcome: 'built' },
    });
    assert.equal(good.status, 'clean', JSON.stringify(good, null, 2));

    // Also verify the `os audit-step` CLI bridge works end-to-end
    const cli = spawnSync(osBin, ['audit-step', '--role-kind', 'builder', '--session', 'thread-runpod-good', '--repo', repo, '--base', base, '--head', head], {
        input: JSON.stringify({ taskText: taskPrompt, answer: { outcome: 'built' } }),
        encoding: 'utf8',
        env: { ...process.env, T3_STATE_DB: dbPath },
    });
    assert.equal(cli.status, 0, cli.stderr);
    const parsed = JSON.parse(cli.stdout);
    assert.equal(parsed.status, 'clean');
    assert.match(parsed.markdown, /Tool verification audit/);
});
