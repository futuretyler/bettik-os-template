#!/usr/bin/env node
// The T3 Code client: an agent step becomes a thread, and a message step goes to the thread that is its address.
// The options go to `t3 thread start`, such as --provider and --model. Two are for this client:
//   --models <FILE>     a JSON file with the model of each role: a `primary` with `instanceId`, `model`, `label` and `options`
//   --project <FOLDER>  the project for a step that names no folder
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { threadAction } from '../../decision/index.mjs';
import { runWith } from '../src/stdin.mjs';
import { initialPrompt } from './prompt.mjs';
import { readOnly } from './reader.mjs';
import { fetchRevision } from './git.mjs';

const T3 = process.env.T3CODE_CLI_PATH || join(homedir(), '.t3/bin/t3');
const t3 = (args, text, timeout) => runWith(text, T3, args, { timeout, maxBuffer: 64 * 1024 * 1024 });

// T3 treats a message as an answer to any open question. Leave a missed delivery
// when the question stays open or the thread cannot be checked.
const CARD_PAUSE = 3 * 60_000, LIMIT = 120_000;

async function send({ to, text, retry = false }) {
    const timeout = retry ? 10_000 : LIMIT;
    for (let held = 0; ; held++) {
        const thread = t3(['thread', 'show', '--json', '--messages', '0', '--', to], '', timeout);
        let pending;
        try { pending = JSON.parse(thread.stdout).thread.pendingRequestCount; } catch { /* unreadable thread */ }
        const known = thread.status === 0 && Number.isSafeInteger(pending) && pending >= 0;
        const action = threadAction({ known, pending: known && pending > 0, retry, pauses: held });
        if (action === 'unavailable') throw new Error('Could not check the destination thread.');
        if (action === 'blocked') throw new Error('The destination still has an open question.');
        if (action === 'send') break;
        await delay(CARD_PAUSE);
    }
    const sent = t3(['thread', 'send', '--', to, '-'], text, timeout);
    if (sent.status !== 0) {
        console.error('Delivery uncertain. Check the destination thread.');
        process.exitCode = 75;
    }
}

const options = process.argv.slice(2);
/** The value of an option. With `take`, the option is for this client, so it leaves the list for `t3`. */
function valueOf(name, take = false) {
    const at = options.indexOf(name);
    return at < 0 ? undefined : take ? options.splice(at, 2)[1] : options[at + 1];
}
const models = valueOf('--models', true), project = valueOf('--project', true) ?? homedir();

/** The name of the model for people, and its options for `t3`. */
function modelOf(role) {
    const primary = models && JSON.parse(readFileSync(models, 'utf8'))[role]?.primary;
    if (primary) return { model: primary.label, chosen: ['--provider', primary.instanceId, '--model', primary.model, ...primary.options.flatMap(({ id, value }) => ['--option', `${id}=${value}`])] };
    if (models && role !== 'default') throw new Error(`${models} has no model for the role ${role}.`);
    return { model: valueOf('--model') ?? 'the default model of the project', chosen: [] };
}

function ask({ role, title, prompt, schema, directory, revision, session }) {
    const { model, chosen } = modelOf(role), place = directory || project;
    const folder = mkdtempSync(join(tmpdir(), 'bloodflow-t3-')), shape = join(folder, 'schema.json');
    try {
        writeFileSync(shape, JSON.stringify(schema));
        if (revision && !session) revision = fetchRevision(place, revision);
        const answer = ['--output-schema', shape, '--wait', '--json'];
        const { status, stdout, stderr } = session
            ? t3(['thread', 'send', ...answer, '--', session, '-'], prompt)
            : t3(['thread', 'start', '--title', title, ...answer, ...options, ...chosen, ...(revision ? ['--worktree', revision] : []), '--', place, '-'], initialPrompt(prompt, session));
        let said;
        try { said = JSON.parse(stdout); } catch { return { error: (stderr || stdout).trim() || `t3 ended with code ${status}.`, model }; }
        const known = { session: said.threadId, model };
        if (status === 0 && said.output !== undefined && said.output !== null) return { ...known, answer: said.output };
        return { ...known, error: said.error || (status === 2 ? 'The agent waits for an answer in T3 Code.' : `The thread ended as ${said.status} with no answer. ${said.reply ?? ''}`.trim()) };
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
}

const request = JSON.parse(readFileSync(0, 'utf8'));
try {
    if (request.prompt === undefined) await send(request);
    else if (request.restricted) {
        if (options.length) throw new Error('Read-only roles use the model registry and accept no extra T3 options.');
        const model = models && JSON.parse(readFileSync(models, 'utf8'))[request.role]?.primary;
        console.log(JSON.stringify(readOnly(request, model)));
    } else console.log(JSON.stringify(ask(request)));
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
