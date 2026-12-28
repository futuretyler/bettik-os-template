// The pages for a person: read a run, correct a step, compare a version with the active one and approve it.
// They are plain HTML with forms, so there is no code in the browser.
import { diff } from 'node:util';
import { PROGRAM } from './fault.mjs';
import { runDetail, runView, stepDetail, trialView, workflowDetail, workflowView } from './views.mjs';

class Html { constructor(text) { this.text = text; } }
const escape = (text) => String(text).replace(/[&<>"']/g, (sign) => `&#${sign.charCodeAt(0)};`);
const shown = (value) => (Array.isArray(value) ? value.map(shown).join('') : value instanceof Html ? value.text : value === undefined || value === null || value === false ? '' : escape(value));
/** Each value in the template is text, and it is escaped. Only a part that is made with `html` stays as it is. */
const html = (parts, ...values) => new Html(parts.map((part, at) => part + (at < values.length ? shown(values[at]) : '')).join(''));

const STYLE = `
*, *::before, *::after { box-sizing: border-box; }
:root { --sheet: #fff; --ink: #000; --soft: #767676; --line: #bfbfbf; --gold: #ffb700; --green: #00794c; --link: #002dce;
    --sans: "Archivo", "Helvetica Neue", Arial, sans-serif; --mono: "JetBrains Mono", Menlo, monospace; }
body { margin: 0; padding: 28px 30px 32px; background: #eee; color: var(--ink); font: 400 14px/21px var(--sans); }
.sheet { max-width: 1120px; margin: 0 auto; padding: 21px 19.6px 28px; background: var(--sheet); border: 1px solid #888; box-shadow: 2px 2px 0 #ccc; }
header { display: flex; align-items: center; gap: 14px; }
h1 { margin: 0 auto 0 0; font: 700 16px/19.2px var(--sans); font-stretch: 75%; }
header a { display: block; width: 140px; height: 21px; padding: 3.5px 0 .7px; border: 1.4px solid #000; box-shadow: 2px 2px 0 #bbb; color: #000; font-size: 14px; line-height: 14px; text-align: center; text-decoration: none; }
header a[aria-current]::before { content: ""; display: inline-block; width: 10px; height: 10px; margin-right: 6px; vertical-align: -1px; background: #ff4136; border: 1px solid #000; border-radius: 6px; }
h2 { margin: 34px 0 7px; font: 700 14px/16.8px var(--sans); }
h2 + .dots { height: 14px; margin-bottom: 16.8px; background: radial-gradient(#777 .5px, transparent 1px) 0 0 / 3px 3px; }
h3 { margin: 28px 0 7px; padding-bottom: 7px; border-bottom: 1px dashed #000; font: 700 14px/16.8px var(--sans); }
p { margin: 0 0 14px; } .soft { color: var(--soft); }
a { color: var(--link); }
table { width: 100%; border-collapse: collapse; border-top: 2px dotted #ddd; border-left: 4px solid #aaa; box-shadow: 2px 2px 0 #ddd; }
th, td { padding: 2.8px 5.6px; border: 1.4px solid var(--line); line-height: 19.6px; text-align: left; vertical-align: top; overflow-wrap: anywhere; } td { min-width: 84px; }
th { font-weight: 400; color: var(--soft); white-space: nowrap; } td table { box-shadow: none; }
.tree > tbody > tr > th { width: 1%; }
.tag { padding: 0 2.8px 0 4.2px; border: 1px dotted #000; font: 400 14px/16.8px var(--mono); letter-spacing: .1em; text-transform: uppercase; white-space: nowrap; }
.wait { background: var(--gold); } .go { background: var(--green); color: #fff; } .bad { background: #000; color: #fff; }
pre { margin: 0; max-height: 420px; overflow: auto; font: 400 12px/18px var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; }
pre ins { display: block; background: #d9f2e6; text-decoration: none; } pre del { display: block; background: #ffe3a3; text-decoration: none; }
details { border: 1px solid #aaa; box-shadow: 2px 2px 0 #ddd; margin-bottom: 7px; } details > div { padding: 0 11px 14px; }
summary { display: flex; gap: 11px; align-items: baseline; padding: 4px 11px; cursor: pointer; } summary > :last-child { margin-left: auto; }
summary:hover { background: #000; color: #fff; } summary:hover .soft { color: #fff; }
form { margin: 11px 0 0; } label { display: block; margin-bottom: 4px; }
textarea { display: block; width: 100%; min-height: 63px; margin-bottom: 7px; padding: 5.6px; border: 1.4px solid #000; border-radius: 0; box-shadow: inset 2px 2px 0 #ddd; font: 400 14px/21px var(--sans); }
button { height: 24.5px; padding: 1.4px 7px 0; border: 1.4px solid #000; border-radius: 0; background: #fff; color: #000; box-shadow: 2px 2px 0 #bbb; font: 400 14px/21px var(--sans); cursor: pointer; }
button.go { color: #fff; font-weight: 700; } button:hover { background: #000; color: #fff; }
:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
blockquote { margin: 7px 0; padding: 5.6px 11.2px; border-left: 1.4px solid #000; white-space: pre-wrap; }
@media (max-width: 640px) { body { padding: 0; } .sheet { border: 0; box-shadow: none; } .wide { display: none; } header a { width: 96px; } }`;

/** `refresh` reads the page again after some seconds. Only a page with nothing to type may use it. */
const page = (title, place, body, refresh) => html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
${refresh && html`<meta http-equiv="refresh" content="${refresh}">`}<title>${title} · bloodflow</title><style>${new Html(STYLE)}</style></head><body><div class="sheet">
<header><h1>bloodflow</h1>${[['Runs', '/'], ['Workflows', '/workflows']].map(([name, path]) => html`<a href="${path}"${name === place && html` aria-current="page"`}>${name}</a>`)}</header>
${body}</div></body></html>`.text;

const SIGNAL = { running: 'go', active: 'go', waiting: 'wait', stuck: 'wait', interrupted: 'wait', unknown: 'wait', failed: 'bad' };
const tag = (status) => html`<span class="tag ${SIGNAL[status]}">${status}</span>`;
const section = (name) => html`<h2>${name}</h2><div class="dots"></div>`;
const runLink = (id, text) => html`<a href="/runs/${id}">${text || id}</a>`;
const workflowLink = (name) => html`<a href="/workflows/${name}">${name}</a>`;
const stamp = (time) => (time ? time.slice(0, 16).replace('T', ' ') : '');
function duration(from, to) {
    if (!to) return '';
    const seconds = Math.round((Date.parse(to) - Date.parse(from)) / 1000);
    return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** A JSON value for a reader. A text that holds JSON, such as the answer of an agent, is shown as its value. */
function tree(value, depth = 0) {
    if (typeof value === 'string') {
        if (/^[[{]/.test(value)) try { return tree(JSON.parse(value), depth); } catch { /* it is only a text */ }
        return value === '' ? html`<span class="soft">empty</span>` : value.includes('\n') ? html`<pre>${value}</pre>` : html`${value}`;
    }
    if (!isObject(value)) return html`${String(value)}`;
    const rows = Object.entries(value);
    if (rows.length === 0) return html`<span class="soft">empty</span>`;
    if (depth > 4) return html`<pre>${JSON.stringify(value, null, 2)}</pre>`;
    // A list of simple records is one table, with a column for each key.
    if (Array.isArray(value) && value.every((item) => isObject(item) && !Object.values(item).some(isObject))) {
        const keys = [...new Set(value.flatMap(Object.keys))];
        return html`<table><tr>${keys.map((key) => html`<th>${key}</th>`)}</tr>${value.map((item) => html`<tr>${keys.map((key) => html`<td>${tree(item[key] ?? '', depth + 1)}</td>`)}</tr>`)}</table>`;
    }
    return html`<table class="tree">${rows.map(([key, item]) => html`<tr><th>${Array.isArray(value) ? Number(key) + 1 : key}</th><td>${tree(item, depth + 1)}</td></tr>`)}</table>`;
}
const isObject = (value) => typeof value === 'object' && value !== null;

const correctionForm = (run, step) => html`<form method="post" action="/runs/${run}/correct"><input type="hidden" name="step" value="${step}">
<label>What is wrong with this ${step ? 'step' : 'result'}, and what is right?<textarea name="value" required></textarea></label><button>Save the correction</button></form>`;
const correctionNote = ({ text, correctedBy }) => html`<blockquote>${text}
<span class="soft">${correctedBy ? `Version ${correctedBy} says that it corrects this.` : 'No version corrects this yet.'}</span></blockquote>`;

export function runsPage({ store }) {
    const runs = store.runs({ limit: 100 }).map(runView), workflows = store.workflows().map((name) => workflowView(store, name));
    const needs = [
        ...runs.filter((run) => run.status === 'waiting').map((run) => html`<tr><td>${runLink(run.id, run.title)} asks: ${run.detail}</td></tr>`),
        ...runs.filter((run) => ['stuck', 'interrupted'].includes(run.status)).map((run) => html`<tr><td>${runLink(run.id, run.title)} stopped before its end. ${run.detail}</td></tr>`),
        ...workflows.filter((flow) => !store.approvals(flow.name).some(row => row.version === flow.lastVersion)).map((flow) => html`<tr><td>Version ${flow.lastVersion} of ${workflowLink(flow.name)} is not approved. ${flow.activeVersion ? `New runs use version ${flow.activeVersion}.` : 'No version is active.'}</td></tr>`),
    ];
    return page('Runs', 'Runs', html`${needs.length > 0 && html`${section('Needs you')}<table>${needs}</table>`}
${section('Runs')}${runs.length === 0 ? html`<p>No runs yet. Start one with <code>${PROGRAM} run</code>.</p>` : html`<table>
<tr><th>Status</th><th>Run</th><th class="wide">Workflow</th><th class="wide">Started (UTC)</th><th class="wide">Time</th></tr>
${runs.map((run) => html`<tr><td>${tag(run.status)}</td><td>${runLink(run.id, run.title)}</td><td class="wide">${workflowLink(run.workflow)} ${run.version}</td><td class="wide">${stamp(run.startedAt)}</td><td class="wide">${duration(run.startedAt, run.endedAt)}</td></tr>`)}</table>`}`, 10);
}

export function runPage({ store }, id) {
    const row = store.run(id), run = runDetail(store, row), steps = store.steps(id).map(stepDetail);
    const notes = (step) => run.corrections.filter((note) => note.step === step).map(correctionNote);
    return page(run.title || run.workflow, 'Runs', html`${section(run.title || run.workflow)}
<p>${tag(run.status)} ${workflowLink(run.workflow)} version ${run.version} · started ${stamp(run.startedAt)} UTC${run.endedAt && ` · ${duration(run.startedAt, run.endedAt)}`}${run.sourceRun && html` · a trial on the run ${runLink(run.sourceRun)}`}</p>
${run.detail && html`<p>${run.detail}</p>`}
${run.status === 'waiting' && html`<form method="post" action="/runs/${id}/answer"><input type="hidden" name="step" value="${steps.length}"><label>Your answer<textarea name="value" required></textarea></label><button class="go">Send the answer</button></form>`}
${['stuck', 'interrupted'].includes(run.status) && html`<p>To go on: <code>${PROGRAM} resume ${id}</code></p>`}
${run.output !== null && html`<h3>Result</h3>${tree(run.output)}`}
${notes(null)}${row.ended_at && !run.sourceRun && correctionForm(id, '')}
<h3>Input</h3>${tree(run.input)}
<h3>Steps</h3>${steps.map((step) => html`<details id="step-${step.step}"${notes(step.step).length > 0 && html` open`}><summary><span>${step.step}</span><b>${step.name}</b><span class="soft">${step.kind}</span>
<span class="soft">${step.done ? step.reusedStep ? `recorded result of step ${step.reusedStep}` : duration(step.startedAt, step.endedAt) : 'no result yet'}</span></summary>
<div><h3>Asked for</h3>${tree(step.request)}<h3>Result</h3>${step.done ? tree(step.result) : 'No result yet.'}${notes(step.step)}${!run.sourceRun && correctionForm(id, step.step)}</div></details>`)}
${run.trials.length > 0 && html`<h3>Trials on this run</h3><table>${run.trials.map((trial) => html`<tr><td>${tag(trial.status)}</td><td>${runLink(trial.id, `Version ${trial.version}`)}</td><td>${trial.detail}</td></tr>`)}</table>`}`);
}

export function workflowsPage({ store }) {
    return page('Workflows', 'Workflows', html`${section('Workflows')}<table><tr><th>Workflow</th><th>Active version</th><th>Last version</th><th>Open corrections</th></tr>
${store.workflows().map((name) => workflowView(store, name)).map((flow) => html`<tr><td>${workflowLink(flow.name)}</td><td>${flow.activeVersion ?? 'none'}</td><td>${flow.lastVersion}</td><td>${flow.openCorrections}</td></tr>`)}</table>`);
}

/** The lines that differ, each with the three lines before and after it. */
function textDiff(before, after) {
    const lines = diff(after.split('\n'), before.split('\n'));
    const near = lines.map((_, at) => lines.slice(Math.max(0, at - 3), at + 4).some(([change]) => change !== 0));
    return html`<pre>${lines.map(([change, line], at) => (change > 0 ? html`<ins>+ ${line}</ins>` : change < 0 ? html`<del>- ${line}</del>` : near[at] ? `  ${line}\n` : near[at - 1] && '  …\n'))}</pre>`;
}

/** One value that differs. Two texts with more than one line are shown as one text with its changes. */
function changeRow(where, { path, before, after }) {
    const long = [before, after].every((value) => typeof value === 'string') && /\n./.test(before + after);
    const cell = (value) => html`<td>${value === undefined ? html`<span class="soft">absent</span>` : tree(value)}</td>`;
    return html`<tr><td>${where}</td><td>${path}</td>${long ? html`<td colspan="2">${textDiff(before, after)}</td>` : [cell(before), cell(after)]}</tr>`;
}
function trialPart(trial) {
    const rows = [
        ...trial.resultChanges.map((change) => changeRow('Result', change)),
        ...trial.stepChanges.flatMap(({ step, pastStep, name, changes }) => (step && pastStep
            ? changes.map((change) => changeRow(`Step ${step}, ${name}`, change))
            : [changeRow(name, { path: 'step', before: pastStep ?? undefined, after: step ?? undefined })])),
    ];
    return html`<p>${tag(trial.status)} ${runLink(trial.run, trial.title || trial.run)}: ${
        ['completed', 'failed'].includes(trial.status) ? `${trial.sameResult ? 'the same result as' : 'a different result from'} the past run.` : trial.detail
    }</p>${rows.length > 0 && html`<table><tr><th>Where</th><th>Value</th><th>Past run, version ${trial.sourceVersion}</th><th>This version</th></tr>${rows}</table><br>`}`;
}

export function workflowPage({ store }, name) {
    const flow = workflowDetail(store, name, trialView), active = flow.activeVersion && store.version(name);
    return page(name, 'Workflows', html`${section(name)}<p>${flow.activeVersion ? `New runs use version ${flow.activeVersion}.` : 'No version is active.'}</p>
<h3>Corrections</h3>${flow.corrections.length === 0 ? html`<p>None. Open a run and write what is wrong with a step.</p>` : html`<table><tr><th>What is wrong</th><th>Where</th><th>State</th></tr>
${flow.corrections.map((note) => html`<tr><td>${note.text}</td><td><a href="/runs/${note.run}${note.step && `#step-${note.step}`}">${note.step ? `step ${note.step}` : 'the result'}, version ${note.wrongVersion}</a></td><td>${note.correctedBy ? `version ${note.correctedBy}` : tag('open')}</td></tr>`)}</table>`}
${flow.versions.toReversed().map((version) => html`<h3>Version ${version.number} ${version.number === flow.activeVersion && tag('active')}</h3>
<p>${version.description || html`<span class="soft">No description.</span>`} <span class="soft">Added ${stamp(version.createdAt)} UTC.</span></p>
${version.trials.map(trialPart)}
${version.number === flow.activeVersion
        ? html`<details><summary><span>Source</span><span></span></summary><div><pre>${active.source}</pre></div></details>`
        : html`<details><summary><span>Source${active ? `, compared with version ${flow.activeVersion}` : ''}</span><span></span></summary><div>${textDiff(active?.source ?? '', store.version(name, version.number).source)}</div></details>
<form method="post" action="/workflows/${name}/approve"><input type="hidden" name="version" value="${version.number}"><button class="go">Approve version ${version.number}</button> <span class="soft">New runs then use it.</span></form>`}`)}`);
}

export const faultPage = (message) => page('Fault', '', html`${section('This did not work')}<p>${message}</p>`);
