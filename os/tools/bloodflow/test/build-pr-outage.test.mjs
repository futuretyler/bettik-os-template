import assert from 'node:assert/strict';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { add, git, left, messages, origin, pullRequest, reviewed, root, run, script } from './world.mjs';

add('build-pr');
const built = { outcome: 'built', blocker: '', title: '', body: '', summary: 'It is three now.' };
const make = "echo three > app.txt; git commit --quiet --all -m 'Say three'";

// Each line of the file `down` is one read of a pull request that fails.
const gh = join(root, 'bin/gh'), real = readFileSync(gh, 'utf8');
writeFileSync(gh, real.replace('\n', `\nif [ "$2" = graphql ] && [ -s "$WORLD/down" ]; then sed -i.old 1d "$WORLD/down"; echo 'no answer' >&2; exit 1; fi\n`));

test('a read that fails right after the pull request is made does not end the run', () => {
    script('builder', { sh: `${make}; echo 1 > "$WORLD/down"`, answer: { ...built, title: 'Say three', body: '## Verification\nI ran it.' } });
    script('reviewer', { answer: reviewed() });
    assert.equal(run('build-pr', { task: 'Say three.' }).status, 'completed');
    assert.equal(readFileSync(join(root, 'down'), 'utf8'), '');
});

test('a failed final pull request read stops a fix before it pushes', () => {
    const { number } = pullRequest('one', { 'app.txt': 'two\n' });
    const before = git(origin, 'rev-parse', 'one');
    script('builder', { sh: `${make}; echo 1 > "$WORLD/down"`, answer: built });
    const attempt = run('build-pr', { task: 'Say three.', pr: number });
    assert.equal(git(origin, 'rev-parse', 'one'), before);
    assert.match(attempt.detail, /read-pull-again.*no answer/s);
    assert.equal(left(), 0);
});

test('a push that lands and loses its answer is not reported as no push', () => {
    const { number } = pullRequest('two', { 'app.txt': 'two\n' });
    writeFileSync(join(origin, 'hooks/post-receive'), `#!/bin/sh\nmv '${origin}' '${origin}.gone'\n`, { mode: 0o755 });
    script('builder', { sh: make, answer: built });
    const { detail } = run('build-pr', { task: 'Say three.', pr: number });
    renameSync(`${origin}.gone`, origin);
    assert.equal(git(origin, 'log', '-1', '--format=%s', 'two'), 'Say three');
    assert.match(detail, /The push to the branch `two` is not confirmed\. Look at the branch first\./);
    assert.ok(messages().at(-1).includes('is not confirmed'));
});
