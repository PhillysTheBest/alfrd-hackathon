import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { browserCommand, launchPath } from '../../examples/alfrd-kit/launch.ts';

test('participant commands map to one allowlisted local page', () => {
  assert.equal(launchPath([]), null);
  assert.equal(launchPath(['guide']), '/guide/');
  assert.equal(launchPath(['payouts']), '/template/payouts/');
  assert.equal(launchPath(['payments']), '/template/invoices/');
  assert.equal(launchPath(['agents']), '/template/agentic/');
  assert.throws(() => launchPath(['unknown']), /guide, payouts, payments or agents/);
  assert.throws(() => launchPath(['guide', 'extra']), /one launch target/);
});

test('participant launch scripts keep the payout CLI and agent sandbox separate', async () => {
  const pkg = JSON.parse(
    await readFile(new URL('../../package.json', import.meta.url), 'utf8'),
  ) as {
    scripts: Record<string, string>;
  };
  for (const name of ['guide', 'payouts', 'payments', 'agents'])
    assert.match(pkg.scripts[name] ?? '', new RegExp(`server\\.ts ${name}$`));
  assert.match(pkg.scripts['payouts:cli'] ?? '', /tools\/cli\/payouts\.ts$/);
  assert.match(pkg.scripts.agentic ?? '', /integrations\/pay-sh\/agentic\.ts$/);
});

test('README puts the hackathon guide before the track launchers', async () => {
  const readme = await readFile(new URL('../../docs/kit/README.md', import.meta.url), 'utf8');
  const guideIndex = readme.indexOf('npm run guide');
  const firstTrackIndex = readme.indexOf('npm run payouts');

  assert.match(readme.slice(0, 600), /open the hackathon guide first/i);
  assert.ok(guideIndex >= 0, 'README must show npm run guide');
  assert.ok(guideIndex < firstTrackIndex, 'guide must appear before track commands');
  assert.match(readme.slice(0, 1_200), /Ctrl\+C/);
});

test('browser launch uses a shell only for the fixed Windows start command', () => {
  const url = 'http://localhost:8787/guide/';
  assert.deepEqual(browserCommand(url, 'darwin'), { file: 'open', args: [url] });
  assert.deepEqual(browserCommand(url, 'linux'), { file: 'xdg-open', args: [url] });
  const windows = browserCommand(url, 'win32');
  assert.deepEqual(windows.args, ['/d', '/s', '/c', 'start', '', url]);
});
