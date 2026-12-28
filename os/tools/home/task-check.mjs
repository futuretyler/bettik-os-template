import { Fault } from '../bloodflow/src/fault.mjs';

// Check what a brief actually says. Never execute a command found in a task.
const placeholder = /(?:^|[\s:*-])(?:FILL[- ]IN:|TBD\b|TBA\b|TODO(?:\s*:|\s*$)|FIXME:|<insert\b[^>]*>|\[(?:insert\b[^\]]*|placeholder)\]|\{\{[^{}]+\}\})/im;
const emptyGoal = /^(?:fix (?:it|this)|do (?:it|this|the (?:work|thing))|make it work|implement|update|task|change|stuff|\.{2,})[.! ]*$/i;
const genericResult = /^(?:ok|done|complete|success|test|verified|all good|looks good|as expected|no issues?|[a-z]|\.{2,}|(?:the |all )?(?:checks?|tests?) pass(?:es)?)[!. ]*$/i;
const genericEnding = /\b(?:works|functions)(?: (?:as (?:expected|intended)|correctly|properly|well|fine|now))?[.! ]*$|\b(?:is|are) (?:fine|good|better|fixed|done|complete)[.! ]*$/i;
// "The check passes when the work is done" describes a condition in split-task's template.
const vague = line => genericResult.test(line) || (genericEnding.test(line) && !/\b(?:when|if|once|until|after|before|while)\b/i.test(line));
const verification = /\b(?:run|execute|open|visit|inspect|compare|check|confirm|verify|assert|request|reload|click|observe|measure|submit|search for|look for|navigate to)\s+\S|\b(?:GET|PUT|POST|PATCH|DELETE)\s+\/|\b(?:npm|pnpm|bun|yarn|pytest|cargo|make|go|node)\s+(?:run |--?)?(?:test|check|build|lint)\b/i;
const briefHeading = /^#{1,6}\s+(goal|scope|in scope|proof|verification|test plan|done when|acceptance criteria|true at the end)\s*:?\s*$/i;
const bullet = /^(?:[-*+]|\d+[.)])\s+/;
const absent = /^(?:n\/a|none|not applicable|skipped?|not needed|no checks?)[.! ]*$/i;

// Drafts can be incomplete. Short research outcomes and exploratory planning need no build template.
export function taskIssues({ title, brief, criteria, workflow, direct = false }) {
    const issues = [];
    const issue = (code, field, message) => issues.push({ code, field, message });
    const body = brief.trim();
    if (!body || emptyGoal.test(body.replace(/^#+\s*/, ''))) {
        issue('instructions', 'task', 'Give concrete instructions with a subject and a goal.');
    }
    for (const [name, text] of [['title', title], ['task', body], ['done', criteria]]) {
        if (name === 'task' && title === body) continue;
        const line = text.split('\n').findIndex(value => placeholder.test(value));
        if (line >= 0) issue('placeholder', name + ' line ' + (line + 1), 'Resolve the placeholder.');
    }
    const lines = body.split('\n').map(line => line.trim()).filter(Boolean);
    let proof = verification.test(criteria);
    let section = '';
    for (const [index, line] of lines.entries()) {
        const next = lines[index + 1];
        if (/^#+\s/.test(line)) {
            section = briefHeading.exec(line)?.[1] ?? '';
            if (section && (!next || /^#+\s/.test(next))) issue('empty-section', 'task', 'Fill the ' + section + ' section.');
            continue;
        }
        const text = line.replace(bullet, '');
        if (/^goal$/i.test(section) && emptyGoal.test(text)) {
            issue('instructions', section, 'Give concrete instructions with a subject and a goal.');
        }
        if (/^(done when|acceptance criteria|true at the end)$/i.test(section) && vague(text)) {
            issue('vague', section, 'Replace vague wording with an observable result.');
        }
        const marker = /^(command|expected|verification|proof|test plan):\s*(.*)$/i.exec(text);
        const inProof = /^(proof|verification|test plan)$/i.test(section);
        if (marker || inProof) {
            if (/^(?:`{3,}|~{3,}|-{3,}|after the deploy:)/i.test(text)) continue;
            const content = marker ? marker[2] || next?.replace(bullet, '') : text;
            if (!content || /^(?:#+\s|command:|expected:)/i.test(content) || absent.test(content) || vague(content)) {
                issue('proof', 'task', 'Give a concrete verification step and its expected result.');
            } else if (!/^expected:/i.test(text)) proof = true;
        } else if (verification.test(line)) proof = true;
    }
    const outcomes = criteria.split('\n').filter(line => line.trim());
    for (const [index, line] of outcomes.entries()) {
        const outcome = line.trim().replace(bullet, '');
        if (!outcome || absent.test(outcome) || vague(outcome)) issue('vague', 'criterion ' + (index + 1), 'Replace vague wording with an observable result.');
    }
    // A direct build already requires a registered suite of project checks in build-pr.
    if (workflow === 'build-pr' && !direct && !proof) {
        issue('verification', 'task', 'Name a verification step in the brief or --done, such as "Run npm test and expect zero failures."');
    }
    return issues;
}

export function checkDirectBuild(brief) {
    requireQuality(taskIssues({ title: '', brief, criteria: '', workflow: 'build-pr', direct: true }));
}

export function requireQuality(issues) {
    if (issues.length) throw new Fault('task_quality', issues.map(item => item.field + ' · ' + item.message).join('\n'));
}
