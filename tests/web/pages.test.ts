import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEvidenceStore } from '../../examples/alfrd-kit/evidence.ts';
import { createIntentStore } from '../../examples/alfrd-kit/intents.ts';
import { startApp } from '../helpers/server.ts';

test('only the allowlisted application assets are served, under a strict policy', async () => {
  const web = await startApp();
  try {
    for (const path of ['/', '/app.js', '/styles.css', '/assets/approval-gates.jpg']) {
      const reply = await web.call('GET', path);
      assert.equal(reply.status, 200, path);
      assert.match(String(reply.headers['content-security-policy']), /default-src 'none'/);
      assert.equal(reply.headers['access-control-allow-origin'], undefined);
    }
    assert.match((await web.call('GET', '/')).text, /Alfrd Kit/);
    for (const path of [
      '/.env',
      '/../.env',
      '/examples/alfrd-kit/server.ts',
      '//etc/passwd',
      '/api',
    ])
      assert.equal((await web.call('GET', path)).status, 404, path);
  } finally {
    await web.close();
  }
});

test('the standalone guide is allowlisted, linked and complete', async () => {
  const web = await startApp();
  try {
    const guide = await web.call('GET', '/guide/');
    assert.equal(guide.status, 200);
    assert.match(String(guide.headers['content-type']), /^text\/html/);
    assert.match(String(guide.headers['content-security-policy']), /default-src 'none'/);
    assert.match((await web.call('GET', '/')).text, /href="\/guide\/"/);
    assert.match((await web.call('GET', '/examples/approval-workspace/')).text, /href="\/guide\/"/);
    assert.match(guide.text, /Build on the templates/);
    for (const href of ['/template/payouts/', '/template/invoices/', '/template/agentic/'])
      assert.ok(guide.text.includes('href="' + href + '"'), href);
    for (const command of [
      'npm run guide',
      'npm run payouts',
      'npm run payments',
      'npm run agents',
    ])
      assert.ok(guide.text.includes(command), command);
    for (const criterion of [
      'Real-world importance',
      'Quality of prototype',
      'Originality',
      'Technical and research depth',
      'Commercial or deployment potential',
    ])
      assert.match((await web.call('GET', '/guide/quickstart/')).text, new RegExp(criterion));
    const quick = await web.call('GET', '/guide/build/');
    for (const text of [
      'Choose. Fill. Copy. Build',
      'Build a payout application using the Alfrd Solana Kit.',
      'Build a programmable-payments application using the Alfrd Solana Kit.',
      'Build an agentic-payments application using the Alfrd Solana Kit.',
      'Judge-ready finishing prompt',
      'npm run agentic',
    ])
      assert.ok(quick.text.includes(text), text);
    const copyTargets = [...quick.text.matchAll(/data-copy-target="([^"]+)"/g)].map(
      (match) => match[1] ?? '',
    );
    assert.deepEqual(copyTargets, [
      'starter-explain-prompt',
      'starter-ideas-prompt',
      'starter-walkthrough-prompt',
      'starter-sdp-prompt',
      'starter-paysh-prompt',
      'starter-setup-prompt',
      'starter-status-prompt',
      'starter-blockers-prompt',
      'starter-review-prompt',
      'frontend-style-prompt',
      'frontend-motion-prompt',
      'frontend-states-prompt',
      'frontend-responsive-prompt',
      'fullstack-feature-prompt',
      'payouts-build-prompt',
      'payments-build-prompt',
      'agentic-build-prompt',
      'judge-ready-prompt',
    ]);
    assert.equal(new Set(copyTargets).size, copyTargets.length);
    for (const target of copyTargets)
      assert.match(quick.text, new RegExp(`<pre[^>]*id="${target}"[^>]*><code>`));
    assert.doesNotMatch(quick.text, /Challenge 04|04[^<]*Reconciliation/i);
    assert.equal((await web.call('GET', '/guide/index.html')).status, 404);
  } finally {
    await web.close();
  }
});

test('guide navigation resolves, marks the current page and uses no inline code', async () => {
  const web = await startApp();
  try {
    const guide = await web.call('GET', '/guide/');
    assert.match(guide.text, /href="\/guide\/"[^>]*aria-current="page"/);
    assert.doesNotMatch(guide.text, /<script(?![^>]*\bsrc=)|<style|\sstyle=|\son[a-z]+=/i);
    const nav = guide.text.slice(guide.text.indexOf('<nav'), guide.text.indexOf('</nav>'));
    const hrefs = [...nav.matchAll(/href="(\/[^"]*)"/g)].map((m) => m[1] ?? '');
    assert.deepEqual(hrefs, [
      '/',
      '/guide/',
      '/guide/quickstart/',
      '/guide/build/',
      '/guide/submissions/',
      '/sdp/',
      '/pay-sh/',
      '/template/payouts/',
      '/template/invoices/',
      '/template/agentic/',
    ]);
    assert.ok(guide.text.includes('aria-controls="guide-panel"'));
    for (const href of hrefs.filter((h) => !h.startsWith('/template/'))) {
      const page = await web.call('GET', href);
      const pageNav = page.text.slice(page.text.indexOf('<nav'), page.text.indexOf('</nav>'));
      assert.deepEqual(
        [...pageNav.matchAll(/href="(\/[^"]*)"/g)].map((m) => m[1]),
        hrefs,
      );
      assert.doesNotMatch(page.text, /<script(?![^>]*\bsrc=)|<style|\sstyle=|\son[a-z]+=/i);
      if (href !== '/')
        assert.match(page.text, new RegExp(`href="${href}"[^>]*aria-current="page"`));
      for (const [, asset] of page.text.matchAll(/(?:src|href)="(\/[^"]*\.(?:js|css|png|jpg))"/g))
        assert.equal((await web.call('GET', asset ?? '')).status, 200, asset);
    }
    for (const href of hrefs) assert.equal((await web.call('GET', href)).status, 200);
    for (const src of ['/styles.css', '/nav.js', '/guide/page.js'])
      assert.equal((await web.call('GET', src)).status, 200);
    assert.equal((await web.call('GET', '/guide')).status, 404);
    assert.equal((await web.call('POST', '/guide/')).status, 403);
    assert.equal((await web.call('GET', '/.env')).status, 404);
    assert.equal((await web.call('GET', '/api/guide')).status, 404);
  } finally {
    await web.close();
  }
});

test('the tracks page covers every track plus submission and judging, without libraries', async () => {
  const web = await startApp();
  try {
    const page = await web.call('GET', '/guide/quickstart/');
    assert.equal(page.status, 200);
    for (const id of ['payouts', 'invoices', 'agentic', 'submission', 'judging'])
      assert.match(page.text, new RegExp(`id="${id}"`));
    assert.doesNotMatch(page.text, /@solana\/kit|id="(?:libraries|judges|ready)"/);
    const ids = [...page.text.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(new Set(ids).size, ids.length, 'duplicate ids');
    for (const gone of ['/guide/evidence/', '/guide/solana-basics/', '/examples/payouts/'])
      assert.equal((await web.call('GET', gone)).status, 404, gone);
  } finally {
    await web.close();
  }
});

test('the build guide makes the starter boundary and extension points explicit', async () => {
  const web = await startApp();
  try {
    const landing = await web.call('GET', '/');
    const page = await web.call('GET', '/guide/build/');
    assert.equal(page.status, 200);
    assert.match(page.text, /Choose\. Fill\. Copy\. Build/);
    assert.doesNotMatch(page.text, /data-code-view/);
    assert.match(landing.text, /What the kit gives you/);
    assert.match(landing.text, /What your team builds/);
    for (const track of ['Payouts', 'Programmable payments', 'Agentic payments'])
      assert.match(landing.text, new RegExp(track));
  } finally {
    await web.close();
  }
});

test('the pay.sh page is allowlisted, linked from the menu and separate from SDP', async () => {
  const web = await startApp();
  try {
    const page = await web.call('GET', '/pay-sh/');
    assert.equal(page.status, 200);
    assert.match(String(page.headers['content-type']), /^text\/html/);
    assert.match(String(page.headers['content-security-policy']), /default-src 'none'/);
    assert.match(page.text, /href="\/pay-sh\/"[^>]*aria-current="page"/);
    assert.doesNotMatch(page.text, /<script(?![^>]*\bsrc=)|<style|\sstyle=|\son[a-z]+=/i);
    assert.ok(page.text.includes('npm run agentic'));
    assert.match(page.text, /Never implement x402|Do not implement x402/);
    for (const href of ['/', '/guide/', '/sdp/', '/examples/approval-workspace/']) {
      const reply = await web.call('GET', href);
      assert.match(reply.text, /href="\/pay-sh\/"/);
      assert.doesNotMatch(
        reply.text,
        /href="https:\/\/pay\.sh\/" rel="noopener noreferrer"\s*><strong>Pay\.sh/,
      );
    }
    assert.equal((await web.call('GET', '/pay-sh')).status, 404);
    assert.equal((await web.call('GET', '/pay-sh/index.html')).status, 404);
  } finally {
    await web.close();
  }
});

test('the SDP setup page is allowlisted, current and read-only', async () => {
  const web = await startApp();
  try {
    const page = await web.call('GET', '/sdp/');
    assert.equal(page.status, 200);
    assert.match(String(page.headers['content-type']), /^text\/html/);
    assert.match(String(page.headers['content-security-policy']), /default-src 'none'/);
    assert.match(page.text, /href="\/sdp\/"[^>]*aria-current="page"/);
    assert.doesNotMatch(page.text, /<script(?![^>]*\bsrc=)|<style|\sstyle=|\son[a-z]+=/i);
    assert.doesNotMatch(page.text, /sf_(?!paste)[A-Za-z0-9]{20,}/);
    for (const href of ['/', '/guide/', '/examples/approval-workspace/']) {
      const reply = await web.call('GET', href);
      assert.match(reply.text, /href="\/sdp\/"/);
    }
    assert.equal((await web.call('GET', '/sdp')).status, 404);
    assert.equal((await web.call('GET', '/sdp/index.html')).status, 404);
  } finally {
    await web.close();
  }
});

test('the QuickStart page and its editor bundle are allowlisted and read-only', async () => {
  const web = await startApp();
  try {
    const page = await web.call('GET', '/guide/quickstart/');
    assert.equal(page.status, 200);
    assert.match(page.text, /href="\/guide\/quickstart\/"[^>]*aria-current="page"/);
    assert.doesNotMatch(page.text, /<script(?![^>]*\bsrc=)|<style|\sstyle=|\son[a-z]+=/i);
    const script = await web.call('GET', '/code-view.js');
    assert.equal(script.status, 200);
    assert.match(String(script.headers['content-type']), /^text\/javascript/);
    assert.match(String(script.headers['content-security-policy']), /script-src 'self'/);
    assert.match((await web.call('GET', '/guide/')).text, /href="\/guide\/quickstart\/"/);
    for (const old of ['/quickstart/', '/guide/quickstart', '/guide/quickstart/editor.js'])
      assert.equal((await web.call('GET', old)).status, 404);
    assert.equal((await web.call('GET', '/guide/quickstart/index.html')).status, 404);
    assert.equal((await web.call('GET', '/editor-src/quickstart-editor.js')).status, 404);
  } finally {
    await web.close();
  }
});

test('the new example pages and their scripts are served, and their API closes without SDP', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'alfrd-ex-'));
  const web = await startApp({
    client: undefined,
    wallet: undefined,
    intents: createIntentStore(dir),
    evidence: createEvidenceStore(dir),
  });
  try {
    for (const path of ['/lib.js', '/code-view.js', '/code/excerpts.json'])
      assert.equal((await web.call('GET', path)).status, 200, path);
    assert.equal((await web.post('/api/payouts/preview', {})).status, 503);
    assert.equal((await web.post('/api/ops/execute', { token: 'x' })).status, 503);
    assert.equal((await web.call('GET', '/api/intents')).status, 503);
    assert.equal((await web.call('GET', '/api/evidence')).status, 503);
    const bad = await web.post('/api/evidence/import', { description: 'x', amount: 'lots' });
    assert.equal(bad.status, 400);
    const good = await web.post('/api/evidence/import', {
      description: 'Search call',
      amount: '0.01',
      observedAt: '2026-12-03T10:00:00.000Z',
    });
    assert.equal(good.status, 200);
    assert.equal(good.json().imported.verified, false);
    const listed = await web.call('GET', '/api/imported-evidence');
    assert.equal(listed.json().imported.length, 1);
    const forged = await web.call('POST', '/api/evidence/import', {
      body: {},
      headers: { Origin: 'http://evil.example', 'Content-Type': 'application/json' },
    });
    assert.equal(forged.status, 403);
  } finally {
    await web.close();
    await rm(dir, { recursive: true, force: true });
  }
});
