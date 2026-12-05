import { basicSetup, EditorView } from 'codemirror';
import { EditorState, RangeSetBuilder, StateField } from '@codemirror/state';
import { Decoration } from '@codemirror/view';
import { javascript } from '@codemirror/lang-javascript';

// Shadow roots adopt constructable stylesheets, which `style-src 'self'` allows; a <style>
// element would be blocked. Nothing here runs the code it shows.
const sheet = new CSSStyleSheet();
sheet.replaceSync(`
  :host { display: block; border: 1px solid #c9c3b4; background: #f8f5ed; }
  .bar { display: flex; align-items: stretch; border-bottom: 1px solid #c9c3b4; }
  .tabs { display: flex; flex: 1; overflow-x: auto; }
  button { font: 0.75rem 'Cascadia Mono', Consolas, monospace; background: none; border: 0; padding: 10px 14px; cursor: pointer; color: #68675f; }
  button[aria-selected='true'] { color: #171816; box-shadow: inset 0 -2px #171816; }
  button:focus-visible { outline: 2px solid #1746c8; outline-offset: -2px; }
  .meta { padding: 8px 14px; font: 0.7rem 'Cascadia Mono', Consolas, monospace; color: #68675f; border-bottom: 1px solid #c9c3b4; }
  .explanation { min-height: 1.5em; margin: 0; padding: 12px 14px; border-bottom: 1px solid #c9c3b4; font: 0.88rem/1.5 'Avenir Next', 'Segoe UI', sans-serif; }
  .more { display: block; width: 100%; border-top: 1px solid #c9c3b4; text-align: center; }
  .collapsed .cm-scroller { max-height: 20rem; }
`);

const mark = Decoration.line({ class: 'cm-hl' });
const highlights = (lines) =>
  StateField.define({
    create(state) {
      const builder = new RangeSetBuilder();
      for (const n of lines)
        if (n <= state.doc.lines) builder.add(state.doc.line(n).from, state.doc.line(n).from, mark);
      return builder.finish();
    },
    update: (value) => value,
    provide: (field) => EditorView.decorations.from(field),
  });

const theme = EditorView.theme({
  '&': { fontSize: '0.8rem', backgroundColor: '#f8f5ed' },
  '.cm-scroller': { fontFamily: "'Cascadia Mono', 'SFMono-Regular', Consolas, monospace" },
  '.cm-gutters': { backgroundColor: '#f8f5ed', color: '#68675f', border: 'none' },
  '.cm-hl': { backgroundColor: 'rgba(199, 240, 0, 0.28)' },
});

async function mount(host, data, mountIndex) {
  const views = data[host.dataset.codeView ?? ''];
  if (!views?.length) {
    host.textContent = 'This source view is unavailable. Run npm run build:web and reload.';
    return;
  }
  const root = host.attachShadow({ mode: 'open' });
  root.adoptedStyleSheets = [sheet];
  const tabs = document.createElement('div');
  tabs.className = 'tabs';
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Source files');
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.textContent = 'Copy';
  const bar = document.createElement('div');
  bar.className = 'bar';
  bar.append(tabs, copy);
  const meta = document.createElement('div');
  meta.className = 'meta';
  const explanation = document.createElement('p');
  explanation.className = 'explanation';
  explanation.setAttribute('aria-live', 'polite');
  const body = document.createElement('div');
  body.id = `code-panel-${mountIndex}`;
  body.setAttribute('role', 'tabpanel');
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'more';
  root.append(bar, explanation, meta, body, more);
  const editable = host.hasAttribute('data-editable');
  let view = null;
  let index = 0;
  let collapsed = true;

  function show(next) {
    index = next;
    const excerpt = views[index];
    [...tabs.children].forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
    });
    body.setAttribute('aria-labelledby', tabs.children[index].id);
    explanation.textContent = excerpt.explanation;
    meta.textContent = `${excerpt.file}, from line ${excerpt.firstLine}`;
    view?.destroy();
    view = new EditorView({
      root,
      parent: body,
      state: EditorState.create({
        doc: excerpt.code,
        extensions: [
          basicSetup,
          javascript({ typescript: true }),
          theme,
          highlights(excerpt.highlight),
          ...(editable ? [] : [EditorState.readOnly.of(true), EditorView.editable.of(false)]),
        ],
      }),
    });
    const long = excerpt.code.split('\n').length > 18;
    more.hidden = !long;
    body.classList.toggle('collapsed', long && collapsed);
    more.textContent = collapsed ? 'Show all lines' : 'Show fewer lines';
  }
  views.forEach((excerpt, i) => {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', body.id);
    tab.id = `code-tab-${mountIndex}-${i}`;
    tab.textContent = excerpt.label;
    tab.addEventListener('click', () => show(i));
    tab.addEventListener('keydown', (event) => {
      const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? views.length - 1
            : (i + (event.key === 'ArrowRight' ? 1 : -1) + views.length) % views.length;
      show(next);
      tabs.children[next].focus();
    });
    tabs.append(tab);
  });
  more.addEventListener('click', () => {
    collapsed = !collapsed;
    show(index);
  });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(view.state.doc.toString());
      copy.textContent = 'Copied';
    } catch {
      copy.textContent = 'Copy failed';
    }
    setTimeout(() => (copy.textContent = 'Copy'), 1500);
  });
  show(0);
}

const hosts = document.querySelectorAll('[data-code-view]');
if (hosts.length) {
  try {
    const response = await fetch('/code/excerpts.json');
    if (!response.ok) throw new Error('Source excerpts could not be loaded');
    const data = await response.json();
    for (const [index, host] of [...hosts].entries()) await mount(host, data, index);
  } catch {
    for (const host of hosts)
      host.textContent = 'Source views are unavailable. Run npm run build:web and reload.';
  }
}
