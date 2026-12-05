import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { TESTED_PAY_VERSION, createAgenticCommand } from '../../integrations/pay-sh/agentic.ts';

const skill = await readFile(
  new URL('../../integrations/pay-sh/SKILL.md', import.meta.url),
  'utf8',
);
const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));

test('the agentic skill file has frontmatter and names the tested pay version', () => {
  assert.match(skill, /^---\nname: [\w-]+\ndescription: .+\n---\n/);
  assert.ok(skill.includes(`pay\` ${TESTED_PAY_VERSION}`));
});

test('every npm script and path the skill names exists', () => {
  for (const [, name] of skill.matchAll(/npm run ([\w:-]+)/g))
    assert.ok(pkg.scripts[name ?? ''], `npm script ${name}`);
  for (const [, path] of skill.matchAll(/`((?:src|integrations|tools)\/[\w./-]+)`/g))
    assert.ok(existsSync(new URL(`../../${path}`, import.meta.url)), `path ${path}`);
});

test('the skill describes the exact sandbox command the launcher runs', () => {
  const command = createAgenticCommand({ cwd: '.', env: {}, inputIsTTY: true, outputIsTTY: true });
  assert.ok(skill.includes(`${command.file} ${command.args.join(' ')}`));
});
