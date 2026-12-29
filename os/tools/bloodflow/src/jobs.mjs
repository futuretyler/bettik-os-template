// Runs one program for a step. The program writes to files and does not depend on bloodflow, so it goes on when
// bloodflow stops, and a later bloodflow still gets its result.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Fault } from './fault.mjs';

const STARTUP_MS = 2000;
export const jobFolder = (home, run, position) => join(home, 'jobs', `${run.id}-${position + 1}`);

// $1 is the folder of the job. The job itself writes its process number, so a stop of bloodflow cannot lose the number.
// The exit code appears last and in one move, so a code means a complete result. A full disk gives no code.
const WRAPPER = 'job=$1; shift; echo $$ >"$job/part" && mv "$job/part" "$job/pid"; "$@" <"$job/in" >"$job/out" 2>"$job/err"; echo $? >"$job/part" && mv "$job/part" "$job/code"';

/** True when the process is alive and is the one we mean. The system gives the number of a dead process to a new one. */
export function isProcess(pid, words) {
    return spawnSync('/bin/ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).stdout.includes(words);
}

// Whose process, or process group for a negative number, this is. Undefined when
// there is none. EPERM means another user's: after a restart of the computer, a
// process of the system can have the number of an old job. Probe only.
function ownerOf(target) {
    try { process.kill(target, 0); return 'ours'; }
    catch (error) {
        if (error.code === 'EPERM') return 'foreign';
        if (error.code !== 'ESRCH') throw error;
    }
}

// The detached shell leads a process group. If it dies first, descendants
// can still be working. Never signal a group with an unverified leader.
function survivingGroup(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 1) return false;
    if (ownerOf(pid)) return false; // a different process has this pid
    return ownerOf(-pid) === 'ours';
}

// Observe without consuming output. A driver can die between spawning the
// wrapper and the wrapper publishing its pid. Allow the same window as finishJob.
export function jobEvidence(folder, startedAt, driver, marker = folder) {
    const finished = existsSync(join(folder, 'code'));
    if (driver || finished) return { driver, finished };
    let pid;
    try { pid = Number(readFileSync(join(folder, 'pid'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const worker = pid !== undefined && (isProcess(pid, marker) || survivingGroup(pid));
    const starting = pid === undefined && Math.abs(Date.now() - Date.parse(startedAt)) < STARTUP_MS;
    return { finished: existsSync(join(folder, 'code')), worker, starting };
}

export function startJob(folder, { program, args, stdin, directory = '', env }) {
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, 'in'), stdin);
    const where = resolve(homedir(), directory);
    if (!existsSync(where)) {
        writeFileSync(join(folder, 'out'), '');
        writeFileSync(join(folder, 'err'), `The folder ${where} does not exist.`);
        writeFileSync(join(folder, 'code'), '127');
        return;
    }
    spawn('/bin/sh', ['-c', WRAPPER, 'sh', folder, program, ...args], { cwd: where, env, detached: true, stdio: 'ignore' }).unref();
}

/** The result of a started job, or null when the job is gone and left no result. */
export async function finishJob(folder, deadline) {
    const read = (name) => readFileSync(join(folder, name), 'utf8');
    const has = (name) => existsSync(join(folder, name));
    const ended = () => has('code');
    const result = (code) => ({ code, stdout: read('out'), stderr: read('err') });
    // A job that has just started has no number yet. One that did not start gets none.
    for (const end = Date.now() + STARTUP_MS; !has('pid') && !ended() && Date.now() < end;) await delay(5);
    const pid = has('pid') ? Number(read('pid')) : undefined;
    for (let pause = 5, last = Date.now(); ; pause = Math.min(pause * 1.5, 1000)) {
        // A pause is a second at most. After a longer one the computer slept, and the program slept too. A clock that somebody
        // corrected gives such a step too, also back.
        const now = Date.now();
        if (Math.abs(now - last) > 60_000) deadline += now - last;
        last = now;
        if (ended()) return result(Number(read('code')));
        const wrapper = pid !== undefined && isProcess(pid, folder);
        if (!wrapper && !survivingGroup(pid)) return ended() ? result(Number(read('code'))) : null;
        if (now > deadline) {
            if (!wrapper) throw new Fault('busy', 'The job lost its wrapper but its process group is still running.');
            try { process.kill(-pid, 'SIGKILL'); } catch { /* it ended a moment ago */ }
            return { ...result(124), late: true };
        }
        await delay(pause);
    }
}

/** Stops a job and forgets it. */
export function stopJob(folder) {
    const file = join(folder, 'pid'), pid = existsSync(file) ? Number(readFileSync(file, 'utf8')) : undefined;
    if (pid !== undefined && isProcess(pid, folder)) {
        try { process.kill(-pid, 'SIGKILL'); } catch { /* it ended a moment ago */ }
    } else if (survivingGroup(pid)) {
        throw new Fault('busy', 'The job lost its wrapper. Wait for its process group to finish before cancelling.');
    }
    forgetJob(folder);
}

export const forgetJob = (folder) => rmSync(folder, { recursive: true, force: true });
