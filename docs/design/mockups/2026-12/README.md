# Window mockups for the shell wave (2026-12)

Static HTML for three screens the October mockups left undrawn: the scene, the map and the campaign studio.
Open a page in a browser. The black strip at the top switches layouts and states; it is mockup chrome, not
part of the design. Only Google Fonts are fetched. Each page follows the OS light or dark preference and has
a Theme button. Checked at 1440×900 and 1280×720 in both themes.

Each page has **two layouts**. Everything else on it is fixed by an earlier decision.

**Chosen (2026-12-10):**
- **Scene:** layout 2. The drawer folds to ribbons in a place and opens by itself from about 1,600 pixels wide.
- **Map:** layout 1, the map fills the stage. This page is also the reference look for the game's world map.
- **Studio:** layout 1, the rail of steps. The facing pages of layout 2 may still serve the binder page.

The layouts not chosen stay in the pages, marked as such in the strip.

| Page | Layout 1 | Layout 2 | States |
|---|---|---|---|
| `scene.html` | **Drawer open.** The reference drawer stays open beside the place and the story. | **Drawer as ribbons.** The stage takes the room; the drawer opens on demand. | Arrive; talk; a ruling in the dock; no model running |
| `map.html` | **The map fills the stage.** The lenses and the chosen place float over it. | **The map beside its page.** The chosen place opens as its page in the drawer; the lenses are a strip. | A place chosen or not; five lenses; three zoom levels; the hex grid; the map in words |
| `studio.html` | **A rail of steps.** All twelve steps down the left, the binder so far on the right. | **The binder, a spread at a time.** Four chapters across the top, two facing pages. | Two doors; steps 1, 3, 5, 9 and 12 |

A state is kept in the address after `#`, for example `scene.html#layout=wide&state=talk`.

## What is fixed, and by what

- **The desk** (top bar, pins, party rail, stage tabs, reference drawer, dock), the three tabs and the look are
  the window design note's, on the tokens of October's chosen mockup A.
- **The scene:** the place on the stage, the story beside it, the verbs along its foot, talk as topics and
  moves, a ruling shown before it is rolled, engine text when no model runs.
- **The card frame:** head, what, odds, stakes, who notices, actions, why. A check shows its step as a word.
- **The map:** ink and wash on a light ground in both themes; one zoom control with a trail; lenses as the
  legend; what is known in full, roughly, from a chart, by rumour, or only as the sketch's outline.
- **The studio:** two doors; twelve steps in four phases; wishes before the world and a story found in it;
  a gate of four things with the rest owed.

## What the mockups add or leave out

- **The plate and the maps are stand-ins.** `world.js` and the skyline in `scene.html` draw from a fixed seed
  to show the look. They are not the game's generators, and the map is about 1,500 hexes where a standard
  world has 12,000.
- **Not drawn:** a fight on the stage, the Chronicle and House tabs, a page opened wide, the hex, town and
  floor zoom levels, and the studio's steps 2, 4, 6, 7, 8, 10 and 11.
- **Wording, sample names and numbers are illustrative.** No dice are rolled.

## What drawing them showed

- **The top bar is over-full at 1440 pixels.** The weather and feast in the calendar pill, and the label
  beside the role-health dot, only fit from about 1,700 and 1,500 pixels wide.
- **With the drawer open the scene is tight.** At 1280×720 the stage is 746 pixels wide and the place panel
  scrolls; a ruling card in the dock takes a further 135 pixels of height.
- **Floating panels cost the map its margins.** In the map's first layout the view shifts so that a chosen
  journey stays clear of them. In its second layout the drawer costs more: at 1280×720 the whole world is
  drawn 746 pixels wide and its labels are small.
- **Three lands compare best side by side.** The studio's second layout stacks them, one under another.

Sample content follows October's: Sera (Elf Ranger), Borin (Dwarf Fighter), Runa (Human Cleric), Hollin the
outfitter, Westmarch in Caldmark, the Mill Road.

| File | Holds |
|---|---|
| `desk.css` | Tokens, the desk's shell, the dock and the card frame |
| `desk.js` | The review strip, the shell's markup, the sample party |
| `world.js` | The seeded hex world and its ink-and-wash drawing |
