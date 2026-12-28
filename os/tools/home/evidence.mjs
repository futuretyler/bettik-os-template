import { realpathSync } from 'node:fs';
import { Fault } from '../bloodflow/src/fault.mjs';
import { advanceReviewCursor, attachRunEvidence, recordEventAction, reviewCursorDue, triageFinding } from '../decision/index.mjs';
import { safeNote } from './safe-note.mjs';
import { actor, home } from './paths.mjs';

export const fail = message => { throw new Fault('learning', message); };
export const now = () => new Date().toISOString();
export const within = (target, scope) => !scope || scope === '*' || target === scope || target.startsWith(scope + ':');

export function positive(value, field = 'ID') {
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) fail(`Supply a positive ${field}.`);
    return Number(value);
}

export function clean(value, field) {
    if (typeof value !== 'string' || !value.trim()) fail(`Supply ${field}.`);
    if (value.length > 600 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) fail(`Keep ${field} on one line of at most 600 characters.`);
    if (!safeNote(value)) fail('Remove secrets and private data before recording evidence.');
    return value.trim();
}

export function category(value) {
    if (value !== clean(value, '--category') || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(value) || value.length > 80) {
        fail('Use a short lowercase category such as missing-proof.');
    }
    return value;
}

export function homeOnly() {
    if (realpathSync(process.cwd()) !== realpathSync(home)) fail('Run this in the personal home.');
}

export function authorize(rules, target) {
    if (target === '@home' || target === '*') homeOnly();
    else rules.authorize(target, 'manage');
}

export function reviewCursor({ one, change, together }) {
    function review() {
        const row = one('SELECT position, reviewed_at, more FROM home_reviews WHERE actor=?', actor);
        const due = reviewCursorDue({
            isLocal: actor === 'local',
            hasRow: !!row,
            hasMore: !!row?.more,
            elapsedDay: !!row && Date.now() - Date.parse(row.reviewed_at) >= 86_400_000,
        });
        return { due, after: row?.position ?? -1, at: row?.reviewed_at ?? null };
    }
    const reviewed = ({ from, through, more }) => together(() => {
        homeOnly();
        const validThrough = /^(0|[1-9]\d*)$/.test(through) && Number.isSafeInteger(Number(through));
        const decision = advanceReviewCursor({
            isLocal: actor === 'local',
            matchesFrom: String(review().after) === from,
            validThrough,
            geFrom: validThrough && Number(through) >= Number(from),
            more: !!more,
            eqFrom: through === from,
        });
        if (decision === 'local_rejected') fail('Only the current T3 home thread can mark a review complete.');
        if (decision === 'cursor_changed') fail('The review cursor changed. Read status again.');
        if (decision === 'invalid_position') fail('Invalid review position.');
        change(`INSERT INTO home_reviews VALUES (?,?,?,?) ON CONFLICT(actor) DO UPDATE SET
            position=excluded.position, reviewed_at=excluded.reviewed_at, more=excluded.more`,
            actor, Number(through), now(), more ? 1 : 0);
        return review();
    });
    return { review, reviewed };
}

function timestamp(value) {
    if (value === undefined) return now();
    const time = Date.parse(value);
    if (!/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value)
        || !Number.isFinite(time) || time > Date.now() || new Date(value.slice(0, 10)).toISOString().slice(0, 10) !== value.slice(0, 10)) {
        fail('Use the original date and time, with its time zone, never a future time.');
    }
    return new Date(time).toISOString();
}

export function evidence({ one, change, together, insertCorrection }, rules, reopen) {
    function get(id) {
        const row = one('SELECT * FROM home_ledger WHERE id=?', id);
        if (row) row.note = safeNote(row.note);
        return row;
    }
    function runTarget(run) {
        const row = one("SELECT json_extract(input,'$.project') AS target,source_run FROM runs WHERE id=?", run);
        const decision = attachRunEvidence({
            hasRun: true, runFound: !!row, isTrial: !!row?.source_run, hasTarget: !!row?.target, sameTarget: true,
        });
        if (decision === 'unknown_run') fail('Unknown run.');
        if (decision === 'trial_rejected') fail('A replay trial cannot be evidence of a new mistake.');
        if (decision === 'missing_target') fail('The run has no project.');
        return row.target;
    }
    function attach(target, { run, step }, name, note, at) {
        const row = run === undefined ? null : one("SELECT json_extract(input,'$.project') AS target,source_run FROM runs WHERE id=?", run);
        const position = run !== undefined && step !== undefined ? positive(step, 'step') - 1 : null;
        const decision = attachRunEvidence({
            hasRun: run !== undefined,
            runFound: !!row,
            isTrial: !!row?.source_run,
            hasTarget: !!row?.target,
            sameTarget: !!row && target === row.target,
            hasStep: step !== undefined,
            stepFound: position !== null && !!one('SELECT 1 FROM steps WHERE run=? AND position=?', run, position),
        });
        if (decision === 'none') return null;
        if (decision === 'step_needs_run') fail('A step needs a run.');
        if (decision === 'unknown_run') fail('Unknown run.');
        if (decision === 'trial_rejected') fail('A replay trial cannot be evidence of a new mistake.');
        if (decision === 'missing_target') fail('The run has no project.');
        if (decision === 'target_mismatch') fail('The run belongs to another project or repository.');
        if (decision === 'missing_step') fail('No such step in this run.');
        return insertCorrection(run, position, `[${name}] ${note}`, at);
    }
    function confirm(id) {
        const item = get(id);
        if (item.category) reopen(item);
        return item;
    }
    // Bloodflow's existing command and page write the text once. The ledger points at that correction.
    function corrected(id, legacy = false) {
        const row = one(`SELECT c.*,r.source_run, json_extract(r.input,'$.project') AS target
            FROM corrections c JOIN runs r ON r.id=c.run WHERE c.id=?`, id);
        if (!legacy) {
            authorize(rules, runTarget(row.run));
            clean(row.text, 'correction');
        }
        const tag = /^\[([a-z0-9]+(?:-[a-z0-9]+)*)] /.exec(row.text)?.[1] ?? null;
        if (!legacy && tag) category(tag);
        const result = change(`INSERT INTO home_findings(event,target,source,correction,category,state,occurred_at,actor)
            VALUES (?,?,'workflow',?,?,'recorded',?,?)`, 'bloodflow/' + id, row.target, id, safeNote(tag), row.created_at, legacy ? 'import' : actor);
        if (!legacy) confirm(result.lastInsertRowid);
    }
    const record = (scope, options) => together(() => {
        const { event, run, source = 'chat' } = options;
        if (event !== clean(event, '--event') || !/^[a-zA-Z0-9][a-zA-Z0-9:_.-]{0,180}$/.test(event)) {
            fail('Use a stable message or incident ID for --event.');
        }
        if (!['chat', 'human-review', 'agent-review', 'after-merge'].includes(source)) fail('Unknown correction source.');
        if (run === undefined && !scope) fail('Select --project, --home or a run.');
        const target = scope ?? runTarget(run);
        authorize(rules, target);
        const name = category(options.category), note = clean(options.value, '--value'), at = timestamp(options.at);
        const existing = one('SELECT * FROM home_ledger WHERE event=?', event);
        const eventDecision = recordEventAction({
            existingFound: !!existing,
            sameTarget: !!existing && existing.target === target,
            sameCategory: !!existing && existing.category === name,
            sameSource: !!existing && existing.source === source,
            sameRun: !!existing && existing.run === (run ?? null),
            sameStep: !!existing && existing.step === (options.step === undefined ? null : positive(options.step, 'step')),
        });
        if (eventDecision === 'conflict') {
            fail('The event already belongs to another correction. Check the original before recording another.');
        }
        if (eventDecision === 'reuse') return existing;
        const correction = attach(target, options, name, note, at);
        const result = change(`INSERT INTO home_findings(event,target,source,correction,category,note,state,occurred_at,actor)
            VALUES (?,?,?,?,?,?,'recorded',?,?)`, event, target, source, correction, name, correction ? null : note, at, actor);
        return confirm(result.lastInsertRowid);
    });
    const triage = (key, options, action) => together(() => {
        const item = get(positive(key));
        if (!item) fail('Unknown finding.');
        authorize(rules, item.target);
        const decision = triageFinding(item.state, !!item.category, action, Boolean(options.value || options.run || options.step));
        if (decision === 'extra_fields_rejected') fail('This correction already has a run and text. Supply only --category.');
        if (decision === 'already_checked') fail('This finding has already been checked.');
        if (decision === 'tag_existing') {
            change('UPDATE home_findings SET category=?, actor=? WHERE id=?', category(options.category), actor, item.id);
        } else if (decision === 'dismiss') {
            change("UPDATE home_findings SET state='dismissed',note=?,actor=? WHERE id=?", clean(options.reason, '--reason'), actor, item.id);
            return get(item.id);
        } else {
            const name = category(options.category), note = clean(options.value, '--value');
            const correction = attach(item.target, options, name, note, item.at);
            change(`UPDATE home_findings SET state='recorded',category=?,note=?,correction=?,actor=? WHERE id=?`,
                name, correction ? null : note, correction, actor, item.id);
        }
        return confirm(item.id);
    });
    return { corrected, record, triage };
}
