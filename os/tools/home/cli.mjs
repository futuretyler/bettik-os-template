import { parseArgs } from 'node:util';
import { Fault } from '../bloodflow/src/fault.mjs';
import { openStore } from '../bloodflow/src/store.mjs';
import { runView } from '../bloodflow/src/views.mjs';
import { join } from 'node:path';
import { actor, bin, checkTarget, database, os, slug } from './paths.mjs';
import { describeLessons } from './lessons.mjs';
import { dispatch, launchOptions, taskCommand } from './tasks.mjs';
import { learnCommand } from './learn.mjs';
import { evalCommand } from './evaluations.mjs';
import { describeScorecard } from './scorecard.mjs';
import { readReviewNeeded } from './reviews.mjs';
import { personal } from './policy.mjs';

const text = { type: 'string' }, flag = { type: 'boolean' };
const commands = {
    scorecard: ['[PROJECT] [--week current|YYYY-Www] [--json]', 0, 1, { week: text, json: flag }],
    lessons: ['[PROJECT] [--days N | --month YYYY-MM] [--json]', 0, 1, { days: text, month: text, json: flag }],
    dispatch: ['[PROJECT] [--detach] [--reply-to THREAD]', 0, 1, launchOptions],
    inbox: ['[TEXT] [--project TARGET]', 0, 1, { project: text }],
    decision: ['TARGET QUESTION', 2, 2, {}], decide: ['ID ANSWER', 2, 2, {}],
    status: ['[PROJECT] [--json]', 0, 1, { json: flag }],
    claim: ['PROJECT [--from OWNER --note TEXT]', 1, 1, { from: text, note: text }],
    handoff: ['PROJECT OWNER --note TEXT', 2, 2, { note: text }],
    pause: ['PROJECT|all [--except PROJECT] [--reason TEXT]', 1, 1, { except: text, reason: text }],
    resume: ['PROJECT|all', 1, 1, {}],
    scope: ['PROJECT manual|read|all', 2, 2, {}],
    limit: ['NUMBER', 1, 1, {}],
    guard: ['TARGET read|write', 2, 2, {}],
    'review-needed': ['TARGET PR HEAD', 3, 3, {}],
};

function overview(store, selected) {
    const { rules } = store.host;
    const projects = os('list', '--json').filter(row => !selected || row.name === selected).map(row => ({ ...row, ...rules.state(row.name) }));
    const runs = store.host.recentRuns(selected).map(run => ({ ...runView(run), target: run.target }));
    const pending = store.workflows().flatMap(workflow => {
        const active = store.active(workflow) ?? null;
        const latest = store.versions(workflow).at(-1)?.number;
        return latest && !store.approvals(workflow).some(row => row.version === latest) ? [{ workflow, active, latest }] : [];
    });
    const missed = store.delivery.missed().filter(item => !selected || slug(JSON.parse(store.run(item.run).input).project) === selected);
    return { actor, projects, learning: store.host.learning.status(selected), ...store.host.tasks.list(selected), limits: rules.limits(), active: rules.active(), pending, runs, missed,
        ...(selected ? { history: rules.log(selected) } : {}) };
}

function summary(status) {
    const { limits, projects, active, pending, missed, runs } = status;
    const lines = [`${projects.length} projects · ${active}/${limits.maximum} agents · ${pending.length} workflow updates · ${missed.length} missed messages`];
    const { learning } = status;
    if (learning.review.due) lines.push('Review this home thread for missed corrections.');
    if (learning.pending || learning.proposals.length || learning.attention.length || learning.workflows.length) {
        lines.push(`Learning · ${learning.pending} to check · ${learning.proposals.length} open proposals · ${learning.attention.length} classes to review · ${learning.workflows.length} workflows · ${join(bin, 'os')} learn list`);
    }
    if (limits.pause) lines.push(`Paused${limits.exception ? ' except ' + limits.exception : ''} · ${limits.pause}`);
    for (const row of projects) {
        lines.push([row.name, row.owner ?? 'unclaimed', row.scope, row.paused && 'paused · ' + row.paused, row.problem, row.handoff].filter(Boolean).join(' | '));
    }
    for (const item of status.inbox) lines.push(`Idea ${item.id} · ${item.text}`);
    for (const item of status.decisions) lines.push(`Decision ${item.id} · ${item.target} · ${item.question}`);
    for (const item of status.tasks.filter(row => row.state !== 'done')) {
        lines.push(`#${item.id} ${item.target} · ${item.title} · ${item.state} · ${item.next}`);
    }
    for (const run of runs.filter(row => !row.endedAt)) lines.push(`${run.status} · ${run.target} · ${run.workflow} · ${run.id}`);
    for (const item of missed) lines.push(`${item.status} · ${item.workflow} · ${item.run} step ${item.step}`);
    for (const { workflow, active, latest } of pending) lines.push(`${workflow} · active ${active ?? 'none'} · review v${latest}`);
    return lines.join('\n');
}

function main([action, ...args]) {
    const handlers = { task: taskCommand, learn: learnCommand, eval: evalCommand };
    if (Object.hasOwn(handlers, action)) {
        const store = openStore(database, personal);
        try { return handlers[action](store, args); } finally { store.close(); }
    }
    const [syntax, least, most, options] = commands[action];
    const { positionals, values } = parseArgs({ args, options: { ...options, help: flag }, allowPositionals: true });
    if (values.help) return `os ${action} ${syntax}`;
    if (positionals.length < least || positionals.length > most) throw new Fault('usage', `Usage: os ${action} ${syntax}`);
    const [name, value] = positionals;
    if (values.reason !== undefined && !values.reason.trim()) throw new Fault('usage', 'Supply a reason or omit --reason.');
    const global = ['pause', 'resume'].includes(action) && name === 'all';
    if (values.project) os('project', checkTarget(values.project));
    if (!['limit', 'guard', 'review-needed', 'inbox', 'decide'].includes(action) && !global && name) os('project', checkTarget(name));
    if (values.except) os('project', checkTarget(values.except));
    if (action === 'review-needed') {
        const pr = Number(value);
        if (!Number.isSafeInteger(pr) || pr < 1) throw new Fault('usage', 'Use a positive pull request number.');
        return readReviewNeeded(join(database, 'bloodflow.sqlite'), checkTarget(name), pr, positionals[2]);
    }
    const store = openStore(database, personal);
    try {
        const { rules, tasks } = store.host;
        if (action === 'inbox') return name ? tasks.record(action, values.project, name) : tasks.list(values.project && slug(values.project)).inbox;
        if (action === 'decision') return tasks.record(action, name, value);
        if (action === 'decide') return tasks.record(action, null, value, name);
        if (action === 'dispatch') return dispatch(store, name, values);
        if (action === 'scorecard') {
            const data = store.host.scorecard(name, values.week);
            return values.json ? data : describeScorecard(data);
        }
        if (action === 'guard') {
            rules.authorize(name, value);
            return;
        }
        if (action === 'lessons') {
            const data = store.host.lessons(store, name, values);
            return values.json ? data : describeLessons(data);
        }
        if (action === 'status') {
            const status = overview(store, name && slug(name));
            return values.json ? status : summary(status);
        }
        return rules.manage(action, slug(name), value, { ...values, except: values.except && slug(values.except) });
    } finally { store.close(); }
}

try {
    const result = main(process.argv.slice(2));
    if (result !== undefined) console.log(typeof result === 'string' ? result : JSON.stringify(result));
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
