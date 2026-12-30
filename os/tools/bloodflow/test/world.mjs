// A small world for the tests of the workflows. `os`, bloodflow, the Blood programs and Git are the real ones. GitHub
// (gh.mjs) and the agents (agent.mjs) are stand-ins that read what a test wrote into the files of this world.
// A wait of a minute takes a tenth of a second here.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
export const root = realpathSync(mkdtempSync(join(tmpdir(), 'world-')));
export const origin = join(root, 'origin.git'), checkout = join(root, 'demo'), project = join(root, 'workspace/work/projects/demo');
export const env = {
    ...process.env, WORLD: root, PATH: `${join(root, 'bin')}${delimiter}${process.env.PATH}`, POLL_SECONDS: '0.05', MINUTE_SECONDS: '0.1',
    PERSONAL_HOME: join(root, 'workspace'), PERSONAL_BLOODFLOW_HOME: join(root, 'flows'), T3CODE_CLI_PATH: '/usr/bin/false',
    T3_STATE_DB: join(root, 't3-state.sqlite'),
};
after(() => rmSync(root, { recursive: true, force: true }));

const read = (name) => JSON.parse(readFileSync(join(root, name), 'utf8'));
/** Replaces a file in one move, because a stand-in can read it at the same time. */
function write(name, value) {
    writeFileSync(join(root, `${name}.new`), JSON.stringify(value));
    renameSync(join(root, `${name}.new`), join(root, name));
}
const rows = (name) => (existsSync(join(root, name)) ? readFileSync(join(root, name), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);

export const git = (folder, ...args) => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** Commits files in a folder and gives the commit. A null text removes the file. */
export function commit(folder, files, message = 'change') {
    for (const [path, text] of Object.entries(files)) text === null ? rmSync(join(folder, path)) : writeFileSync(join(folder, path), text);
    git(folder, 'add', '--all');
    git(folder, 'commit', '--quiet', '--message', message);
    return git(folder, 'rev-parse', 'HEAD');
}

/** Runs a program of `os/bin`. The JSON that it prints is `out`. */
function program(name, args, input = '', cwd) {
    const { status: code, stdout, stderr } = spawnSync(here(`../../../bin/${name}`), args, { env, input, cwd, encoding: 'utf8' });
    const parse = (text) => { try { return JSON.parse(text); } catch { return text.trim(); } };
    return { code, out: parse(stdout), error: parse(stderr) };
}
export const os = (...args) => program('os', args);
export const osIn = (cwd, ...args) => program('os', args, '', cwd);
export const osWith = (input, ...args) => program('os', args, input);
export const flows = (...args) => program('bloodflow', args);
/** Saves a workflow of this repository in the world. */
export function add(name) {
    const { code, error } = flows('add', name, '--file', here(`../workflows/${name}.blood`));
    assert.equal(code, 0, JSON.stringify(error, null, 2));
    assert.equal(flows('approve', name, '--version', '1').code, 0);
}
/** Starts a run and gives its state when it ends or waits. */
export function run(name, input, ...options) {
    const { out, error } = flows('run', name, '--data', JSON.stringify({ project: 'demo', ...input }), '--reply-to', 'caller', ...options);
    assert.ok(out?.run, JSON.stringify(error));
    return out.run;
}

/** What the agents of a role do, one entry for each step: `sh` runs in the folder of the agent, then `answer` or `error`. */
export function script(role, ...entries) {
    const all = read('script.json');
    write('script.json', { ...all, [role]: [...(all[role] ?? []), ...entries] });
}
export const left = () => Object.values(read('script.json')).flat().length;
export const calls = (role) => rows('calls.jsonl').filter((call) => !role || call.role === role);
export const messages = () => rows('messages.jsonl').map(({ text }) => text);
export const ghCalls = () => rows('gh.jsonl');
export const gitContacts = () => existsSync(join(root, 'git-transport.log'))
    ? readFileSync(join(root, 'git-transport.log'), 'utf8').trimEnd().split('\n') : [];
/** Reads GitHub, or changes it. */
export function github(change) {
    const state = read('github.json');
    if (change) {
        change(state);
        write('github.json', state);
    }
    return state;
}
let posts = 0;
/** A comment as GitHub keeps it. */
export const post = (login, body, { bot = false, association = 'NONE', ...more } = {}) => {
    const createdAt = new Date(Date.UTC(2026, 0, 1) + 1000 * ++posts).toISOString();
    return { id: `post-${posts}`, createdAt, lastEditedAt: null, authorAssociation: association, author: { __typename: bot ? 'Bot' : 'User', login }, body, ...more };
};
/** Pushes a branch with files and opens a pull request for it, as a person does. */
export function pullRequest(branch, files, more = {}) {
    const folder = join(root, `person-${branch.replaceAll('/', '-')}`);
    git(root, 'clone', '--quiet', origin, folder);
    git(folder, 'switch', '--quiet', '--create', branch);
    const head = commit(folder, files);
    git(folder, 'push', '--quiet', 'origin', branch);
    let number;
    github((state) => {
        number = state.pulls.length + 1;
        state.pulls.push({ number, title: `Change ${branch}`, body: '', state: 'OPEN', isDraft: false, isCrossRepository: false, mergeable: 'MERGEABLE', reviewDecision: null, author: 'me', head: branch, base: 'main', comments: [], reviews: [], threads: [], ...more });
    });
    return { number, head, folder };
}

/** A finding and an answer of a review agent. */
export const finding = (level, title, more = {}) => ({ level, area: 'correctness', file: 'app.txt', line: 1, title, detail: 'It breaks when @someone calls it.', ...more });
export const reviewed = (...findings) => ({ complete: true, summary: 'A short reason.', change: 'It changes app.txt.', checks: 'I ran nothing.', earlier: '', findings });

for (const path of [join(root, 'bin'), join(root, 'flows'), project, join(root, 'workspace/fleet')]) mkdirSync(path, { recursive: true });
writeFileSync(join(root, 'workspace/fleet/home.json'), JSON.stringify({
    homeName: 'bettik-os',
    ownerName: 'Test Owner',
    workAccounts: ['acme-corp', 'work-bot'],
    workFolders: ['~/.bloodflow', '~/Dev/work-home', '~/Dev/work-corp'],
    snapshot: null,
}));
writeFileSync(join(root, 'bin/gh'), `#!/bin/sh\nexec "${process.execPath}" "${here('gh.mjs')}" "$@"\n`);
chmodSync(join(root, 'bin/gh'), 0o755);
// The computer of a person has a Git name. A test must not use it.
writeFileSync(join(root, 'gitconfig'), '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n');
Object.assign(env, { GIT_CONFIG_GLOBAL: join(root, 'gitconfig'), GIT_CONFIG_SYSTEM: '/dev/null' });
execFileSync('git', ['init', '--quiet', '--bare', origin], { env });
execFileSync('git', ['clone', '--quiet', origin, checkout], { env, stdio: 'ignore' });
export const first = commit(checkout, { 'readme.md': '# Demo\n', 'app.txt': 'one\n' }, 'first');
git(checkout, 'push', '--quiet', 'origin', 'main');
git(checkout, 'remote', 'set-url', 'origin', 'https://github.com/me/demo.git');
// Exercise the real URL checks. Only the transport runs against the disposable bare repository.
const realGit = execFileSync('/usr/bin/which', ['git'], { encoding: 'utf8' }).trim();
writeFileSync(join(root, 'bin/git'), `#!/bin/sh
case " $* " in
  *' push '*|*' fetch '*|*' pull '*|*' ls-remote '*)
    printf '%s\\n' "$*" >> "$WORLD/git-transport.log"
    exec "${realGit}" -c "url.$WORLD/origin.git.insteadOf=https://github.com/me/demo.git" "$@" ;;
esac
exec "${realGit}" "$@"
`, { mode: 0o755 });
env.GIT_ALLOW_PROTOCOL = 'file';

export const settings = (change = {}) => writeFileSync(join(project, 'settings.json'), JSON.stringify({ repo: 'me/demo', account: 'me', base: 'main', checks: ['test -f app.txt'], bots: ['review-bot'], ...change }));
settings();
writeFileSync(join(project, 'checkout'), `${checkout}\n`);
for (const name of ['project', 'punchlist', 'log']) writeFileSync(join(project, `${name}.md`), `# demo\n`);
const stand = { restrictedReplay: true, command: [process.execPath, here('agent.mjs')] };
writeFileSync(join(root, 'flows/config.json'), JSON.stringify({ agents: { default: stand }, messages: stand }));
write('script.json', {});
// `ci` holds how the checks of each new head end: the first one, the second one, and so on. The last one repeats.
write('github.json', { pulls: [], ci: ['SUCCESS'], heads: [], log: [] });
