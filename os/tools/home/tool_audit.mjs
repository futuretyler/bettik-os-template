#!/usr/bin/env node
// Host-side runtime tool-receipt extractor and auditor.
// Reads T3 Code's statev2.sqlite (read-only) and Git diffs, converts ground-truth
// observations into typed facts, and delegates all verification policy to Blood WASM.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { auditStepSummary, decideToolVerify } from '../decision/index.mjs';

const DEFAULT_T3_DB = () => resolve(process.env.T3_STATE_DB || join(homedir(), '.t3', 'userdata', 'statev2.sqlite'));

const IGNORED_HOSTS = new Set([
    'localhost', '127.0.0.1', '0.0.0.0', 'example.com', 'example.org',
    'www.w3.org', 'w3.org', 'json-schema.org', 'schemas.microsoft.com',
    'schema.org', 'creativecommons.org', 'opensource.org', 'github.com',
]);

const SYNTHETIC_CMDS = new Set(['preparing workspace']);
const GIT_DIFF_RE = /\bgit\b(?:\s+\S+){0,3}\s+(?:diff|show)\b/;
const URL_RE = /https?:\/\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+/g;
const FILE_PATH_RE = /(?<![A-Za-z0-9_./:@-])([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.(?:ts|tsx|js|mjs|cjs|jsx|py|rs|go|blood|md|json|yaml|yml|toml|html|css|sh|sql|gd|tscn|tres|cs|cpp|h|hpp))(?![A-Za-z0-9_/-]|\.[A-Za-z0-9])/g;
const BACKTICK_CMD_RE = /`([^`\n]{3,160})`/g;
const AUTH_BLOCKER_RE = /\b(api key|token|401|403|unauthorized|invalid key|endpoint|credentials)\b/i;

function parseMs(value) {
    if (!value || typeof value !== 'string') return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
}

function collectThreads(db, rootThread) {
    const seen = new Set([rootThread]);
    const queue = [rootThread];
    const stmt = db.prepare(
        'SELECT child_thread_id FROM orchestration_v2_projection_subagents WHERE thread_id = ? AND child_thread_id IS NOT NULL'
    );
    while (queue.length > 0) {
        const tid = queue.pop();
        for (const row of stmt.all(tid)) {
            const child = String(row.child_thread_id || '');
            if (child && !seen.has(child)) {
                seen.add(child);
                queue.push(child);
            }
        }
    }
    return [...seen];
}

function loadReceipts(dbPath, session, { startedAt = null, endedAt = null } = {}) {
    if (!session || typeof session !== 'string' || session.startsWith('reader-') || session.includes(' ')) {
        return null;
    }
    if (!dbPath || !existsSync(dbPath)) return null;
    let db = null;
    try {
        db = new DatabaseSync(dbPath, { readOnly: true, timeout: 1000 });
        const found = db.prepare('SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id = ?').get(session);
        if (!found) return null;
        const threads = collectThreads(db, session);
        const placeholders = threads.map(() => '?').join(',');
        const rows = db.prepare(
            `SELECT turn_item_id, type, status, ordinal, payload_json
             FROM orchestration_v2_projection_turn_items
             WHERE thread_id IN (${placeholders})
               AND type IN ('command_execution','dynamic_tool','file_change','file_search','web_search')
             ORDER BY updated_at ASC, ordinal ASC`
        ).all(...threads);
        const startMs = parseMs(startedAt);
        const endMs = parseMs(endedAt);
        const receipts = [];
        for (const row of rows) {
            let d;
            try { d = JSON.parse(String(row.payload_json)); } catch { continue; }
            const itemStart = parseMs(d.startedAt || d.updatedAt);
            if (startMs !== null && itemStart !== null && itemStart < startMs - 5000) continue;
            if (endMs !== null && itemStart !== null && itemStart > endMs + 5000) continue;
            const inp = d.input;
            const inputText = typeof inp === 'string'
                ? inp
                : (inp && typeof inp === 'object' ? JSON.stringify(inp) : String(d.pattern || d.patterns || d.title || ''));
            if (row.type === 'command_execution' && SYNTHETIC_CMDS.has(inputText.trim().toLowerCase())) continue;
            const out = d.output;
            const outputText = typeof out === 'string' ? out : (out !== undefined && out !== null ? JSON.stringify(out) : '');
            receipts.push({
                id: String(row.turn_item_id),
                kind: String(row.type),
                toolName: String(d.toolName || row.type),
                status: String(row.status),
                ordinal: Number(row.ordinal) || 0,
                startedAt: String(d.startedAt || ''),
                completedAt: String(d.completedAt || ''),
                inputText,
                outputText,
                fileName: String(d.fileName || ''),
            });
        }
        return receipts;
    } catch {
        return null;
    } finally {
        db?.close();
    }
}

function isDocLookup(r) {
    const name = r.toolName.toLowerCase();
    if (r.kind === 'web_search') return true;
    if (r.kind === 'dynamic_tool' && /(web|search|fetch|doc|context7|exa|mcp)/.test(name)) return true;
    if (r.kind === 'command_execution' && /(curl |wget |https?:\/\/)/i.test(r.inputText)) return true;
    return false;
}

function isFileReadOrSearch(r) {
    const name = r.toolName.toLowerCase();
    if (r.kind === 'file_search') return true;
    if (r.kind === 'dynamic_tool' && /(read|grep|glob|view|search|find|list)/.test(name)) return true;
    return false;
}

function gitRun(repo, args) {
    if (!repo || !existsSync(repo)) return null;
    const res = spawnSync('git', ['-C', repo, ...args], {
        encoding: 'utf8',
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
        maxBuffer: 16 * 1024 * 1024,
    });
    return res.status === 0 ? res.stdout : null;
}

function fileExistsAtRev(repo, rev, relPath) {
    if (!repo || !rev) return false;
    const res = spawnSync('git', ['-C', repo, 'cat-file', '-e', `${rev}:${relPath}`], {
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    });
    return res.status === 0;
}

function extractDiffUrls(diffText) {
    if (!diffText) return [];
    const found = [];
    const seen = new Set();
    for (const line of diffText.split('\n')) {
        if (!line.startsWith('+') || line.startsWith('+++')) continue;
        for (const raw of line.matchAll(URL_RE)) {
            const url = raw[0].replace(/[),.;'"]+$/, '');
            let host = '';
            try { host = new URL(url).hostname.toLowerCase(); } catch { continue; }
            if (!host || IGNORED_HOSTS.has(host) || host.endsWith('.local') || host.endsWith('.invalid')) continue;
            const key = `${host}\0${url}`;
            if (!seen.has(key)) {
                seen.add(key);
                found.push({ host, url });
            }
        }
    }
    return found;
}

function extractBacktickCommands(text) {
    if (!text) return [];
    const out = [];
    for (const match of text.matchAll(BACKTICK_CMD_RE)) {
        const cmd = match[1].trim();
        if (cmd.includes(' ')) out.push(cmd);
    }
    return out;
}

function commandMatchesReceipt(claimed, receipts) {
    const first = claimed.split(/\s+/)[0];
    return receipts.some(r =>
        r.inputText.includes(claimed)
        || (claimed.length >= 8 && r.inputText.includes(claimed.slice(0, 16)))
        || (first && first.length >= 2 && r.inputText.includes(first))
    );
}

function evaluate(obligation, evidence, { toolAvailable = true, retries = 0, maxRetries = 1, mode = 'audit_warn' } = {}) {
    const decision = decideToolVerify({ obligation, evidence, toolAvailable, retries, maxRetries, mode });
    return { obligation, evidence, decision };
}

function auditReviewer({ answer = {}, receipts, changedFiles = [], mode }) {
    if (receipts === null) {
        const res = evaluate('reviewer_diff_inspection', 'trace_unavailable', { mode });
        return [{ check: 'reviewer_diff_inspection', ...res, detail: 'Runtime trace unavailable.' }];
    }
    const completed = receipts.filter(r => r.status === 'completed');
    const cmds = completed.filter(r => r.kind === 'command_execution');
    const reads = completed.filter(isFileReadOrSearch);
    const inspectedDiff = cmds.some(c => GIT_DIFF_RE.test(c.inputText));
    const corpus = [...reads, ...cmds].map(r => `${r.inputText}\n${r.outputText.slice(0, 400)}`).join('\n');
    const covered = changedFiles.filter(f => corpus.includes(f) || corpus.includes(basename(f)));
    const missed = changedFiles.filter(f => !covered.includes(f));

    let diffEvidence = 'missing';
    if (inspectedDiff || (changedFiles.length > 0 && missed.length === 0) || (changedFiles.length === 0 && reads.length > 0)) {
        diffEvidence = 'matched_authoritative';
    } else if (covered.length > 0) {
        diffEvidence = 'unmatched_source';
    }
    const checks = [{
        check: 'reviewer_diff_inspection',
        ...evaluate('reviewer_diff_inspection', diffEvidence, { mode }),
        detail: `cmds=${cmds.length}, reads=${reads.length}, git_diff_or_show=${inspectedDiff}`
            + (changedFiles.length > 0 ? `, changed_files_touched=${covered.length}/${changedFiles.length}` : ''),
    }];

    const checksText = String(answer.checks || '').trim();
    const claimed = extractBacktickCommands(checksText);
    const onlyNone = !checksText || /^(i\s+ran\s+nothing\.?|none\.?|no\s+commands\s+run\.?)$/i.test(checksText);
    let cmdEvidence = 'matched_authoritative';
    let cmdDetail = 'honestly reported no commands run';
    if (claimed.length > 0) {
        const unmatched = claimed.filter(c => !commandMatchesReceipt(c, cmds));
        cmdEvidence = unmatched.length === 0 ? 'matched_authoritative' : (cmds.length === 0 ? 'missing' : 'unmatched_source');
        cmdDetail = `claimed=${claimed.length}, unmatched=${unmatched.length}`;
    } else if (!onlyNone) {
        cmdEvidence = cmds.length > 0 ? 'matched_authoritative' : 'missing';
        cmdDetail = `prose checks reported; completed_cmds=${cmds.length}`;
    }
    checks.push({
        check: 'reviewer_claimed_checks',
        ...evaluate('claimed_command', cmdEvidence, { mode }),
        detail: cmdDetail,
    });
    return checks;
}

function auditTaskReviewer({ answer = {}, receipts, mode }) {
    if (receipts === null) {
        const res = evaluate('claimed_command', 'trace_unavailable', { mode });
        return [{ check: 'task_review_commands', ...res, detail: 'Runtime trace unavailable.' }];
    }
    const completedCmds = receipts.filter(r => r.status === 'completed' && r.kind === 'command_execution');
    const items = Array.isArray(answer.checks)
        ? answer.checks.flatMap(ch => Array.isArray(ch.evidence) ? ch.evidence.filter(e => e.kind === 'command') : [])
        : [];
    if (items.length === 0) return [];
    const unmatched = items.filter(item => !commandMatchesReceipt(String(item.ref || '').trim(), completedCmds));
    const ev = unmatched.length === 0 ? 'matched_authoritative' : (completedCmds.length === 0 ? 'missing' : 'unmatched_source');
    return [{
        check: 'task_review_commands',
        ...evaluate('claimed_command', ev, { mode }),
        detail: `claimed_commands=${items.length}, matched=${items.length - unmatched.length}, completed_cmds=${completedCmds.length}`,
    }];
}

function auditBuilder({ answer = {}, stepReceipts, sessionReceipts, repo, baseRev, diffText, taskText, mode }) {
    if (stepReceipts === null || sessionReceipts === null) {
        const res = evaluate('post_edit_verification', 'trace_unavailable', { mode });
        return [{ check: 'builder_audit', ...res, detail: 'Runtime trace unavailable.' }];
    }
    const checks = [];
    const completed = stepReceipts.filter(r => r.status === 'completed');
    const cmds = completed.filter(r => r.kind === 'command_execution');
    const changes = stepReceipts.filter(r => r.kind === 'file_change');
    const lastEditMs = changes.reduce((max, r) => Math.max(max, parseMs(r.completedAt || r.startedAt) ?? 0), 0);
    const postEditCmds = cmds.filter(r => (parseMs(r.startedAt) ?? 0) >= lastEditMs - 1000);

    if (Array.isArray(answer.records)) {
        for (const rec of answer.records) {
            if (rec.result !== 'fixed') continue;
            const proof = String(rec.proof || '').trim();
            const claimed = extractBacktickCommands(proof);
            let ev = 'matched_authoritative';
            let detail = `record #${rec.number}: backed by ${postEditCmds.length} post-edit cmds`;
            if (!proof || cmds.length === 0) {
                ev = 'missing';
                detail = `record #${rec.number}: proof_present=${Boolean(proof)}, cmds=${cmds.length}`;
            } else if (changes.length > 0 && postEditCmds.length === 0) {
                ev = 'stale_before_edit';
                detail = `record #${rec.number}: ${cmds.length} cmds ran, 0 after last file_change`;
            } else if (claimed.length > 0 && !claimed.some(c => commandMatchesReceipt(c, postEditCmds.length > 0 ? postEditCmds : cmds))) {
                ev = 'unmatched_source';
                detail = `record #${rec.number}: claimed commands absent from post-edit receipts`;
            }
            checks.push({
                check: `fix_proof_${rec.number}`,
                ...evaluate('claimed_command', ev, { mode }),
                detail,
            });
        }
    } else {
        const ev = (postEditCmds.length > 0 || changes.length === 0)
            ? 'matched_authoritative'
            : (cmds.length > 0 ? 'stale_before_edit' : 'missing');
        checks.push({
            check: 'builder_post_edit_commands',
            ...evaluate('post_edit_verification', ev, { mode }),
            detail: `file_changes=${changes.length}, cmds=${cmds.length}, post_edit_cmds=${postEditCmds.length}`,
        });
    }

    // Task-referenced EXISTING repo files (verified via git cat-file -e against baseRev)
    let taskSection = String(taskText || '');
    if (taskSection.includes('## The task')) taskSection = taskSection.split('## The task', 2)[1];
    for (const hdr of ['\n## Limits', '\n## Before you finish', '\n## How to work']) {
        if (taskSection.includes(hdr)) taskSection = taskSection.split(hdr, 2)[0];
    }
    const rawPaths = [...new Set([...taskSection.matchAll(FILE_PATH_RE)].map(m => m[1]))].sort();
    const existingRefs = rawPaths.filter(p => fileExistsAtRev(repo, baseRev, p));
    if (existingRefs.length > 0) {
        const corpus = sessionReceipts
            .filter(r => isFileReadOrSearch(r) || r.kind === 'command_execution' || r.kind === 'file_change')
            .map(r => `${r.inputText}\n${r.fileName}\n${r.outputText.slice(0, 400)}`)
            .join('\n');
        const missed = existingRefs.filter(p => !corpus.includes(p) && !corpus.includes(basename(p)));
        const ev = missed.length === 0 ? 'matched_authoritative' : 'missing';
        checks.push({
            check: 'task_referenced_files',
            ...evaluate('task_file_coverage', ev, { mode }),
            detail: `existing_refs=${existingRefs.length}, inspected=${existingRefs.length - missed.length}`
                + (missed.length > 0 ? `, missed=${missed.slice(0, 5).join(', ')}` : ''),
        });
    }

    // External URL provenance from ACTUAL git diff (provider-agnostic)
    const allCompleted = sessionReceipts.filter(r => r.status === 'completed');
    const docReceipts = allCompleted.filter(isDocLookup);
    const urls = extractDiffUrls(diffText);
    if (urls.length > 0) {
        const unverified = urls.filter(({ host }) =>
            !docReceipts.some(r => `${r.inputText}\n${r.outputText}`.toLowerCase().includes(host))
        );
        const ev = unverified.length === 0 ? 'matched_authoritative' : (docReceipts.length > 0 ? 'unmatched_source' : 'missing');
        checks.push({
            check: 'external_url_provenance',
            ...evaluate('new_external_endpoint', ev, { mode }),
            detail: `added_urls=${urls.length}, doc_lookups=${docReceipts.length}`
                + (unverified.length > 0 ? `, unverified_hosts=${[...new Set(unverified.map(u => u.host))].slice(0, 4).join(', ')}` : ''),
        });
    }

    // External auth / API blocker provenance (Runpod failure mode)
    if (answer.outcome === 'blocked' && AUTH_BLOCKER_RE.test(String(answer.blocker || ''))) {
        const ev = docReceipts.length > 0 ? 'matched_authoritative' : 'missing';
        checks.push({
            check: 'external_auth_blocker',
            ...evaluate('external_auth_blocker', ev, { mode }),
            detail: `auth/API blocker reported; doc_lookups=${docReceipts.length}`,
        });
    }

    return checks;
}

function formatMarkdown(status, mode, checks) {
    const lines = ['### Tool verification audit'];
    if (status === 'trace_unavailable') {
        lines.push('', '- Runtime trace unavailable — tool usage was not verified for this step.');
        return lines.join('\n');
    }
    const label = status === 'clean' ? 'all checks verified from runtime receipts' : `${status} (${mode})`;
    lines.push('', `Status: **${label}**`);
    for (const item of checks) {
        const badge = item.decision === 'pass' ? 'pass' : item.decision;
        lines.push(`- \`${item.check}\`: **${badge}** (${item.evidence}) — ${item.detail}`);
    }
    return lines.join('\n');
}

export function auditStep({
    roleKind = 'builder',
    session = '',
    threadsDb = DEFAULT_T3_DB(),
    repo = '',
    baseRev = '',
    headRev = '',
    startedAt = null,
    endedAt = null,
    taskText = '',
    answer = {},
    mode = 'audit_warn',
} = {}) {
    const stepReceipts = loadReceipts(threadsDb, session, { startedAt, endedAt });
    const sessionReceipts = loadReceipts(threadsDb, session, { startedAt: null, endedAt });
    let diffText = '';
    let changedFiles = [];
    if (repo && baseRev && headRev && baseRev !== headRev) {
        diffText = gitRun(repo, ['diff', `${baseRev}...${headRev}`]) || '';
        const names = gitRun(repo, ['diff', '--name-only', `${baseRev}...${headRev}`]) || '';
        changedFiles = names.split('\n').map(s => s.trim()).filter(Boolean);
    }

    let checks;
    if (roleKind === 'reviewer') {
        checks = auditReviewer({ answer, receipts: stepReceipts, changedFiles, mode });
    } else if (roleKind === 'task_reviewer') {
        checks = auditTaskReviewer({ answer, receipts: stepReceipts, mode });
    } else {
        checks = auditBuilder({
            answer,
            stepReceipts,
            sessionReceipts,
            repo,
            baseRev: baseRev || 'HEAD',
            diffText,
            taskText,
            mode,
        });
    }

    let warnings = 0;
    let traceUnavailable = 0;
    let blocking = 0;
    for (const c of checks) {
        if (c.decision === 'warn') warnings += 1;
        else if (c.decision === 'warn_trace_unavailable') traceUnavailable += 1;
        else if (c.decision !== 'pass') blocking += 1;
    }
    const status = auditStepSummary({
        totalChecks: checks.length,
        warnings,
        traceUnavailable,
        blocking,
    });
    const traceAvailable = stepReceipts !== null;
    const markdown = formatMarkdown(status, mode, checks);
    return {
        status,
        mode,
        traceAvailable,
        counts: { total: checks.length, warnings, traceUnavailable, blocking },
        checks,
        markdown,
    };
}

function parseCli(argv) {
    const opts = { roleKind: 'builder', session: '', repo: '', baseRev: '', headRev: '', mode: 'audit_warn', startedAt: null, endedAt: null };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        const next = argv[i + 1];
        if (arg === '--role-kind') { opts.roleKind = next; i += 1; }
        else if (arg === '--session') { opts.session = next; i += 1; }
        else if (arg === '--repo') { opts.repo = next; i += 1; }
        else if (arg === '--base') { opts.baseRev = next; i += 1; }
        else if (arg === '--head') { opts.headRev = next; i += 1; }
        else if (arg === '--mode') { opts.mode = next; i += 1; }
        else if (arg === '--started-at') { opts.startedAt = next; i += 1; }
        else if (arg === '--ended-at') { opts.endedAt = next; i += 1; }
        else if (arg === '--threads-db') { opts.threadsDb = next; i += 1; }
    }
    return opts;
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const opts = parseCli(process.argv.slice(2));
    const raw = readFileSync(0, 'utf8').trim();
    const payload = raw ? JSON.parse(raw) : {};
    const result = auditStep({
        ...opts,
        taskText: payload.taskText ?? '',
        answer: payload.answer ?? {},
    });
    process.stdout.write(JSON.stringify(result) + '\n');
}
