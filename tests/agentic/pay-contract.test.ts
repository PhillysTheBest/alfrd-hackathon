import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TESTED_PAY_VERSION } from '../../integrations/pay-sh/agentic.ts';

// These run the real pay parser, but only to read help or a version. Nothing starts, no wallet
// is created and no payment is made. They skip when pay is missing or is another version.
const run = (args: string[]) =>
  spawnSync('pay', args, { encoding: 'utf8', shell: false, windowsHide: true, timeout: 20_000 });
const version = run(['--version']);
const installed = version.status === 0 ? version.stdout.trim() : null;
const skip =
  installed === `pay ${TESTED_PAY_VERSION}` ? false : `pay ${TESTED_PAY_VERSION} is not installed`;
const strip = (value: string) => value.replace(/\u001b\[[0-9;]*m/g, '');
const spec = fileURLToPath(new URL('../../integrations/pay-sh/paywall.yml', import.meta.url));

test('pay accepts the sandbox flag the launcher passes', { skip }, () => {
  assert.equal(run(['--sandbox', '--version']).status, 0);
});

test('pay does not take the old --x402 flag before the agent name', { skip }, () => {
  const reply = run(['--sandbox', '--x402', '--version']);
  assert.notEqual(reply.status, 0);
});

test('pay lists the agents the launcher can start', { skip }, () => {
  const help = strip(run(['--help']).stdout);
  assert.match(help, /codex/);
  assert.match(help, /claude/);
});

test('pay accepts every argument the seller passes to its gateway', { skip }, () => {
  const reply = run(['--sandbox', 'server', 'start', spec, '--bind', '127.0.0.1:1402', '--help']);
  assert.equal(reply.status, 0, strip(reply.stderr));
});
