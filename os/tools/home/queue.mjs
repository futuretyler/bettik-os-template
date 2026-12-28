import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { Fault } from '../bloodflow/src/fault.mjs';
import { home, os, slug } from './paths.mjs';
import { checkDirectBuild, requireQuality, taskIssues } from './task-check.mjs';
import { allowBuildIntake, finishBuild, headUpdate, launchAuthorize, readiness, settlementAction, taskKind, transition } from '../decision/index.mjs';
import { acceptedResult } from './outcomes.mjs';
import { commitReviewState, isStaleHeadUpdate } from './reviews.mjs';

export const QUEUE_SCHEMA = `
CREATE TABLE IF NOT EXISTS home_tasks (
    id INTEGER PRIMARY KEY, target TEXT NOT NULL, title TEXT NOT NULL, criteria TEXT NOT NULL,
    workflow TEXT NOT NULL, input TEXT NOT NULL, source TEXT REFERENCES runs(id), digest TEXT,
    state TEXT NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','approved','working','review','failed','done')),
    blocker TEXT, next TEXT, attempts INTEGER NOT NULL DEFAULT 0, run TEXT UNIQUE REFERENCES runs(id),
    pr INTEGER, head TEXT, proof TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;
CREATE TABLE IF NOT EXISTS home_needs (
    task INTEGER NOT NULL REFERENCES home_tasks(id), prerequisite INTEGER NOT NULL REFERENCES home_tasks(id),
    PRIMARY KEY(task,prerequisite), CHECK(task <> prerequisite)
) STRICT;
CREATE TABLE IF NOT EXISTS home_inbox (
    id INTEGER PRIMARY KEY, text TEXT NOT NULL, target TEXT, task INTEGER UNIQUE REFERENCES home_tasks(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;
CREATE TABLE IF NOT EXISTS home_decisions (
    id INTEGER PRIMARY KEY, target TEXT NOT NULL, question TEXT NOT NULL, answer TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, answered_at TEXT
) STRICT;`;

const isFile = value => typeof value === 'string' && isAbsolute(value) && !value.includes('\n') && value.endsWith('.md');
const readTask = path => readFileSync(os('task-file', path), 'utf8');
const digestOf = text => createHash('sha256').update(text).digest('hex');
const fileHash = path => digestOf(readTask(path));
const acceptance = criteria => '\n\n## Done when\n' + criteria;
function originalBrief(item, input) {
    const text = input.task ?? item.title;
    const suffix = acceptance(item.criteria);
    return item.workflow !== 'manual' && text.endsWith(suffix) ? text.slice(0, -suffix.length) : text;
}
export const requestFor = item => `task:${item.id}:${item.attempts + 1}`;
const numberOf = result => Number(result.lastInsertRowid);
function requireText(value, field) {
    if (typeof value !== 'string' || !value.trim()) throw new Fault('invalid_arguments', `Supply ${field}.`);
    return value.trim();
}

function workflowInput(target, workflow, title, criteria, options) {
    const task = options.task?.trim() || title;
    const brief = isFile(task) ? task : task + acceptance(criteria);
    const pr = options.pr && Number(options.pr);
    if (options.pr !== undefined && (!Number.isSafeInteger(pr) || pr < 1)) throw new Fault('invalid_arguments', 'Use a positive pull request number.');
    if (pr && !['build-pr', 'pr-review', 'pr-watch', 'verify-deploy'].includes(workflow)) throw new Fault('invalid_arguments', 'This workflow does not take --pr.');
    if (options.base && (pr || workflow !== 'build-pr')) throw new Fault('invalid_arguments', 'Only a new build takes --base.');
    const input = { project: target, ...(pr ? { pr } : {}) };
    switch (workflow) {
        case 'manual': return { project: target, task };
        case 'plan-delivery':
        case 'split-task':
        case 'review-task': return { ...input, task: brief };
        case 'build-pr': return { ...input, task: brief, ...(options.base ? { base: options.base } : {}) };
        case 'verify-deploy': return { ...input, task: brief, done: criteria.split('\n').filter(line => line.trim()) };
        case 'pr-review':
        case 'pr-watch':
            if (!pr) throw new Fault('invalid_arguments', 'Supply --pr for this workflow.');
            return workflow === 'pr-watch' ? input : { ...input, task: brief };
        default: throw new Fault('invalid_arguments', 'Unknown task workflow.');
    }
}

export function queue({ db, one, all, change, together }, rules) {
    const get = id => {
        const row = one('SELECT * FROM home_tasks WHERE id=?', id);
        if (!row) throw new Fault('not_found', `No task ${id}.`);
        return row;
    };
    const needs = id => all(`SELECT t.id, t.state FROM home_needs n JOIN home_tasks t ON t.id=n.prerequisite
        WHERE n.task=? ORDER BY t.id`, id);
    const reviewedHead = item => item.workflow === 'build-pr' && item.head && commitReviewState({ one, all }, item, item.head).valid
        ? item.head
        : null;
    function constraints(row, project, waitingFor) {
        return {
            kind: taskKind(row.workflow), blocked: !!row.blocker, waiting: waitingFor.length > 0, paused: !!project.paused,
            restricted: !rules.permits(project.scope, row.workflow, JSON.parse(row.input)),
        };
    }
    function show(id) {
        const row = get(id);
        const dependencies = needs(row.id);
        const waitingFor = dependencies.filter(task => task.state !== 'done').map(task => task.id);
        const project = rules.state(slug(row.target));
        const run = row.run && one('SELECT status,detail FROM runs WHERE id=?', row.run);
        const action = { draft: 'Review and approve', approved: 'Start', working: 'Inspect progress', review: 'Check the result and record proof', failed: 'Inspect the failure before retrying', done: 'Complete' };
        const reviewed = reviewedHead(row);
        const { ready, reason } = readiness(row.state, {
            ...constraints(row, project, waitingFor), reviewed: !!row.head && row.head === reviewed,
        });
        const blocked = reason && {
            scope: 'Outside project scope', blocked: row.blocker, waiting: 'Needs ' + waitingFor.join(', '),
            paused: project.paused, review: `Run pr-review on ${row.target}#${row.pr} before merging`,
        }[reason];
        const { input, digest, ...rest } = row;
        return { ...rest, reviewedHead: reviewed, input: JSON.parse(input), needs: dependencies.map(task => task.id), waitingFor, owner: project.owner,
            runStatus: run?.status ?? null, ready,
            blocked, next: row.next || blocked || (run?.status === 'stuck' ? 'Resume the stopped run' : action[row.state]) };
    }
    function depend(id, prerequisite) {
        const need = get(prerequisite);
        const cycle = one(`WITH RECURSIVE paths(id) AS (SELECT ? UNION SELECT n.prerequisite FROM paths p
            JOIN home_needs n ON p.id=n.task) SELECT 1 FROM paths WHERE id=?`, need.id, id);
        if (cycle) throw new Fault('cycle', 'That dependency would make a cycle.');
        change('INSERT OR IGNORE INTO home_needs VALUES (?,?)', id, need.id);
    }
    function distinct(target, title, digest, except = null, { isBuild = true, fromSplit = false } = {}) {
        const existing = one(`SELECT id FROM home_tasks WHERE workflow='build-pr' AND id IS NOT ? AND
            ((target=? AND state<>'done' AND title=?) OR (digest IS NOT NULL AND digest=?)) LIMIT 1`, except, target, title, digest);
        if (allowBuildIntake(isBuild, fromSplit, !!existing) === 'duplicate') {
            throw new Fault('duplicate', `Use existing task ${existing.id}.`);
        }
    }
    function add(target, options, source = null) {
        const idea = options.from && one('SELECT * FROM home_inbox WHERE id=?', options.from);
        if (options.from && (!idea || idea.task || (idea.target && idea.target !== target))) {
            throw new Fault('conflict', 'This idea is missing, already routed or belongs to another project.');
        }
        const workflow = options.workflow || 'manual';
        const title = requireText(options.title ?? idea?.text, '--title');
        const criteria = requireText(options.done, '--done');
        const input = workflowInput(target, workflow, title, criteria, options);
        const digest = isFile(input.task) ? fileHash(input.task) : null;
        distinct(target, title, digest, null, { isBuild: workflow === 'build-pr', fromSplit: !!source });
        const id = numberOf(change(`INSERT INTO home_tasks(target,title,criteria,workflow,input,source,digest)
            VALUES (?,?,?,?,?,?,?)`, target, title, criteria, workflow, JSON.stringify(input), source, digest));
        for (const need of options.need ?? []) depend(id, need);
        if (idea) change('UPDATE home_inbox SET task=? WHERE id=?', id, idea.id);
        return id;
    }
    function inspect(item, approving = false) {
        const input = JSON.parse(item.input);
        const file = isFile(input.task);
        const brief = file ? readTask(input.task) : originalBrief(item, input);
        const digest = file ? digestOf(brief) : null;
        const issues = taskIssues({ ...item, brief });
        if (!approving && digest !== item.digest) {
            issues.unshift({ code: 'changed', field: 'task', message: 'The task file changed. Review it before approving it again.' });
        }
        if (file) input.task = brief.trim() + acceptance(item.criteria);
        return { issues, digest, input };
    }
    function payload(item) {
        const { issues, input } = inspect(item);
        requireQuality(issues);
        return JSON.stringify(input);
    }
    function revise(item, options, next) {
        if (item.state === 'failed') requireText(options.reason, '--reason after checking the failed run for partial changes');
        if (!['title', 'done', 'task'].some(key => options[key] !== undefined)) throw new Fault('usage', 'Supply --title, --done or --task.');
        const title = requireText(options.title ?? item.title, '--title');
        const criteria = requireText(options.done ?? item.criteria, '--done');
        const old = JSON.parse(item.input);
        const previous = originalBrief(item, old);
        if (item.workflow === 'pr-watch' && options.task !== undefined) throw new Fault('usage', 'A watch takes no brief.');
        const task = requireText(options.task ?? (previous === item.title ? title : previous), '--task');
        const input = workflowInput(item.target, item.workflow, title, criteria, { ...old, task });
        const digest = isFile(input.task) ? fileHash(input.task) : null;
        distinct(item.target, title, digest, item.id, { isBuild: item.workflow === 'build-pr', fromSplit: false });
        change("UPDATE home_tasks SET title=?,criteria=?,input=?,digest=?,state=?,run=NULL,pr=NULL,head=NULL WHERE id=?",
            title, criteria, JSON.stringify(input), digest, next, item.id);
    }
    function startDecision(item) {
        const project = rules.state(slug(item.target));
        const waiting = needs(item.id).filter(task => task.state !== 'done').map(task => task.id);
        const { state, reason } = transition(item.state, 'start', constraints(item, project, waiting));
        return { state, reason, project, waiting };
    }
    function throwStartReason(item, { reason, project, waiting }) {
        if (reason === 'not_approved') throw new Fault(reason, `Task ${item.id} needs approval.`);
        if (reason === 'duplicate') throw new Fault(reason, `Task ${item.id} is ${item.state}.`);
        if (reason === 'waiting') throw new Fault('blocked', `Task ${item.id} needs ${waiting.join(', ')}.`);
        if (reason === 'blocked') throw new Fault(reason, item.blocker);
        if (reason) throw new Fault(reason, project.paused || 'Outside project scope');
    }
    function checkStart(item) {
        const result = startDecision(item);
        throwStartReason(item, result);
        if (item.workflow === 'manual') payload(item);
        return result.state;
    }
    function start(item, run = null) {
        const next = checkStart(item);
        change('UPDATE home_tasks SET state=?,run=?,attempts=attempts+1 WHERE id=?', next, run, item.id);
        rules.history(slug(item.target), 'start', String(item.id));
    }
    function started(run, request, { trial = false, activeDuplicate = false, otherRun = null, parentFacts = { hasParent: false } } = {}) {
        const input = JSON.parse(run.input);
        const early = launchAuthorize(run.workflow, { trial, activeDuplicate, parent: parentFacts });
        if (early === 'allow_trial') return early;
        if (early === 'deny_duplicate') {
            throw new Fault('duplicate', `This work already has a run. Inspect ${otherRun}.`, { next: [`bloodflow inspect ${otherRun}`] });
        }
        if (early === 'deny_parent_scope') {
            throw new Fault('scope', 'Only an active watcher can start its recorded fix for the same pull request.');
        }

        const isTaskRequest = !!request?.startsWith('task:');
        let queuedItem = null, queuedStart = null, taskAttemptMatches = false, taskWorkflowMatches = false, taskPayloadMatches = false;
        let matchingItem = null, matchingStart = null, generatedTaskFile = false, hasOpenBuildTask = false;
        let directValue = null;
        const projectClaimed = !!rules.state(slug(input.project)).owner;

        if (isTaskRequest) {
            const taskId = request.split(':')[1] ?? '';
            queuedItem = one('SELECT * FROM home_tasks WHERE id=?', taskId) ?? null;
            if (queuedItem) {
                taskAttemptMatches = request === requestFor(queuedItem);
                taskWorkflowMatches = queuedItem.workflow === run.workflow;
                taskPayloadMatches = taskAttemptMatches && taskWorkflowMatches ? payload(queuedItem) === run.input : false;
                queuedStart = startDecision(queuedItem);
            }
        } else if (run.workflow === 'build-pr') {
            directValue = input.task.trim();
            const canonical = isFile(directValue) ? os('task-file', directValue) : directValue;
            matchingItem = one(`SELECT * FROM home_tasks WHERE workflow='build-pr' AND
                ((target=? AND (json_extract(input,'$.task')=? OR title=?)) OR (digest IS NOT NULL AND json_extract(input,'$.task')=?))
                ORDER BY id DESC LIMIT 1`, input.project, directValue, directValue, canonical) ?? null;
            if (matchingItem) matchingStart = startDecision(matchingItem);
            const generated = join(home, 'work/projects') + '/';
            generatedTaskFile = isFile(directValue) && canonical.startsWith(generated) && canonical.includes('/tasks/');
            hasOpenBuildTask = !!one("SELECT 1 FROM home_tasks WHERE target=? AND workflow='build-pr' AND state<>'done'", input.project);
        }

        const decision = launchAuthorize(run.workflow, {
            trial, activeDuplicate, parent: parentFacts,
            isTaskRequest, taskFound: !!queuedItem,
            taskAttemptMatches, taskWorkflowMatches, taskPayloadMatches,
            taskStartDenied: !!queuedStart?.reason,
            projectClaimed, matchingTaskFound: !!matchingItem,
            matchingTaskStartDenied: !!matchingStart?.reason,
            generatedTaskFile, hasOpenBuildTask,
        });
        switch (decision) {
            case 'allow_queued':
                start(queuedItem, run.id);
                return decision;
            case 'allow_direct':
            case 'allow_watcher_fix':
                return decision;
            case 'allow_direct_checked':
                checkDirectBuild(isFile(directValue) ? readTask(directValue) : directValue);
                return decision;
            case 'deny_task_not_found':
                throw new Fault('not_found', `No task ${request.split(':')[1] ?? ''}.`);
            case 'deny_task_conflict':
                throw new Fault('conflict', 'The request differs from the approved task.');
            case 'deny_task_start':
                if (queuedItem && queuedStart?.reason) throwStartReason(queuedItem, queuedStart);
                if (matchingItem && matchingStart?.reason) throwStartReason(matchingItem, matchingStart);
                throw new Fault('conflict', 'Task cannot start.');
            case 'deny_queue_watch':
                throw new Fault('queue_required', 'A claimed project needs an approved watch task.');
            case 'deny_queue_task':
                throw new Fault('queue_required', `Start the approved task with os task start ${matchingItem.id}.`);
            case 'deny_queue_split':
                throw new Fault('queue_required', 'Wait for the split to finish, then start the approved task.');
            case 'deny_queue_target':
                throw new Fault('queue_required', 'Use an approved build task for this target. See os status.');
            default:
                throw new Fault('conflict', 'Launch refused.');
        }
    }
    function settled(run) {
        if (run.source_run || !run.ended_at) return;
        const target = JSON.parse(run.input).project;
        const output = JSON.parse(run.output);
        const accepted = acceptedResult(run.workflow, run.status, output);
        if (run.workflow === 'split-task' && accepted) {
            const ids = new Map();
            for (const unit of output.units) {
                const need = unit.blockedBy.map(key => ids.get(key));
                const id = add(target, { title: unit.title, done: unit.criteria || 'Verify the acceptance checks in ' + unit.taskPath,
                    workflow: 'build-pr', task: unit.taskPath, need }, run.id);
                ids.set(unit.id, id);
            }
        }
        const item = one('SELECT state,workflow FROM home_tasks WHERE run=?', run.id);
        if (item) {
            const next = transition(item.state, settlementAction(run.workflow, run.status, output), { kind: taskKind(item.workflow) });
            if (next.reason) throw new Fault(next.reason, 'Only a working workflow task can settle.');
            change('UPDATE home_tasks SET state=?,pr=?,head=? WHERE run=?', next.state, output?.number ?? null, output?.head ?? null, run.id);
        }
        const pr = JSON.parse(run.input).pr;
        const stale = pr && output?.head ? isStaleHeadUpdate({ one, all }, run, target, pr) : false;
        if (headUpdate(run.workflow, run.status, output, { hasPr: !!pr, hasHead: !!output?.head, stale }) === 'update') {
            change("UPDATE home_tasks SET head=? WHERE target=? AND pr=? AND workflow='build-pr' AND state='review'", output.head, target, pr);
        }
    }
    function update(action, id, options, pull) {
        const item = get(id), project = slug(item.target);
        rules.authorize(item.target, action === 'start' ? 'manual' : 'manage');
        if (action === 'start') {
            if (item.workflow !== 'manual') throw new Fault('conflict', 'A workflow run must start this task.');
            start(item);
            return show(id);
        }
        const { state, reason } = action === 'finish' && item.workflow === 'build-pr'
            ? finishBuild(item.state, {
                hasPr: !!item.pr, samePr: pull?.number === item.pr, pullState: pull?.state ?? null,
                hasMergeCommit: !!pull?.merge, hasTaskHead: !!item.head, hasPullHead: !!pull?.head,
                sameHead: !!item.head && pull?.head === item.head,
            }, commitReviewState({ one, all }, item, pull?.head ?? null).state)
            : transition(item.state, action, { kind: taskKind(item.workflow) });
        if (reason === 'conflict') throw new Fault(reason, `Cannot ${action} task ${item.id} while it is ${item.state}.`);
        const proof = action === 'finish' && requireText(options.proof, '--proof');
        if (reason === 'pending') throw new Fault(reason, 'The pull request has not merged.');
        if (reason === 'missing_merge') throw new Fault('pending', 'GitHub has no merge commit.');
        if (reason === 'changed') throw new Fault(reason, 'The merged head differs from the last build.');
        if (reason === 'review') throw new Fault(reason, 'No passing review for the merged commit.');
        if (reason) throw new Fault(reason, 'Task action refused.');
        switch (action) {
            case 'approve': {
                const { issues, digest } = inspect(item, true);
                requireQuality(issues);
                change('UPDATE home_tasks SET state=?,digest=? WHERE id=?', state, digest, id);
                break;
            }
            case 'revise':
                revise(item, options, state);
                break;
            case 'depend':
                depend(item.id, options.need[0]);
                break;
            case 'block':
                change('UPDATE home_tasks SET blocker=?,next=? WHERE id=?', requireText(options.reason, '--reason'), requireText(options.next, '--next'), id);
                break;
            case 'unblock':
                change('UPDATE home_tasks SET blocker=NULL,next=NULL WHERE id=?', id);
                break;
            case 'retry':
                requireText(options.reason, '--reason');
                payload(item);
                change('UPDATE home_tasks SET state=?,run=NULL,pr=NULL,head=NULL WHERE id=?', state, id);
                break;
            case 'finish':
                change('UPDATE home_tasks SET state=?,proof=? WHERE id=?', state, pull ? `${proof}\n${pull.url} merged as ${pull.merge}` : proof, id);
                break;
            default: throw new Fault('usage', 'Unknown task action.');
        }
        rules.history(project, action, [item.id, options.reason].filter(Boolean).join(' '));
        return show(id);
    }
    function record(action, target, text, id) {
        if (target) rules.authorize(target, 'manage');
        if (action === 'inbox') {
            const saved = numberOf(change('INSERT INTO home_inbox(text,target) VALUES (?,?)', requireText(text, 'idea text'), target ?? null));
            return { id: saved };
        }
        if (action === 'decision') {
            const saved = numberOf(change('INSERT INTO home_decisions(target,question) VALUES (?,?)', target, requireText(text, 'a question')));
            return { id: saved };
        }
        const row = one('SELECT * FROM home_decisions WHERE id=? AND answer IS NULL', id);
        if (!row) throw new Fault('conflict', 'This question is missing or already answered.');
        rules.authorize(row.target, 'manage');
        change('UPDATE home_decisions SET answer=?,answered_at=CURRENT_TIMESTAMP WHERE id=?', requireText(text, 'an answer'), id);
        rules.history(slug(row.target), 'decision', `${row.question} — ${text}`);
        return { id: row.id, answer: text };
    }
    function list(selected) {
        const match = item => !selected || (item.target && slug(item.target) === selected);
        const tasks = all('SELECT id,target FROM home_tasks ORDER BY id').filter(match).map(({ id }) => {
            const { input, ...summary } = show(id);
            return summary;
        });
        const inbox = all('SELECT * FROM home_inbox WHERE task IS NULL ORDER BY id').filter(match);
        const decisions = all('SELECT * FROM home_decisions WHERE answer IS NULL ORDER BY id').filter(match);
        return { tasks, inbox, decisions };
    }
    return {
        started, settled, show, list, payload: id => payload(get(id)),
        check(id) {
            const { issues } = inspect(get(id));
            return { id, ok: !issues.length, issues };
        },
        create: (target, options) => together(() => {
            rules.authorize(target, 'manage');
            const id = add(target, options);
            rules.history(slug(target), 'draft', String(id));
            return show(id);
        }),
        update: (...args) => together(() => update(...args)),
        record: (...args) => together(() => record(...args)),
    };
}
