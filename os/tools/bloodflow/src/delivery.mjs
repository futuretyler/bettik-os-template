import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { messageAction, messageResult, messageStatus, retryMessage } from '../../decision/index.mjs';
import { Fault } from './fault.mjs';
import { finishJob, forgetJob, isProcess, jobEvidence, jobFolder, startJob } from './jobs.mjs';

// Existing workflow programs and saved results use this exact detail.
const UNCERTAIN = 'Delivery uncertain.';

function sender({ command: [program, ...args] }, request) {
    return { program, args, stdin: JSON.stringify(request) };
}

/** Only live workflow steps arrive here. A trial reuses or simulates its message. */
export async function deliverMessage({ home, config, store }, run, position, text, open, started) {
    const action = messageAction({ addressed: !!run.reply_to, client: !!config.messages, open });
    if (action === 'no_address') return { sent: false, detail: 'The run has no reply address.' };
    if (action === 'no_client') return { sent: false, detail: `${config.file} names no client for messages.` };
    const folder = jobFolder(home, run, position);
    if (action === 'launch') {
        const job = sender(config.messages, { to: run.reply_to, text });
        if (store.host) job.env = store.host.environment(run, position);
        startJob(folder, job);
    }
    // Allow the client to wait for a question card, including time asleep.
    const result = await finishJob(folder, started + 7 * 24 * 3_600_000);
    const status = messageResult(result);
    if (status === 'sent') return { sent: true, detail: '' };
    if (status === 'uncertain') return { sent: false, detail: UNCERTAIN };
    return { sent: false, detail: result.stderr.trim() || `The client ended with code ${result.code}.` };
}

// Cleanup of an earlier attempt must never remove another sender's files.
const retryFolder = (home, run, position, attempt) => join(home, 'jobs', `deliver-${run}-${position}-${attempt}`);

function evidence(home, row) {
    const current = retryFolder(home, row.run, row.position, row.attempts);
    // An older driver used one folder per step, without an attempt suffix.
    const folder = existsSync(current) ? current : join(home, 'jobs', `deliver-${row.run}-${row.position}`);
    const driver = row.pid !== null && isProcess(row.pid, row.run.slice(0, 8));
    // SQLite resolves symlinks. The wrapper may use a different alias for
    // the same directory. Probe by the unique job argument, including its end.
    const job = jobEvidence(folder, row.updated_at, driver, `/jobs/${basename(folder)} `);
    if (!job.finished || driver) return { ...job, finished: false };
    // A read-only dashboard can race the driver's cleanup. Never infer a
    // successful send from a missing or empty exit-code file.
    let code;
    try { code = readFileSync(join(folder, 'code'), 'utf8').trim(); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    return /^\d{1,3}$/.test(code) ? { ...job, code: Number(code) } : { ...job, finished: false };
}

function messages(all, id, position = null) {
    const rows = all(`SELECT s.run, s.position, r.workflow, r.title, r.source_run, r.reply_to IS NOT NULL AND r.reply_to != '' AS addressed,
        json_extract(s.result,'$.sent') AS sent, json_extract(s.result,'$.detail') AS detail,
        d.status AS receipt, coalesce(d.attempts, 0) AS attempts, d.pid, d.updated_at
        FROM steps s JOIN runs r ON r.id = s.run LEFT JOIN deliveries d USING(run, position)
        WHERE (?1 IS NULL OR s.run = ?1) AND (?2 IS NULL OR s.position = ?2)
        AND json_extract(s.request,'$.kind') = 'message' ORDER BY s.ended_at`, id, position);
    // The dashboard may be reading a different database from the launcher.
    let home;
    return rows.map(row => {
        let job;
        if (row.receipt === 'sending') {
            home ??= dirname(all("SELECT file FROM pragma_database_list WHERE name='main'")[0].file);
            job = evidence(home, row);
        }
        const status = messageStatus({ trial: row.source_run !== null, addressed: !!row.addressed,
            failed: row.sent === 0, uncertain: row.detail === UNCERTAIN, receipt: row.receipt }, job);
        return { run: row.run, step: row.position + 1, workflow: row.workflow, title: row.title, status, attempts: row.attempts };
    });
}

export function missedMessages(all, id = null) {
    return messages(all, id).filter(row => row.status !== 'ineligible' && row.status !== 'sent');
}

// The original step remains the source of truth for replay. A retry has its
// own receipt, checked and reserved under the same SQLite write lock.
export function deliveries({ db, all, change, together }, authorize) {
    db.exec(`CREATE TABLE IF NOT EXISTS deliveries (
        run TEXT NOT NULL, position INTEGER NOT NULL, attempts INTEGER NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('sending', 'missed', 'sent', 'uncertain')),
        pid INTEGER, updated_at TEXT NOT NULL, PRIMARY KEY (run, position),
        FOREIGN KEY (run, position) REFERENCES steps (run, position)
    ) STRICT`);
    function claim(run, position, options) {
        return together(() => {
            authorize(run);
            const [item] = messages(all, run, position);
            const { action, receipt } = retryMessage(item?.status ?? 'ineligible', options);
            if (!receipt) return { action };
            if (action === 'already_sent') {
                // A dead driver can leave a successful exit on disk without
                // having updated SQLite. Make the receipt durable on demand.
                change("UPDATE deliveries SET status=?, pid=NULL, updated_at=? WHERE run=? AND position=? AND status='sending'",
                    receipt, new Date().toISOString(), run, position);
                return { action };
            }
            const attempt = item.attempts + 1;
            change(`INSERT INTO deliveries VALUES (?,?,?,?,?,?)
                ON CONFLICT(run, position) DO UPDATE SET attempts=excluded.attempts, status=excluded.status,
                    pid=excluded.pid, updated_at=excluded.updated_at`,
                run, position, attempt, receipt, action === 'send' ? process.pid : null, new Date().toISOString());
            return { action, attempt };
        });
    }
    function finish(run, position, attempt, status) {
        const { changes } = change(`UPDATE deliveries SET status=?, pid=NULL, updated_at=?
            WHERE run=? AND position=? AND attempts=? AND status='sending' AND pid=?`,
            status, new Date().toISOString(), run, position, attempt, process.pid);
        if (!changes) throw new Fault('conflict', 'This delivery attempt no longer owns the receipt.');
    }
    return { missed: id => missedMessages(all, id), claim, finish };
}

const failures = {
    invalid_arguments: 'Choose just one delivery confirmation.',
    not_found: 'This step has no missed message to deliver.',
    busy: 'A delivery is in progress.',
    unknown_outcome: 'Check the destination first. Use --confirm-sent or --confirm-unsent.',
    missing_client: 'Configure a message client before retrying delivery.',
};

export async function redeliver({ store, home, config }, run, step, { 'confirm-sent': sent, 'confirm-unsent': unsent }) {
    const { id } = run, { position } = step;
    process.title = `redeliver ${id}`;
    const { action, attempt } = store.delivery.claim(id, position, { sent, unsent, client: !!config.messages });
    if (Object.hasOwn(failures, action)) throw new Fault(action, failures[action]);
    if (action !== 'send') return { outcome: action };
    const folder = retryFolder(home, id, position, attempt);
    const text = JSON.parse(step.request).text;
    startJob(folder, sender(config.messages, { to: run.reply_to, text, retry: true }));
    const status = messageResult(await finishJob(folder, Date.now() + 24_000));
    store.delivery.finish(id, position, attempt, status);
    forgetJob(folder);
    if (status !== 'sent') throw new Fault('delivery_failed', `Delivery ${status}. Check the destination before retrying.`);
    return { outcome: status };
}
