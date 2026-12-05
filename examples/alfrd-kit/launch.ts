import { spawn } from 'node:child_process';

const LAUNCH_PAGES = {
  guide: '/guide/',
  payouts: '/template/payouts/',
  payments: '/template/invoices/',
  agents: '/template/agentic/',
} as const;

export function launchPath(args: readonly string[]): string | null {
  if (args.length === 0) return null;
  const name = args[0];
  if (args.length !== 1 || !name || !Object.hasOwn(LAUNCH_PAGES, name))
    throw new Error('Use one launch target: guide, payouts, payments or agents');
  return LAUNCH_PAGES[name as keyof typeof LAUNCH_PAGES];
}

export function browserCommand(
  url: string,
  platform = process.platform,
): { file: string; args: string[] } {
  if (platform === 'win32')
    return {
      file: process.env.ComSpec ?? 'cmd.exe',
      args: ['/d', '/s', '/c', 'start', '', url],
    };
  if (platform === 'darwin') return { file: 'open', args: [url] };
  return { file: 'xdg-open', args: [url] };
}

export function openBrowser(url: string): void {
  const command = browserCommand(url);
  const child = spawn(command.file, command.args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.once('error', () => {
    console.log(`Could not open a browser automatically. Open ${url}`);
  });
  child.unref();
}
