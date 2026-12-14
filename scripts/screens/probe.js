// Injected into every page the screenshot gate opens: it only measures, and scripts/screens/checks.mts decides.
// Plain browser JavaScript, read as text, so no TypeScript helper ever reaches the page.
(() => {
  const styles = new Map();
  const style = (el) => {
    let cs = styles.get(el);
    if (!cs) {
      cs = getComputedStyle(el);
      styles.set(el, cs);
    }
    return cs;
  };

  /** "tag.class.class", without Svelte's hashed scoping classes. */
  const sig = (el) => {
    const classes = [...el.classList].filter((c) => !c.startsWith('svelte-')).slice(0, 2);
    return [el.tagName.toLowerCase(), ...classes].join('.');
  };
  /** The element with its nearest classed ancestor, as "div.tile > span.label". */
  const label = (el) => {
    let up = el.parentElement;
    while (up && up !== document.body && [...up.classList].every((c) => c.startsWith('svelte-'))) up = up.parentElement;
    return up && up !== document.body ? `${sig(up)} > ${sig(el)}` : sig(el);
  };

  const shown = (el) => {
    if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  };

  const REGIONS = [
    ['header.top', 'top bar'],
    ['aside.rail', 'rail'],
    ['aside.drawer', 'drawer'],
    ['section.dock', 'dock'],
    ['main.stage', 'stage'],
  ];

  /** The gallery entry and variant an element sits in, or the desk region on a live screen. */
  const place = (el) => {
    const entry = el.closest('article.entry');
    if (entry) {
      const name = entry.querySelector('h3')?.firstChild?.textContent?.trim() ?? '?';
      const variant = el.closest('figure.demo')?.querySelector('figcaption')?.textContent?.trim();
      return { entry: variant ? `${name} (${variant.toLowerCase()})` : name, region: '' };
    }
    if (el.closest('.gallery')) return { entry: 'page', region: '' };
    for (const [selector, name] of REGIONS) if (el.closest(selector)) return { entry: null, region: name };
    return { entry: null, region: 'page' };
  };

  const ownText = (el) =>
    [...el.childNodes]
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

  const textRect = (el) => {
    let box = null;
    for (const node of el.childNodes) {
      if (node.nodeType !== 3 || !node.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      box = box
        ? { left: Math.min(box.left, r.left), top: Math.min(box.top, r.top), right: Math.max(box.right, r.right), bottom: Math.max(box.bottom, r.bottom) }
        : { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    }
    return box;
  };

  const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

  function texts() {
    const media = [...document.querySelectorAll('img, canvas, video')].filter(shown).map((m) => ({ el: m, rect: m.getBoundingClientRect() }));
    const out = [];
    const skipped = { hidden: 0, svg: 0, disabled: 0 };
    for (const el of document.body.querySelectorAll('*')) {
      if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'OPTION'].includes(el.tagName)) continue;
      const text = ownText(el);
      if (!text) continue;
      if (!shown(el)) {
        skipped.hidden += 1;
        continue;
      }
      if (el.closest('svg')) {
        skipped.svg += 1;
        continue;
      }
      if (el.closest(':disabled, [aria-disabled="true"]')) {
        skipped.disabled += 1;
        continue;
      }
      const rect = textRect(el);
      if (!rect) continue;
      const under = media.filter((m) => !el.contains(m.el) && overlaps(m.rect, rect)).map((m) => m.el);
      const layers = [];
      for (let n = el; n; n = n.parentElement) {
        const cs = style(n);
        const image = cs.backgroundImage === 'none' ? 'none' : /gradient\(/.test(cs.backgroundImage) ? 'gradient' : 'image';
        layers.push({ background: cs.backgroundColor, image, media: under.some((m) => n.contains(m)), opacity: parseFloat(cs.opacity) });
      }
      out.push({ ...place(el), label: label(el), text: text.slice(0, 60), color: style(el).color, layers });
    }
    return { texts: out, skipped };
  }

  const plain = (r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
  const painted = (cs) => {
    if (cs.backgroundImage !== 'none' || !/^rgba\(.*,\s*0\)$|^transparent$/.test(cs.backgroundColor)) return true;
    return ['Top', 'Right', 'Bottom', 'Left'].some(
      (side) => parseFloat(cs[`border${side}Width`]) > 0 && cs[`border${side}Style`] !== 'none' && !/^rgba\(.*,\s*0\)$|^transparent$/.test(cs[`border${side}Color`]),
    );
  };

  /** HTML text with the nearest painted box and the nearest box that clips it sideways; SVG labels with their svg viewport. */
  function overflows() {
    const html = [];
    const svg = [];
    let inButton = 0;
    for (const el of document.body.querySelectorAll('*')) {
      if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'OPTION'].includes(el.tagName)) continue;
      const own = ownText(el);
      if (!own || !shown(el)) continue;
      const rect = textRect(el);
      if (!rect) continue;
      if (el instanceof SVGElement) {
        if (!['text', 'tspan'].includes(el.tagName.toLowerCase())) continue;
        const port = el.closest('svg');
        if (!port || style(port).overflow === 'visible') continue;
        svg.push({ ...place(el), label: label(el), text: own.slice(0, 60), rect, viewport: plain(port.getBoundingClientRect()) });
        continue;
      }
      if (el.closest('button, [role="button"], [role="tab"]')) {
        inButton += 1;
        continue;
      }
      let box = null;
      let clip = null;
      // An absolutely placed box escapes clips until its containing block; a fixed one escapes them all.
      let escaping = false;
      for (let n = el, depth = 0; n && n !== document.documentElement; n = n.parentElement, depth += 1) {
        const cs = style(n);
        const r = n.getBoundingClientRect();
        if (!box && painted(cs)) box = { rect: plain(r), depth };
        const clips = cs.overflowX !== 'visible' && (!escaping || cs.position !== 'static');
        if (n !== el && escaping && cs.position !== 'static') escaping = false;
        if (clips && !clip) {
          const left = r.left + n.clientLeft;
          const padding = { left, top: r.top + n.clientTop, right: left + n.clientWidth, bottom: r.top + n.clientTop + n.clientHeight };
          if (rect.left < padding.left - 1 || rect.right > padding.right + 1) {
            clip = { rect: padding, depth, scrolls: cs.overflowX === 'auto' || cs.overflowX === 'scroll', titled: Boolean(el.title || n.title) };
          }
        }
        if (cs.position === 'fixed') break;
        if (cs.position === 'absolute') escaping = true;
        if (box && clip) break;
      }
      html.push({ ...place(el), label: label(el), text: own.slice(0, 60), rect, box, clip });
    }
    return { html, svg, inButton };
  }

  function buttons() {
    const out = [];
    for (const b of document.querySelectorAll('button, [role="button"], [role="tab"]')) {
      if (!shown(b)) continue;
      const text = b.innerText.replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const vertical = style(b).writingMode.startsWith('vertical');
      const size = (el) => (vertical ? [el.scrollHeight, el.clientHeight] : [el.scrollWidth, el.clientWidth]);
      let [content, box] = size(b);
      let readable = Boolean(b.title);
      // A child that clips its own text (an ellipsis) hides it as surely as the button does.
      for (const d of b.querySelectorAll('*')) {
        const cs = style(d);
        if (cs.overflowX === 'visible' || !shown(d)) continue;
        const [c, w] = size(d);
        if (c - w > content - box) {
          content = c;
          box = w;
          readable = Boolean(b.title || d.title);
        }
      }
      out.push({ ...place(b), label: label(b), text: text.slice(0, 60), content, box, readable });
    }
    return out;
  }

  function page() {
    const root = document.documentElement;
    const wide = [];
    if (root.scrollWidth > root.clientWidth + 1) {
      for (const el of document.body.querySelectorAll('*')) {
        const r = el.getBoundingClientRect();
        if (r.right > root.clientWidth + 1 && shown(el) && ![...el.children].some((c) => c.getBoundingClientRect().right >= r.right)) {
          wide.push(`${label(el)} ends at ${Math.round(r.right)}px`);
          if (wide.length >= 3) break;
        }
      }
    }
    return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth, wide };
  }

  /** How much each desk region holds: visible text and pictures in its content, its own heading left out. */
  function regions() {
    const spec = [
      ['stage', 'main.stage', 'main.stage .view .content'],
      ['rail', 'aside.rail', 'aside.rail > :not(h2)'],
      ['drawer', 'aside.drawer', 'aside.drawer .ribbons, aside.drawer .body:not([hidden]) > .pane:not([hidden])'],
    ];
    return spec.map(([name, outer, inner]) => {
      const present = document.querySelector(outer) !== null;
      let text = 0;
      let pictures = 0;
      for (const el of document.querySelectorAll(inner)) {
        if (!shown(el)) continue;
        text += el.innerText.trim().length;
        pictures += [...el.querySelectorAll('img, svg, canvas')].filter(shown).length;
      }
      return { name, present, text, pictures };
    });
  }

  function bar() {
    const header = document.querySelector('header.top');
    const row = header?.querySelector(':scope > .row');
    if (!header || !row) return null;
    const r = row.getBoundingClientRect();
    const parts = [...row.children].filter(shown).map((c) => {
      const cr = c.getBoundingClientRect();
      return { name: sig(c), left: cr.left, right: cr.right };
    });
    return { headerScroll: header.scrollWidth, headerClient: header.clientWidth, rowScroll: row.scrollWidth, rowClient: row.clientWidth, rowLeft: r.left, rowRight: r.right, parts };
  }

  window.__screens = {
    measure() {
      styles.clear();
      return { page: page(), regions: regions(), buttons: buttons(), overflow: overflows(), ...texts() };
    },
    bar,
  };
})();
