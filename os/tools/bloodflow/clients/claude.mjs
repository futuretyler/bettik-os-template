#!/usr/bin/env node
// The Claude Code client: an agent step becomes one `claude -p` session. The options go to `claude`, such as
// --model, --effort and --permission-mode. It has no messages: Claude Code has no thread that can receive one.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { runWith } from '../src/stdin.mjs';
import { initialPrompt } from './prompt.mjs';
import { claudeReader } from './reader.mjs';
import { fetchRevision, git } from './git.mjs';

const WORKTREES = join(process.env.BLOODFLOW_HOME || join(homedir(), '.bloodflow'), 'worktrees');
const WEEK = 7 * 24 * 60 * 60 * 1000;

/** A new worktree. It stays after the step, because a later step can continue the session, and that needs the folder. */
function worktree(directory, revision) {
    revision = fetchRevision(directory, revision);
    mkdirSync(WORKTREES, { recursive: true, mode: 0o700 });
    removeOld();
    const folder = join(WORKTREES, `${basename(directory)}-${randomUUID().slice(0, 8)}`);
    git(directory, 'worktree', 'add', '--quiet', '--detach', folder, revision);
    return folder;
}

/** Removes each worktree that is a week old. One with a change stays, and one with a commit that no branch has. */
function removeOld() {
    for (const name of readdirSync(WORKTREES)) {
        const folder = join(WORKTREES, name);
        if (Date.now() - statSync(folder).mtimeMs < WEEK) continue;
        try {
            if (git(folder, 'for-each-ref', '--contains', 'HEAD', '--count', '1')) git(folder, 'worktree', 'remove', folder);
        } catch { /* git refuses: it has a change */ }
    }
}

function ask({ prompt, schema, directory, revision, session }) {
    // `session` is the ID of Claude Code and its folder, because Claude Code finds a session only from its folder.
    const [, id, known] = /^(\S+) (.+)$/.exec(session) ?? [];
    if (known && !existsSync(known)) throw new Error(`The session cannot go on, because its folder ${known} is gone.`);
    const place = directory || homedir(), folder = known ?? (revision ? worktree(place, revision) : place);
    const options = process.argv.slice(2);
    // A `claude` inside a Claude Code session refuses to start when it sees this variable.
    const { CLAUDECODE: _, ...env } = process.env;
    const { stdout, stderr, status, error } = runWith(initialPrompt(prompt, id), 'claude', ['-p', '--output-format', 'json', '--json-schema', JSON.stringify(schema), ...options, ...(id ? ['--resume', id] : [])], {
        cwd: folder, env, maxBuffer: 64 * 1024 * 1024,
    });
    if (error) throw error;
    const at = options.indexOf('--model'), model = at < 0 ? 'the default model of Claude Code' : options[at + 1];
    let said;
    try { said = JSON.parse(stdout); } catch { return { error: (stderr || stdout).trim() || `claude ended with code ${status}.`, model }; }
    const result = { session: `${said.session_id} ${folder}`, model };
    return !said.is_error && said.structured_output !== undefined ? { ...result, answer: said.structured_output } : { ...result, error: said.result || `The session ended as ${said.subtype} with no answer.` };
}

try {
    const request = JSON.parse(readFileSync(0, 'utf8'));
    if (request.prompt === undefined) throw new Error('Claude Code cannot receive a message.');
    console.log(JSON.stringify(request.restricted ? claudeReader(request, process.argv.slice(2)) : ask(request)));
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
