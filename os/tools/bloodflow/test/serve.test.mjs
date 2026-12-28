import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { request } from 'node:http';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { command, file, folder, here, ok, runJudge } from './harness.mjs';

ok('add', 'judge', '--file', here('judge.blood'));
ok('approve', 'judge', '--version', '1');
const [cli, args, options] = command(['serve', '--port', '0']);
const server = spawn(cli, args, { ...options, stdio: ['ignore', 'pipe', 'inherit'] });
after(() => server.kill());
const { url } = JSON.parse(String(await once(server.stdout, 'data')));
const { host, origin, port } = new URL(url);

/** One request, with the headers of a browser that has the page open. */
function visit(path, form, headers = {}) {
    return new Promise((resolve, reject) => {
        const call = request({ host: '127.0.0.1', port, path, method: form ? 'POST' : 'GET', headers: { host, ...(form ? { origin } : {}), ...headers } }, async (response) => {
            let text = '';
            for await (const part of response.setEncoding('utf8')) text += part;
            resolve({ status: response.statusCode, to: response.headers.location, text });
        });
        call.on('error', reject).end(form && String(new URLSearchParams(form)));
    });
}

test('the page shows a run, and text from the run is never HTML', async () => {
    const { run } = runJudge('<script>alert(1)</script>');
    assert.match((await visit('/')).text, new RegExp(`href="/runs/${run.id}"`));
    const { status, text } = await visit(`/runs/${run.id}`);
    assert.equal(status, 200);
    assert.match(text, /Is this good\? &#60;script&#62;alert\(1\)/);
    assert.doesNotMatch(text, /<script/);
});

test('a person corrects a step and approves the new version on the page', async () => {
    const { run } = runJudge('gloom');
    const saved = await visit(`/runs/${run.id}/correct`, { step: '2', value: 'Gloom is good.' });
    assert.deepEqual([saved.status, saved.to], [303, `/runs/${run.id}#step-2`]);
    const [correction] = ok('inspect', 'judge').workflow.corrections;
    assert.deepEqual([correction.text, correction.step], ['Gloom is good.', 2]);

    ok('add', 'judge', '--corrects', String(correction.id), '--file', file('second.blood', readFileSync(here('judge.blood'), 'utf8').replace('Is this good?', 'Is this fine?')));
    ok('try', 'judge', '--version', '2');
    const { text } = await visit('/workflows/judge');
    assert.match(text, /<del>- .*Is this good\?/);
    assert.match(text, /<ins>\+ .*Is this fine\?/);
    assert.match(text, /The past run has no result for the step judge/);
    assert.match(text, /<td>Step 2, judge<\/td><td>prompt<\/td><td>Is this good\? gloom<\/td><td>Is this fine\? gloom<\/td>/);
    assert.equal((await visit('/workflows/judge/approve', { version: '2' })).status, 303);
    assert.equal(ok('inspect', 'judge').workflow.activeVersion, 2);
});

test('a person answers the question of a run, and the run goes on', async () => {
    ok('add', 'patience', '--file', here('patience.blood'));
    ok('approve', 'patience', '--version', '1');
    const { run } = ok('run', 'patience', '--data', JSON.stringify({ folder, seconds: '0' }));
    const { text } = await visit(`/runs/${run.id}`);
    assert.match(text, /Is that all\?/);
    const [, step] = /name="step" value="(\d+)"/.exec(text);
    assert.match((await visit(`/runs/${run.id}/answer`, { step: '2', value: 'old' })).text, /does not wait for an answer to step 2/);
    assert.equal((await visit(`/runs/${run.id}/answer`, { step, value: 'yes' })).status, 303);
    assert.equal((await visit(`/runs/${run.id}/answer`, { step, value: 'no' })).status, 400, 'a question has one answer');
    for (let n = 0; n < 100 && ok('inspect', run.id).run.status !== 'completed'; n++) await delay(50);
    assert.deepEqual(ok('inspect', run.id).run.output, { said: 'slept', answer: 'yes' });
});

test('another site cannot read the page or change anything', async () => {
    const { run } = runJudge('sun');
    assert.equal((await visit('/', undefined, { host: 'evil.example' })).status, 403);
    for (const from of ['http://evil.example', 'null']) assert.equal((await visit(`/runs/${run.id}/correct`, { step: '', value: 'x' }, { origin: from })).status, 403);
    assert.deepEqual(ok('inspect', run.id).run.corrections, []);
    assert.equal((await visit('/runs/absent')).status, 404);
    assert.equal((await visit(`/runs/${run.id}/correct`, { step: '', value: ' ' })).status, 400);
});
