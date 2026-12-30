import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';

const SCRIPT = resolve('.github/scripts/release-notes.sh');

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'release-'));
});
afterEach(() => {
  rmSync(folder, { recursive: true });
});

function release(tag: string, version = '1.2.0', cwd = folder) {
  if (cwd === folder) {
    writeFileSync(
      join(folder, 'package.json'),
      JSON.stringify({ name: 'x', version, dependencies: { version: '9.9.9' } }, null, 2)
    );
    writeFileSync(
      join(folder, 'CHANGELOG.md'),
      '# Changelog\n\n## 1.2.0\n\n- New.\n\n### Fixed\n\n- A bug.\n\n## 1.1.0\n\n- Old.\n\n## 1.0.0\n'
    );
  }
  const { status, stdout, stderr } = spawnSync('bash', [SCRIPT, tag], { cwd, encoding: 'utf8' });
  return { status, stdout, stderr };
}

test('the tag of the version gives its notes, and only those', () => {
  expect(release('v1.2.0')).toEqual({
    status: 0,
    stdout: '- New.\n\n### Fixed\n\n- A bug.\n',
    stderr: '',
  });
});

test.each([
  ['another version', 'v1.2.1', '1.2.0', 'package.json is at 1.2.0'],
  ['a version that only starts alike', 'v1.2.0-rc.1', '1.2.0', 'package.json is at 1.2.0'],
  ['no v', '1.2.0', '1.2.0', 'package.json is at 1.2.0'],
  ['a pre-release, which would become latest', 'v1.2.0-rc.1', '1.2.0-rc.1', 'not a version'],
  ['nothing in the changelog', 'v1.3.0', '1.3.0', 'CHANGELOG.md says nothing of 1.3.0'],
  ['a title without a word below it', 'v1.0.0', '1.0.0', 'CHANGELOG.md says nothing of 1.0.0'],
  ['a dot that would stand for any character', 'v1.1.0', '1.1.0x', 'not a version'],
])('refused: %s', (_case, tag, version, message) => {
  const { status, stdout, stderr } = release(tag, version);
  expect({ status, stdout }).toEqual({ status: 1, stdout: '' });
  expect(stderr).toContain(message);
});

test('this version can be released', () => {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
  expect(release(`v${version}`, version, process.cwd())).toMatchObject({ status: 0, stderr: '' });
});
