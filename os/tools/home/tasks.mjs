import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Fault } from '../bloodflow/src/fault.mjs';
import { actor, bin, checkTarget, os, slug } from './paths.mjs';
import { decideTaskLaunch, dispatchable, slots, taskKind } from '../decision/index.mjs';
import { requestFor } from './queue.mjs';

const text = { type: 'string' };
export const launchOptions = { detach: { type: 'boolean' }, 'reply-to': text };
const actions = {
    add: ['TARGET --title TEXT --done TEXT [--from IDEA] [--workflow NAME] [--task TEXT|FILE] [--need ID] [--pr N] [--base NAME]',
        { title: text, done: text, from: text, workflow: text, task: text, need: { ...text, multiple: true }, pr: text, base: text }],
    show: ['ID', {}], check: ['ID', {}], approve: ['ID', {}], depend: ['ID PREREQUISITE', {}],
    revise: ['ID [--title TEXT] [--done TEXT] [--task TEXT|FILE] [--reason TEXT]', { title: text, done: text, task: text, reason: text }],
    block: ['ID --reason TEXT --next TEXT', { reason: text, next: text }], unblock: ['ID', {}],
    start: ['ID [--detach] [--reply-to THREAD]', launchOptions],
    retry: ['ID --reason TEXT', { reason: text }], finish: ['ID --proof TEXT', { proof: text }],
};

function launch(store, item, options) {
    const { rules, tasks } = store.host;
    rules.authorize(item.target, 'manual');
    const decision = decideTaskLaunch(item.state, taskKind(item.workflow));
    if (decision === 'not_approved') throw new Fault('not_approved', `Task ${item.id} needs approval.`);
    if (decision === 'needs_retry') throw new Fault('failed', 'Inspect the run and use task retry after checking its effects.');
    if (decision === 'already_started') return item;
    if (decision === 'start_manual') return tasks.update('start', item.id, options);
    const reply = options['reply-to'] ?? process.env.T3CODE_THREAD_ID;
    const args = ['run', item.workflow, '--file', '-', '--request', requestFor(item)];
    if (reply) args.push('--reply-to', reply);
    if (options.detach) args.push('--detach');
    const result = spawnSync(join(bin, 'bloodflow'), args, { input: tasks.payload(item.id), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    // A crash after recording the run still leaves its durable link on this task.
    const current = tasks.show(item.id);
    if (!current.run) {
        let message;
        try { message = JSON.parse(result.stderr).message; } catch { /* no CLI response */ }
        throw new Fault('launch', message ?? result.error?.message ?? 'Run did not start. Check the task before retrying.');
    }
    return current;
}

export function taskCommand(store, [action, ...args]) {
    if (!action || ['--help', 'help'].includes(action)) return Object.entries(actions).map(([key, [syntax]]) => `os task ${key} ${syntax}`).join('\n');
    if (!Object.hasOwn(actions, action)) throw new Fault('usage', 'Run os task --help for task actions.');
    const [syntax, options] = actions[action];
    const { positionals, values } = parseArgs({ args, options, allowPositionals: true });
    if (positionals.length !== (action === 'depend' ? 2 : 1)) throw new Fault('usage', `Usage: os task ${action} ${syntax}`);
    const [id, parent] = positionals;
    const { tasks } = store.host;
    if (action === 'add') {
        const target = os('project', checkTarget(id));
        if (!target.repo && !['manual', 'plan-delivery'].includes(values.workflow ?? 'manual')) {
            throw new Fault('project', 'Choose a registered GitHub repository for this workflow.');
        }
        return tasks.create(target.name, values);
    }
    const item = tasks.show(id);
    if (action === 'show') return item;
    if (action === 'check') {
        const result = tasks.check(item.id);
        if (!result.ok) process.exitCode = 1;
        return result;
    }
    if (action === 'start') return launch(store, item, values);
    if (action === 'depend') values.need = [parent];
    let pull;
    if (action === 'finish' && item.pr && item.state === 'review') {
        store.host.rules.authorize(item.target, 'manage');
        pull = os('pr', item.target, String(item.pr));
    }
    return tasks.update(action, item.id, values, pull);
}

export function dispatch(store, selected, options) {
    const { rules, tasks } = store.host;
    const candidates = tasks.list(selected && slug(selected)).tasks;
    const available = slots(rules.active(), rules.limits().maximum);
    const started = [], skipped = [];
    for (const item of candidates) {
        if (started.length >= available) break;
        if (!dispatchable(taskKind(item.workflow), item.ready, !!item.owner && item.owner !== actor)) continue;
        if (selected?.includes(':') && selected !== item.target) continue;
        try {
            const result = launch(store, item, options);
            started.push({ id: item.id, run: result.run, state: result.state });
        } catch (error) {
            skipped.push({ id: item.id, reason: error.message });
        }
    }
    return { started, skipped, available };
}
