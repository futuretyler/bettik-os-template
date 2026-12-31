// The pinned workflow supplies requests. The Blood execution machine chooses
// the next action. This driver supplies evidence, performs I/O and saves results.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Fault, PROGRAM } from './fault.mjs';
import { jobAction, programReply, stepAction } from '../../decision/index.mjs';
import { finishJob, forgetJob, isProcess, jobFolder, startJob, stopJob } from './jobs.mjs';
import { deliverMessage } from './delivery.mjs';
import { nextOf } from './program.mjs';

/**
 * The config names the client for each agent role, and the client for messages. A client is a command: it reads one
 * JSON request from stdin and writes one JSON answer to stdout. bloodflow knows nothing else about it.
 */
export function readConfig(home) {
    const file = join(home, 'config.json');
    if (!existsSync(file)) return { file, agents: {} };
    let config;
    try { config = JSON.parse(readFileSync(file, 'utf8')); } catch (error) { throw new Fault('invalid_config', `${file} is not JSON. ${error.message}`); }
    const clients = [...Object.entries(config.agents ?? {}).map(([role, client]) => [`agents.${role}`, client]), ...(config.messages ? [['messages', config.messages]] : [])];
    for (const [key, client] of clients) {
        if (!Array.isArray(client?.command) || client.command.length === 0 || client.command.some((part) => typeof part !== 'string')) {
            throw new Fault('invalid_config', `${file}: ${key}.command must be a list of texts, such as ["node", "/path/client.mjs"].`);
        }
        // BETTIK_NODE started this program, so it runs the clients too. Another Node can be the first on the PATH.
        if (process.env.BETTIK_NODE && client.command[0] === 'node') client.command[0] = process.execPath;
    }
    return { agents: {}, ...config, file };
}

/** True when the process that works on a run is alive. Its name in `ps` holds the ID of the run, and `ps` can cut a long name. */
export const isDriver = ({ pid, id }) => pid !== null && isProcess(pid, id.slice(0, 8));

/** Saves a new run. An input that the workflow cannot read starts nothing. */
export const startRun = (...args) => prepareRun(...args).id;

export function prepareRun({ store, home }, workflow, input, { replyTo, request } = {}) {
    const version = store.version(workflow), id = randomUUID();
    const reply = nextOf(home, version, { input, run: { id, started_at: new Date().toISOString(), reply_to: replyTo ?? '' }, history: [] });
    if (programReply(reply, 'prepare') === 'invalid_input') throw new Fault('invalid_input', `The input does not fit ${workflow}: ${reply.text}.`, { usage: true, next: [`bloodflow source ${workflow}`] });
    const saved = store.addRun({ id, workflow, version: version.number, input, replyTo, request });
    if (saved === id) store.setTitle(id, reply.title);
    return { id: saved, existing: saved !== id };
}

/** Runs a version on the input and the recorded results of a past run. */
export async function tryRun(app, version, source, { fresh = false } = {}) {
    const id = randomUUID();
    app.store.addRun({ id, workflow: version.workflow, version: version.number, input: source.input, sourceRun: source.id, fresh });
    return drive(app, id);
}

/** Works on a run until it ends or cannot go on. Only one process at a time can do this. */
export async function drive(app, id, { force = false } = {}) {
    const { store } = app;
    process.title = `bloodflow ${id}`;
    store.claim(id, process.pid, isDriver);
    try {
        await advance(app, store.run(id), force);
    } catch (error) {
        store.settle(id, 'fault', { detail: error.message });
        if (!(error instanceof Fault)) throw error;
    }
    return store.run(id);
}

/** The detail of a run that a person ended. Such a run has no status of its own, so the TUI knows it by this text. */
export const CANCELLED = 'A person cancelled the run.';

/** Ends a run for a person. The driver stops first, so it can save nothing after the end. */
export async function cancelRun({ home, store }, id) {
    const run = store.run(id);
    store.host?.authorize(run, { cancel: true });
    for (let tries = 0; isDriver(run); tries++) {
        try { process.kill(run.pid, tries < 50 ? 'SIGTERM' : 'SIGKILL'); } catch { /* it ended a moment ago */ }
        await delay(100);
    }
    // A handoff or resume can win while we wait for the original driver.
    // Recheck under the same write lock as claim, before stopping any job.
    store.cancel(id, CANCELLED, isDriver, position => stopJob(jobFolder(home, run, position)));
    return store.run(id);
}

const unavailable = {
    missing_answer: 'Only a person can answer it.',
    unsafe: 'A trial does not run a step that can change something.',
    missing_command: 'Replay needs a saved command result. Start a separate run to execute the command.',
    unrestricted: 'This role has no restricted replay client.',
    need_fresh: 'A trial with --fresh can run it through a restricted client.',
    foreign_session: 'It continues a session of the past run, and a trial does not add to that session.',
};

/** A trial sees the facts of the original run, even when replaying another trial. */
const factsOf = (store, run) => (run.source_run ? factsOf(store, store.run(run.source_run)) : { id: run.id, started_at: run.started_at, reply_to: run.reply_to ?? '' });

function replayResult(action, match, past) {
    if (action === 'reuse') return { result: match.result, reused: match.position };
    if (action === 'simulate') return { result: '{}' };
    if (action === 'simulate_message') {
        const message = past.find(step => JSON.parse(step.request).kind === 'message');
        return { result: message?.result ?? JSON.stringify({ sent: true, detail: '' }) };
    }
}

async function advance(app, run, force) {
    const { store, home, config } = app;
    const version = store.version(run.workflow, run.version);
    const facts = factsOf(store, run);
    const trial = !!run.source_run;
    const past = trial ? store.steps(run.source_run).filter(step => step.result !== null) : [];
    for (;;) {
        const steps = store.steps(run.id);
        const open = steps.at(-1)?.result === null ? steps.pop() : undefined;
        const history = steps.map(({ request, result }) => ({ request, result }));
        const position = history.length;
        const reply = nextOf(home, version, { input: run.input, run: facts, history });
        store.setTitle(run.id, reply.title);
        const next = programReply(reply, trial ? 'trial' : 'live', position, open);
        if (next === 'drift') {
            throw new Fault('not_repeatable', `The workflow did not repeat step ${reply.at + 1} of its own run, so the run cannot go on.`);
        }
        if (next !== 'request') {
            const detail = reply.state === 'bad_input' ? `This version cannot read the input: ${reply.text}.` : reply.text;
            return store.settle(run.id, next, next === 'completed' ? { output: reply.text } : { detail });
        }

        const request = JSON.parse(reply.text);
        // The original history is ordered. A repeated request can consume
        // only the first exact match after the last result already reused.
        const last = trial ? steps.reduce((n, step) => Math.max(n, step.reused ?? -1), -1) : -1;
        const match = past.find(step => step.position > last && step.request === reply.text);
        const action = stepAction(request.kind, {
            open: !!open, trial, matched: !!match, readOnly: request.read_only === true, fresh: !!run.fresh,
            restricted: supportsReadOnly(config.agents[request.role] ?? config.agents.default),
            foreignSession: trial && !!request.session && !steps.some(step =>
                step.reused === null && JSON.parse(step.result).session === request.session),
        });
        if (Object.hasOwn(unavailable, action)) {
            return store.settle(run.id, 'unknown', {
                detail: `The past run has no result for the step ${request.name} as this version asks for it. ${unavailable[action]}`,
                unmatched: open ? null : { position, request: reply.text },
            });
        }
        const saved = replayResult(action, match, past);
        if (saved) {
            store.addStep(run.id, position, reply.text, saved);
            continue;
        }

        // Resolve clients before recording a launch. A missing client must not
        // leave an open step that looks like a job with an uncertain outcome.
        const client = action === 'launch' || action === 'attach' ? jobOf(config, run, request) : null;
        if (!open) store.addStep(run.id, position, reply.text);
        if (action === 'wait') return store.settle(run.id, action, { detail: request.question });
        const started = open ? Date.parse(open.started_at) : Date.now();
        const result = action === 'deliver'
            ? await deliverMessage(app, run, position, request.text, !!open, started)
            : await perform(app, run, { position, request, action, client, started, force });
        store.setResult(run.id, position, JSON.stringify(result));
        forgetJob(jobFolder(home, run, position));
    }
}

/** Execute the effect selected by Blood and return the observed result. */
async function perform(app, run, { position, request, action, client, started, force }) {
    const { store, home } = app;
    if (action === 'sleep') {
        const end = started + request.seconds * 1000;
        // One timer can take 24 days at most.
        for (let left; (left = end - Date.now()) > 0;) await delay(Math.min(left, 2 ** 31 - 1));
        return {};
    }
    if (action === 'write') {
        const path = resolve(homedir(), request.path);
        try {
            mkdirSync(dirname(path), { recursive: true });
            writeFileSync(path, request.text);
        } catch (error) { throw new Fault('write_failed', `Couldn't write ${path}. ${error.message}`); }
        return {};
    }

    const { job, wait, resultOf } = client;
    const folder = jobFolder(home, run, position);
    if (store.host) job.env = store.host.environment(run, position);
    let instruction = action;
    for (;;) {
        if (instruction === 'retry') {
            store.restartStep(run.id, position);
            started = Date.now();
        }
        if (instruction === 'launch' || instruction === 'retry') startJob(folder, job);
        const done = await finishJob(folder, started + wait);
        instruction = jobAction({ finished: done !== null, readOnly: request.read_only === true,
            open: action === 'attach', force, retried: instruction === 'retry' });
        if (instruction === 'collect') return resultOf(done);
        if (instruction === 'exhausted') throw new Fault('unknown_outcome', `The step ${request.name} ended two times with no result.`);
        if (instruction === 'inspect') {
            throw new Fault('unknown_outcome', `bloodflow stopped during the step ${request.name}, so nobody knows whether the step was done. Look at what it did. To do it again: ${PROGRAM} resume ${run.id} --force`);
        }
    }
}

// The shipped clients enforce the restriction. A separately configured client must opt in explicitly.
const readers = ['t3', 'claude'].map(name => fileURLToPath(new URL('../clients/' + name + '.mjs', import.meta.url)));
export function supportsReadOnly(client) {
    if (client?.restrictedReplay !== undefined) return client.restrictedReplay === true;
    return ['node', process.execPath].includes(client?.command?.[0]) && readers.includes(client.command[1]);
}

/** The program that does a step, how long it can take, and what its end says. */
function jobOf({ file, agents }, run, request) {
    if (request.kind === 'command') {
        return {
            job: { program: request.program, args: request.args, stdin: request.stdin, directory: request.directory },
            wait: request.timeout_seconds * 1000,
            resultOf: ({ late, ...done }) => (late ? { ...done, stderr: `${done.stderr}\nIt did not end in ${request.timeout_seconds} seconds.` } : done),
        };
    }
    const client = agents[request.role] ?? agents.default;
    if (!client) throw new Fault('missing_client', `${file} names no client for the agent role ${request.role}. Add agents.${request.role} or agents.default.`);
    const { role, title, prompt, directory, revision, session, read_only: readOnly } = request;
    const restricted = Boolean(run.source_run);
    if (restricted && (!readOnly || !supportsReadOnly(client))) throw new Fault('unsupported_client', 'A fresh trial needs a restricted agent client.');
    return {
        job: clientJob(client, { role, title, prompt, schema: JSON.parse(request.schema), directory, revision, session, readOnly, restricted }),
        wait: request.timeout_minutes * 60_000,
        resultOf: (done) => agentResult(done, request.timeout_minutes),
    };
}

const clientJob = ({ command: [program, ...args] }, request) => ({ program, args, stdin: JSON.stringify(request) });

function agentResult({ code, stdout, stderr, late }, minutes) {
    let said;
    try { said = JSON.parse(stdout); } catch { /* the client said something else: its error text is the reason */ }
    const result = { answer: '', error: '', session: String(said?.session ?? ''), model: String(said?.model ?? '') };
    if (late) return { ...result, error: `The agent gave no answer in ${minutes} minutes.` };
    if (code === 0 && said?.answer !== undefined) return { ...result, answer: JSON.stringify(said.answer) };
    return { ...result, error: String(said?.error || `The client ended with code ${code}. ${stderr.trim().slice(-2000)}`).trim() };
}
