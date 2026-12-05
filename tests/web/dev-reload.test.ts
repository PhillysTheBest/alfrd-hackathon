import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createDevReloader } from '../../examples/alfrd-kit/dev-reload.ts';
import { startApp } from '../helpers/server.ts';

test('the normal server serves no dev reload endpoint or script tag', async () => {
  const web = await startApp();
  try {
    assert.equal((await web.call('GET', '/__dev/reload.js')).status, 404);
    assert.equal((await web.call('GET', '/__dev/events')).status, 404);
    assert.doesNotMatch((await web.call('GET', '/guide/')).text, /__dev/);
  } finally {
    await web.close();
  }
});

test('dev mode injects the reload script and streams a reload when a file changes', async () => {
  const watched = await mkdtemp(join(tmpdir(), 'alfrd-watch-'));
  const reloader = createDevReloader([pathToFileURL(watched + '/')]);
  const web = await startApp({ devReload: reloader });
  const abort = new AbortController();
  try {
    const page = await web.call('GET', '/guide/');
    assert.match(page.text, /<script src="\/__dev\/reload\.js"><\/script>\s*<\/body>/);
    assert.match(String(page.headers['content-security-policy']), /script-src 'self'/);
    const script = await web.call('GET', '/__dev/reload.js');
    assert.equal(script.status, 200);
    assert.match(String(script.headers['content-type']), /^text\/javascript/);
    assert.doesNotMatch((await web.call('GET', '/styles.css')).text, /__dev/);

    const stream = await fetch(`http://127.0.0.1:${web.port}/__dev/events`, {
      signal: abort.signal,
    });
    assert.match(String(stream.headers.get('content-type')), /text\/event-stream/);
    const reader = stream.body!.getReader();
    await reader.read();
    await writeFile(join(watched, 'page.html'), '<p>changed</p>');
    const decoder = new TextDecoder();
    let seen = '';
    while (!seen.includes('event: reload')) {
      const { value, done } = await reader.read();
      assert.ok(!done, 'stream ended before a reload event');
      seen += decoder.decode(value);
    }
  } finally {
    abort.abort();
    reloader.close();
    await web.close();
    await rm(watched, { recursive: true, force: true });
  }
});
