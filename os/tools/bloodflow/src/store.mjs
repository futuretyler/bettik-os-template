// The one database: each version of each workflow, each run with its steps, and each correction.
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { changeRun, decideRequestKey, initialRun } from '../../decision/index.mjs';
import { deliveries } from './delivery.mjs';
import { Fault } from './fault.mjs';

const SCHEMA = `
CREATE TABLE versions (
    workflow TEXT NOT NULL, number INTEGER NOT NULL, source TEXT NOT NULL, description TEXT NOT NULL,
    program BLOB NOT NULL, sha256 TEXT NOT NULL, toolchain TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY (workflow, number)
) STRICT;
-- The last approval of a workflow names the version that new runs use, so an approval is never changed.
CREATE TABLE approvals (
    id INTEGER PRIMARY KEY, workflow TEXT NOT NULL, version INTEGER NOT NULL, at TEXT NOT NULL,
    FOREIGN KEY (workflow, version) REFERENCES versions (workflow, number)
) STRICT;
CREATE TABLE runs (
    id TEXT PRIMARY KEY, workflow TEXT NOT NULL, version INTEGER NOT NULL, input TEXT NOT NULL, reply_to TEXT,
    -- Set for a trial: the past run that gives the recorded results.
    source_run TEXT REFERENCES runs (id), fresh INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('running', 'waiting', 'stuck', 'unknown', 'failed', 'completed')),
    title TEXT NOT NULL DEFAULT '', output TEXT, detail TEXT, pid INTEGER, started_at TEXT NOT NULL, ended_at TEXT,
    FOREIGN KEY (workflow, version) REFERENCES versions (workflow, number)
) STRICT;
CREATE INDEX runs_by_start ON runs (workflow, started_at);
CREATE TABLE steps (
    run TEXT NOT NULL REFERENCES runs (id), position INTEGER NOT NULL, request TEXT NOT NULL, result TEXT,
    -- Set in a trial: the position in the past run whose result this step has.
    reused INTEGER, started_at TEXT NOT NULL, ended_at TEXT,
    PRIMARY KEY (run, position)
) STRICT;
CREATE TABLE corrections (
    id INTEGER PRIMARY KEY, run TEXT NOT NULL REFERENCES runs (id),
    -- NULL: the correction is of the result of the run.
    position INTEGER, text TEXT NOT NULL, created_at TEXT NOT NULL,
    -- The version that says it corrects this.
    version INTEGER
) STRICT;
PRAGMA user_version = 1;`;

// Format 1 automatically activated every version until the first run. Keep the history,
// but require a decision for an unused workflow with only those automatic activations.
const CONFIRM_APPROVALS = `
ALTER TABLE approvals ADD COLUMN automatic INTEGER NOT NULL DEFAULT 0 CHECK (automatic IN (0, 1));
UPDATE approvals SET automatic = 1 WHERE workflow IN (
    SELECT a.workflow FROM approvals a
    WHERE NOT EXISTS (SELECT 1 FROM runs r WHERE r.workflow = a.workflow)
    GROUP BY a.workflow
    HAVING count(*) = count(DISTINCT a.version)
       AND count(*) = (SELECT count(*) FROM versions v WHERE v.workflow = a.workflow)
);
CREATE VIEW approved_versions AS SELECT id, workflow, version, at FROM approvals WHERE automatic = 0;
PRAGMA user_version = 2;`;

const now = () => new Date().toISOString();

// Check the whole batch before starting a trial, then each source again
// under the same write lock that creates the run.
export function initialStatus(workflow, source) {
    const status = initialRun(workflow, source);
    if (!status) throw new Fault('invalid_arguments', `Can't try ${workflow} on the run ${source.id}. It is ${source.status} and belongs to ${source.workflow}. A trial needs a completed or failed run of the same workflow.`, { usage: true });
    return status;
}

/** Read this snapshot's saved runs and trials without opening a writer or migrating the database. */
export function replayReader({ one, all }) {
    const findRun = (id) => one('SELECT * FROM runs WHERE id = ?', id);
    return {
        active: (workflow) => one('SELECT version FROM approved_versions WHERE workflow = ? ORDER BY id DESC LIMIT 1', workflow)?.version,
        findRun,
        run(id) {
            const row = findRun(id);
            if (!row) throw new Fault('not_found', `Couldn't find the run ${id}.`, { next: ['bloodflow list'] });
            return row;
        },
        steps: (run) => all('SELECT * FROM steps WHERE run = ? ORDER BY position', run),
        trialsOfVersion: (workflow, version) => all('SELECT * FROM runs WHERE workflow = ? AND version = ? AND source_run IS NOT NULL ORDER BY rowid', workflow, version),
        /** The corrections of a workflow, with the version of the run that was wrong. */
        corrections: (workflow) => all(
            'SELECT corrections.*, runs.version AS run_version FROM corrections JOIN runs ON runs.id = corrections.run WHERE runs.workflow = ? ORDER BY corrections.id', workflow,
        ),
    };
}

export function openStore(home, extension = undefined) {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const file = join(home, 'bloodflow.sqlite');
    const db = new DatabaseSync(file, { timeout: 10_000 });
    chmodSync(file, 0o600);
    // No WAL journal: SQLite does not wait for the lock that the switch to WAL needs, so two first starts at once fail.
    db.exec('PRAGMA foreign_keys = ON');
    const all = (sql, ...values) => db.prepare(sql).all(...values);
    const one = (sql, ...values) => db.prepare(sql).get(...values);
    const change = (sql, ...values) => db.prepare(sql).run(...values);
    const together = (work) => {
        db.exec('BEGIN IMMEDIATE');
        try {
            const result = work();
            db.exec('COMMIT');
            return result;
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
    };
    const insertCorrection = (run, position, text, at = now()) => Number(change(
        'INSERT INTO corrections (run, position, text, created_at) VALUES (?, ?, ?, ?)', run, position, text, at).lastInsertRowid);
    const sql = { db, all, one, change, together, insertCorrection };
    const host = together(() => {
        const { user_version: found } = one('PRAGMA user_version');
        if (found === 0) db.exec(SCHEMA);
        if (found === 0 || found === 1) db.exec(CONFIRM_APPROVALS);
        else if (found !== 2) throw new Fault('newer_database', `${file} has format ${found}, and this bloodflow reads formats 1 and 2.`);
        // Managed databases require the same host for detached resumes and interactive commands.
        db.exec('CREATE TABLE IF NOT EXISTS bloodflow_host (name TEXT PRIMARY KEY) STRICT');
        const identity = one('SELECT name FROM bloodflow_host');
        if (identity && identity.name !== extension?.name) throw new Fault('wrong_host', 'Use the ' + identity.name + ' launcher for this database.');
        if (extension && !identity) change('INSERT INTO bloodflow_host VALUES (?)', extension.name);
        db.exec('CREATE TABLE IF NOT EXISTS requests (key TEXT PRIMARY KEY, run TEXT NOT NULL REFERENCES runs(id)) STRICT');
        return extension?.attach(sql);
    });

    const reader = replayReader(sql);
    const known = () => all('SELECT DISTINCT workflow FROM versions ORDER BY workflow').map((row) => row.workflow);

    // Call only inside the transaction that obtained the decision. An answer
    // and the transition out of waiting must survive a crash together.
    function saveRun(id, next, { output = null, detail = null } = {}) {
        change('UPDATE runs SET status = ?, output = ?, detail = ?, pid = NULL, ended_at = ? WHERE id = ?',
            next.status, output, detail, next.ended ? now() : null, id);
        host?.settled(reader.run(id));
    }
    function saveResult(run, position, result) {
        const { changes } = change('UPDATE steps SET result = ?, ended_at = ? WHERE run = ? AND position = ? AND result IS NULL', result, now(), run, position);
        if (changes === 0) throw new Fault('conflict', `Step ${position + 1} of the run ${run} has a result already.`, { next: [`bloodflow inspect ${run}`] });
        host?.observed?.(run, position, result);
    }
    function control(run, event, busy) {
        const next = changeRun(run, event, { busy });
        if (!next.reason) return next;
        const action = event === 'claim' ? 'resume' : 'cancel';
        const message = next.reason === 'busy' ? `Another process already runs ${run.id}.` : `Can't ${action} the run ${run.id}. It is ${run.status}.`;
        throw new Fault(next.reason, message, { next: [`bloodflow inspect ${run.id}`] });
    }
    const store = {
        host,
        delivery: deliveries(sql, id => host?.authorize(reader.run(id))),
        close: () => db.close(),
        ...reader,
        workflows: known,
        versions: (workflow) => all('SELECT number, description, sha256, toolchain, created_at FROM versions WHERE workflow = ? ORDER BY number', workflow),
        version(workflow, number = reader.active(workflow)) {
            const row = number === undefined ? undefined : one('SELECT * FROM versions WHERE workflow = ? AND number = ?', workflow, number);
            if (row) return row;
            if (number === undefined && known().includes(workflow)) {
                throw new Fault('not_approved', `No approved version of ${workflow}. Review it before starting a run.`, { next: [`bloodflow inspect ${workflow}`] });
            }
            if (!known().includes(workflow)) {
                throw new Fault('not_found', `Couldn't find the workflow ${workflow}. Known workflows: ${known().join(', ') || 'none'}.`, { next: ['bloodflow list'] });
            }
            throw new Fault('not_found', `Couldn't find version ${number} of ${workflow}.`, { next: [`bloodflow inspect ${workflow}`] });
        },
        addVersion: (workflow, { source, description, program, sha256, toolchain }, corrections) => together(() => {
            const number = (one('SELECT max(number) AS last FROM versions WHERE workflow = ?', workflow).last ?? 0) + 1;
            change('INSERT INTO versions VALUES (?, ?, ?, ?, ?, ?, ?, ?)', workflow, number, source, description, program, sha256, toolchain, now());
            for (const id of corrections) {
                const row = one('SELECT runs.workflow FROM corrections JOIN runs ON runs.id = corrections.run WHERE corrections.id = ?', id);
                if (row?.workflow !== workflow) throw new Fault('not_found', `Couldn't find correction ${id} of ${workflow}.`, { next: [`bloodflow inspect ${workflow}`] });
                change('UPDATE corrections SET version = ? WHERE id = ?', number, id);
            }
            host?.versionAdded?.(workflow, number, corrections);
            return number;
        }),
        approve: (workflow, version) => together(() => {
            const at = now();
            host?.beforeApproval?.(store, workflow, version, at);
            return change('INSERT INTO approvals (workflow, version, at) VALUES (?, ?, ?)', workflow, version, at);
        }),
        approvals: (workflow) => all('SELECT version, at FROM approved_versions WHERE workflow = ? ORDER BY id', workflow),
        automaticApprovals: (workflow) => all('SELECT version, at FROM approvals WHERE workflow = ? AND automatic = 1 ORDER BY id', workflow),

        addRun: ({ id, workflow, version, input, replyTo = null, sourceRun = null, fresh = false, request = undefined }) => together(() => {
            const hasRequest = request !== undefined;
            const validKey = hasRequest && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(request);
            const past = validKey ? one('SELECT r.* FROM requests k JOIN runs r ON r.id=k.run WHERE k.key=?', request) : null;
            const keyDecision = decideRequestKey({
                hasRequest,
                validKey,
                found: !!past,
                sameWorkflow: !!past && workflow === past.workflow,
                sameInput: !!past && isDeepStrictEqual(JSON.parse(input), JSON.parse(past.input)),
                sameReplyTo: !!past && replyTo === past.reply_to,
            });
            if (keyDecision === 'invalid_key') throw new Fault('invalid_request', 'Use a short, nonempty request key.');
            if (keyDecision === 'conflict') throw new Fault('conflict', 'The request key already belongs to a different request.');
            if (keyDecision === 'reuse') return past.id;
            const status = initialStatus(workflow, sourceRun === null ? null : store.run(sourceRun));
            change('INSERT INTO runs (id, workflow, version, input, reply_to, source_run, fresh, status, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                id, workflow, version, input, replyTo, sourceRun, fresh ? 1 : 0, status, now());
            if (request) change('INSERT INTO requests VALUES (?,?)', request, id);
            host?.started(store.run(id), request);
            return id;
        }),
        runs: ({ workflow, trialsOf, ended = false, limit }) => all(
            `SELECT * FROM runs WHERE (?1 IS NULL OR workflow = ?1) AND source_run IS ?2 AND (?3 = 0 OR ended_at IS NOT NULL) ORDER BY started_at DESC, rowid DESC LIMIT ?4`,
            workflow ?? null, trialsOf ?? null, ended ? 1 : 0, limit,
        ),
        checkClaim(id, isDriver, pid) {
            const run = store.run(id);
            host?.authorize(run);
            return control(run, 'claim', run.pid !== pid && isDriver(run));
        },
        /** Check again under the write lock, even when the launcher checked before detaching. */
        claim: (id, pid, isDriver) => together(() => {
            const next = store.checkClaim(id, isDriver, pid);
            change('UPDATE runs SET pid = ?, status = ?, detail = NULL WHERE id = ?', pid, next.status, id);
        }),
        setTitle: (id, title) => change('UPDATE runs SET title = ? WHERE id = ?', title, id),
        answer: (id, position, value) => together(() => {
            const run = store.run(id);
            host?.authorize(run);
            const last = store.steps(id).at(-1);
            const currentQuestion = last?.position === position && last.result === null && JSON.parse(last.request).kind === 'ask';
            const next = changeRun(run, 'answer', { currentQuestion });
            if (next.reason) throw new Fault(next.reason, `The run ${id} does not wait for an answer to step ${position + 1}. It is ${run.status}.`, { next: [`bloodflow inspect ${id}`] });
            saveResult(id, position, JSON.stringify({ answer: value }));
            saveRun(id, next);
        }),
        cancel: (id, detail, isDriver, stop) => together(() => {
            const run = store.run(id);
            host?.authorize(run, { cancel: true });
            const next = control(run, 'cancel', isDriver(run));
            const last = store.steps(id).at(-1);
            if (last?.result === null) stop(last.position);
            saveRun(id, next, { detail });
        }),
        settle: (id, event, data = {}) => together(() => {
            const run = store.run(id);
            const next = changeRun(run, event);
            if (next.reason) throw new Fault(next.reason, `Can't apply ${event} to the ${run.status} run ${id}.`);
            if (data.unmatched) {
                // Record the missing trial evidence without reserving a slot for
                // a step the driver will never execute.
                change('INSERT INTO steps VALUES (?, ?, ?, NULL, NULL, ?, NULL)', id, data.unmatched.position, data.unmatched.request, now());
            }
            saveRun(id, next, data);
        }),
        addStep: (run, position, request, { result = null, reused = null } = {}) => together(() => {
            if (result === null) host?.beforeStep(store.run(run), JSON.parse(request));
            change('INSERT INTO steps VALUES (?, ?, ?, ?, ?, ?, ?)', run, position, request, result, reused, now(), result === null ? null : now());
        }),
        /** Saves the result of a step. A step has one result, so a second one is refused. */
        setResult: (run, position, result) => together(() => saveResult(run, position, result)),
        restartStep: (run, position) => together(() => {
            host?.beforeStep(store.run(run), JSON.parse(store.steps(run)[position].request));
            change('UPDATE steps SET started_at = ? WHERE run = ? AND position = ?', now(), run, position);
        }),

        addCorrection: (run, position, text) => together(() => {
            const id = insertCorrection(run, position, text);
            host?.corrected?.(id);
            return id;
        }),
    };
    return store;
}
