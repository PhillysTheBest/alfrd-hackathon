import { spawn, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TESTED_PAY_VERSION = '0.17.0';
export const AGENTS = ['codex', 'claude'] as const;
export type Agent = (typeof AGENTS)[number];

export interface AgenticRuntime {
  cwd: string;
  env: NodeJS.ProcessEnv;
  inputIsTTY: boolean;
  outputIsTTY: boolean;
}

export interface AgenticCommand {
  args: string[];
  env: NodeJS.ProcessEnv;
  file: string;
}

export interface AgenticDependencies {
  launch(command: AgenticCommand, cwd: string): Promise<number>;
  readVersion(command: AgenticCommand, cwd: string): string;
  write(message: string): void;
}

function configured(value: string | undefined): boolean {
  return value !== undefined && value.trim() !== '';
}

// A pay session must never inherit settings that change its network or wallet.
export function refuseOverrides(env: NodeJS.ProcessEnv): void {
  const override = Object.entries(env).find(
    ([name, value]) =>
      configured(value) && (name === 'CI' || name === 'NO_DNA' || name.startsWith('PAY_')),
  );
  if (override)
    throw new Error(`Unset ${override[0]} before starting the sandbox payment session.`);
}

export function createAgenticCommand(
  runtime: AgenticRuntime,
  agent: Agent = 'codex',
): AgenticCommand {
  if (!runtime.inputIsTTY || !runtime.outputIsTTY)
    throw new Error('Run agentic payments in an interactive terminal so pay can ask for approval.');
  refuseOverrides(runtime.env);
  return { file: 'pay', args: ['--sandbox', agent], env: { ...runtime.env } };
}

export function installedVersion(command: AgenticCommand, cwd: string): string {
  const result = spawnSync(command.file, ['--version'], {
    cwd,
    encoding: 'utf8',
    env: command.env,
    shell: false,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Could not read the installed pay version.');
  const match = /^pay (\d+\.\d+\.\d+)\s*$/.exec(result.stdout);
  if (!match) throw new Error('The installed pay command returned an unexpected version.');
  return match[1] ?? '';
}

export function launchProcess(command: AgenticCommand, cwd: string): Promise<number> {
  return new Promise((resolveExit, reject) => {
    const child = spawn(command.file, command.args, {
      cwd,
      env: command.env,
      shell: false,
      stdio: 'inherit',
      windowsHide: true,
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (signal) reject(new Error(`pay stopped after signal ${signal}`));
      else resolveExit(code ?? 1);
    });
  });
}

export const DEFAULT_DEPENDENCIES: AgenticDependencies = {
  launch: launchProcess,
  readVersion: installedVersion,
  write: console.log,
};

export async function runAgentic(
  runtime: AgenticRuntime,
  dependencies: AgenticDependencies = DEFAULT_DEPENDENCIES,
  agent: Agent = 'codex',
): Promise<void> {
  const command = createAgenticCommand(runtime, agent);
  const version = dependencies.readVersion(command, runtime.cwd);
  if (version !== TESTED_PAY_VERSION)
    throw new Error(
      `Expected pay ${TESTED_PAY_VERSION}, found ${version}. Check current pay.sh docs before continuing.`,
    );

  dependencies.write('Starting pay.sh with a separate ephemeral sandbox wallet.');
  dependencies.write('Network: hosted Surfpool sandbox. Real funds: none.');
  dependencies.write(
    `Starting ${agent} inside the sandbox. Run npm run seller in another terminal.`,
  );
  dependencies.write('Review and approve every quoted payment in the interactive pay session.');
  const code = await dependencies.launch(command, runtime.cwd);
  if (code !== 0) throw new Error(`pay exited with code ${code}`);
}

function isMain(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && resolve(entry) === resolve(fileURLToPath(import.meta.url));
}

function chosenAgent(argument: string | undefined): Agent {
  const agent = AGENTS.find((name) => name === (argument ?? 'codex'));
  if (!agent) throw new Error(`Choose an agent: ${AGENTS.join(' or ')}.`);
  return agent;
}

if (isMain())
  await Promise.resolve()
    .then(() =>
      runAgentic(
        {
          cwd: process.cwd(),
          env: process.env,
          inputIsTTY: process.stdin.isTTY === true,
          outputIsTTY: process.stdout.isTTY === true,
        },
        DEFAULT_DEPENDENCIES,
        chosenAgent(process.argv[2]),
      ),
    )
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : 'Agentic payment launcher failed.');
      process.exitCode = 1;
    });
