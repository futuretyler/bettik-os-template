import assert from 'node:assert/strict';
import { readFileSync, renameSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkout, commit, git, os, project, root } from './world.mjs';

test('a project can start with notes and later own several independent repositories', () => {
    const notes = join(project, '../study');
    assert.equal(os('create', 'study', '--goal', 'Test a design.', '--done', 'A prototype works.').code, 0);
    const page = readFileSync(join(notes, 'project.md'), 'utf8');
    assert.match(page, /Test a design\./);
    assert.match(page, /A prototype works\./);
    assert.equal(os('project', 'study').out.checkout, notes);
    assert.equal(os('locate', notes).out.name, 'study');
    assert.match(os('create', 'study').error, /already exists/);
    assert.match(os('add', checkout, '--project', 'study').error, /already registered/i);
    for (const name of ['front', 'back']) {
        const path = join(root, name);
        git(root, 'init', '--quiet', path);
        commit(path, { 'project.txt': name });
        assert.equal(os('add', path, '--project', 'study').code, 0);
        const target = os('project', 'study:' + name).out;
        assert.equal(target.folder, notes);
        assert.equal(target.checkout, path);
        assert.equal(target.repo, '');
        const tree = path + '-tree';
        git(path, 'worktree', 'add', '--detach', tree);
        assert.equal(os('locate', tree).out.name, target.name);
        assert.match(os('add', tree).error, /already registered/i);
    }
    assert.equal(os('add', checkout).code, 0);
    const doctor = os('doctor');
    assert.equal(doctor.code, 0, doctor.error);
    const rows = os('list', '--json').out;
    assert.deepEqual(rows.map(row => row.name), ['demo', 'study']);
    assert.deepEqual(rows[1].repositories.map(repo => repo.name), ['study:back', 'study:front']);
    assert.equal(readFileSync(join(notes, 'project.md'), 'utf8'), page);
    assert.equal(os('project', 'study').out.checkout, notes, 'never guess which repository');
    renameSync(join(root, 'front'), join(root, 'moved'));
    assert.match(os('doctor').error, /study:front/);
    assert.equal(os('list', '--json').out.length, 2);
});

test('project and alias paths cannot leave the registry', () => {
    assert.notEqual(os('create', '../escape').code, 0);
    assert.notEqual(os('add', checkout, '--project', '../escape').code, 0);
    assert.notEqual(os('project', 'demo:../../demo').code, 0);
    symlinkSync(project, join(project, '../link'));
    assert.notEqual(os('project', 'link').code, 0);
});
