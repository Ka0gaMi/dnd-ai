// A small seeded hex world for the mockups. It shows the ink-and-wash look only; it is not the game's generator.
(function () {
  const SQ3 = Math.sqrt(3);
  const PAPER = '#EFE6D0', INK = '#2B2218';
  const WASH = {
    sea: ['#C4D7DA', '#C9DBDD'], plain: ['#DDD9A9', '#D8D5A1', '#E1DDB0'], forest: ['#B4C595', '#ADC08E', '#BBCA9D'],
    hill: ['#D8C89E', '#D2C195'], mountain: ['#C9BDA9', '#C1B5A1'], marsh: ['#C1D0BC', '#B9CAB5'],
  };
  const REALM_INK = ['#0B5FA5', '#A8420B', '#2F6B3B', '#7D3B8A', '#8A6A00'];
  const REALMS = ['Caldmark', 'The Salt League', 'Ostrand', 'Vellen Reach', 'Skarnhold'];
  const CITIES = ['Harrowgate', 'Saltmere', 'Ostrand', 'Vellen', 'Skarn Deep'];
  const TOWNS = ['Fairbrook', 'Thornwick', 'Brackenford', 'Greywater', 'Ashby Cross', 'Dunmere', 'Merrow', 'Hartsdown Fair', "Calder's Rest", 'Rooksby'];
  const VILLAGES = ['Millbrook', 'Stonewell', 'Eldmoor', 'Ninefold', 'Kestrel Tor', 'Wickham', 'Marlow End', 'Oxmere', 'Hollowbeck', 'Fenhythe', 'Sallow', 'Brine', 'Upper Carr', 'Low Carr'];
  // Neighbour offsets by edge, for flat-topped hexes in odd-q columns. Edge i lies between corners i and i+1.
  const EVEN = [[1, 0], [0, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const ODD = [[1, 1], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, 0]];
  let serial = 0;

  function valueNoise(seed) {
    const R = Desk.rng(seed), table = new Float32Array(4096);
    for (let i = 0; i < 4096; i++) table[i] = R();
    const at = (ix, iy) => table[((ix * 73856093) ^ (iy * 19349663)) & 4095];
    const smooth = (t) => t * t * (3 - 2 * t);
    return (x, y) => {
      const ix = Math.floor(x), iy = Math.floor(y), fx = smooth(x - ix), fy = smooth(y - iy);
      const a = at(ix, iy), b = at(ix + 1, iy), c = at(ix, iy + 1), d = at(ix + 1, iy + 1);
      return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
    };
  }
  function fbm(noise, x, y, octaves) {
    let value = 0, amp = 0.5, freq = 1, sum = 0;
    for (let i = 0; i < octaves; i++) { value += amp * noise(x * freq, y * freq); sum += amp; amp *= 0.5; freq *= 2; }
    return value / sum;
  }
  function mix(a, b, t) {
    const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
    const ch = (shift) => Math.round(((pa >> shift) & 255) * (1 - t) + ((pb >> shift) & 255) * t);
    return '#' + ((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0');
  }

  /** Makes a world: land, kinds, rivers, realms, settlements, roads, and what the character knows of it. */
  function make(seed, cols = 52, rows = 30, size = 13) {
    const R = Desk.rng(seed), n1 = valueNoise(seed * 7 + 1), n2 = valueNoise(seed * 7 + 2), n3 = valueNoise(seed * 7 + 3);
    const W = size * (1.5 * cols + 0.5), H = size * SQ3 * (rows + 0.5), aspect = H / W;
    const index = (q, r) => (q < 0 || r < 0 || q >= cols || r >= rows ? -1 : r * cols + q);
    const hexes = [];
    for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) {
      const x = size * (1.5 * q + 1), y = size * SQ3 * (r + 0.5 * (q & 1) + 0.5), nx = x / W, ny = y / H;
      const edge = Math.max(Math.abs(nx - 0.5), Math.abs(ny - 0.5)) * 2;
      const h = fbm(n1, nx * 3.1, ny * 3.1 * aspect, 4) - 0.4 - 0.55 * Math.pow(edge, 3);
      const ridge = 1 - Math.abs(2 * fbm(n2, nx * 4.2, ny * 4.2 * aspect, 3) - 1);
      const wet = fbm(n3, nx * 5, ny * 5 * aspect, 3);
      let kind = 'plain';
      if (h <= 0) kind = 'sea';
      else if (ridge > 0.95 && h > 0.045) kind = 'mountain';
      else if (ridge > 0.89 && h > 0.03) kind = 'hill';
      else if (wet > 0.6) kind = 'forest';
      else if (wet < 0.38 && h < 0.05) kind = 'marsh';
      hexes.push({ i: hexes.length, q, r, x, y, h, kind, tone: Math.floor(R() * 3), realm: -1, know: 0, river: false, chart: false });
    }
    const near = (hex) => (hex.q & 1 ? ODD : EVEN).map(([dq, dr]) => index(hex.q + dq, hex.r + dr));
    const dist = (a, b) => {
      const az = a.r - (a.q - (a.q & 1)) / 2, bz = b.r - (b.q - (b.q & 1)) / 2, dx = a.q - b.q, dz = az - bz;
      return Math.max(Math.abs(dx), Math.abs(dz), Math.abs(dx + dz));
    };
    const land = hexes.filter((hex) => hex.kind !== 'sea');
    for (const hex of land) hex.coast = near(hex).some((n) => n < 0 || hexes[n].kind === 'sea');

    // Rivers run downhill from the high ground to the sea.
    const rivers = [];
    const heads = land.filter((hex) => hex.kind === 'mountain' || hex.kind === 'hill').sort((a, b) => b.h - a.h);
    for (const head of heads) {
      if (rivers.length >= 6) break;
      if (rivers.some((river) => dist(hexes[river[0]], head) < 7)) continue;
      const path = [head.i], seen = new Set(path);
      let here = head;
      for (let step = 0; step < 70; step++) {
        const next = near(here).filter((n) => n >= 0 && !seen.has(n)).map((n) => hexes[n]).sort((a, b) => a.h - b.h)[0];
        if (!next) break;
        path.push(next.i); seen.add(next.i);
        if (next.kind === 'sea' || next.river) break;
        here = next;
      }
      if (path.length > 5 && hexes[path[path.length - 1]].kind === 'sea' || hexes[path[path.length - 1]].river) {
        path.forEach((n) => { if (hexes[n].kind !== 'sea') hexes[n].river = true; });
        rivers.push(path);
      }
    }

    // Settlements: five capitals spread far apart, then towns and villages on good land.
    const good = land.filter((hex) => hex.kind === 'plain' || hex.kind === 'forest' || hex.kind === 'hill');
    const worth = (hex) => R() * 0.6 + (hex.coast ? 0.3 : 0) + (hex.river ? 0.35 : 0) + (hex.kind === 'plain' ? 0.2 : 0);
    const settlements = [];
    const far = (hex, gap) => settlements.every((s) => dist(hexes[s.hex], hex) >= gap);
    const centre = good.slice().sort((a, b) => Math.hypot(a.x - W * 0.6, a.y - H * 0.45) - Math.hypot(b.x - W * 0.6, b.y - H * 0.45))[0];
    settlements.push({ hex: centre.i, kind: 'city' });
    while (settlements.length < 5) {
      const next = good.filter((hex) => far(hex, 8)).sort((a, b) =>
        Math.min(...settlements.map((s) => dist(hexes[s.hex], b))) - Math.min(...settlements.map((s) => dist(hexes[s.hex], a))))[0];
      if (!next) break;
      settlements.push({ hex: next.i, kind: 'city' });
    }
    const ranked = good.map((hex) => [worth(hex), hex]).sort((a, b) => b[0] - a[0]).map((pair) => pair[1]);
    for (const hex of ranked) { if (settlements.length >= 15) break; if (far(hex, 5)) settlements.push({ hex: hex.i, kind: 'town' }); }
    for (const hex of ranked) { if (settlements.length >= 29) break; if (far(hex, 3)) settlements.push({ hex: hex.i, kind: 'village' }); }
    const capitals = settlements.filter((s) => s.kind === 'city');
    for (const hex of land) {
      let best = 0;
      capitals.forEach((cap, i) => { if (dist(hexes[cap.hex], hex) < dist(hexes[capitals[best].hex], hex)) best = i; });
      hex.realm = best;
    }
    // Home is the town nearest the west-centre; its realm takes the first names.
    const towns = settlements.filter((s) => s.kind === 'town');
    const home = towns.slice().sort((a, b) =>
      Math.hypot(hexes[a.hex].x - W * 0.37, hexes[a.hex].y - H * 0.55) - Math.hypot(hexes[b.hex].x - W * 0.37, hexes[b.hex].y - H * 0.55))[0];
    const homeHex = hexes[home.hex], homeRealm = homeHex.realm;
    const byHomeHex = (a, b) => dist(hexes[a.hex], homeHex) - dist(hexes[b.hex], homeHex);
    const abroad = capitals.filter((c) => hexes[c.hex].realm !== homeRealm);
    const chartCity = abroad.filter((c) => hexes[c.hex].coast).sort(byHomeHex)[0] || abroad.sort(byHomeHex)[0];
    const chartRealm = hexes[chartCity.hex].realm;
    const order = [homeRealm, chartRealm, ...capitals.map((_, i) => i).filter((i) => i !== homeRealm && i !== chartRealm)];
    const realmName = [], realmInk = [];
    order.forEach((realm, i) => { realmName[realm] = REALMS[i]; realmInk[realm] = REALM_INK[i]; capitals[realm].name = CITIES[i]; });
    home.name = 'Westmarch';
    const byHome = (a, b) => dist(hexes[a.hex], homeHex) - dist(hexes[b.hex], homeHex);
    towns.filter((s) => s !== home).sort(byHome).forEach((s, i) => { s.name = TOWNS[i % TOWNS.length]; });
    settlements.filter((s) => s.kind === 'village').sort(byHome).forEach((s, i) => { s.name = VILLAGES[i % VILLAGES.length]; });
    for (const s of settlements) s.realm = hexes[s.hex].realm;

    // Roads: each settlement is joined to its two nearest neighbours over the cheapest ground.
    const COST = { plain: 1, forest: 1.7, hill: 2.3, marsh: 2.6, mountain: 6 };
    function route(from, to) {
      const cost = new Float32Array(hexes.length).fill(Infinity), prev = new Int32Array(hexes.length).fill(-1), open = [from];
      cost[from] = 0;
      while (open.length) {
        let best = 0;
        for (let i = 1; i < open.length; i++) if (cost[open[i]] < cost[open[best]]) best = i;
        const current = open.splice(best, 1)[0];
        if (current === to) break;
        for (const n of near(hexes[current])) {
          if (n < 0 || hexes[n].kind === 'sea') continue;
          const step = cost[current] + COST[hexes[n].kind] + (hexes[n].river && !hexes[current].river ? 0.6 : 0);
          if (step < cost[n]) { if (cost[n] === Infinity) open.push(n); cost[n] = step; prev[n] = current; }
        }
      }
      if (prev[to] < 0) return null;
      const path = [to];
      while (path[0] !== from) path.unshift(prev[path[0]]);
      return path;
    }
    const roads = [], joined = new Set();
    for (const town of towns) {
      const capital = capitals[hexes[town.hex].realm];
      if (dist(hexes[town.hex], hexes[capital.hex]) > 16) continue;
      const path = route(town.hex, capital.hex);
      if (path) { joined.add(Math.min(town.hex, capital.hex) + ':' + Math.max(town.hex, capital.hex)); roads.push({ path, grade: 'high' }); }
    }
    for (const s of settlements) {
      const others = settlements.filter((o) => o !== s).sort((a, b) => dist(hexes[a.hex], hexes[s.hex]) - dist(hexes[b.hex], hexes[s.hex])).slice(0, 2);
      for (const o of others) {
        const key = Math.min(s.hex, o.hex) + ':' + Math.max(s.hex, o.hex);
        if (joined.has(key) || dist(hexes[s.hex], hexes[o.hex]) > 13) continue;
        const path = route(s.hex, o.hex);
        if (path) { joined.add(key); roads.push({ path, grade: s.kind !== 'village' && o.kind !== 'village' ? 'high' : 'lane' }); }
      }
    }

    // What the character knows: the home county in full, the home realm roughly, and one old chart of a far coast.
    for (const hex of land) {
      if (dist(hex, homeHex) <= 4) hex.know = 2;
      else if (hex.realm === homeRealm) hex.know = 1;
      if (chartCity && dist(hex, hexes[chartCity.hex]) <= 4 && hex.know === 0) { hex.know = 1; hex.chart = true; }
    }
    const journey = chartCity ? route(home.hex, chartCity.hex) : null;
    if (journey) roads.push({ path: journey, grade: 'high' });
    if (journey) for (const n of journey) for (const m of [n, ...near(hexes[n])]) if (m >= 0 && hexes[m].kind !== 'sea' && hexes[m].know === 0) hexes[m].know = 1;
    for (const hex of hexes) if (hex.kind === 'sea') hex.know = Math.max(0, ...near(hex).map((n) => (n >= 0 && hexes[n].kind !== 'sea' ? hexes[n].know : 0)));
    for (const s of settlements) s.know = hexes[s.hex].know;
    const rough = land.filter((hex) => hex.kind === 'hill' || hex.kind === 'forest' || hex.kind === 'mountain');
    const lairs = [
      { hex: (rough.filter((hex) => hex.know === 2 && dist(hex, homeHex) >= 3)[0] || homeHex).i, name: 'Goblin sign', known: true },
      { hex: (rough.filter((hex) => hex.know === 1 && !hex.chart && dist(hex, homeHex) >= 7)[0] || homeHex).i, name: 'Something in the hills', known: false },
    ];
    const rumours = settlements.filter((s) => s.know === 0).sort(byHome).slice(0, 2);
    return { seed, cols, rows, size, W, H, hexes, near, dist, rivers, settlements, capitals, roads, home, homeRealm, realmName, realmInk, chartCity, journey, lairs, rumours };
  }

  const corner = (hex, i, size) => [hex.x + size * Math.cos((Math.PI / 3) * i), hex.y + size * Math.sin((Math.PI / 3) * i)];
  const hexPoints = (hex, size) => [0, 1, 2, 3, 4, 5].map((i) => corner(hex, i, size).map((v) => v.toFixed(1)).join(',')).join(' ');
  function curve(points) {
    if (points.length < 2) return '';
    let d = `M${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`;
    for (let i = 1; i < points.length - 1; i++) {
      const mx = (points[i][0] + points[i + 1][0]) / 2, my = (points[i][1] + points[i + 1][1]) / 2;
      d += `Q${points[i][0].toFixed(1)} ${points[i][1].toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
    }
    const last = points[points.length - 1];
    return d + `L${last[0].toFixed(1)} ${last[1].toFixed(1)}`;
  }

  /** The box a zoom level shows: the whole world, the home realm, or the home county. */
  function viewOf(world, view) {
    const { hexes, home, homeRealm, size, W, H } = world, homeHex = hexes[home.hex];
    if (view === 'world') return [0, 0, W, H];
    const inside = view === 'county' ? hexes.filter((hex) => world.dist(hex, homeHex) <= 5) : hexes.filter((hex) => hex.realm === homeRealm);
    const pad = size * 3;
    let x0 = Math.min(...inside.map((h) => h.x)) - pad, x1 = Math.max(...inside.map((h) => h.x)) + pad;
    let y0 = Math.min(...inside.map((h) => h.y)) - pad, y1 = Math.max(...inside.map((h) => h.y)) + pad;
    const want = W / H, w = x1 - x0, h = y1 - y0;
    if (w / h < want) { const grow = h * want - w; x0 -= grow / 2; x1 += grow / 2; } else { const grow = w / want - h; y0 -= grow / 2; y1 += grow / 2; }
    return [x0, y0, x1 - x0, y1 - y0];
  }

  /** Draws the world into an <svg>. Options: lens, view, sketch (ink only), grid, journey, mark (a hex to ring). */
  function render(svg, world, options = {}) {
    const { hexes, size, W, H } = world, id = 'w' + ++serial;
    const lens = options.lens || 'land', sketch = !!options.sketch;
    const box = options.box || viewOf(world, options.view || 'world'), k = Math.max(0.42, Math.min(1, box[2] / W));
    const seen = (hex) => (sketch ? 2 : hex.know);
    let wash = '', coastKnown = '', coastFaint = '', stamps = '', overlay = '', grid = '';
    for (const hex of hexes) {
      const level = seen(hex);
      if (!sketch && level > 0) {
        const base = WASH[hex.kind][hex.tone % WASH[hex.kind].length];
        const fill = hex.chart ? mix(mix(base, '#D9C39A', 0.45), PAPER, 0.25) : level === 2 ? base : mix(base, PAPER, 0.42);
        wash += `<polygon points="${hexPoints(hex, size * 1.05)}" fill="${fill}"/>`;
      }
      if (hex.kind === 'sea') continue;
      if (sketch) wash += `<polygon points="${hexPoints(hex, size * 1.05)}" fill="#E7DFC3"/>`;
      const around = world.near(hex);
      around.forEach((n, edge) => {
        if (n >= 0 && hexes[n].kind !== 'sea') return;
        const a = corner(hex, edge, size), b = corner(hex, (edge + 1) % 6, size);
        const segment = `M${a[0].toFixed(1)} ${a[1].toFixed(1)}L${b[0].toFixed(1)} ${b[1].toFixed(1)}`;
        if (level > 0) coastKnown += segment; else coastFaint += segment;
      });
      const { x, y } = hex, faint = level === 0 ? 0.28 : level === 1 ? 0.55 : 1;
      if (hex.kind === 'mountain' && (level > 0 || sketch || true)) {
        stamps += `<g opacity="${sketch ? 0.9 : faint}"><path d="M${x - 7} ${y + 5}L${x - 1} ${y - 7}L${x + 2} ${y - 2}L${x + 5} ${y - 6}L${x + 9} ${y + 5}" fill="${level > 0 && !sketch ? '#EFE9DC' : 'none'}"/><path d="M${x - 1} ${y - 7}l1 7M${x + 5} ${y - 6}l-1 5" stroke-width="0.7"/></g>`;
      } else if (hex.kind === 'hill' && level === 2 && !sketch) {
        stamps += `<path d="M${x - 6} ${y + 3}q3 -7 6 0M${x} ${y + 4}q3 -6 6 0" fill="none" opacity="0.8"/>`;
      } else if (hex.kind === 'forest' && level === 2 && !sketch) {
        stamps += `<path d="M${x - 5} ${y + 3}v-3M${x + 1} ${y + 5}v-3M${x + 5} ${y}v-3" opacity="0.7"/><circle cx="${x - 5}" cy="${y - 2}" r="2.6" fill="#9DB583"/><circle cx="${x + 1}" cy="${y}" r="2.6" fill="#9DB583"/><circle cx="${x + 5}" cy="${y - 5}" r="2.6" fill="#9DB583"/>`;
      } else if (hex.kind === 'marsh' && level === 2 && !sketch) {
        stamps += `<path d="M${x - 6} ${y - 2}h5M${x} ${y + 2}h6M${x - 5} ${y + 5}h4" opacity="0.6"/>`;
      }
      if (level === 0 || sketch) continue;
      if (lens === 'realms') {
        overlay += `<polygon points="${hexPoints(hex, size * 1.02)}" fill="${world.realmInk[hex.realm]}" fill-opacity="0.2"/>`;
        around.forEach((n, edge) => {
          if (n < 0 || hexes[n].kind === 'sea' || hexes[n].realm <= hex.realm) return;
          const a = corner(hex, edge, size), b = corner(hex, (edge + 1) % 6, size);
          grid += `<path d="M${a[0].toFixed(1)} ${a[1].toFixed(1)}L${b[0].toFixed(1)} ${b[1].toFixed(1)}" stroke="${INK}" stroke-width="${2.2 * k}" stroke-dasharray="${5 * k} ${3 * k}" stroke-linecap="round"/>`;
        });
      } else if (lens === 'age') {
        const colour = hex.chart ? '#8A5A2B' : level === 2 ? '#2F6B3B' : '#C8961E';
        overlay += `<polygon points="${hexPoints(hex, size * 1.02)}" fill="${colour}" fill-opacity="${hex.chart ? 0.3 : 0.24}"/>`;
      } else if (lens === 'danger') {
        const lair = world.lairs.find((l) => world.dist(hexes[l.hex], hex) <= (l.known ? 2 : 1));
        if (lair) overlay += `<polygon points="${hexPoints(hex, size * 1.02)}" fill="#A3302A" fill-opacity="${lair.known ? 0.3 : 0.14}"/>`;
      }
    }
    if (options.grid && !sketch) {
      for (const hex of hexes) if (hex.know > 0) grid += `<polygon points="${hexPoints(hex, size)}" fill="none" stroke="${INK}" stroke-opacity="0.16" stroke-width="${0.8 * k}"/>`;
    }
    const centre = (n) => [hexes[n].x, hexes[n].y];
    let rivers = '';
    for (const river of world.rivers) {
      const shown = sketch ? river : river.filter((n) => hexes[n].know > 0);
      if (shown.length > 1) rivers += `<path d="${curve(shown.map(centre))}" fill="none" stroke="#4F86A0" stroke-width="${sketch ? 1.4 : 2.2}" stroke-linecap="round" opacity="${sketch ? 0.6 : 0.9}"/>`;
    }
    let roads = '';
    if (!sketch) for (const road of world.roads) {
      const shown = road.path.filter((n) => hexes[n].know > 0);
      if (shown.length < 2) continue;
      const strong = lens === 'roads';
      roads += `<path d="${curve(shown.map(centre))}" fill="none" stroke="${strong ? '#7A3F12' : '#8A5A2B'}" stroke-width="${(road.grade === 'high' ? (strong ? 3.4 : 1.8) : strong ? 1.8 : 1.1) * Math.max(k, 0.6)}" stroke-dasharray="${road.grade === 'high' ? 'none' : `${4 * k} ${3 * k}`}" stroke-linecap="round" opacity="${strong ? 0.95 : 0.75}"/>`;
    }
    let marks = '', labels = '';
    const text = (x, y, value, sizePx, extra = '') => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${(sizePx * k).toFixed(1)}" ${extra}>${value}</text>`;
    if (!sketch) {
      for (const s of world.settlements) {
        if (s.know === 0) continue;
        if (s.kind === 'village' && (options.view || 'world') === 'world' && s.know < 2) continue;
        const { x, y } = hexes[s.hex], r = (s.kind === 'city' ? 5 : s.kind === 'town' ? 3.8 : 2.4) * k;
        marks += s.kind === 'city'
          ? `<rect x="${x - r}" y="${y - r}" width="${2 * r}" height="${2 * r}" fill="#FBF8F2" stroke="${INK}" stroke-width="${1.6 * k}"/><circle cx="${x}" cy="${y}" r="${r * 0.35}" fill="${INK}"/>`
          : `<circle cx="${x}" cy="${y}" r="${r}" fill="#FBF8F2" stroke="${INK}" stroke-width="${1.4 * k}"/>`;
        if (lens === 'realms' && s.kind === 'city') marks += `<path d="M${x} ${y - r}v${-13 * k}l${9 * k} ${3 * k}l${-9 * k} ${3 * k}" fill="${world.realmInk[s.realm]}" stroke="${INK}" stroke-width="${1 * k}"/>`;
        const isHome = s === world.home;
        labels += text(isHome ? x - r - 4 * k : x + r + 3 * k, y + 4 * k, s.name, s.kind === 'city' ? 13 : s.kind === 'town' ? 12 : 10.5,
          `font-weight="${s.kind === 'village' ? 400 : 600}"${s.kind === 'village' ? ' font-style="italic"' : ''}${isHome ? ' text-anchor="end" text-decoration="underline"' : ''}`);
      }
      world.capitals.forEach((cap) => {
        const { x, y } = hexes[cap.hex], known = cap.know > 0;
        labels += text(x, y - 16 * k, world.realmName[cap.realm].toUpperCase() + (known ? '' : ' (by name)'), 11.5,
          `text-anchor="middle" letter-spacing="${2.4 * k}" fill-opacity="${known ? 0.62 : 0.5}" font-family="'IBM Plex Sans', sans-serif" font-weight="600"`);
      });
      for (const s of world.rumours) {
        const { x, y } = hexes[s.hex];
        marks += `<circle cx="${x}" cy="${y}" r="${7 * k}" fill="none" stroke="${INK}" stroke-width="${1.2 * k}" stroke-dasharray="${2.5 * k} ${2.5 * k}" opacity="0.6"/>`;
        labels += text(x + 10 * k, y + 4 * k, s.name + '?', 11, 'font-style="italic" fill-opacity="0.6"');
      }
      for (const lair of world.lairs) {
        if (lens !== 'danger' && !lair.known) continue;
        const { x, y } = hexes[lair.hex];
        marks += `<path d="M${x - 5 * k} ${y - 5 * k}l${10 * k} ${10 * k}M${x + 5 * k} ${y - 5 * k}l${-10 * k} ${10 * k}" stroke="#A3302A" stroke-width="${2 * k}" stroke-linecap="round" opacity="${lair.known ? 1 : 0.55}"/>`;
        if (lens === 'danger') labels += text(x + 8 * k, y - 12 * k, lair.name + (lair.known ? '' : ' (rumour)'), 11, 'fill="#7C231E" font-style="italic"');
      }
      if (world.chartCity) {
        const { x, y } = hexes[world.chartCity.hex];
        marks += `<circle cx="${x}" cy="${y}" r="${size * 7.4}" fill="none" stroke="#8A5A2B" stroke-width="${1.2 * k}" stroke-dasharray="${6 * k} ${4 * k}" opacity="0.7"/>`;
        labels += text(x, y + size * 7.4 + 13 * k, 'From the Saltmere chart, made 1006', 10.5, 'text-anchor="middle" font-style="italic" fill="#6B4520"');
      }
      if (options.journey && world.journey) {
        const points = world.journey.map(centre);
        marks += `<path d="${curve(points)}" fill="none" stroke="#A3302A" stroke-width="${2.6 * k}" stroke-dasharray="${1 * k} ${5 * k}" stroke-linecap="round"/>`;
        for (let day = 1; day * 4 < points.length; day++) {
          const [x, y] = points[day * 4];
          marks += `<circle cx="${x}" cy="${y}" r="${6.5 * k}" fill="#FBF8F2" stroke="#A3302A" stroke-width="${1.4 * k}"/>` + text(x, y + 3.4 * k, day, 9.5, `text-anchor="middle" fill="#7C231E" font-family="'IBM Plex Mono', monospace" font-weight="500"`);
        }
      }
      // The player's own mark: a pin with a note, in the player's hand.
      const pinned = world.journey ? hexes[world.journey[Math.min(2, world.journey.length - 1)]] : hexes[world.home.hex];
      marks += `<path d="M${pinned.x} ${pinned.y}c${-7 * k} ${-9 * k} ${-5 * k} ${-17 * k} 0 ${-17 * k}s${7 * k} ${8 * k} 0 ${17 * k}z" fill="#0B5FA5" stroke="${INK}" stroke-width="${1 * k}"/>`;
      labels += text(pinned.x + 8 * k, pinned.y - 12 * k, 'burnt cart', 11.5, `fill="#0B4A80" font-style="italic"`);
    }
    if (options.mark !== undefined && options.mark >= 0) {
      const { x, y } = hexes[options.mark];
      marks += `<circle cx="${x}" cy="${y}" r="${size * 0.9}" fill="#A3302A" fill-opacity="0.85" stroke="${INK}" stroke-width="1.2"/><circle cx="${x}" cy="${y}" r="${size * 1.9}" fill="none" stroke="#A3302A" stroke-width="1.6"/>`;
    }
    svg.setAttribute('viewBox', box.map((v) => v.toFixed(1)).join(' '));
    svg.innerHTML = `<defs><filter id="${id}" x="-3%" y="-3%" width="106%" height="106%"><feTurbulence type="fractalNoise" baseFrequency="0.045" numOctaves="2" seed="${world.seed}"/><feDisplacementMap in="SourceGraphic" scale="${size * 0.75}"/></filter></defs>
      <rect x="${box[0] - W}" y="${box[1] - H}" width="${box[2] + 2 * W}" height="${box[3] + 2 * H}" fill="${PAPER}"/>
      <g filter="url(#${id})">${wash}</g>
      <g filter="url(#${id})" fill="none" stroke="${INK}" stroke-linecap="round"><path d="${coastFaint}" stroke-width="1.1" opacity="${sketch ? 0.95 : 0.32}"/><path d="${coastKnown}" stroke-width="${sketch ? 1.3 : 1.7}"/></g>
      ${rivers}<g>${overlay}</g>${roads}
      <g fill="none" stroke="${INK}" stroke-width="1" stroke-linejoin="round" stroke-linecap="round">${stamps}</g>
      <g>${grid}</g><g>${marks}</g>
      <g font-family="'Newsreader', Georgia, serif" fill="${INK}" paint-order="stroke" stroke="${PAPER}" stroke-width="${3 * k}" stroke-linejoin="round">${labels}</g>`;
  }

  window.World = { make, render, viewOf };
})();
