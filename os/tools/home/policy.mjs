import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { isDriver } from '../bloodflow/src/engine.mjs';
import { Fault } from '../bloodflow/src/fault.mjs';
import { jobEvidence, jobFolder } from '../bloodflow/src/jobs.mjs';
import { authorize as permission, admitAgent, decideGovernance, effectivePause, launchAccessMode, recover, resourceKey } from '../decision/index.mjs';
import { ledger } from './ledger.mjs';
import { report } from './lessons.mjs';
import { scorecards } from './scorecard.mjs';
import { queue, QUEUE_SCHEMA } from './queue.mjs';
import { actor, checkTarget, os, slug } from './paths.mjs';

const schema = `
CREATE TABLE IF NOT EXISTS home_limits (
    id INTEGER PRIMARY KEY CHECK(id=1), maximum INTEGER NOT NULL, pause TEXT, exception TEXT
) STRICT;
INSERT OR IGNORE INTO home_limits(id,maximum) VALUES (1,2);
CREATE TABLE IF NOT EXISTS home_projects (
    name TEXT PRIMARY KEY, owner TEXT, handoff TEXT, pause TEXT,
    scope TEXT NOT NULL DEFAULT 'all' CHECK(scope IN ('all','read','manual'))
) STRICT;
CREATE TABLE IF NOT EXISTS home_runs (
    run TEXT PRIMARY KEY REFERENCES runs(id), target TEXT NOT NULL, actor TEXT NOT NULL,
    resource TEXT NOT NULL, parent TEXT REFERENCES runs(id)
) STRICT;
CREATE INDEX IF NOT EXISTS home_runs_resource ON home_runs(target, resource);
CREATE TABLE IF NOT EXISTS home_history (
    id INTEGER PRIMARY KEY, project TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
    note TEXT NOT NULL, at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;`;

function resource(workflow, input) {
    // Blood decides which identity key governs duplicate prevention; host formats and hashes.
    const kind = resourceKey(workflow, !!input.pr);
    if (kind === 'pull_request') return `${workflow}:${input.pr}`;
    const key = kind === 'task_text' ? input.task.trim() : Object.entries(input).sort(([a], [b]) => a.localeCompare(b));
    return workflow + ':' + createHash('sha256').update(JSON.stringify(key)).digest('hex');
}

export function controls({ one, all, change, together }) {
    const limits = () => one('SELECT maximum, pause, exception FROM home_limits');
    const record = name => one('SELECT * FROM home_projects WHERE name=?', name) ?? { name, owner: null, handoff: null, pause: null, scope: 'all' };
    const history = (project, action, note = '') => change('INSERT INTO home_history(project,actor,action,note) VALUES (?,?,?,?)', project, actor, action, note);
    function state(name) {
        const global = limits();
        const row = record(name);
        const source = effectivePause({
            projectPaused: !!row.pause,
            globalPaused: !!global.pause,
            isException: global.exception === name,
        });
        const paused = source === 'project' ? row.pause : source === 'global' ? global.pause : null;
        return { ...row, paused };
    }
    function authorize(target, mode = 'write') {
        const name = slug(checkTarget(target));
        const row = state(name);
        const reason = permission(row.scope, mode, { owned: !!row.owner && row.owner !== actor, paused: !!row.paused });
        if (reason === 'owned') throw new Fault(reason, `${name} belongs to ${row.owner}. Ask for a handoff.`);
        if (reason === 'paused') throw new Fault(reason, `${name} is paused. ${row.paused}`);
        if (reason) throw new Fault(reason, `${name} permits ${row.scope} work only.`);
    }
    function manage(action, name, value, options) {
        const { note, reason = 'Paused by the owner.', except, from } = options;
        const globalAction = ['pause', 'resume'].includes(action) && name === 'all' ? `${action}_all` : action;
        if (!['limit', 'pause_all', 'resume_all', 'claim', 'handoff', 'scope', 'pause', 'resume'].includes(globalAction)) {
            throw new Fault('invalid_arguments', 'Unknown project action.');
        }
        const limitNum = action === 'limit' ? Number(name) : 0;
        const validLimit = action === 'limit' && Number.isSafeInteger(limitNum) && limitNum >= 0 && limitNum <= 0x7fffffff;
        const row = ['limit', 'pause_all', 'resume_all'].includes(globalAction) ? null : state(name);
        const decision = decideGovernance(globalAction, {
            scope: row?.scope ?? 'all',
            paused: !!row?.paused,
            hasOwner: !!row?.owner,
            isOwner: !!row?.owner && row.owner === actor,
            hasFrom: !!from,
            fromMatchesOwner: !!from && from === row?.owner,
            hasDestination: !!value?.trim(),
            hasNote: !!note?.trim(),
            hasExcept: !!except,
            validScope: ['manual', 'read', 'all'].includes(value),
            validLimit,
            limitValue: validLimit ? limitNum : 0,
        });
        if (decision === 'deny_invalid_limit') throw new Fault('limit', 'Choose an agent limit from 1 to 100.');
        if (decision === 'deny_except_only_pause_all') throw new Fault('invalid_arguments', 'Use --except only with pause all.');
        if (decision === 'deny_owned') throw new Fault('owned', `${name} belongs to ${row.owner}. Ask for a handoff.`);
        if (decision === 'deny_takeover_evidence') throw new Fault('owned', 'A takeover needs the current owner and a handoff note.');
        if (decision === 'deny_handoff_args') throw new Fault('handoff', 'Claim the project first. Include a destination and --note.');
        if (decision === 'deny_invalid_scope') throw new Fault('scope', 'Choose manual, read or all.');

        if (decision === 'set_limit') {
            change('UPDATE home_limits SET maximum=?', limitNum);
            history('*', 'limit', name);
            return limits();
        }
        if (decision === 'set_global_pause' || decision === 'clear_global_pause') {
            change('UPDATE home_limits SET pause=?, exception=?', decision === 'set_global_pause' ? reason : null, except ?? null);
            history('*', action, decision === 'set_global_pause' ? JSON.stringify({ reason, except }) : '');
            return limits();
        }
        change('INSERT OR IGNORE INTO home_projects(name) VALUES (?)', name);
        if (decision === 'noop') return state(name);
        if (decision === 'set_owner') {
            change('UPDATE home_projects SET owner=?,handoff=coalesce(?,handoff) WHERE name=?', actor, note ?? null, name);
        } else if (decision === 'transfer_owner') {
            const nextOwner = action === 'claim' ? actor : value;
            if (action === 'claim') {
                change('UPDATE home_projects SET owner=?,handoff=coalesce(?,handoff) WHERE name=?', nextOwner, note ?? null, name);
            } else {
                change('UPDATE home_projects SET owner=?,handoff=? WHERE name=?', nextOwner, note, name);
            }
        } else if (decision === 'set_scope') {
            change('UPDATE home_projects SET scope=? WHERE name=?', value, name);
        } else if (decision === 'set_project_pause' || decision === 'clear_project_pause') {
            change('UPDATE home_projects SET pause=? WHERE name=?', decision === 'set_project_pause' ? reason : null, name);
        }
        history(name, action, [value, note, decision === 'set_project_pause' ? reason : null].filter(Boolean).join(' '));
        return state(name);
    }
    function active(except = '') {
        const open = all(`SELECT r.id, r.pid, s.position, s.started_at FROM steps s JOIN runs r ON r.id=s.run
            WHERE r.ended_at IS NULL AND s.result IS NULL AND json_extract(s.request,'$.kind')='agent' AND s.run!=?`, except);
        if (!open.length) return 0;
        // The dashboard may be reading a different database from the launcher.
        const home = dirname(one("SELECT file FROM pragma_database_list WHERE name='main'").file);
        return open.filter(row => {
            const folder = jobFolder(home, row, row.position);
            return recover(jobEvidence(folder, row.started_at, isDriver(row))) === 'wait';
        }).length;
    }
    const permits = (scope, workflow, input) => {
        const mode = launchAccessMode(workflow, { post: !!input.post });
        return mode === null || permission(scope, mode, { owned: false, paused: false }) === null;
    };
    return { authorize, limits, state, active, history, permits, manage: (...args) => together(() => manage(...args)),
        log: name => all('SELECT * FROM home_history WHERE project=? OR project=? ORDER BY id DESC LIMIT 20', name, '*') };
}

function attach(sql) {
    const { db, one, change } = sql;
    db.exec(schema + QUEUE_SCHEMA);
    const rules = controls(sql);
    const tasks = queue(sql, rules);
    const learning = ledger(sql, rules);
    function authorize(run, { cancel = false } = {}) {
        const input = JSON.parse(run.input);
        const mode = launchAccessMode(run.workflow, {
            post: !!input.post,
            trial: !!run.source_run,
            fresh: !!run.fresh,
            cancel: !!cancel,
        });
        if (mode === null) return;
        rules.authorize(input.project, mode);
    }
    function parentFactsFor(parent, input, rawInput) {
        if (!parent) return { hasParent: false };
        const position = Number(process.env.BLOODFLOW_STEP || 0) - 1;
        const caller = one(`SELECT h.target, r.workflow, r.status, r.input, s.request, s.result
            FROM home_runs h JOIN runs r ON h.run=r.id
            LEFT JOIN steps s ON s.run=r.id AND s.position=?
            WHERE r.id=?`, position, parent);
        const step = caller?.request ? JSON.parse(caller.request) : null;
        const dataIndex = Array.isArray(step?.args) ? step.args.indexOf('--data') : -1;
        const callerPr = caller ? JSON.parse(caller.input).pr : undefined;
        return {
            hasParent: true,
            parentFound: !!caller,
            sameTarget: caller?.target === input.project,
            parentIsWatcher: caller?.workflow === 'pr-watch',
            parentRunning: caller?.status === 'running',
            stepOpen: !!caller?.request && caller.result === null,
            stepIsFix: step?.kind === 'command' && step?.name === 'fix',
            samePayload: dataIndex >= 0 && step.args[dataIndex + 1] === rawInput,
            samePr: !!input.pr && callerPr === input.pr,
        };
    }
    function started(run, request) {
        authorize(run);
        const input = JSON.parse(run.input);
        const key = run.source_run ? null : resource(run.workflow, input);
        const other = run.source_run ? null : one(`SELECT h.run FROM home_runs h JOIN runs r ON h.run=r.id
            WHERE h.target=? AND h.resource=? AND r.ended_at IS NULL`, input.project, key);
        const parent = run.source_run ? null : (process.env.BLOODFLOW_RUN_ID || null);
        const parentFacts = run.source_run ? { hasParent: false } : parentFactsFor(parent, input, run.input);
        const decision = tasks.started(run, request, {
            trial: !!run.source_run,
            activeDuplicate: !!other,
            otherRun: other?.run ?? null,
            parentFacts,
        });
        if (decision === 'allow_trial') return;
        change('INSERT INTO home_runs VALUES (?,?,?,?,?)', run.id, input.project, actor, key, parent);
    }
    function beforeStep(run, step) {
        authorize(run);
        if (step.kind === 'command' && step.name === 'read-task') os('task-file', step.args[0]);
        if (step.kind !== 'agent') return;
        const input = JSON.parse(run.input);
        // Re-read the target after long waits. Never start an agent on a moved checkout.
        const it = os('project', input.project);
        if (step.directory && step.directory !== it.checkout) throw new Fault('project_changed', 'The agent directory no longer matches the registered checkout.');
        const reason = admitAgent(step.role, step.read_only, rules.active(run.id), rules.limits().maximum);
        if (reason === 'scope') throw new Fault(reason, 'Only a builder can request an editing step.');
        if (reason) throw new Fault(reason, 'All agent slots are busy. Resume this run when a slot opens.');
    }
    function recentRuns(project) {
        const fields = `id, workflow, version, title, status, detail, started_at, ended_at, pid, json_extract(input, '$.project') AS target`;
        return sql.all(`WITH selected AS (
            SELECT ${fields}, rowid AS ordinal FROM runs WHERE source_run IS NULL
            AND (?1 IS NULL OR target=?1 OR target LIKE ?1 || ':%')
        ) SELECT * FROM selected WHERE ended_at IS NULL
          UNION ALL SELECT * FROM (SELECT * FROM selected WHERE ended_at IS NOT NULL ORDER BY started_at DESC, ordinal DESC LIMIT 100)
          ORDER BY started_at DESC, ordinal DESC`, project ?? null);
    }
    return { rules, tasks, recentRuns, authorize, started, beforeStep, learning,
        corrected: learning.corrected, observed: learning.observed,
        versionAdded: learning.versionAdded, beforeApproval: learning.beforeApproval,
        settled(run) {
            tasks.settled(run);
            learning.settled(run);
        },
        lessons: (store, target, options) => report(sql, store, target, options),
        scorecard: (target, week) => sql.together(() => scorecards(db, Date.now()).report(week, target)),
        environment: (run, position) => ({ ...process.env, BLOODFLOW_RUN_ID: run.id, BLOODFLOW_STEP: String(position + 1) }) };
}

export const personal = { name: 'personal home', attach };
