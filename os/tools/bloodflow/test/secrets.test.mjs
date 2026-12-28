// What `secrets.remove` takes out of a text, and what it leaves. Each secret here is made at run time.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { safeNote } from '../../home/safe-note.mjs';
import { flows, root, run } from './world.mjs';

writeFileSync(join(root, 'clean.blood'), `namespace workflow

@derive(std.Json)
pub struct Input { project: str, texts: Vec<str> }

@derive(std.Json)
pub struct Output { texts: Vec<str> }

pub fn run(input: Input, mut f: flow.Flow) -> Output fails { flow.Stop } {
    Output { texts: input.texts.map { text => secrets.remove(text) } }
}
`);
const saved = flows('add', 'clean', '--file', join(root, 'clean.blood'));
assert.equal(saved.code, 0, JSON.stringify(saved.error));
assert.equal(flows('approve', 'clean', '--version', '1').code, 0);
const clean = (texts) => {
    const { output, detail } = run('clean', { texts });
    assert.ok(output, detail);
    return output.texts;
};
const x = (length) => 'a1'.repeat(length / 2), gone = '[removed]';

test('a secret goes, and the words around it stay', () => {
    const key = (name) => `-----BEGIN ${name}-----\n${x(40)}\n-----END ${name}-----`;
    const cases = [
        [`Key: ${key('PRIVATE KEY')} end`, `Key: ${gone} end`], [key('PGP PRIVATE KEY BLOCK'), gone], [key('RSA PRIVATE KEY').slice(0, 60), gone],
        ...[
            `AKIA${'A1'.repeat(8)}`, `ghp_${x(36)}`, `github_pat_${x(22)}`, `xoxb-${x(10)}`, `xapp-1-${x(10)}`, `sk-ant-${x(20)}`, `sk-${x(32)}`, `eyJ${x(10)}.eyJ${x(10)}.${x(10)}`,
            `sk_live_${x(16)}`, `whsec_${x(16)}`, `AIza${x(34)}b`, `npm_${x(36)}`, `glpat-${x(20)}`, `SG.${x(16)}.${x(16)}`, `hf_${x(30)}`, `gsk_${x(40)}`, `lin_api_${x(32)}`, `dop_v1_${x(64)}`,
            `ya29.${x(20)}`, `AGE-SECRET-KEY-1${'Q2'.repeat(20)}`, 'ann@example.com',
        ].map((secret) => [`It logs ${secret} twice.`, `It logs ${gone} twice.`]),
        [`https://hooks.slack.com/services/T${x(8)}/B${x(8)}/${x(24)}`, `https://${gone}`], [`https://discord.com/api/webhooks/123/${x(20)}`, `https://${gone}`],
        [`Authorization: Bearer ${x(16)}`, `Authorization: ${gone}`], [`Authorization: Basic ${x(16)}`, gone], [`{"authorization": "Basic ${x(16)}"}`, `{"${gone}"}`],
        ['Set-Cookie: sid=1; Path=/', `Set-${gone}`], ['It sets `Set-Cookie: sid=1; Path=/` and no `Secure`.', `It sets \`Set-${gone}\` and no \`Secure\`.`], ['{"cookie": "sid=1; b=2"}', `{"${gone}"}`],
        ['redis://:abc@localhost', `${gone}localhost`], [`api_key: ${x(20)}`, gone],
        ['DB_PASSWORD=correcthorse npm start', `${gone} npm start`], ['mysql --password="correcthorse" demo', `mysql ${gone}" demo`],
    ];
    assert.deepEqual(clean(cases.map(([text]) => text)), cases.map(([, after]) => after));
    for (const [text] of cases) assert.equal(safeNote(text), null);
});

test('ordinary text stays as it is', () => {
    const texts = [
        `Commit ${'0a1b2c3d'.repeat(5)} is on main.`, 'https://github.com/me/demo/pull/1', 'git clone git@github.com:me/demo.git', 'react@18.2.0', `image@sha256:${'0a'.repeat(32)}`,
        'DB_PASSWORD=$DB_PASSWORD npm start', 'TOKEN=<YOUR_TOKEN>', 'GH_TOKEN=${{ secrets.GH_TOKEN }}', 'https://me:${TOKEN}@example.com', 'mysql --password=$PASSWORD', '`--token` needs a value',
        'The cookie: it has no name.', 'It sends the cookie:\nresult=ok', 'if (API_TOKEN===undefined) return', 'API_TOKEN=process.env.API_TOKEN', 'DB_PASSWORD=os.environ["DB_PASSWORD"]', 'API_TOKEN_URL=https://auth.example.com/token', 'The token is old, and the password: none.', 'lib/secrets.blood:12', '-----BEGIN PUBLIC KEY-----', 'The bearer of the message is late.', 'task-sk-1, desk-lamp',
    ];
    assert.deepEqual(clean(texts), texts);
    assert.deepEqual(texts.map(safeNote), texts);
});

test('a text that the search cannot finish goes as a whole', () => {
    assert.deepEqual(clean(['token'.repeat(20_000)]), ['[text removed: the search for secrets failed]']);
});
