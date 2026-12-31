// The stand-in for `gh` and GitHub. The pull requests are in github.json, and the commits are in the bare repository.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const file = join(process.env.WORLD, 'github.json'), args = process.argv.slice(2);
appendFileSync(join(process.env.WORLD, 'gh.jsonl'), `${JSON.stringify({ host: process.env.GH_HOST, args })}\n`);
const state = JSON.parse(readFileSync(file, 'utf8'));
const git = (...rest) => execFileSync('git', ['-C', join(process.env.WORLD, 'origin.git'), ...rest], { encoding: 'utf8' }).trim();
const option = (name) => args[args.indexOf(name) + 1];
const field = (name) => args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
const stdin = () => readFileSync(0, 'utf8');
const url = (number) => `https://github.com/me/demo/pull/${number}`;
const save = () => {
    writeFileSync(`${file}.gh`, JSON.stringify(state));
    renameSync(`${file}.gh`, file);
};
/** Notes each change, so a test can see that a thing was done one time. */
const note = (text) => (state.log.push(text), save());
const pull = (number) => state.pulls.find((row) => row.number === Number(number)) ?? die(`no pull request ${number}`);
const mine = (body) => ({ id: `mine-${state.log.length}`, createdAt: new Date().toISOString(), lastEditedAt: null, authorAssociation: 'OWNER', author: { __typename: 'User', login: 'me' }, body });
function die(text) {
    console.error(text);
    process.exit(1);
}

function snapshot(pr) {
    const headRefOid = pr.headOid ?? git('rev-parse', `refs/heads/${pr.head}`);
    if (!state.heads.includes(headRefOid)) {
        state.heads.push(headRefOid);
        save();
    }
    const end = state.ci[Math.min(state.heads.indexOf(headRefOid), state.ci.length - 1)];
    const check = { __typename: 'CheckRun', name: 'test', status: end === 'PENDING' ? 'IN_PROGRESS' : 'COMPLETED', conclusion: end === 'PENDING' ? null : end, detailsUrl: 'https://github.com/me/demo/actions/runs/7/job/9', startedAt: '2026-01-01T00:00:00Z', checkSuite: { workflowRun: { workflow: { name: 'CI' } } } };
    const changed = git('diff', '--numstat', `refs/heads/${pr.base}...${headRefOid}`).split('\n').filter(Boolean).map((line) => line.split('\t'));
    return {
        mergeStateStatus: state.mergeStateStatus ?? 'CLEAN', ...pr, url: url(pr.number), mergeCommit: pr.merge ? { oid: pr.merge } : null, headRefName: pr.head, headRefOid, baseRefName: pr.base, author: { login: pr.author },
        additions: changed.reduce((sum, [added]) => sum + Number(added), 0), files: { nodes: changed.map(([, , path]) => ({ path })) },
        commits: { nodes: [{ commit: { statusCheckRollup: end ? { contexts: { pageInfo: { hasNextPage: false }, nodes: [check] } } : null } }] },
        comments: { nodes: pr.comments }, reviews: { nodes: pr.reviews }, reviewThreads: { pageInfo: { hasPreviousPage: pr.moreThreads ?? false }, nodes: pr.threads.map((row) => ({ ...row, comments: { nodes: row.comments } })) },
    };
}

const [topic, verb, name] = args;
if (process.env.GH_HOST !== 'github.com') die('Wrong host.');
if (topic === 'auth' && process.env.GH_TOKEN) die('Inherited token.');
if (process.env.GH_TOKEN !== 'token-of-me' && topic !== 'auth') die('This call has no token of the project account.');
if (topic === 'auth' && verb === 'status') console.log('work-bot\nme');
else if (topic === 'auth' && verb === 'token') console.log(process.env.NO_PERSONAL_LOGIN ? '' : `token-of-${option('--user')}`);
else if (topic === 'api' && verb.endsWith('/merge')) {
    const pr = pull(verb.split('/').at(-2));
    if (verb !== `repos/me/demo/pulls/${pr.number}/merge` || option('--method') !== 'PUT') die('Wrong merge destination');
    if (field('sha') !== (pr.movedTo ?? snapshot(pr).headRefOid)) die('Head changed during merge');
    if (pr.state !== 'OPEN' || pr.isDraft) die('Not ready');
    pr.state = 'MERGED';
    pr.merge = 'a'.repeat(40);
    note(`merge ${pr.number} ${field('sha')}`);
    console.log(JSON.stringify({ merged: true, sha: pr.merge }));
} else if (topic === 'api' && verb.startsWith('repos/')) console.log(JSON.stringify({ full_name: 'me/Demo', default_branch: 'main', permissions: { push: !verb.startsWith('repos/stranger/') } }));
else if (topic === 'api') {
    const query = field('query');
    if (query.includes('pullRequest(')) console.log(JSON.stringify({ data: { repository: { pullRequest: snapshot(pull(field('number'))) } } }));
    else {
        const thread = state.pulls.flatMap((row) => row.threads).find((row) => row.id === field('id')) ?? die('no such thread');
        if (query.startsWith('query')) console.log(JSON.stringify({ data: { node: { isResolved: thread.isResolved, pullRequest: { repository: { nameWithOwner: thread.repository ?? 'me/demo' } }, comments: { nodes: thread.comments } } } }));
        else if (query.includes('resolveReviewThread')) thread.isResolved = true, note(`resolve ${thread.id}`);
        else thread.comments.push(mine(stdin())), note(`reply ${thread.id}`);
    }
} else if (topic === 'pr' && verb === 'list') {
    const found = state.pulls.filter((row) => (args.includes('--head') ? row.head === option('--head') : row.state === 'OPEN'));
    console.log(JSON.stringify(found.map((row) => ({ number: row.number, title: row.title, isCrossRepository: row.isCrossRepository, state: row.state, body: row.body, files: snapshot(row).files.nodes }))));
} else if (topic === 'pr' && verb === 'create') {
    const number = state.pulls.length + 1;
    state.pulls.push({ number, title: option('--title'), body: stdin(), state: 'OPEN', isDraft: args.includes('--draft'), isCrossRepository: false, mergeable: 'MERGEABLE', reviewDecision: null, author: 'me', head: option('--head'), base: option('--base'), comments: [], reviews: [], threads: [] });
    note(`create ${number}`);
    console.log(url(number));
} else if (topic === 'pr' && verb === 'ready') pull(name).isDraft = false, note(`ready ${name}`);
else if (topic === 'pr' && verb === 'edit') pull(name).body = stdin(), note(`edit ${name}`);
else if (topic === 'pr' && verb === 'comment') pull(name).comments.push(mine(stdin())), note(`comment ${name}`);
else if (topic === 'run' && verb === 'view' && args.includes('--log-failed')) console.log(state.joblog ?? `the log of job ${option('--job')}`);
else die(`The stand-in for gh does not know: ${args.join(' ')}`);
