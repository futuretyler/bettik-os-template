import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Fault } from '../bloodflow/src/fault.mjs';
import { bin, checkTarget, os } from './paths.mjs';

const program = join(bin, 'os');
const text = { type: 'string' }, flag = { type: 'boolean' };
const target = { project: text, home: flag };
const finding = { category: text, value: text, run: text, step: text };
const actions = {
    list: [0, '[--project TARGET | --home]', target],
    show: [1, 'CLASS [--project TARGET | --home]', target],
    record: [0, '--event KEY --category CLASS --value TEXT [--project TARGET | --home | --run RUN] [--step N] [--source chat|agent-review|human-review|after-merge] [--at ISO_DATE]',
        { ...target, ...finding, event: text, source: text, at: text }],
    classify: [1, 'ID --category CLASS [--value TEXT] [--run RUN [--step N]]', finding],
    dismiss: [1, 'ID --reason TEXT', { reason: text }],
    reviewed: [0, '--from POSITION --through POSITION [--more]', { from: text, through: text, more: flag }],
    propose: [1, 'CLASS (--project TARGET | --home | --shared | --workflow NAME --version N) --layer LAYER [--skip LAYER=WHY]... --change TEXT --check TEXT',
        { ...target, shared: flag, workflow: text, version: text, layer: text, skip: { ...text, multiple: true }, change: text, check: text }],
    decide: [2, 'ID approve|defer|reject [--reason TEXT]', { reason: text }],
    finish: [1, 'ID --ref REFERENCE --proof TEXT', { ref: text, proof: text }],
};

export function learnCommand(store, [action, ...args]) {
    if (!action || ['--help', 'help'].includes(action)) {
        return Object.entries(actions).map(([key, [, syntax]]) => `${program} learn ${key} ${syntax}`).join('\n');
    }
    if (!Object.hasOwn(actions, action)) throw new Fault('usage', `Run ${program} learn --help for learning actions.`);
    const [arity, syntax, options] = actions[action];
    const { positionals, values } = parseArgs({ args, options, allowPositionals: true });
    if (positionals.length !== arity) throw new Fault('usage', `Usage: ${program} learn ${action} ${syntax}`);
    if (values.project !== undefined) os('project', checkTarget(values.project));
    if ([values.project, values.home, values.shared, values.workflow].filter(Boolean).length > 1) {
        throw new Fault('usage', 'Choose one scope for the correction.');
    }
    const [key, decision] = positionals;
    const scope = values.home ? '@home' : values.project;
    const learning = store.host.learning;
    if (action === 'list' || action === 'show') return learning.list(store, scope, key);
    if (action === 'reviewed') return learning.reviewed(values);
    if (action === 'record') return learning.record(scope, values);
    if (action === 'classify' || action === 'dismiss') return learning.triage(key, values, action);
    if (action === 'propose') return learning.propose(store, key, scope, values);
    return learning.resolve(key, action === 'finish' ? 'finish' : decision, values);
}
