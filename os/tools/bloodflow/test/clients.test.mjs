// The clients that come with bloodflow, with a program in the place of `claude` and `t3` that logs what it gets.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'bloodflow-clients-')));
after(() => rmSync(root, { recursive: true, force: true }));
const [log, bin, repo] = ['log.jsonl', 'bin', 'repo'].map((name) => join(root, name));
mkdirSync(bin);
for (const name of ['claude', 't3', 'codex']) {
    writeFileSync(join(bin, name), `#!${process.execPath}
const { appendFileSync, readFileSync } = require('node:fs'), args = process.argv.slice(2), at = args.indexOf('--output-schema');
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, input: readFileSync(0, 'utf8'), folder: process.cwd(), schema: at < 0 ? undefined : JSON.parse(readFileSync(args[at + 1], 'utf8')) }) + '\\n');
const says = JSON.parse(process.env.SAYS), call = readFileSync(${JSON.stringify(log)}, 'utf8').trim().split('\\n').length;
const last = args.indexOf('--output-last-message'), reply = says[Math.min(call, says.length) - 1];
if (last >= 0) require('node:fs').writeFileSync(args[last + 1], reply);
else process.stdout.write(reply);
process.exitCode = Number(process.env.CODE);`);
    chmodSync(join(bin, name), 0o755);
}
const git = (folder, ...args) => execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim();
execFileSync('git', ['init', '--quiet', '--bare', '--initial-branch=main', join(root, 'remote')]);
execFileSync('git', ['clone', '--quiet', join(root, 'remote'), repo], { stdio: 'ignore' });
git(repo, 'commit', '--quiet', '--allow-empty', '-m', 'one');
git(repo, 'push', '--quiet', 'origin', 'HEAD:main');

// Each pause of a client ends at once.
const NO_PAUSE = `data:text/javascript,${encodeURIComponent(`import timers from 'node:timers/promises';
import { syncBuiltinESMExports } from 'node:module';
timers.setTimeout = async () => {};
syncBuiltinESMExports();`)}`;

/** Gives a client one request. `says` is what the program behind it prints. A list has one entry for each call, and the last one repeats. */
function ask(client, options, request, says, code = 0, overrides = {}) {
    writeFileSync(log, '');
    const run = spawnSync(process.execPath, ['--import', NO_PAUSE, fileURLToPath(new URL(`../clients/${client}.mjs`, import.meta.url)), ...options], {
        input: JSON.stringify(request), encoding: 'utf8',
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, T3CODE_CLI_PATH: join(bin, 't3'), BLOODFLOW_HOME: join(root, 'home'), SAYS: JSON.stringify([says].flat().map((one) => (typeof one === 'string' ? one : JSON.stringify(one)))), CODE: String(code), ...overrides },
    });
    const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
    return { code: run.status, answer: run.stdout && JSON.parse(run.stdout), error: run.stderr, calls, got: calls.at(-1) };
}
const schema = { type: 'object' };
const step = { role: 'reviewer', title: 'Review', prompt: 'Look at it.', schema, directory: repo, revision: 'origin/main', session: '', readOnly: true, restricted: false };

test('Claude Code works in a new worktree, and continues its session there', () => {
    const { answer, got } = ask('claude', ['--model', 'm1'], step, { session_id: 's1', structured_output: { good: true } });
    assert.deepEqual(answer, { session: `s1 ${got.folder}`, model: 'm1', answer: { good: true } });
    assert.match(got.folder, /\/home\/worktrees\/repo-/);
    assert.equal(git(got.folder, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'origin/main'));
    assert.deepEqual([got.input, got.args], ['Look at it.', ['-p', '--output-format', 'json', '--json-schema', '{"type":"object"}', '--model', 'm1']]);
    const next = ask('claude', ['--effort', 'low'], { ...step, session: answer.session }, { session_id: 's1', is_error: true, result: 'No money left.' });
    assert.equal(next.got.folder, got.folder);
    assert.deepEqual(next.got.args.slice(-2), ['--resume', 's1']);
    assert.deepEqual([next.answer.error, next.answer.model], ['No money left.', 'the default model of Claude Code']);
    assert.equal(ask('claude', [], { to: 'x', text: 'hello' }, '').code, 1);
});

test('Claude Code removes an old worktree only when nothing in it can be lost', () => {
    const worktree = () => ask('claude', [], step, { session_id: 's', structured_output: {} }).got.folder;
    const [clean, changed, committed, recent] = [worktree(), worktree(), worktree(), worktree()];
    writeFileSync(join(changed, 'new.txt'), 'mine');
    git(committed, 'commit', '--quiet', '--allow-empty', '-m', 'only here');
    for (const folder of [clean, changed, committed]) utimesSync(folder, 0, 0);
    worktree();
    assert.deepEqual([clean, changed, committed, recent].map((folder) => existsSync(folder)), [false, true, true, true]);
    assert.match(ask('claude', [], { ...step, session: `s ${clean}` }, {}).error, /its folder .* is gone/);
});

test('T3 Code starts a thread with the model of the role, and continues it', () => {
    const models = join(root, 'models.json');
    writeFileSync(models, JSON.stringify({ reviewer: { primary: { instanceId: 'codex', model: 'm2', label: 'Model Two', options: [{ id: 'effort', value: 'high' }] } } }));
    const { answer, got } = ask('t3', ['--models', models], step, { threadId: 't1', status: 'completed', output: { good: true } });
    assert.deepEqual(answer, { session: 't1', model: 'Model Two', answer: { good: true } });
    assert.deepEqual([got.input, got.schema], ['Look at it.', schema]);
    const shape = got.args[got.args.indexOf('--output-schema') + 1];
    assert.deepEqual(got.args, ['thread', 'start', '--title', 'Review', '--output-schema', shape, '--wait', '--json', '--provider', 'codex', '--model', 'm2', '--option', 'effort=high', '--worktree', 'origin/main', '--', repo, '-']);
    const next = ask('t3', ['--models', models], { ...step, session: 't1' }, { threadId: 't1', status: 'waiting' }, 2);
    assert.deepEqual([next.got.args.slice(0, 2), next.got.args.slice(-3)], [['thread', 'send'], ['--', 't1', '-']]);
    assert.equal(next.answer.error, 'The agent waits for an answer in T3 Code.');
    assert.match(ask('t3', ['--models', models], { ...step, role: 'absent' }, {}).error, /has no model for the role absent/);
    const plain = ask('t3', ['--project', repo, '--provider', 'codex', '--model', 'm3'], { ...step, directory: '' }, { threadId: 't2', error: 'Out of money.' }, 1);
    assert.deepEqual(plain.answer, { session: 't2', model: 'm3', error: 'Out of money.' });
    assert.deepEqual(plain.got.args.slice(-9), ['--provider', 'codex', '--model', 'm3', '--worktree', 'origin/main', '--', repo, '-']);
});

test('both personal clients use the local resolver only when starting a new session', () => {
    const os = fileURLToPath(new URL('../../../bin/os', import.meta.url));
    const env = { BLOODFLOW_RUN_ID: 'managed' };
    for (const [client, reply] of [['t3', { threadId: 'personal', output: {} }], ['claude', { session_id: 'personal', structured_output: {} }]]) {
        const { got, answer } = ask(client, [], { ...step, revision: '' }, reply, 0, env);
        assert.equal(client === 't3' ? got.args.at(-2) : got.folder, repo);
        assert.ok(got.input.includes(os));
        assert.match(got.input, /skills NAME/);
        assert.match(got.input, /personal task queue/i);
        assert.ok(got.input.includes(`"${os}" machine preflight`));
        assert.ok(got.input.includes(`"${os}" machine record`));
        assert.match(got.input, /machine-health.*browser|browser.*machine-health/i);
        assert.match(got.input, /read-only|permits changes/);
        assert.ok(got.input.endsWith(step.prompt));
        const next = ask(client, [], { ...step, session: answer.session }, reply, 0, env);
        assert.equal(next.got.input, step.prompt);
    }
});

test('personal T3 starts from the local commit without a second fetch with machine credentials', () => {
    const was = git(repo, 'remote', 'get-url', 'origin');
    const commit = git(repo, 'rev-parse', 'origin/main');
    const trace = join(root, 'managed-t3-git.jsonl');
    git(repo, 'remote', 'set-url', 'origin', join(root, 'offline'));
    try {
        const result = ask('t3', [], step, { threadId: 'normal', output: {} }, 0, {
            BLOODFLOW_RUN_ID: 'managed', GIT_TRACE2_EVENT: trace, GIT_ALLOW_PROTOCOL: 'file',
        });
        assert.equal(result.code, 0, result.error);
        assert.deepEqual(result.calls.map(({ args }) => args.slice(0, 2)), [['thread', 'start']]);
        assert.deepEqual(result.got.args.slice(-5), ['--worktree', commit, '--', repo, '-']);
        const commands = readFileSync(trace, 'utf8').trim().split('\n')
            .map(line => JSON.parse(line)).filter(event => event.event === 'cmd_name').map(event => event.name);
        assert.ok(commands.includes('rev-parse'), `Expected a local revision lookup: ${commands}`);
        assert.deepEqual(commands.filter(name => ['clone', 'fetch', 'ls-remote', 'pull', 'push'].includes(name)), []);
    } finally {
        git(repo, 'remote', 'set-url', 'origin', was);
    }
});

test('T3 Code sends a message to the thread that is its address', () => {
    const { code, got } = ask('t3', [], { to: 't9', text: 'Done.' }, [{ thread: { pendingRequestCount: 0 } }, '']);
    assert.deepEqual([code, got.args, got.input], [0, ['thread', 'send', '--', 't9', '-'], 'Done.']);
});

test('T3 Code holds a message while the thread has an open question card, for 3 hours at most', () => {
    const message = { to: 't9', text: 'Done.' }, cards = (pendingRequestCount) => ({ thread: { pendingRequestCount } });
    const [show, sent] = [['thread', 'show', '--json', '--messages', '0', '--', 't9'], ['thread', 'send', '--', 't9', '-']];
    const closed = ask('t3', [], message, [cards(1), cards(1), cards(0), '']);
    assert.deepEqual([closed.code, closed.calls.map(({ args }) => args), closed.got.input], [0, [show, show, show, sent], 'Done.']);
    const retry = ask('t3', [], { ...message, retry: true }, cards(1));
    assert.deepEqual(retry.calls.map(({ args }) => args), [show]);
    assert.equal(retry.code, 1);
    const open = ask('t3', [], message, cards(1));
    assert.deepEqual([open.code, open.calls.length, open.got.args], [1, 61, show]);
    assert.match(open.error, /question/);
    const away = ask('t3', [], message, 'The server is away.', 1);
    assert.deepEqual(away.calls.map(({ args }) => args), [show]);
    assert.equal(away.code, 1);
    const unknown = ask('t3', [], message, 'bad reply');
    assert.deepEqual(unknown.calls.map(({ args }) => args), [show]);
    assert.equal(unknown.code, 1);
});

test('fresh trials use restricted local tools, including retries, and never start a T3 thread', () => {
    const models = join(root, 'readers.json');
    const reader = (instanceId) => ({ primary: { instanceId, model: 'reader', label: 'Reader', options: [{ id: 'reasoningEffort', value: 'high' }] } });
    writeFileSync(models, JSON.stringify({ planner: reader('codex'), watcher: reader('claudeAgent'), unsupported: reader('antigravity') }));
    const read = { ...step, role: 'planner', restricted: true };
    const first = ask('t3', ['--models', models], read, { good: false }, 0, { BLOODFLOW_RUN_ID: 'managed' });
    assert.equal(first.code, 0, first.error);
    assert.doesNotMatch(first.got.input, /skills NAME/);
    assert.deepEqual(first.got.args.slice(0, 3), ['exec', '--sandbox', 'read-only']);
    for (const flag of ['--ignore-user-config', '--ignore-rules', '--no-read-memories', '--no-subagents', '--ephemeral']) assert.ok(first.got.args.includes(flag));
    assert.deepEqual(first.got.schema, schema);
    assert.notEqual(first.got.folder, repo);
    assert.deepEqual(first.answer.answer, { good: false });
    const retry = ask('t3', ['--models', models], { ...read, prompt: 'Correct it.', directory: '', revision: '', session: first.answer.session }, { good: true });
    assert.equal(retry.code, 0, retry.error);
    assert.equal(retry.answer.session, first.answer.session);
    assert.match(retry.got.input, /Look at it\.[^]*"good":false[^]*Correct it\./);
    assert.ok(retry.got.args.includes('read-only'));
    const watcher = ask('t3', ['--models', models], { ...read, role: 'watcher' }, { structured_output: { good: true } });
    assert.deepEqual(watcher.answer.answer, { good: true });
    for (const flag of ['--restricted', '--strict-mcp-config', '--safe-mode', 'Read,Glob,Grep', 'dontAsk', 'none']) assert.ok(watcher.got.args.includes(flag));
    assert.ok(!watcher.got.args.includes('thread'));
    const direct = ask('claude', ['--model', 'sonnet'], read, { structured_output: { good: true } }, 0, { BLOODFLOW_RUN_ID: 'managed' });
    assert.ok(direct.got.args.includes('--restricted'));
    assert.doesNotMatch(direct.got.input, /skills NAME/);
    for (const rejected of [
        ask('t3', ['--models', models], { ...read, role: 'unsupported' }, {}),
        ask('t3', ['--models', models], { ...read, session: 'a-writable-thread' }, {}),
        ask('t3', ['--models', models], { ...read, role: 'watcher', session: first.answer.session }, {}),
        ask('claude', ['--tools', 'Bash'], read, {}),
    ]) {
        assert.equal(rejected.code, 1);
        assert.equal(rejected.calls.length, 0);
    }
});
