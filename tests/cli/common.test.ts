import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiError } from '../../src/payments/client.ts';
import { approved, arg, commandLine, env, file, run } from '../../tools/cli/common.ts';

// Silence and capture console output for one call.
async function capture(work: () => Promise<void> | void) {
  const lines: string[] = [];
  const [log, error] = [console.log, console.error];
  console.log = console.error = (...parts: unknown[]) => void lines.push(parts.join(' '));
  try {
    await work();
  } finally {
    [console.log, console.error] = [log, error];
  }
  return lines;
}

test('env names the missing variable instead of printing a value', () => {
  delete process.env.ALFRD_TEST_VARIABLE;
  assert.throws(() => env('ALFRD_TEST_VARIABLE'), /Set ALFRD_TEST_VARIABLE in \.env/);
  process.env.ALFRD_TEST_VARIABLE = 'x';
  assert.equal(env('ALFRD_TEST_VARIABLE'), 'x');
  delete process.env.ALFRD_TEST_VARIABLE;
});

test('arg returns the value or throws the usage line', () => {
  assert.equal(arg('v', 'usage'), 'v');
  assert.throws(() => arg(undefined, 'usage: do the thing'), /usage: do the thing/);
});

test('a command only executes with --execute and rejects extra arguments', async () => {
  assert.deepEqual(commandLine('usage', 2, ['one']), { args: ['one'], execute: false });
  assert.equal(commandLine('usage', 1, ['one', '--execute']).execute, true);
  assert.throws(() => commandLine('usage: one only', 1, ['a', 'b']), /usage: one only/);
  const preview = await capture(() => void approved(false));
  assert.match(preview.join(), /Preview only: nothing was changed/);
  assert.equal(approved(true), true);
});

test('file reads JSON and refuses placeholders and oversized input', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'alfrd-cli-'));
  try {
    await writeFile(join(dir, 'ok.json'), '{"a":1}');
    await writeFile(join(dir, 'todo.json'), '{"destination":"REPLACE"}');
    await writeFile(join(dir, 'big.json'), ' '.repeat(40_000));
    assert.deepEqual(await file(join(dir, 'ok.json')), { a: 1 });
    await assert.rejects(file(join(dir, 'todo.json')), /Replace every REPLACE value/);
    await assert.rejects(file(join(dir, 'big.json')), /Input too large/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('run exits non-zero and warns when a payment outcome is unknown', async () => {
  const before = process.exitCode;
  try {
    const ok = await capture(() => run(async () => undefined));
    assert.deepEqual(ok, []);
    assert.notEqual(process.exitCode, 1);

    const unknown = await capture(() =>
      run(async () => {
        throw new ApiError('503 Service Unavailable', 503, true);
      }),
    );
    assert.equal(process.exitCode, 1);
    assert.match(unknown.join('\n'), /Outcome may be unknown/);
    assert.match(unknown.join('\n'), /do not generate a new operation ID/);

    process.exitCode = undefined;
    const plain = await capture(() =>
      run(async () => {
        throw new Error('bad input');
      }),
    );
    assert.deepEqual(plain, ['bad input']);
    assert.equal(process.exitCode, 1);
  } finally {
    process.exitCode = before;
  }
});
