import { $ } from './dom.ts';
import { SIDEBAR_KEY, remember } from './page-settings.ts';

/** The same width as in styles.css. Up to it the sidebar is a drawer over the page. */
const NARROW = matchMedia('(max-width: 900px)');
const root = document.documentElement;

const drawerOpen = (): boolean => root.dataset.drawer === 'open';

function showState(): void {
  const shown = root.dataset.sidebar !== 'hidden';
  const tab = $('sidebar-tab');
  tab.setAttribute('aria-expanded', String(shown));
  tab.title = shown ? 'Hide sidebar' : 'Show sidebar';
  tab.setAttribute('aria-label', tab.title);
  $('sidebar-menu').setAttribute('aria-expanded', String(drawerOpen()));
  $('main').inert = drawerOpen();
}

function setHidden(hidden: boolean): void {
  if (hidden) root.dataset.sidebar = 'hidden';
  else delete root.dataset.sidebar;
  remember(SIDEBAR_KEY, hidden ? 'hidden' : 'shown');
  showState();
}

function openDrawer(): void {
  root.dataset.drawer = 'open';
  showState();
  $('sidebar').querySelector<HTMLElement>('a')?.focus();
}

function closeDrawer(focusNext?: HTMLElement): void {
  if (!drawerOpen()) return;
  delete root.dataset.drawer;
  showState();
  focusNext?.focus({ preventScroll: true });
}

/** Makes the sidebar visible, so that something in it can take the focus. */
export function revealSidebar(): void {
  if (NARROW.matches) openDrawer();
  else if (root.dataset.sidebar === 'hidden') setHidden(false);
}

export function bindSidebar(): void {
  const sidebar = $('sidebar');
  const menu = $('sidebar-menu');
  $('sidebar-tab').onclick = () => setHidden(root.dataset.sidebar !== 'hidden');
  menu.onclick = () => (drawerOpen() ? closeDrawer(menu) : openDrawer());
  document.addEventListener('click', ({ target }) => {
    if (!(target instanceof Node) || menu.contains(target)) return;
    if (!sidebar.contains(target)) closeDrawer();
    else if (target instanceof Element && target.closest('a')) closeDrawer($('main'));
  });
  document.addEventListener('keydown', ({ key }) => {
    if (key === 'Escape' && !$<HTMLDialogElement>('dialog').open) closeDrawer(menu);
  });
  // The form in the sidebar opens a pattern without a link.
  addEventListener('hashchange', () => closeDrawer($('main')));
  NARROW.addEventListener('change', () => closeDrawer());
  showState();
}
