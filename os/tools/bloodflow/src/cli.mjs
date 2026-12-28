#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// The commands. Each one prints one JSON document, because its caller is an agent or a script. A person uses the page.
import { spawn } from 'node:child_process';
import { existsSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { redeliver } from './delivery.mjs';
import { cancelRun, drive, isDriver, readConfig, prepareRun, tryRun } from './engine.mjs';
import { Fault, PROGRAM } from './fault.mjs';
import { compile } from './program.mjs';
import { serve } from './serve.mjs';
import { initialStatus, openStore } from './store.mjs';
import { runDetail, runView, shortTrialView, stepDetail, workflowDetail, workflowView } from './views.mjs';

const SELF = fileURLToPath(import.meta.url);
const ENTRY = resolve(process.argv[1]);
const HERE = resolve(SELF, '../..');
const text = { type: 'string' }, flag = { type: 'boolean' };

const COMMANDS = {
    add: {
        usage: 'add <workflow> --file <FILE> [--description <TEXT>] [--corrects <NUMBERS>]',
        about: 'Compile a Blood file and save it as a version. Each version waits for human approval.',
        options: { file: text, description: text, corrects: text }, needs: ['file'], arguments: 1,
        run({ store }, [workflow], { file, description = '', corrects }) {
            if (!/^[a-z][a-z0-9-]*$/.test(workflow)) throw usage(`Can't name a workflow ${workflow}. Names use lowercase letters, numbers, and hyphens.`);
            const number = store.addVersion(workflow, { ...compile(readText(file)), description }, corrects === undefined ? [] : numbers('--corrects', corrects));
            return { version: { workflow, number, active: false }, outcome: 'added', next: [`bloodflow inspect ${workflow}`] };
        },
    },
    run: {
        usage: 'run <workflow> [--data <JSON> | --file <FILE>] [--reply-to <ADDRESS>] [--request <KEY>] [--detach]',
        about: 'Start a run of the active version. The command returns when the run ends or waits for an answer. With --detach it returns at once. --reply-to is the address that message steps send to, and an empty one is none.',
        options: { data: text, file: text, 'reply-to': text, request: text, detach: flag }, arguments: 1,
        async run(app, [workflow], { data, file, 'reply-to': replyTo, request, detach }) {
            if (data !== undefined && file !== undefined) throw usage(`Can't use --data with --file.`);
            const { id, existing } = prepareRun(app, workflow, data ?? (file === undefined ? '{}' : readText(file)), { replyTo: replyTo || undefined, request });
            if (existing) return { run: runDetail(app.store, app.store.run(id)), outcome: 'existing' };
            return detach ? inBackground(app, id) : shown(app, await drive(app, id));
        },
    },
    list: {
        usage: 'list [<workflow>] [--limit <NUMBER>]', about: 'List the workflows and their last runs.',
        options: { limit: text }, arguments: [0, 1],
        run({ store }, [workflow], { limit = '20' }) {
            if (workflow && !store.workflows().includes(workflow)) store.version(workflow);
            return {
                workflows: store.workflows().filter((name) => !workflow || name === workflow).map((name) => workflowView(store, name)),
                runs: store.runs({ workflow, limit: numbers('--limit', limit)[0] }).map(runView),
            };
        },
    },
    inspect: {
        usage: 'inspect <run | workflow> [--step <NUMBER>]', about: 'Show a run with its steps, one step in full, or a workflow with its versions, trials and corrections.',
        options: { step: text }, arguments: 1,
        run({ store }, [name], { step }) {
            const run = store.findRun(name);
            if (!run) return { workflow: workflowDetail(store, name, shortTrialView) };
            if (step === undefined) return { run: runDetail(store, run), next: nextFor(store, run) };
            return { step: stepDetail(stepOf(store, run, step)) };
        },
    },
    source: {
        usage: 'source <workflow> [--version <NUMBER>]', about: 'Print the Blood source of a version (default: the active one). This command prints no JSON.',
        options: { version: text }, arguments: 1,
        run: ({ store }, [workflow], { version }) => store.version(workflow, version && numbers('--version', version)[0]).source,
    },
    correct: {
        usage: 'correct <run> --value <TEXT> [--step <NUMBER>] [--category <NAME>]', about: 'Record what is wrong with a step of a run, or with its result when no step is given.',
        options: { value: text, step: text, category: text }, needs: ['value'], arguments: 1,
        run({ store }, [id], { value, step, category }) {
            if (category !== undefined) {
                if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(category) || !value.trim()) throw usage('Use a lowercase category and a correction.');
                value = `[${category}] ${value}`;
            }
            const correction = correct(store, id, step, value), { workflow } = store.run(id), own = join(HERE, 'workflows', `${workflow}.blood`);
            return {
                correction: { id: correction, run: id, step: step === undefined ? null : Number(step), text: value }, outcome: 'added',
                // `os install` saves what is in `workflows/`. A version from another file would be lost with the next one.
                ...(existsSync(own)
                    ? { next: [`${resolve(HERE, '../../bin/os')} install --workflows-only --corrects ${correction}`], note: `Change ${own} first.` }
                    : { next: [`bloodflow source ${workflow} > ${workflow}.blood`, `bloodflow add ${workflow} --file ${workflow}.blood --corrects ${correction}`] }),
            };
        },
    },
    try: {
        usage: 'try <workflow> --version <NUMBER> [--runs <RUNS>] [--limit <NUMBER>] [--fresh]',
        about: 'Run a version on past runs and show what changes. It uses the recorded results and changes nothing. Default: the runs that the version corrects. --limit adds the last runs that ended. --fresh allows a new restricted agent call when no recorded result fits. Commands always need recorded results.',
        options: { version: text, runs: text, limit: text, fresh: flag }, needs: ['version'], arguments: 1,
        async run(app, [workflow], { version: wanted, runs, limit, fresh = false }) {
            const { store } = app, version = store.version(workflow, numbers('--version', wanted)[0]);
            const ids = new Set([
                ...(runs === undefined ? store.corrections(workflow).filter((row) => row.version === version.number).map((row) => row.run) : runs.split(',').map((id) => id.trim())),
                ...(limit === undefined ? [] : store.runs({ workflow, ended: true, limit: numbers('--limit', limit)[0] }).map((row) => row.id)),
            ]);
            if (ids.size === 0) throw usage(`Can't try version ${version.number} without a past run. It corrects no run. Give --runs or --limit.`, [`bloodflow list ${workflow}`]);
            const sources = [...ids].map((id) => store.run(id));
            for (const source of sources) initialStatus(workflow, source);
            const trials = [];
            for (const source of sources) trials.push(shortTrialView(store, await tryRun(app, version, source, { fresh })));
            return { trials, next: [`bloodflow approve ${workflow} --version ${version.number}`], note: 'Only a person decides to approve. Show the trials to the person and ask first.' };
        },
    },
    approve: {
        usage: 'approve <workflow> --version <NUMBER>', about: 'Make a version the one that new runs use. A person decides this: ask first. Approve an older version to go back.',
        options: { version: text }, needs: ['version'], arguments: 1,
        run({ store }, [workflow], { version }) {
            const before = store.active(workflow), number = approve(store, workflow, version);
            return { version: { workflow, number, active: true }, previousVersion: before, outcome: before === number ? 'unchanged' : 'approved', next: [`bloodflow run ${workflow} --data '<JSON>'`] };
        },
    },
    answer: {
        usage: 'answer <run> --step <NUMBER> --value <TEXT> [--detach]', about: 'Answer the question that a run waits for, and go on with the run. The number of the step says which question it is.',
        options: { step: text, value: text, detach: flag }, needs: ['step', 'value'], arguments: 1,
        async run(app, [id], { step, value, detach }) {
            answer(app.store, id, step, value);
            return detach ? inBackground(app, id) : shown(app, await drive(app, id));
        },
    },
    missed: {
        usage: 'missed', about: 'List unsuccessful deliveries to a caller. Trials and runs with no address are excluded.',
        arguments: 0, run: ({ store }) => ({ messages: store.delivery.missed() }),
    },
    redeliver: {
        usage: 'redeliver <run> --step <NUMBER> [--confirm-sent | --confirm-unsent]',
        about: 'Retry only a missed message. If delivery was uncertain, check the original destination and confirm the result.',
        options: { step: text, 'confirm-sent': flag, 'confirm-unsent': flag }, arguments: 1, needs: ['step'],
        run(app, [id], options) {
            const run = app.store.run(id);
            app.store.host?.authorize(run);
            return redeliver(app, run, stepOf(app.store, run, options.step), options);
        },
    },
    resume: {
        usage: 'resume <run> [--force] [--detach]', about: 'Go on with a run that stopped. --force does an unfinished step again when nobody knows whether it was done.',
        options: { force: flag, detach: flag }, arguments: 1,
        async run(app, [id], { force = false, detach }) {
            return detach ? inBackground(app, id, force) : shown(app, await drive(app, id, { force }));
        },
    },
    cancel: {
        usage: 'cancel <run>', about: 'End a run that has not ended. The program of its open step stops too. A thread that an agent works in goes on in its client.',
        arguments: 1,
        run: async (app, [id]) => ({ run: runDetail(app.store, await cancelRun(app, id)), outcome: 'cancelled' }),
    },
    serve: {
        usage: 'serve [--port <NUMBER>]', about: 'Show the page for a person: read runs, correct a step, compare a version with the active one and approve it. Only this computer can open it. Port 0 takes a free port. Default: 4816.',
        options: { port: text }, arguments: 0,
        async run(app, _, { port = '4816' }) {
            if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) throw usage(`--port takes a number from 0 to 65535, not ${port}.`);
            const server = await serve(app, Number(port), {
                'runs/correct'(id, form) {
                    const step = form.get('step') || undefined;
                    correct(app.store, id, step, form.get('value') ?? '');
                    return `/runs/${id}${step ? `#step-${step}` : ''}`;
                },
                async 'runs/answer'(id, form) {
                    answer(app.store, id, form.get('step') ?? '', form.get('value') ?? '');
                    await inBackground(app, id);
                    return `/runs/${id}`;
                },
                'workflows/approve'(name, form) {
                    approve(app.store, name, form.get('version') ?? '');
                    return `/workflows/${name}`;
                },
            });
            print({ url: `http://127.0.0.1:${server.address().port}/`, outcome: 'serving' });
            await new Promise((end) => { for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, end); });
            server.close();
            server.closeAllConnections();
        },
    },
};

// What the commands and the page both do.
function correct(store, id, step, value) {
    const run = store.run(id);
    if (!value.trim()) throw usage(`Can't save a correction with no text.`);
    return store.addCorrection(id, step === undefined ? null : stepOf(store, run, step).position, value);
}
function approve(store, workflow, version) {
    const { number } = store.version(workflow, numbers('--version', version)[0]);
    if (store.active(workflow) !== number) store.approve(workflow, number);
    return number;
}
function answer(store, id, step, value) {
    const run = store.run(id);
    store.host?.authorize(run);
    store.answer(id, stepOf(store, run, step).position, value);
}

const usage = (message, next = []) => new Fault('invalid_arguments', message, { usage: true, next });
const readText = (file) => {
    try { return readFileSync(file === '-' ? 0 : file, 'utf8'); } catch (error) { throw usage(`Couldn't read ${file}. ${error.message}`); }
};
function numbers(option, value) {
    const list = value.split(',').map((part) => part.trim());
    if (list.some((part) => !/^[1-9]\d{0,8}$/.test(part))) throw usage(`${option} takes a number of 1 or more, not ${value}.`);
    return list.map(Number);
}
function stepOf(store, run, value) {
    const [number] = numbers('--step', value), steps = store.steps(run.id);
    if (!steps[number - 1]) throw new Fault('not_found', `Couldn't find step ${number} of the run ${run.id}. It has ${steps.length} steps.`, { next: [`bloodflow inspect ${run.id}`] });
    return steps[number - 1];
}

function nextFor(store, run) {
    const retry = store.delivery.missed(run.id).filter(row => row.status === 'missed').map(({ step }) => 'bloodflow redeliver ' + run.id + ' --step ' + step);
    return [...progress(store, run), ...retry];
}

function progress(store, run) {
    if (run.status === 'waiting') return [`bloodflow answer ${run.id} --step ${store.steps(run.id).length} --value '<TEXT>'`];
    if (run.status === 'stuck' || runView(run).status === 'interrupted') return [`bloodflow resume ${run.id}`];
    return run.status === 'running' ? [`bloodflow inspect ${run.id}`] : [`bloodflow correct ${run.id} --step <NUMBER> --value '<TEXT>'`];
}

/** A run that failed or that is stuck gives exit code 1, with the same document. */
function shown({ store }, run) {
    if (run.status === 'failed' || run.status === 'stuck') process.exitCode = 1;
    return { run: runDetail(store, run), outcome: run.status, next: nextFor(store, run) };
}

async function inBackground({ home, store }, id, force) {
    store.checkClaim(id, isDriver);
    const log = openSync(join(home, 'background.log'), 'a', 0o600);
    const driver = spawn(process.execPath, [...process.execArgv, ENTRY, 'resume', id, ...(force ? ['--force'] : [])], { detached: true, stdio: ['ignore', log, log], env: { ...process.env, BLOODFLOW_HOME: home } });
    driver.unref();
    // This command ends when the run has its driver, so nobody sees the run as interrupted.
    while (driver.exitCode === null && driver.signalCode === null && !isDriver(store.run(id))) await delay(20);
    return { run: runView(store.run(id)), outcome: 'started', next: [`bloodflow inspect ${id}`] };
}

function help(name) {
    if (name && !COMMANDS[name]) throw usage(`Unknown command ${name} for bloodflow.`, ['bloodflow help']);
    const lines = (names) => names.flatMap((key) => [`  bloodflow ${COMMANDS[key].usage}`, `      ${COMMANDS[key].about}`]);
    if (name) return lines([name]).join('\n');
    return [
        'bloodflow runs workflows that are written in Blood, keeps each run, and improves a workflow from corrections.', '',
        'Commands:', ...lines(Object.keys(COMMANDS)), '',
        'The loop: run, inspect, correct, source, add --corrects, try, approve. The next run uses the approved version.',
        'Exit codes: 0 is good, 1 is a fault or a run that failed or is stuck, 2 is a wrong command. A fault is JSON on stderr, with the next command.', '',
        'Files:',
        `  ${HERE}/README.md            how to write a workflow, a client and the config`,
        `  ${HERE}/lib/flow.blood       each step that a workflow can ask for`,
        `  ${HERE}/workflows/           workflows to copy from`,
        `  ${homeFolder()}   the database and config.json. BLOODFLOW_HOME names another folder.`,
    ].join('\n');
}

const homeFolder = () => resolve(process.env.BLOODFLOW_HOME || join(homedir(), '.bloodflow'));

async function main([name, ...rest], extension) {
    if (!name || name === 'help' || name === '--help' || name === '-h') return help(name === 'help' ? rest[0] : undefined);
    const command = COMMANDS[name];
    if (!command) return help(name);
    let given;
    try {
        given = parseArgs({ args: rest, options: { ...command.options, help: { ...flag, short: 'h' } }, allowPositionals: true });
    } catch (error) { throw usage(`${error.message} For bloodflow ${name}.`, [`bloodflow help ${name}`]); }
    if (given.values.help) return help(name);
    const [least, most = least] = [command.arguments].flat();
    const missing = (command.needs ?? []).find((key) => given.values[key] === undefined);
    if (given.positionals.length < least || given.positionals.length > most || missing) {
        throw usage(`Can't ${name} without the right input${missing ? `: --${missing} is missing` : ''}. Usage: bloodflow ${command.usage}`, [`bloodflow help ${name}`]);
    }
    const home = homeFolder();
    const app = { home, store: openStore(home, extension), config: readConfig(home) };
    try { return await command.run(app, given.positionals, given.values); } finally { app.store.close(); }
}

const named = (next = []) => next.map((line) => line.replace(/^bloodflow /, `${PROGRAM} `));
const print = (result) => process.stdout.write(typeof result === 'string' ? `${result.replace(/\n$/, '')}\n` : `${JSON.stringify(result.next ? { ...result, next: named(result.next) } : result, null, process.stdout.isTTY ? 2 : 0)}\n`);

export async function cli(extension) {
    // A reader such as `head` can close the pipe before the end. That is no fault.
    process.stdout.on('error', (error) => { if (error.code !== 'EPIPE') throw error; });
    try {
        const result = await main(process.argv.slice(2), extension);
        if (result !== undefined) print(result);
    } catch (error) {
        const known = error instanceof Fault;
        process.stderr.write(`${JSON.stringify({ status: 'error', reason: known ? error.reason : 'internal_error', message: known ? error.message : `Unexpected error. This is a bug in bloodflow. ${error.stack}`, next: named(error.next) })}\n`);
        process.exitCode = known && error.usage ? 2 : 1;
    }
}

if (ENTRY === SELF) await cli();
