// A workflow is Blood source. This compiles it into a program, and asks that program what a run does next.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Fault } from './fault.mjs';
import { runWith } from './stdin.mjs';

const LIBRARY = fileURLToPath(new URL('../lib', import.meta.url));
const BLOOD = join(homedir(), '.blood/bin/blood');
const ANSWER_MS = 10_000;

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function blood(args, folder) {
    const run = spawnSync(BLOOD, args, { cwd: folder, encoding: 'utf8', timeout: 180_000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 });
    if (run.error?.code === 'ENOENT') throw new Fault('no_compiler', `Couldn't find the Blood compiler at ${BLOOD}.`);
    const said = `${run.stderr ?? ''}${run.stdout ?? ''}`.trim();
    if (run.status !== 0) throw new Fault('compile_failed', `The workflow does not compile.\n${said || `blood ${args[0]} ended with ${run.error?.message ?? run.signal}.`}`);
    return said;
}

export function compile(source) {
    const folder = mkdtempSync(join(tmpdir(), 'bloodflow-'));
    try {
        cpSync(LIBRARY, folder, { recursive: true });
        writeFileSync(join(folder, 'workflow.blood'), source);
        const toolchain = blood(['--version'], folder);
        blood(['build', '-o', 'program'], folder);
        const program = readFileSync(join(folder, 'program'));
        return { source, program, sha256: sha256(program), toolchain };
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
}

/** The program of a version as a file that the system can start. The database holds the only copy that counts. */
function fileOf(home, { program, sha256: expected }) {
    const file = join(home, 'programs', expected);
    if (existsSync(file) && sha256(readFileSync(file)) === expected) return file;
    if (sha256(program) !== expected) throw new Fault('damaged_program', `The stored program ${expected} does not match its checksum.`);
    mkdirSync(join(home, 'programs'), { recursive: true, mode: 0o700 });
    // A new file, then a rename: macOS refuses to start a program whose file was changed in place.
    const part = `${file}.${process.pid}`;
    writeFileSync(part, program, { mode: 0o700 });
    renameSync(part, file);
    return file;
}

/**
 * Asks what a run does next, from its input and the steps that it has done. The reply has a `state`: `step`, `done`,
 * `failed` or `bad_input`. `at` is the number of done steps that the workflow asked for again, in the same order.
 */
export function nextOf(home, version, { input, run, history }) {
    const answer = runWith(JSON.stringify({ input, run, history }), fileOf(home, version), [], { timeout: ANSWER_MS, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 * 1024 });
    if (answer.status === 0) return JSON.parse(answer.stdout);
    const why = answer.error?.code === 'ETIMEDOUT' ? `It gave no answer in ${ANSWER_MS / 1000} seconds.` : (answer.stderr || answer.error?.message || `signal ${answer.signal}`).trim();
    throw new Fault('program_failed', `The program of ${version.workflow} version ${version.number} failed. ${why}`);
}
