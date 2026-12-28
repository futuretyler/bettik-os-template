import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Fault } from '../bloodflow/src/fault.mjs';

export const bin = fileURLToPath(new URL('../../bin', import.meta.url));
export const { home, database } = os('storage');
export const actor = process.env.T3CODE_THREAD_ID || 'local';
export const slug = name => name.split(':')[0];
export function checkTarget(target) {
    if (typeof target !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*(:[a-z0-9]+(-[a-z0-9]+)*)?$/.test(target)) {
        throw new Fault('invalid_project', 'Use a project name or project:repository.');
    }
    return target;
}

export function os(...args) {
    const result = spawnSync(join(bin, 'os'), args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Fault('project', result.stderr.trim() || 'Project lookup failed.');
    return JSON.parse(result.stdout);
}
