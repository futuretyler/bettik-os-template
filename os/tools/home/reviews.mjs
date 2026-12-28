import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
    applyReview, initialReviewState, reviewValid, taskKind, taskNeedsReview, workflowAdvances,
} from '../decision/index.mjs';

function timestampMs(value) {
    if (typeof value !== 'string' || !value) return null;
    const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? value.replace(' ', 'T') + 'Z' : value;
    const ms = Date.parse(normalized);
    return Number.isFinite(ms) ? ms : null;
}

function compareTime(a, b) {
    const ams = timestampMs(a), bms = timestampMs(b);
    if (ams !== null && bms !== null && ams !== bms) return ams - bms;
    const left = a ?? '', right = b ?? '';
    return left < right ? -1 : left > right ? 1 : 0;
}

function compareReviewOrder(a, b) {
    return compareTime(a.started_at, b.started_at)
        || compareTime(a.ended_at, b.ended_at)
        || a.rowid - b.rowid;
}

// Retrieve build and pr-review observations for one task/commit and delegate validity to Blood.
export function commitReviewState({ one, all }, item, commit) {
    const hasCommit = typeof commit === 'string' && commit.length > 0;
    const build = item.run
        ? one(`SELECT status, json_extract(input,'$.pr') AS pr, json_extract(output,'$.head') AS head
               FROM runs WHERE id=?`, item.run)
        : null;
    let state = initialReviewState(hasCommit, {
        status: build?.status ?? null,
        corrective: build ? Number(build.pr ?? 0) !== 0 : false,
        sameCommit: hasCommit && build?.head === commit,
    });
    if (!hasCommit || !item.pr) return { state, valid: reviewValid(state) };
    const reviews = all(`SELECT r.rowid, r.status, r.started_at, r.ended_at,
        json_extract(r.output,'$.verdict') AS verdict,
        json_extract(r.output,'$.head') AS head
        FROM runs r JOIN home_runs h ON h.run=r.id
        WHERE h.target=? AND r.workflow='pr-review' AND r.source_run IS NULL
        AND json_extract(r.input,'$.pr')=?
        ORDER BY r.ended_at ASC, r.rowid ASC`, item.target, item.pr);
    const newestByCommit = new Map();
    for (const row of reviews) {
        if (row.status !== 'completed' || !row.head) continue;
        const previous = newestByCommit.get(row.head);
        if (!previous || compareReviewOrder(row, previous) > 0) newestByCommit.set(row.head, row);
    }
    for (const row of reviews) {
        const newest = row.head ? newestByCommit.get(row.head) : null;
        const stale = row.status === 'completed' && !!newest && compareReviewOrder(row, newest) < 0;
        state = applyReview(state, {
            status: row.status,
            verdict: row.verdict,
            sameCommit: row.head === commit,
            stale,
        });
    }
    return { state, valid: reviewValid(state) };
}

// A settled build or approving review is stale if another accepted head-setting run for
// the same pull request already completed after this run started.
export function isStaleHeadUpdate({ one, all }, run, target, pr) {
    const current = one('SELECT rowid, started_at FROM runs WHERE id=?', run.id);
    if (!current) return false;
    const others = all(`SELECT r.rowid, r.workflow, r.status, r.ended_at,
        json_extract(r.output,'$.verdict') AS verdict,
        json_extract(r.output,'$.state') AS state,
        json_extract(r.output,'$.status') AS result,
        json_extract(r.output,'$.head') AS head
        FROM runs r JOIN home_runs h ON h.run=r.id
        WHERE h.target=? AND r.source_run IS NULL AND r.id!=?
        AND r.workflow IN ('build-pr','pr-review') AND r.ended_at IS NOT NULL
        AND coalesce(json_extract(r.input,'$.pr'), json_extract(r.output,'$.number'))=?`,
        target, run.id, pr);
    return others.some(row => {
        if (!row.head) return false;
        const delta = compareTime(row.ended_at, current.started_at);
        if (delta < 0 || (delta === 0 && row.rowid <= current.rowid)) return false;
        return workflowAdvances(row.workflow, row.status, {
            verdict: row.verdict, state: row.state, status: row.result,
        });
    });
}

export function reviewNeededForPull(sql, target, pr, head) {
    const rows = sql.all('SELECT id, target, workflow, state, run, pr, head FROM home_tasks WHERE target=? AND pr=?', target, pr);
    for (const row of rows) {
        const kind = taskKind(row.workflow);
        const { state } = commitReviewState(sql, row, head);
        const sameHead = typeof head === 'string' && head.length > 0 && row.head === head;
        if (taskNeedsReview(row.state, kind, sameHead, state)) return true;
    }
    return false;
}

// Read-only lookup for os/bin/os. Never creates, writes or migrates the database.
export function readReviewNeeded(file, target, pr, head) {
    if (!existsSync(file)) return false;
    const db = new DatabaseSync(file, { readOnly: true, timeout: 2000 });
    try {
        db.exec('BEGIN');
        const one = (sql, ...args) => db.prepare(sql).get(...args);
        const all = (sql, ...args) => db.prepare(sql).all(...args);
        const has = name => !!one("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", name);
        if (!has('home_tasks') || !has('home_runs') || !has('runs')) return false;
        return reviewNeededForPull({ one, all }, target, pr, head);
    } finally {
        db.close();
    }
}
