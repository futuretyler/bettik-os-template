import { CANCELLED } from '../bloodflow/src/engine.mjs';
import {
    isLearningEvidence, scorecardIncidentBucket, scorecardRepeatAfterFix, scorecardWorkflowFixLive,
} from '../decision/index.mjs';
import { safeNote } from './safe-note.mjs';
import { acceptedResult } from './outcomes.mjs';

// ISO weeks start at local midnight. Add calendar days, including across daylight saving changes.
const day = (date, offset) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset);
const monday = date => day(date, -((date.getDay() + 6) % 7));
const firstWeek = year => monday(new Date(year, 0, 4));
function weekName(start) {
    const year = day(start, 3).getFullYear();
    const number = 1 + Math.round((start - firstWeek(year)) / 604_800_000);
    return year + '-W' + String(number).padStart(2, '0');
}
function weekStart(week, today) {
    if (week === 'current') return monday(today);
    if (typeof week === 'number') return day(monday(today), 7 * week);
    const match = /^([1-9]\d{3})-W(\d{2})$/.exec(week);
    const start = match && day(firstWeek(Number(match[1])), (Number(match[2]) - 1) * 7);
    if (!start || weekName(start) !== week) throw new Error('Use current or an ISO week such as 2026-W10.');
    if (start > today) throw new Error('Choose this week or an earlier one.');
    return start;
}

const label = text => typeof text === 'string' && text.trim() && safeNote(text) && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)
    ? text.trim().slice(0, 120) : 'unknown';
const time = value => {
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) throw new Error('Invalid scorecard date.');
    return ms;
};
const byCount = (a, b) => b.runs - a.runs || JSON.stringify(a).localeCompare(JSON.stringify(b));

// Only read the columns used for counting. Never copy prompts, answers, task text or correction notes.
function history(db) {
    const all = (query, ...args) => db ? db.prepare(query).all(...args) : [];
    const has = name => !!all("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?", name).length;
    const requests = has('requests');
    const runs = all(`SELECT r.id,r.workflow,r.version,r.status,r.started_at,r.ended_at,
        json_extract(r.input,'$.project') AS target, ${requests ? 'k.key' : 'NULL'} AS request,
        json_extract(r.output,'$.verdict') AS verdict,json_extract(r.output,'$.state') AS state,
        json_extract(r.output,'$.status') AS result
        FROM runs r ${requests ? 'LEFT JOIN requests k ON r.id=k.run' : ''}
        WHERE r.ended_at IS NOT NULL AND r.source_run IS NULL AND r.workflow!='snapshot-home'
        AND r.status IN ('completed','failed') AND r.detail IS NOT ?`, CANCELLED).map(row => {
        const attempt = /^task:(\d+):(\d+)$/.exec(row.request);
        return { id: row.id, target: label(row.target), workflow: label(row.workflow), version: row.version,
            started: time(row.started_at), ended: time(row.ended_at), task: attempt ? Number(attempt[1]) : null,
            first: attempt?.[2] === '1', advanced: acceptedResult(row.workflow, row.status, { ...row, status: row.result }) };
    });
    const steps = all(`SELECT s.run,json_extract(s.request,'$.kind') AS kind,json_extract(s.request,'$.role') AS role,
        json_extract(s.result,'$.model') AS model,coalesce(json_extract(s.result,'$.error'),'')!='' AS error
        FROM steps s JOIN runs r ON r.id=s.run WHERE s.result IS NOT NULL AND r.source_run IS NULL
        AND r.workflow!='snapshot-home' AND r.ended_at IS NOT NULL AND
        (json_extract(s.request,'$.kind')='agent' OR (json_extract(s.request,'$.kind')='ask'
        AND json_type(s.result,'$.answer')='text'))`).map(row => ({
        run: row.run, kind: row.kind, model: label(row.model), role: label(row.role), error: !!row.error,
    }));
    const findings = has('home_findings') ? all(`SELECT f.id,f.source,f.state,f.target,f.category,f.occurred_at,c.run,f.detector,
        r.workflow,r.version,r.started_at,r.source_run
        FROM home_findings f LEFT JOIN corrections c ON c.id=f.correction LEFT JOIN runs r ON r.id=coalesce(c.run,f.detector)
        WHERE r.workflow IS NOT 'snapshot-home'`)
        .filter(row => isLearningEvidence(row.source_run !== null && row.source_run !== undefined, row.state, row.category !== null))
        .map(row => ({ ...row, at: time(row.occurred_at), incidentAt: row.run
            ? Math.min(time(row.started_at), time(row.occurred_at)) : time(row.occurred_at) })) : [];
    const fixes = has('home_proposals') ? all(`SELECT category,target,workflow,version,shipped_at,reopened_by FROM home_proposals
        WHERE shipped_at IS NOT NULL`).map(row => ({ ...row, shipped: time(row.shipped_at) })) : [];
    const finished = has('home_history') && has('home_tasks') ? all(`SELECT t.id,t.target,h.at FROM home_history h
        JOIN home_tasks t ON t.id=CAST(h.note AS INTEGER) WHERE h.action='finish' AND t.state='done'
        AND t.workflow!='manual' AND t.workflow!='snapshot-home'`)
        .map(row => ({ ...row, at: time(row.at.replace(' ', 'T') + 'Z') })) : [];
    return { runs, steps, findings, fixes, finished };
}

function breakdown(runs, steps, corrected) {
    const workflows = [...Map.groupBy(runs, run => run.workflow + ':' + run.version).values()].map(items => ({
        workflow: items[0].workflow, version: items[0].version, runs: items.length,
        advanced: items.filter(run => run.advanced).length, corrected: items.filter(run => corrected.has(run.id)).length,
    })).sort(byCount);
    const ended = new Map(runs.map(run => [run.id, run.advanced]));
    const agents = steps.filter(step => step.kind === 'agent' && ended.has(step.run));
    const models = [...Map.groupBy(agents, step => JSON.stringify([step.role, step.model])).values()].map(items => {
        const ids = new Set(items.map(item => item.run));
        return { role: items[0].role, model: items[0].model, calls: items.length, errors: items.filter(item => item.error).length,
            runs: ids.size, advanced: [...ids].filter(id => ended.get(id)).length };
    }).sort(byCount);
    return { workflows, models };
}

function period(data, project, start, today) {
    const end = day(start, 7);
    const includes = target => !project || target === project || target.startsWith(project + ':');
    const during = at => start <= at && at < end && at <= today;
    const runs = data.runs.filter(run => includes(run.target) && during(run.ended));
    const first = runs.filter(run => run.first);
    const records = data.findings.filter(row => includes(row.target) && during(row.at));
    const incidents = Map.groupBy(records, row => JSON.stringify([row.target, row.category, row.run ?? row.detector ?? row.id]));
    const fixesByClass = Map.groupBy(data.fixes, fix => fix.category);
    const repeats = { repeated: 0, incidents: incidents.size };
    let beforeMerge = 0, afterMerge = 0;
    for (const group of incidents.values()) {
        if (group.some(item => fixesByClass.get(item.category)?.some(fix => scorecardRepeatAfterFix({
            isTrial: item.source_run !== null && item.source_run !== undefined,
            incidentAfterShipped: item.incidentAt > fix.shipped,
            targetInScope: fix.target === '*' || item.target === fix.target || item.target.startsWith(fix.target + ':'),
            isWorkflowFix: !!fix.workflow,
            hasCausalRun: !!item.run,
            sameWorkflow: item.workflow === fix.workflow,
            runVersion: Number.isInteger(item.version) ? item.version : 0,
            fixVersion: Number.isInteger(fix.version) ? fix.version : 0,
        })))) repeats.repeated++;
        const bucket = scorecardIncidentBucket(
            group.some(row => row.source === 'after-merge'),
            group.some(row => ['agent-review', 'human-review'].includes(row.source)),
        );
        if (bucket === 'after_merge') afterMerge++;
        else if (bucket === 'before_merge') beforeMerge++;
    }

    // Attribute later confirmation to the run that actually made the mistake, never to the observing reviewer.
    const causal = Map.groupBy(data.findings.filter(row => row.run), row => row.run);
    const shipped = Map.groupBy(data.fixes.filter(fix => fix.workflow), fix => fix.workflow);
    const recurrence = { incidents: 0, eligible: 0 };
    for (const run of runs) {
        const live = shipped.get(run.workflow)?.filter(fix => scorecardWorkflowFixLive({
            isTrial: false,
            sameWorkflow: fix.workflow === run.workflow,
            runStartedAfterShipped: fix.shipped < run.started,
            runVersion: run.version,
            fixVersion: fix.version,
        }));
        if (!live?.length) continue;
        recurrence.eligible++;
        if (causal.get(run.id)?.some(entry => live.some(fix =>
            fix.category === entry.category && fix.shipped < entry.incidentAt))) recurrence.incidents++;
    }

    // Follow every attempt, even across weeks, for the tasks whose proof was recorded this week.
    const finished = new Set(data.finished.filter(task => includes(task.target) && during(task.at)).map(task => task.id));
    const attempts = new Set(data.runs.filter(run => finished.has(run.task)).map(run => run.id));
    const answers = data.steps.filter(step => step.kind === 'ask' && attempts.has(step.run)).length;
    const corrections = data.findings.filter(item => attempts.has(item.run ?? item.detector) && ['chat', 'human-review'].includes(item.source)).length;
    const recorded = new Set(records.map(row => row.id));
    return { week: weekName(start), from: start.toISOString(), until: end.toISOString(), partial: end > today,
        runs: runs.length, beforeMerge, afterMerge, other: incidents.size - beforeMerge - afterMerge,
        firstAttempt: { passed: first.filter(run => run.advanced).length, total: first.length },
        repeats, recurrence, reopened: data.fixes.filter(fix => recorded.has(fix.reopened_by)).length,
        interventions: { answers, corrections, completed: finished.size }, ...breakdown(runs, data.steps, causal) };
}

/** One immutable database snapshot serves both the dashboard and the command. */
export function scorecards(db, nowMs) {
    const data = history(db);
    const today = new Date(nowMs);
    const projects = [...new Set([...data.runs, ...data.findings, ...data.finished]
        .filter(row => label(row.target) === row.target).map(row => row.target.split(':')[0]))].sort();
    return {
        projects,
        /** @param {number|string} week @param {string|null} project */
        report(week = -1, project = null) {
            const start = weekStart(week, today);
            return { project, current: period(data, project, start, today), previous: period(data, project, day(start, -7), today) };
        },
    };
}

export const ratio = (value, total) => total ? `${Math.round(100 * value / total)}% (${value}/${total})` : '—';
export const perTask = ({ answers, corrections, completed }) => completed
    ? `${((answers + corrections) / completed).toFixed(2)} (${answers + corrections}/${completed})` : '—';
export const activity = row => !!(row.runs || row.beforeMerge || row.afterMerge || row.other || row.interventions.completed);
const count = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;
export const workflowDetail = item => count(item.corrected, 'corrected run');
export const modelDetail = item => `${count(item.errors, 'error')} in ${count(item.calls, 'call')}`;
export const interventionDetail = item => `${count(item.answers, 'answer')} · ${count(item.corrections, 'correction')}`;

export function describeScorecard({ current, previous, project }) {
    const lines = [`Weekly scorecard · ${project ?? 'All projects'} · ${current.week}${current.partial ? ' (in progress)' : ''} vs ${previous.week}`];
    if (!activity(current)) lines.push('No project activity for this week.');
    const metric = (name, value) => lines.push(`${name}  ${value(current)}  ·  ${value(previous)}`);
    metric('Project runs', row => row.runs);
    metric('Finished tasks', row => row.interventions.completed);
    metric('Review catches', row => row.beforeMerge);
    metric('After merge', row => row.afterMerge);
    if (current.other || previous.other) metric('Other incidents', row => row.other);
    metric('First attempt', row => ratio(row.firstAttempt.passed, row.firstAttempt.total));
    metric('Repeat incidents after any fix', row => ratio(row.repeats.repeated, row.repeats.incidents));
    metric('Repeat after a workflow fix', row => ratio(row.recurrence.incidents, row.recurrence.eligible));
    metric('Reopened fixes', row => row.reopened);
    metric('Interventions per finished task', row => perTask(row.interventions));
    for (const week of [current, previous]) {
        if (!week.runs) continue;
        lines.push(`${week.week} · advanced by workflow and model`);
        for (const row of week.workflows) lines.push(`  ${row.workflow} v${row.version} · ${ratio(row.advanced, row.runs)} · ${workflowDetail(row)}`);
        for (const row of week.models) lines.push(`  ${row.role} · ${row.model} · ${ratio(row.advanced, row.runs)} · ${modelDetail(row)}`);
    }
    return lines.join('\n');
}
