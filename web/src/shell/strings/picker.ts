import { fill } from './format';

/** The action picker's words: what an action needs, filled in place by the turn bar. */
export const picker = {
  label: (name: string) => fill('{name}: what it needs', { name }),
  attackLabel: (name: string) => fill('{name}: options for this attack', { name }),
  doIt: 'Do it',
  cancel: 'Cancel',
  needed: 'needed',
  optional: 'optional',
  /** Said politely as the picks change. */
  ready: 'Ready: Do it sends it.',
  readyAttack: 'Pick a foe on the map to attack with these options.',
  missing: (labels: string) => fill('Still needed: {labels}.', { labels }),
  creatureHint: 'Click a ringed creature on the map or pick a name here. Tab walks the ringed ones, Space picks.',
  creaturesHint: (min: number, max: number) =>
    min === max
      ? fill('Pick {max}. Click ringed creatures on the map or names here.', { max })
      : fill('Pick {min} to {max}. Click ringed creatures on the map or names here.', { min, max }),
  picked: (count: number, max: number) => fill('{count} of {max} picked', { count, max }),
  nobody: 'Nobody can be picked for this right now.',
  pointHint: 'Click a cell on the map. Arrow keys move the cursor, Tab jumps to a creature in range, Space picks.',
  pointAt: (x: number, y: number) => fill('Cell {x},{y}', { x, y }),
  pointNone: 'No cell picked yet.',
  aimAt: 'Aim at',
  onMap: 'Pick on the map',
  aiming: 'Picking on the map',
  range: (feet: number) => fill('Within {feet} ft of you', { feet }),
  area: {
    sphere: (feet: number) => fill('a sphere of {feet} ft radius', { feet }),
    cone: (feet: number) => fill('a {feet} ft cone from you', { feet }),
    line: (feet: number) => fill('a {feet} ft line from you', { feet }),
    cube: (feet: number) => fill('a {feet} ft cube', { feet }),
  },
  areaGuide: 'The shape on the map is a guide: who it catches is the engine’s call.',
  upTo: (count: number) => fill('Pick up to {count}', { count }),
  notCandidate: (name: string) => fill('{name} cannot be picked for this.', { name }),
  notCell: 'Pick a creature for this, not a cell.',
};
