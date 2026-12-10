// Shared by the December 2026 mockups: the review strip, the desk's shell and the sample party.
(function () {
  const ICONS = {
    search: '<circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/>',
    bell: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 20a2 2 0 0 0 4 0"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>',
    d20: '<path d="M12 2 21 7v10l-9 5-9-5V7zM12 2v20M3 7l9 5 9-5M3 17l9-5 9 5"/>',
    pin: '<path d="M12 21s6-5.5 6-10a6 6 0 0 0-12 0c0 4.5 6 10 6 10z"/><circle cx="12" cy="11" r="2"/>',
    scales: '<path d="M12 4v16M6 20h12M5 8h14M5 8l-3 6h6zM19 8l-3 6h6z"/>',
    door: '<path d="M6 21V4h10v17M4 21h16"/><path d="M13.5 12.5h.1"/>',
    stall: '<path d="M4 10 6 5h12l2 5M5 10v9h14v-9M4 10h16"/>',
    notice: '<rect x="5" y="4" width="14" height="13" rx="1"/><path d="M8 8h8M8 11h8M8 14h5M12 17v4"/>',
    well: '<path d="M6 21v-8h12v8M4 13h16M8 13V8l4-3 4 3v5"/>',
    flame: '<path d="M12 21c4 0 6-3 6-6 0-4-4-5-3-10-4 2-5 5-5 7-1-1-2-2-2-4-2 2-3 4-3 7 0 3 3 6 7 6z"/>',
    book: '<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11"/>',
    person: '<circle cx="12" cy="8" r="3.5"/><path d="M5 21c0-4 3-7 7-7s7 3 7 7"/>',
    quill: '<path d="M20 4c-8 1-13 6-15 15l3-3c6 0 10-4 12-12z"/><path d="M5 19l8-8"/>',
    layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
    compass: '<circle cx="12" cy="12" r="9"/><path d="m15 9-2 5-4 1 2-5z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="m5 12 4 4 10-10"/>',
    hourglass: '<path d="M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9s8 4 8 9"/>',
    road: '<path d="M8 21 10 3M16 21 14 3M12 6v2M12 11v2M12 16v2"/>',
    eye: '<path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.5"/>',
    flag: '<path d="M6 21V4M6 5h11l-2 3.5 2 3.5H6"/>',
  };
  const icon = (name, extra = '') => `<svg class="ico ${extra}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;

  /** A small seeded generator, so every drawing in a mockup is the same on each load. */
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const state = {};
  let changed = null;

  function apply() {
    for (const key of Object.keys(state)) document.body.dataset[key] = state[key];
    document.querySelectorAll('[data-when]').forEach((el) => {
      el.hidden = !el.dataset.when.split(' ').every((condition) => {
        const [key, values] = condition.split(':');
        return values.split('|').includes(state[key]);
      });
    });
    document.querySelectorAll('.review button[data-k]').forEach((button) => {
      button.setAttribute('aria-pressed', String(state[button.dataset.k] === button.dataset.v));
    });
    history.replaceState(null, '', '#' + Object.entries(state).map(([k, v]) => `${k}=${v}`).join('&'));
    if (changed) changed(state);
  }

  /** Builds the black review strip: page links, one button group per state key, and the theme switch. */
  function bar({ page, groups, onChange }) {
    changed = onChange || null;
    for (const group of groups) state[group.key] = group.options[0][0];
    location.hash.slice(1).split('&').forEach((pair) => {
      const [key, value] = pair.split('=');
      if (key in state && value) state[key] = decodeURIComponent(value);
    });
    const pages = [['scene', 'Scene'], ['map', 'Map'], ['studio', 'Studio']];
    const strip = document.createElement('nav');
    strip.className = 'review';
    strip.setAttribute('aria-label', 'Mockup controls (not part of the design)');
    strip.innerHTML =
      pages.map(([id, label]) => `<a href="${id}.html" class="${id === page ? 'on' : ''}">${label}</a>`).join('') +
      groups.filter((group) => !group.hidden).map((group) => `<i class="sep"></i><span>${group.label}</span>` +
        group.options.map(([value, label]) => `<button data-k="${group.key}" data-v="${value}">${label}</button>`).join('')).join('') +
      '<i class="sep"></i><button id="themeBtn">Theme</button>';
    document.body.prepend(strip);
    strip.addEventListener('click', (event) => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.id === 'themeBtn') {
        const root = document.documentElement;
        const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
        root.dataset.theme = dark ? 'light' : 'dark';
        return;
      }
      state[button.dataset.k] = button.dataset.v;
      apply();
    });
    apply();
  }

  function set(key, value) { state[key] = value; apply(); }

  const CREST = '<svg width="30" height="34" viewBox="0 0 30 34" aria-hidden="true"><path d="M2 2h26v15c0 8-6 13-13 15C8 30 2 25 2 17z" fill="var(--accent-bg)" stroke="var(--accent)" stroke-width="1.6"/><path d="M8 20l7-11 7 11M11 20h8" fill="none" stroke="var(--accent)" stroke-width="1.6" stroke-linejoin="round"/></svg>';

  function member(cls, initial, name, line, hp, max, extra, you) {
    const pct = Math.round((hp / max) * 100);
    return `<button class="pc ${you ? 'you' : ''}"><span class="face ${cls}">${initial}</span>
      <span class="who"><b>${name}${you ? ' <span class="faint" style="font-weight:400">(you)</span>' : ''}</b><span>${line}</span></span>
      <span class="stats"><span class="hp"><span class="eyebrow">HP</span><span class="num">${hp} / ${max}</span></span>
      <span class="bar"><i class="${pct < 60 ? 'warn' : ''}" style="width:${pct}%"></i></span><span class="row">${extra}</span></span></button>`;
  }
  const pips = (on, total) => `<span class="pips">${Array.from({ length: total }, (_, i) => `<i class="${i < on ? 'on' : ''}"></i>`).join('')}</span>`;

  /** Wraps the page's <main class="stage"> in the desk: top bar, pins, party rail and reference drawer. */
  function shell({ tab, where, sub, mode, bell = 0, health = 'Voice: local model', drawerTab = 'Journal', drawerBody = null }) {
    const app = document.querySelector('.app');
    const stage = app.querySelector('.stage');
    const tabs = [['scene', 'Scene', 'scene.html'], ['map', 'Map', 'map.html'], ['chronicle', 'Chronicle', '#']];
    stage.insertAdjacentHTML('afterbegin', `<div class="tabs" role="tablist">${tabs.map(([id, label, href], i) =>
      `<a class="tab" role="tab" href="${href}" aria-selected="${id === tab}" style="text-decoration:none">${label} <span class="kbd">${i + 1}</span></a>`).join('')}
      <span class="eyebrow mode" id="modeLabel">${mode}</span></div>`);
    app.insertAdjacentHTML('afterbegin', `
      <header class="top">
        <div class="brand">${CREST}<div><b>The Ashen Road</b><small>Chapter 3 · Smoke on the Mill Road</small></div></div>
        <div class="where"><b>${where}</b><span>${sub}</span></div>
        <div class="cal"><span class="num">14 Leaf-fall 1031</span><span>· mid-morning</span><span class="wx">· light rain · Lantern Night in 3 days</span>
          <span class="time"><button title="Take back the last step">Undo</button><button title="Save points and the rewind timeline">Saves</button><button title="Skip to a day that matters: dusk, market close, Lantern Night">Skip</button></span></div>
        <div class="trouble" title="A line of trouble"><span class="chip num">47 gp</span><span class="chip opt">Strain: steady</span></div>
        <label class="search">${icon('search')}<input placeholder="Search, or ask what you know" aria-label="Search"><span class="kbd">/</span></label>
        <span class="health" id="health"><i class="live"></i><b>${health}</b></span>
        <button class="iconbtn" aria-label="Cards waiting in the dock">${icon('bell')}${bell ? `<span class="badge" id="bellCount">${bell}</span>` : '<span class="badge" id="bellCount" hidden></span>'}</button>
        <button class="iconbtn" aria-label="Text and contrast" style="font-weight:600">Aa</button>
        <button class="iconbtn" aria-label="Settings">${icon('gear')}</button>
      </header>
      <div class="pins"><span class="eyebrow">Pinned</span>
        <span class="chip">${icon('person')} Hollin</span><span class="chip">${icon('pin')} Mill Road ford</span>
        <span class="chip">${icon('quill')} Who pays the goblins?</span><span class="chip">${icon('scales')} Heat here: calm</span>
        <span class="chip" style="border-style:dashed">${icon('plus')} Pin anything</span></div>
      <aside class="rail" aria-label="Party">
        <span class="eyebrow" style="margin:0 0.2rem">Party</span>
        ${member('f1', 'S', 'Sera', 'Elf Ranger 5', 38, 44, `<span class="chip">Slots ${pips(3, 4)} ${pips(2, 2)}</span><span class="chip accent">Heroic Inspiration</span>`, true)}
        ${member('f2', 'B', 'Borin', 'Dwarf Fighter 5 · steady', 24, 52, '<span class="chip warn">Bloodied</span><span class="chip">Orders: guard me</span>')}
        ${member('f3', 'R', 'Runa', 'Human Cleric 5 · worried', 31, 38, `<span class="chip">Slots ${pips(3, 4)} ${pips(1, 3)}</span>`)}
        <div class="supplies"><span class="eyebrow" style="grid-column:1/-1">Supplies</span><span>Rations</span><span class="num">6 days</span><span>Water</span><span class="num">2 days</span><span>Arrows</span><span class="num">14</span><span>Torches</span><span class="num">3</span></div>
        <button class="btn" style="justify-content:center">Party dashboard</button>
      </aside>`);
    app.insertAdjacentHTML('beforeend', `
      <aside class="drawer" aria-label="Reference">
        <div class="ribbons">${['Sheet', 'Spells', 'Gear', 'Journal', 'Codex', 'Rules'].map((t) => `<button>${t}</button>`).join('')}</div>
        <div class="drawer-h"><span class="eyebrow">Reference</span><button class="btn ghost small">Open wide</button></div>
        <div class="dtabs" role="tablist">${['Sheet', 'Spells', 'Gear', 'Journal', 'Codex', 'Rules'].map((t) => `<button class="dtab" role="tab" aria-selected="${t === drawerTab}">${t}</button>`).join('')}</div>
        ${drawerBody !== null ? `<div class="dbody" id="drawerBody">${drawerBody}</div>` : ''}
        <div class="dbody" ${drawerBody !== null ? 'hidden' : ''}>
          <section><h3>Objectives</h3><ul class="dlist">
            <li><i class="dia on"></i><span><b>Who pays the goblins?</b><small>Follow the Fairbrook silver.</small></span></li>
            <li><i class="dia"></i><span>Deliver the salt to Hollin's<small>Done on arrival: he owes you 12 gp.</small></span></li>
            <li><i class="dia"></i><span>Find the grave of Runa's brother</span></li></ul></section>
          <section><h3>Promises</h3><ul class="dlist">
            <li><i class="dia"></i><span>You promised the reeve an answer by Lantern Night<small>3 days left</small></span></li>
            <li><i class="dia"></i><span>Hollin promised you first pick of the spring stock</span></li></ul></section>
          <section><h3>Your people</h3><ul class="dlist">
            <li><i class="dia"></i><span><span class="link">Hollin</span>, outfitter<small>Neutral, rising · met 9 days ago</small></span></li>
            <li><i class="dia"></i><span><span class="link">The reeve of Westmarch</span><small>Wary, steady · a letter unanswered</small></span></li></ul></section>
          <section><h3>Letters <span class="chip accent">1 new</span></h3><ul class="dlist">
            <li><i class="dia on"></i><span><b>From the reeve of Westmarch</b><small>Green wax · 1 day on the road · "Regarding the Mill Road."</small></span></li></ul></section>
        </div>
      </aside>`);
  }

  window.Desk = { icon, rng, bar, set, shell, state };
})();
