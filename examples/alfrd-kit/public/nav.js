const menus = [...document.querySelectorAll('.examples-menu')].map((menu) => ({
  menu,
  trigger: menu.querySelector('.examples-trigger'),
  panel: menu.querySelector('.examples-panel'),
}));

function setOpen({ trigger, panel }, open, returnFocus = false) {
  trigger.setAttribute('aria-expanded', String(open));
  panel.hidden = !open;
  if (!open && returnFocus) trigger.focus();
}

for (const item of menus) {
  const { menu, trigger, panel } = item;
  trigger.addEventListener('click', () => {
    const open = trigger.getAttribute('aria-expanded') !== 'true';
    for (const other of menus) if (other !== item) setOpen(other, false);
    setOpen(item, open);
  });
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !panel.hidden) {
      event.preventDefault();
      setOpen(item, false, true);
    }
    if (event.key === 'ArrowDown' && document.activeElement === trigger) {
      event.preventDefault();
      for (const other of menus) if (other !== item) setOpen(other, false);
      setOpen(item, true);
      panel.querySelector('a').focus();
    }
  });
  panel.addEventListener('click', (event) => {
    if (event.target.closest('a')) setOpen(item, false);
  });
}
document.addEventListener('click', (event) => {
  for (const item of menus) if (!item.menu.contains(event.target)) setOpen(item, false);
});
