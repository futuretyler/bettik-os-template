// An installation can have the wrong Node first on the PATH, Blood in another place, no gh, or a home that is read-only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { add, calls, env, flows, os, root, run, script } from './world.mjs';

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const config = join(env.PERSONAL_BLOODFLOW_HOME, 'config.json');
function program(name, text) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `#!/bin/sh\n${text}\n`, { mode: 0o755 });
    return path;
}
/** Changes the environment of the programs for one test. */
function use(t, change) {
    const before = Object.fromEntries(Object.keys(change).map((key) => [key, env[key]]));
    Object.assign(env, change);
    t.after(() => { for (const [key, value] of Object.entries(before)) value === undefined ? delete env[key] : env[key] = value; });
}
const tui = () => spawnSync(here('../../../bin/tui'), ['--help'], { env, encoding: 'utf8' });

add('plan-delivery');
// It answers as the Node 20 of Ubuntu 25.04 does.
const old = program('old/node', 'test "$1" = --version && echo v20.18.1 && exit\necho "No such built-in module: node:sqlite" >&2\nexit 1');
const oldFirst = `${dirname(old)}${delimiter}${env.PATH}`;

test('a wrong Node stops each launcher with its path and a remedy, before anything is written', (t) => {
    const data = join(root, 'fresh');
    use(t, { PATH: oldFirst, BETTIK_NODE: '', PERSONAL_BLOODFLOW_HOME: data });
    const dashboard = tui();
    for (const { code, error } of [os('install'), os('install', '--workflows-only'), os('status'), flows('list'), { code: dashboard.status, error: dashboard.stderr }]) {
        assert.equal(code, 1);
        for (const part of ['Node 24', `${old} is v20.18.1`, 'BETTIK_NODE']) assert.ok(error.includes(part), error);
    }
    assert.equal(existsSync(data), false);
    env.BETTIK_NODE = join(root, 'absent');
    assert.match(flows('list').error, /Cannot run .*absent/);
});

test('BETTIK_NODE runs the launchers and the clients when another Node is first on the PATH', (t) => {
    const saved = readFileSync(config, 'utf8');
    t.after(() => writeFileSync(config, saved));
    const stand = { command: ['node', here('agent.mjs')] };
    writeFileSync(config, JSON.stringify({ agents: { default: stand }, messages: stand }));
    use(t, { PATH: oldFirst, BETTIK_NODE: process.execPath });
    assert.equal(os('create', 'research').code, 0);
    script('planner', { error: 'The client ran.' });
    assert.match(run('plan-delivery', { project: 'research', task: 'Find a source' }).detail, /The client ran/);
    assert.equal(calls('planner').length, 1);
});

test('the dashboard refuses a Node that cannot run TypeScript', (t) => {
    use(t, { BETTIK_NODE: program('plain/node', `exec "${process.execPath}" --no-experimental-strip-types "$@"`) });
    const { status, stderr } = tui();
    assert.equal(status, 1);
    assert.match(stderr, /dashboard needs Node 24.*BETTIK_NODE/);
    assert.equal(flows('list').code, 0, 'only the dashboard needs TypeScript');
});

test('BETTIK_BLOOD compiles the decision engine and the workflows, and a missing compiler is named', (t) => {
    const log = join(root, 'blood.log'), decision = join(root, 'decision');
    const real = process.env.BETTIK_BLOOD || join(homedir(), '.blood/bin/blood');
    cpSync(here('../../decision'), decision, { recursive: true, filter: (file) => !file.endsWith('/.blood') });
    const build = () => spawnSync(process.execPath, [join(decision, 'build.mjs')], { env, encoding: 'utf8' });
    const compile = () => flows('add', 'plan-delivery', '--file', here('../workflows/plan-delivery.blood'));
    use(t, { BETTIK_BLOOD: program('other place/blood', `echo "$1" >> "${log}"\nexec "${real}" "$@"`) });
    const built = build(), compiled = compile();
    assert.equal(built.status, 0, built.stderr);
    assert.equal(compiled.code, 0, JSON.stringify(compiled.error));
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['build', '--version', 'build']);
    const absent = join(root, 'no blood');
    env.BETTIK_BLOOD = absent;
    for (const said of [build().stderr, compile().error.message]) {
        assert.ok(said.includes(`compiler at ${absent}.`) && said.includes('BETTIK_BLOOD'), said);
    }
});

test('gh is needed for a GitHub account and for snapshots, and not for notes', () => {
    const result = spawnSync('/usr/bin/python3', ['-B', '-c', `
import importlib.machinery, importlib.util, json, os, sys
from pathlib import Path
loader = importlib.machinery.SourceFileLoader('home_os', sys.argv[1])
home = importlib.util.module_from_spec(importlib.util.spec_from_loader('home_os', loader))
loader.exec_module(home)
os.environ['PATH'] = '/nonexistent'
def said(check, *args):
    try:
        check(*args)
    except ValueError as error:
        return str(error).splitlines()
health = lambda publishes: said(home.maintenance.health, home.OS, Path(sys.argv[2]), '/nonexistent/t3', home.run, [], publishes)
print(json.dumps([said(home.login_of, 'me'), health(True), health(False)]))
`, here('../../../bin/os'), join(root, 'nothing')], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const [account, snapshots, notes] = JSON.parse(result.stdout.trim().split('\n').at(-1));
    const missing = 'Missing program: gh';
    assert.deepEqual(account, [missing]);
    assert.ok(snapshots.includes(missing));
    assert.deepEqual(notes, snapshots.filter((line) => line !== missing));
});

test('an installation that cannot write its data says how to choose another folder', (t) => {
    const file = join(root, 'a file');
    writeFileSync(file, '');
    use(t, { PERSONAL_BLOODFLOW_HOME: join(file, 'data') });
    const { code, error } = os('install');
    assert.equal(code, 1);
    assert.match(error, /Cannot write to .*a file\/data.*PERSONAL_BLOODFLOW_HOME/);
});
