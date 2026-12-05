import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildExcerpts, cut, VIEWS } from '../../tools/build-code-views.ts';

test('committed code views match the source they were cut from', async () => {
  const committed = await readFile(
    new URL('../../examples/alfrd-kit/public/code/excerpts.json', import.meta.url),
    'utf8',
  );
  assert.equal(committed, await buildExcerpts(), 'run "npm run build:code" and commit the result');
});

test('every view has real code, highlights inside it, and no secrets', async () => {
  const data = JSON.parse(await buildExcerpts()) as Record<
    string,
    { code: string; explanation: string; highlight: number[]; file: string }[]
  >;
  for (const id of Object.keys(VIEWS)) {
    assert.ok(data[id]?.length, id);
    for (const view of data[id] ?? []) {
      const lines = view.code.split('\n').length;
      assert.ok(lines > 2, `${id} ${view.file} is empty`);
      assert.ok(view.explanation.length > 20, `${id} ${view.file} needs an explanation`);
      assert.ok(view.highlight.every((n) => n >= 1 && n <= lines));
      assert.doesNotMatch(view.code, /sf_[A-Za-z0-9]{12,}|SDP_API_KEY\s*=/);
    }
  }
});

test('cutting fails loudly when the referenced code has moved', () => {
  assert.throws(
    () => cut('const a = 1;', { label: 'x', file: 'f.ts', start: '^function gone' }),
    /no line matches/,
  );
});
