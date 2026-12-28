// A read-only request must never open or resume an unrestricted thread.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { runWith } from '../src/stdin.mjs';
import { git } from './git.mjs';

const home = process.env.BLOODFLOW_HOME || join(homedir(), '.bloodflow');
const readers = join(home, 'readers');
const options = (model) => {
    const level = model.options?.find(({ id }) => ['effort', 'reasoningEffort'].includes(id))?.value;
    const values = [model.model, level].filter(Boolean);
    if (values.some(value => typeof value !== 'string' || !/^[a-z0-9][a-z0-9_./-]*$/i.test(value))) throw new Error('Invalid reader model or effort.');
    return [...(model.model ? ['--model', model.model] : []), ...(level ? ['--effort', level] : [])];
};

function output(provider, config, prompt, schema, cwd) {
    const env = { ...process.env };
    for (const key of ['CLAUDECODE', 'GH_TOKEN', 'GITHUB_TOKEN', 'GIT_ASKPASS', 'SSH_AUTH_SOCK', 'GIT_CONFIG_COUNT', 'T3CODE_THREAD_ID']) delete env[key];
    const settings = { cwd, env, maxBuffer: 64 * 1024 * 1024 };
    const tmp = mkdtempSync(join(tmpdir(), 'bloodflow-reader-'));
    try {
        const spec = join(tmp, 'schema.json'), result = join(tmp, 'answer.json');
        writeFileSync(spec, JSON.stringify(schema));
        const codex = provider === 'codex';
        const command = codex ? ['exec', '--sandbox', 'read-only', '--ephemeral', '--ignore-user-config', '--ignore-rules',
            '--web-search', 'disabled', '--no-subagents', '--no-read-memories', '--skip-git-repo-check',
            ...config, '--output-schema', spec, '--output-last-message', result, '-']
            : ['-p', '--restricted', '--safe-mode', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
                '--tools', 'Read,Glob,Grep', '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
                '--output-format', 'json', '--json-schema', JSON.stringify(schema), ...config];
        const { error, status, stdout } = runWith(prompt, codex ? 'codex' : 'claude', command, settings);
        if (error) throw error;
        // CLI diagnostics can contain parts of the prompt. Do not include them in the run.
        if (status !== 0) throw new Error(`The restricted ${provider} client exited with code ${status}. Check its login and supported options.`);
        if (codex) return JSON.parse(readFileSync(result, 'utf8'));
        const said = JSON.parse(stdout);
        if (said.is_error || said.structured_output === undefined) throw new Error('The restricted Claude session returned no structured answer.');
        return said.structured_output;
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
}

/** Re-run a correction against the same pinned commit. Only the original request and answer are needed. */
export function readOnly(request, model) {
    const { role, schema, session } = request;
    const provider = model?.instanceId;
    if (!['codex', 'claudeAgent'].includes(provider)) throw new Error(`No enforced read-only mode for ${role} (${provider ?? 'no configured model'}).`);
    if (session && !/^reader-[0-9a-f-]{36}$/.test(session)) throw new Error('Cannot continue a writable session in read-only mode.');
    const flags = options(model);
    const key = session || `reader-${randomUUID()}`;
    const file = join(readers, `${key}.json`);
    const original = session ? JSON.parse(readFileSync(file, 'utf8')) : null;
    if (original && (original.role !== role || original.provider !== provider || original.model !== model.model)) {
        throw new Error('This read-only session belongs to a different role or model.');
    }
    const directory = original?.directory ?? request.directory;
    if (!directory || !existsSync(directory)) throw new Error('A read-only agent needs a working directory.');
    // The workflow fetches through the registered account. Never fetch again using the machine default.
    const revision = original?.revision ?? (request.revision ? git(directory, 'rev-parse', '--verify', '--end-of-options', `${request.revision}^{commit}`) : '');
    const prompt = original ? `${original.prompt}\n\nPrevious answer:\n${JSON.stringify(original.answer)}\n\n${request.prompt}` : request.prompt;
    let place = directory;
    if (revision) {
        const trees = join(home, 'worktrees');
        mkdirSync(trees, { recursive: true, mode: 0o700 });
        place = join(trees, `reader-${randomUUID()}`);
        git(directory, '-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--quiet', '--detach', place, revision);
    }
    try {
        const answer = output(provider, flags, prompt, schema, place);
        if (!session) {
            mkdirSync(readers, { recursive: true, mode: 0o700 });
            writeFileSync(file, JSON.stringify({ role, provider, model: model.model, directory, revision, prompt, answer }), { mode: 0o600, flag: 'wx' });
        }
        return { session: key, answer, model: model.label ?? model.model ?? provider };
    } finally {
        if (revision) {
            try {
                if (git(place, 'rev-parse', 'HEAD') === revision) git(directory, 'worktree', 'remove', place);
            } catch { /* Leave a changed or locked worktree for inspection. */ }
        }
    }
}

export function claudeReader(request, args) {
    const model = { instanceId: 'claudeAgent', options: [] };
    for (let i = 0; i < args.length; i += 2) {
        if (args[i] === '--model') model.model = args[i + 1];
        else if (args[i] === '--effort') model.options.push({ id: 'effort', value: args[i + 1] });
        else throw new Error(`Unexpected read-only option ${args[i]}.`);
    }
    return readOnly(request, model);
}
