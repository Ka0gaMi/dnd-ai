import type { createPrefs, DrawerChoice, DrawerTab } from './prefs';

/** The reference drawer's tabs, in the order they show (window note §15 places each surface). */
export const DRAWER_TABS: readonly DrawerTab[] = ['sheet', 'journal', 'codex', 'rules', 'dice', 'world'];

/** From this window width the drawer opens by itself (owner, 2026-12-10, at the mockups). */
export const DRAWER_AUTO_OPEN_PX = 1600;

/** Whether the drawer is open: the player's remembered choice wins, else it opens by itself on a wide window. */
export function drawerOpen(choice: DrawerChoice, width: number): boolean {
  if (choice === 'open') return true;
  if (choice === 'ribbons') return false;
  return width >= DRAWER_AUTO_OPEN_PX;
}

type Prefs = Pick<ReturnType<typeof createPrefs>, 'write'>;

/** Picks the drawer's tab: a preference, never a history entry, so Back keeps moving the stage only. */
export function chooseDrawerTab(prefs: Prefs, tab: DrawerTab): DrawerTab {
  prefs.write('drawerTab', tab);
  return tab;
}

/** The player opened or folded the drawer by hand: remembered over the width from now on. */
export function chooseDrawerOpen(prefs: Prefs, open: boolean): DrawerChoice {
  const choice: DrawerChoice = open ? 'open' : 'ribbons';
  prefs.write('drawer', choice);
  return choice;
}
