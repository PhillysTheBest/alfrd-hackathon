import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createAgenticCommand,
  installedVersion,
  launchProcess,
  runAgentic,
  TESTED_PAY_VERSION,
  type AgenticCommand,
  type AgenticDependencies,
  type AgenticRuntime,
} from '../../integrations/pay-sh/agentic.ts';

const runtime = (overrides: Partial<AgenticRuntime> = {}): AgenticRuntime => ({
  cwd: 'C:\\demo',
  env: { PATH: 'test-path' },
  inputIsTTY: true,
  outputIsTTY: true,
  ...overrides,
});

test('agentic command is fixed to an interactive sandbox session', () => {
  const command = createAgenticCommand(runtime());
  assert.equal(command.file, 'pay');
  assert.deepEqual(command.args, ['--sandbox', 'codex']);
  assert.deepEqual(command.env, { PATH: 'test-path' });
});

test('agentic command can start Claude Code instead of Codex', () => {
  assert.deepEqual(createAgenticCommand(runtime(), 'claude').args, ['--sandbox', 'claude']);
});

test('agentic command refuses non-interactive and automated environments', () => {
  for (const value of [
    runtime({ inputIsTTY: false }),
    runtime({ outputIsTTY: false }),
    runtime({ env: { NO_DNA: '1' } }),
    runtime({ env: { CI: 'true' } }),
    runtime({ env: { PAY_NETWORK_ENFORCED: 'mainnet' } }),
    runtime({ env: { PAY_CONFIG: 'other.toml' } }),
  ])
    assert.throws(() => createAgenticCommand(value));
});

test('agentic launcher checks the tested version before starting pay', async () => {
  let launches = 0;
  const dependencies: AgenticDependencies = {
    readVersion: () => '0.18.0',
    launch: async () => {
      launches++;
      return 0;
    },
    write: () => undefined,
  };
  await assert.rejects(runAgentic(runtime(), dependencies), /Expected pay/);
  assert.equal(launches, 0);
});

test('agentic launcher reports the boundary and launches exactly once', async () => {
  const messages: string[] = [];
  const commands: AgenticCommand[] = [];
  const dependencies: AgenticDependencies = {
    readVersion: () => TESTED_PAY_VERSION,
    launch: async (command) => {
      commands.push(command);
      return 0;
    },
    write: (message) => messages.push(message),
  };
  await runAgentic(runtime(), dependencies);
  assert.equal(commands.length, 1);
  assert.deepEqual(commands[0]?.args, ['--sandbox', 'codex']);
  assert.match(messages.join(' '), /ephemeral sandbox wallet/);
  assert.match(messages.join(' '), /Real funds: none/);
});

test('agentic launcher surfaces a failed pay session', async () => {
  await assert.rejects(
    runAgentic(runtime(), {
      readVersion: () => TESTED_PAY_VERSION,
      launch: async () => 7,
      write: () => undefined,
    }),
    /exited with code 7/,
  );
});

test('launchProcess runs the command and returns its exit code', async () => {
  const run = (code: number) =>
    launchProcess(
      { file: process.execPath, args: ['-e', `process.exit(${code})`], env: process.env },
      process.cwd(),
    );
  assert.equal(await run(0), 0);
  assert.equal(await run(3), 3);
});

test('launchProcess rejects when the command does not exist', async () => {
  await assert.rejects(
    launchProcess({ file: 'alfrd-no-such-command', args: [], env: process.env }, process.cwd()),
  );
});

test('installedVersion rejects when the command cannot run', () => {
  assert.throws(() =>
    installedVersion({ file: 'alfrd-no-such-command', args: [], env: process.env }, process.cwd()),
  );
});
