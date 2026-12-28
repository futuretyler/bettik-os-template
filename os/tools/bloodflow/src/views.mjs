// What the commands and the page show. Each function gives plain JSON.
import { isDriver } from './engine.mjs';

const LONG = 160;

/** A change for a list: of two long texts, only the place where they start to differ. */
function short({ path, before, after }) {
    if (typeof before !== 'string' || typeof after !== 'string' || (before.length <= LONG && after.length <= LONG)) return { path, before, after };
    let at = 0;
    while (before[at] === after[at]) at++;
    const from = Math.max(0, at - 40);
    const cut = (text) => `${from > 0 ? '…' : ''}${text.slice(from, from + LONG)}${text.length > from + LONG ? '…' : ''}`;
    return { path, at, before: cut(before), after: cut(after) };
}

/** Each place where two JSON values differ. A value that is absent on one side is left out of that side. */
function differences(before, after, path = '') {
    if (Object.is(before, after)) return [];
    const isTree = (value) => typeof value === 'object' && value !== null;
    if (isTree(before) && isTree(after) && Array.isArray(before) === Array.isArray(after)) {
        const list = Array.isArray(before);
        const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
        return keys.flatMap((key) => differences(before[key], after[key], list ? `${path}[${key}]` : path ? `${path}.${key}` : key));
    }
    return [{ path, before, after }];
}

const json = (text) => (text === null ? null : JSON.parse(text));

export function runView(run) {
    const stopped = run.status === 'running' && !isDriver(run);
    return {
        id: run.id, workflow: run.workflow, version: run.version, title: run.title, status: stopped ? 'interrupted' : run.status,
        detail: run.detail, startedAt: run.started_at, endedAt: run.ended_at, ...(run.source_run ? { sourceRun: run.source_run } : {}),
    };
}

function stepView({ position, request, result, reused, started_at: startedAt, ended_at: endedAt }) {
    const { kind, name } = JSON.parse(request);
    return { step: position + 1, name, kind, done: result !== null, ...(reused === null ? {} : { reusedStep: reused + 1 }), startedAt, endedAt };
}

export const stepDetail = (step) => ({ ...stepView(step), request: JSON.parse(step.request), result: json(step.result) });

const correctionView = ({ id, run, position, text, created_at: createdAt, version, run_version: wrongVersion }) => ({
    id, run, step: position === null ? null : position + 1, text, wrongVersion, correctedBy: version, createdAt,
});

export function runDetail(store, run) {
    return {
        ...runView(run), input: JSON.parse(run.input), output: json(run.output), replyTo: run.reply_to,
        steps: store.steps(run.id).map(stepView), missed: store.delivery.missed(run.id),
        corrections: store.corrections(run.workflow).filter((row) => row.run === run.id).map(correctionView),
        trials: store.runs({ trialsOf: run.id, limit: 50 }).map(runView),
    };
}

/** Each step that asks for something else than the step of the past run with the same name and the same count. */
function stepChanges(past, now, ended) {
    const [before, after] = [past, now].map((steps) => {
        const counts = {};
        return new Map(steps.map(({ position, request: text }) => {
            const request = JSON.parse(text), { name } = request;
            counts[name] = (counts[name] ?? 0) + 1;
            return [`${name} ${counts[name]}`, { step: position + 1, name, kind: request.kind, request }];
        }));
    });
    return [...new Set([...after.keys(), ...before.keys()])].flatMap((key) => {
        const [was, is] = [before.get(key), after.get(key)];
        // A trial that stopped says nothing about the steps after its end.
        if (!is && !ended) return [];
        const changes = was && is ? differences(was.request, is.request) : [];
        if (was && is && changes.length === 0) return [];
        const { name, kind } = is ?? was;
        return [{ step: is?.step ?? null, pastStep: was?.step ?? null, name, kind, changes }];
    });
}

/** What a version does with a past run, next to what happened then. */
export function trialView(store, trial) {
    const source = store.run(trial.source_run), ended = ['completed', 'failed'].includes(trial.status);
    const result = ({ status, output, detail }) => ({ status, output: json(output), detail });
    const resultChanges = ended ? differences(result(source), result(trial)) : [];
    const steps = stepChanges(store.steps(source.id), store.steps(trial.id), ended);
    return {
        run: trial.id, sourceRun: source.id, title: source.title, sourceVersion: source.version, version: trial.version, status: trial.status, detail: trial.detail,
        // A file and a message are a part of what a run gives, as its output is.
        sameResult: ended && resultChanges.length === 0 && !steps.some(({ kind }) => kind === 'write' || kind === 'message'),
        resultChanges, stepChanges: steps,
        corrections: store.corrections(source.workflow).filter((row) => row.run === source.id).map(correctionView),
    };
}
export function shortTrialView(store, row) {
    const trial = trialView(store, row);
    return { ...trial, resultChanges: trial.resultChanges.map(short), stepChanges: trial.stepChanges.map((step) => ({ ...step, changes: step.changes.map(short) })) };
}

export function workflowView(store, workflow) {
    const versions = store.versions(workflow), corrections = store.corrections(workflow);
    if (!versions.length) store.version(workflow);
    return {
        name: workflow, activeVersion: store.active(workflow) ?? null, lastVersion: versions.at(-1).number,
        openCorrections: corrections.filter((row) => row.version === null).length,
    };
}

export function workflowDetail(store, workflow, showTrial) {
    return {
        ...workflowView(store, workflow),
        versions: store.versions(workflow).map(({ number, description, sha256, toolchain, created_at: createdAt }) => ({
            number, description, createdAt, program: sha256, toolchain, trials: store.trialsOfVersion(workflow, number).map((trial) => showTrial(store, trial)),
        })),
        approvals: store.approvals(workflow), automaticApprovals: store.automaticApprovals(workflow),
        corrections: store.corrections(workflow).map(correctionView),
    };
}
