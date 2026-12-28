// The stand-in for each agent and for messages. It does the next entry that the test wrote for the role.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const file = (name) => join(process.env.WORLD, name);
const request = JSON.parse(readFileSync(0, 'utf8'));
appendFileSync(file(request.prompt === undefined ? 'messages.jsonl' : 'calls.jsonl'), `${JSON.stringify(request)}\n`);
if (request.prompt !== undefined) {
    const { role, directory, revision, session } = request;
    const script = JSON.parse(readFileSync(file('script.json'), 'utf8'));
    const { sh, answer, error } = script[role]?.shift() ?? { error: `The test wrote no entry for the role ${role}.` };
    writeFileSync(file('script.json.next'), JSON.stringify(script));
    renameSync(file('script.json.next'), file('script.json'));
    const id = session.split(' ')[0] || randomUUID();
    let folder = session.slice(id.length + 1) || directory;
    if (!session && revision) {
        folder = file(`worktree-${id.slice(0, 8)}`);
        execFileSync('git', ['-C', directory, 'worktree', 'add', '--quiet', '--detach', folder, revision]);
    }
    if (sh) execFileSync('/bin/sh', ['-ec', sh], { cwd: folder, stdio: ['ignore', 'ignore', 'inherit'] });
    console.log(JSON.stringify({ session: `${id} ${folder}`, model: 'stand-in', ...(error ? { error } : { answer }) }));
}
