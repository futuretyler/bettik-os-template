import { execFileSync } from 'node:child_process';

export const git = (directory, ...args) => execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Gets a remote branch, such as `origin/main`, before an agent starts from it. The local copy can be old. */
export function fetchRevision(directory, revision) {
    if (process.env.BLOODFLOW_RUN_ID) return git(directory, 'rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`);
    const [remote, ...branch] = revision.split('/');
    if (branch.length > 0 && git(directory, 'remote').split('\n').includes(remote)) git(directory, 'fetch', '--quiet', remote, branch.join('/'));
    return revision;
}
