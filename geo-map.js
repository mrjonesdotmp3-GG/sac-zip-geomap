/* ZIP / postal code geomap - prototype custom widget for SAP Analytics Cloud.
   How it works, top to bottom:
   1. cleanCode   turns messy ZIPs into ones we can look up
   2. loadGeo     gets the lookup table (ZIP -> lat/lon) and the state outlines
   3. project     turns lat/lon into flat x/y
   4. ZipGeomap   the widget: groups the rows, draws the map, runs the side panel */
(() => {
  'use strict';
  const TAG = 'com-alec-zip-geomap';
  if (customElements.get(TAG)) return;

  // ---------- Service colors ----------
  // One fixed color per service, so a service looks the same whatever the filters do.
  // To lock them for good, add your names here in slot order, for example ['Residential', 'Utility'].
  // Services not named here take the free slots, biggest first. After six, the rest are gray.
  const SERVICE_ORDER = [];
  // Slots: blue, gold, violet, cyan, plum, brown. Checked for color-blind readers against each
  // other and against green (your total) and burnt orange (untapped), which are kept out of the list.
  const SERVICE_COLORS = {
    light: ['#0555bf', '#d69700', '#a97cf9', '#3fb3d0', '#8f0d6a', '#824018'],
    dark: ['#125dc7', '#ad8617', '#987efc', '#1792a2', '#f29ad8', '#9b471b']
  };

  // ---------- 1. ZIP clean-up ----------
  // "44240-1234" -> "44240", "2108" -> "02108" (lost leading zero), "m5v 3l9" -> "M5V"
  function cleanCode(raw) {
    const s = String(raw ?? '').trim().toUpperCase();
    if (/^[A-Z]\d[A-Z](\s*-?\s*\d[A-Z]\d)?$/.test(s)) return s.slice(0, 3);
    const m = s.match(/^(\d{3,5})(\.0+)?$/) || s.match(/^(\d{4,5})-\d{4}$/);
    if (m) return m[1].padStart(5, '0');
    if (/^\d{8,9}$/.test(s)) return s.padStart(9, '0').slice(0, 5);
    return null;
  }

  // ---------- 2. Location data ----------
  const PROV = { 'Alberta': 'AB', 'British Columbia': 'BC', 'Manitoba': 'MB', 'New Brunswick': 'NB', 'Newfoundland and Labrador': 'NL', 'Newfoundland': 'NL', 'Nova Scotia': 'NS', 'Northwest Territories': 'NT', 'Nunavut': 'NU', 'Ontario': 'ON', 'Prince Edward Island': 'PE', 'Québec': 'QC', 'Quebec': 'QC', 'Saskatchewan': 'SK', 'Yukon': 'YT', 'Yukon Territory': 'YT' };
  const ALIAS = { PQ: 'QC', NF: 'NL', NFLD: 'NL' };
  const stateCode = s => PROV[s] || ALIAS[s] || s || '';

  function script(path) {
    const hosts = ['https://cdn.jsdelivr.net/npm/', 'https://unpkg.com/'];
    const one = i => new Promise((ok, no) => {
      const el = document.createElement('script');
      el.src = hosts[i] + path;
      el.onload = () => { el.remove(); ok(); };
      el.onerror = () => { el.remove(); i + 1 < hosts.length ? one(i + 1).then(ok, no) : no(new Error('Could not load ' + path)); };
      document.head.append(el);
    });
    return one(0);
  }

  // Unpacks TopoJSON (a compact outline format) into plain lists of [lon, lat] rings.
  function shapes(topo, key) {
    const t = topo.transform;
    const arcs = topo.arcs.map(a => {
      let x = 0, y = 0;
      return a.map(p => t ? [(x += p[0]) * t.scale[0] + t.translate[0], (y += p[1]) * t.scale[1] + t.translate[1]] : p);
    });
    const ring = ids => ids.flatMap((i, n) => {
      const a = i < 0 ? arcs[~i].slice().reverse() : arcs[i];
      return n ? a.slice(1) : a;
    });
    return topo.objects[key].geometries.filter(g => g.arcs).map(g => ({
      name: g.properties?.name || g.id,
      code: stateCode(PROV[g.properties?.name] || String(g.id).split('.').pop()),
      rings: (g.type === 'Polygon' ? [g.arcs] : g.arcs).flatMap(p => p.map(ring))
    }));
  }

  // The public ZIP list has some bad spots (a New York ZIP placed in Asia, for example).
  // Every ZIP must sit inside its own state's box, give or take one degree (the simple outlines skip small islands like Key West). If a flipped
  // minus sign fixes it, fix it. Otherwise leave it out, so it is listed as not on the map.
  // Military and Pacific island ZIPs have no outline here, so they are left out too.
  function checkPlaces(places, states) {
    if (!states.length) return places;
    const box = { PR: [17.8, 18.6, -68, -65.1], VI: [17.6, 18.5, -65.2, -64.5] }, good = {};
    for (const s of states) for (const ring of s.rings) for (const [lon, lat] of ring) {
      const b = box[s.code] ||= [90, -90, 180, -180];
      b[0] = Math.min(b[0], lat); b[1] = Math.max(b[1], lat); b[2] = Math.min(b[2], lon); b[3] = Math.max(b[3], lon);
    }
    for (const z in places) {
      const [lat, lon, , st] = places[z], b = box[st];
      const fits = x => b && lat > b[0] - 1 && lat < b[1] + 1 && x > b[2] - 1 && x < b[3] + 1;
      if (fits(lon)) good[z] = places[z]; else if (fits(-lon)) good[z] = [lat, -lon, ...places[z].slice(2)];
    }
    return good;
  }

  // Each place is [lat, lon, city, state, owner-occupied homes, median household income].
  // The last two come from the Census and are missing for PO-box ZIPs.

  // Source A: one small file you host yourself (made by build-data.html). Used in SAC.
  // Source B: public npm packages. Used by the preview, never inside SAC.
  async function loadGeo(url) {
    if (url) {
      const r = await fetch(url);
      if (!r.ok) throw new Error('geo-data.json returned ' + r.status);
      return r.json();
    }
    if (window.define?.amd || typeof window.exports !== 'undefined')
      throw new Error('Set the dataUrl property to your hosted geo-data.json');
    const out = { places: {}, states: [] };
    for (const c of ['usa', 'can']) {
      await script(`datamaps@0.5.9/dist/datamaps.${c}.min.js`);
      out.states.push(...shapes(window.Datamap.prototype[c + 'Topo'], c));
    }
    for (const f of ['codes', 'codesCanada']) {
      window.exports = {};
      try {
        await script(`zipcodes@8.0.0/lib/${f}.js`);
        for (const [z, p] of Object.entries(window.exports.codes))
          if (p.latitude != null && p.longitude != null) out.places[z] = [+p.latitude, +p.longitude, p.city, stateCode(p.state)];
      } finally { delete window.exports; }
    }
    return out;
  }

  // ---------- 3. Projection (Albers equal-area, so big states look fairly sized) ----------
  const R = Math.PI / 180, p1 = 30 * R, p2 = 58 * R, n = (Math.sin(p1) + Math.sin(p2)) / 2;
  const C = Math.cos(p1) ** 2 + 2 * n * Math.sin(p1), r0 = Math.sqrt(C - 2 * n * Math.sin(45 * R)) / n;
  const UNIT_PER_MILE = 1000 / 3959;
  const MAX_FILTER = 2500; // ZIPs in one story filter; enough for any state, small enough to stay quick
  function project(lat, lon) {
    const th = n * ((((lon + 96 + 540) % 360) - 180) * R), r = Math.sqrt(Math.max(0, C - 2 * n * Math.sin(lat * R))) / n;
    return [1000 * r * Math.sin(th), -1000 * (r0 - r * Math.cos(th))];
  }
  function miles(a, b) {
    const h = Math.sin((b[0] - a[0]) * R / 2) ** 2 + Math.cos(a[0] * R) * Math.cos(b[0] * R) * Math.sin((b[1] - a[1]) * R / 2) ** 2;
    return 7918 * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function circle([lat, lon], mi) {
    const d = mi / 3959, pts = [];
    for (let i = 0; i <= 72; i++) {
      const b = i * 5 * R, la = Math.asin(Math.sin(lat * R) * Math.cos(d) + Math.cos(lat * R) * Math.sin(d) * Math.cos(b));
      const lo = lon * R + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat * R), Math.cos(d) - Math.sin(lat * R) * Math.sin(la));
      pts.push(project(la / R, lo / R));
    }
    return pts;
  }

  // ---------- 4. The widget ----------
  // Colors read from davey.com: green #00833f, orange #c53f14, slate #383f51.
  // The yellow is a stand-in until we have the exact code from the SAC template.
  const THEME = {
    light: { sea: '#ffffff', land: '#eef0ec', line: '#b9c0b6', ink: '#202022', halo: '#ffffff', mark: '#00833f', rest: '#a9b0ac', pick: '#c53f14', here: '#383f51', ramp: ['#d3ebdc', '#9dd2b1', '#57b081', '#00833f', '#004d26'] },
    dark: { sea: '#161b17', land: '#262d27', line: '#4b564c', ink: '#edf2ec', halo: '#161b17', mark: '#3fb878', rest: '#69746a', pick: '#ff8a5c', here: '#aeb9d6', ramp: ['#1d4730', '#1f6b42', '#2b9159', '#55bd82', '#a5e6c0'] }
  };
  const HTML = `<style>
  :host{display:block;width:100%;height:100%;container-type:size;font:14px/1.4 "72","Segoe UI",Arial,sans-serif}
  *{box-sizing:border-box;min-width:0}
  .w{--bg:#fff;--ink:#202022;--dim:#566057;--edge:#d5dad3;--soft:#f3f5f1;--mark:#00833f;--pick:#c53f14;--bar:#00833f;--yellow:#ffdd00;height:100%;display:grid;grid-template:auto minmax(0,1fr)/minmax(0,1fr) 290px;background:var(--bg);color:var(--ink)}
  .w.dark{--bg:#161b17;--ink:#edf2ec;--dim:#a7b2a8;--edge:#3a443b;--soft:#222923;--mark:#3fb878;--pick:#ff8a5c;color-scheme:dark}
  .bar{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:0 20px;align-items:center;padding:0 14px;background:var(--bar);color:#fff}
  .bar select,.bar input,.go{color:var(--ink)}.bar :focus-visible{outline-color:var(--yellow)}
  .tabs{display:flex;gap:4px;align-self:stretch;margin-left:-14px}.tabs button{border:0;border-radius:0;background:none;color:#fff;min-height:48px;padding:0 18px;font-size:15px;font-weight:600}
  .tabs button:hover{background:#0003}.tabs [aria-pressed=true],.tabs [aria-pressed=true]:hover{background:var(--yellow);color:#202022}
  .pick{display:flex;gap:8px;align-items:center;color:#fff;font-size:13px;padding:7px 0}.pick select{color:var(--ink);font-size:14px;max-width:190px}
  .opts{position:absolute;left:10px;top:10px;right:10px;display:flex;flex-wrap:wrap;gap:8px;pointer-events:none}.opts>*{pointer-events:auto}
  button,select,input{font:inherit;color:inherit;background:var(--bg);border:1px solid var(--edge);border-radius:6px;min-height:34px;padding:4px 10px}
  button{cursor:pointer}button:hover{background:var(--soft)}
  :focus-visible{outline:2px solid var(--pick);outline-offset:1px}
  .seg{display:flex}.seg button{border-radius:0;margin-left:-1px;min-height:32px;font-size:13px}.seg button:first-child{border-radius:6px 0 0 6px;margin:0}.seg button:last-child{border-radius:0 6px 6px 0}
  .seg [aria-pressed=true]{background:var(--ink);color:var(--bg)}
  .near{display:flex;gap:6px;align-items:center;margin-left:auto;padding:7px 0}.box{display:flex;background:var(--bg);border-radius:6px}.box>*{border:0;background:none}.go{border:0}.box select{border-left:1px solid var(--edge);border-radius:0}.zip{width:140px}
  option{background:var(--bg);color:var(--ink)}
  .map{position:relative;overflow:hidden}canvas{position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:grab}
  .zoom{position:absolute;right:10px;bottom:10px;display:grid;gap:4px}.zoom button{width:38px;padding:0;font-size:18px}
  .leg{position:absolute;left:10px;bottom:10px;background:var(--bg);border:1px solid var(--edge);border-radius:6px;padding:7px 10px;font-size:13px;max-width:calc(100% - 70px);pointer-events:none}
  .leg b{display:block;font-weight:600}.sw{display:flex;gap:2px;margin-top:4px}.sw span{width:58px;white-space:nowrap;font-size:12px;color:var(--dim)}.sw i{display:block;height:9px}
  .dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:5px}
  .msg{position:absolute;inset:52px 10px auto;padding:8px 12px;background:var(--soft);border:1px solid var(--edge);border-radius:6px}
  .tip{position:absolute;pointer-events:none;background:var(--ink);color:var(--bg);padding:7px 10px;border-radius:6px;font-size:13px;max-width:230px;z-index:2}.tip b{display:block}
  .side{border-left:1px solid var(--edge);overflow:auto;padding:16px}
  .side h3{font-size:14px;margin:20px 0 6px;padding-top:14px;border-top:1px solid var(--edge)}.scope{display:flex;justify-content:space-between;gap:8px;align-items:start}.scope strong{font-size:15px}.scope button{flex:none}
  .big{font-size:30px;line-height:1.1;font-weight:650;margin:4px 0 0}.dim{color:var(--dim);font-size:13px}
  .row{display:block;width:calc(100% + 12px);margin:0 -6px;text-align:left;border:0;padding:6px;min-height:0;border-radius:5px}.row span{display:flex;justify-content:space-between;gap:10px}
  .row i{display:block;height:6px;background:var(--mark);border-radius:0 3px 3px 0;margin-top:3px;min-width:2px}
  .row[aria-pressed=true]{background:var(--soft)}.hot .row[data-p] i{background:var(--hi)}.hot .row[data-s][aria-pressed=false] i{opacity:.35}
  .more{width:100%;margin-top:4px;font-size:13px}
  details{margin-top:16px;border-top:1px solid var(--edge);padding-top:10px}summary{cursor:pointer}
  .set{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:12px 0}.set label{font-size:13px;color:var(--dim)}.set select{width:100%;color:var(--ink);padding:4px 6px}
  .note{display:inline-block;margin:6px 0 2px;padding:3px 9px;border-radius:5px;background:var(--yellow);color:#202022;font-size:13px;font-weight:600}
  .copy{width:100%;margin-top:10px}
  [hidden]{display:none!important}
  @container (max-width:700px){.w{grid-template:auto minmax(0,1.35fr) minmax(0,1fr)/minmax(0,1fr)}.side{border-left:0;border-top:1px solid var(--edge)}.near{margin-left:0;width:100%;padding-top:0}.box{flex:1}.zip{flex:1;width:0}}
  </style>
  <div class="w"><div class="bar">
    <div class="tabs cen" role="group" aria-label="Mode"><button data-m="explore">Explore</button><button data-m="gap">Untapped</button></div>
    <label class="pick">Measure <select class="metric"></select></label>
    <form class="near"><span class="box"><input class="zip" placeholder="Search near a ZIP" aria-label="Search near a ZIP code" autocomplete="off"><select class="mi" aria-label="Distance"><option value="25">25 miles<option value="50" selected>50 miles<option value="100">100 miles<option value="250">250 miles</select></span><button class="go">Search</button></form>
  </div>
  <div class="map"><canvas></canvas><div class="opts"><div class="seg" role="group" aria-label="Map type"><button data-v="bubble">Bubbles</button><button data-v="hex">Density</button><button data-v="state">States</button></div><div class="seg per cen" role="group" aria-label="Show as"><button data-h="0">Total</button><button data-h="1">Per home</button></div></div><div class="leg"></div><div class="zoom"><button data-z="2" aria-label="Zoom in">+</button><button data-z=".5" aria-label="Zoom out">&minus;</button><button data-z="0" aria-label="Fit all data" title="Fit all data">&#10530;</button></div><div class="msg" role="status">Loading ZIP code locations…</div><div class="tip" hidden></div></div>
  <div class="side"></div></div>`;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

  class ZipGeomap extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: 'open' }).innerHTML = HTML;
      this.$ = s => this.shadowRoot.querySelector(s);
      this.cv = this.$('canvas'); this.ctx = this.cv.getContext('2d');
      Object.assign(this, { props: { mapType: 'bubble', theme: 'light', dataUrl: '' }, view: { k: 1, x: 0, y: 0 }, metric: 0, service: null, scope: null, rows: [], measures: [], geo: null, pts: [], bad: [], marks: [], perHome: false, gap: { income: 75000, homes: 500, near: 25, show: 'none' } });
      this.wire();
    }
    // --- SAC lifecycle: these names are fixed by SAP ---
    connectedCallback() {
      this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(this.$('.map'));
      setTimeout(() => this.start(), 0); // lets SAC hand over dataUrl first
    }
    disconnectedCallback() { this.ro?.disconnect(); }
    onCustomWidgetBeforeUpdate(changed) { Object.assign(this.props, changed); }
    onCustomWidgetAfterUpdate(changed) {
      changed ||= {};
      if ('geoData' in changed) this.readBinding(changed.geoData);
      if (changed.dataUrl && this.geo?.failed) { this.started = false; this.start(); }
      this.refresh();
    }
    onCustomWidgetResize() { this.resize(); }
    onCustomWidgetDestroy() { this.ro?.disconnect(); }
    set geoData(b) { this.readBinding(b); }
    get geoData() { return this.binding; }
    set theme(v) { this.props.theme = v; this.refresh(); }
    set mapType(v) { this.props.mapType = v; this.refresh(); }
    set dataUrl(v) { this.props.dataUrl = v; }

    // Turns SAC's data shape into plain rows. Feed ids come from geo-map.json.
    readBinding(b) {
      this.binding = b;
      if (!b || b.state !== 'success' || !b.data || b.data === this.lastData) return;
      this.lastData = b.data; this.locationDim = b.metadata?.dimensions?.[b.metadata?.feeds?.location?.values?.[0] || 'location_0']?.id;
      const keys = b.metadata?.feeds?.measures?.values || [];
      const rows = b.data.filter(r => r.location_0).map(r => ({
        zip: r.location_0.id && cleanCode(r.location_0.id) ? r.location_0.id : r.location_0.label, id: r.location_0.id,
        service: r.service_0?.label || 'All', values: keys.map(k => Number(r[k]?.raw) || 0)
      }));
      this.setRows(rows, keys.map(k => ({ label: b.metadata.mainStructureMembers?.[k]?.label || k })), this.fieldName(b.metadata));
    }
    // The name of whatever field sits in the breakdown slot, such as "Region".
    fieldName(meta) {
      const key = meta?.feeds?.service?.values?.[0] || 'service_0', d = meta?.dimensions?.[key];
      return d?.description || d?.label || d?.id;
    }
    setRows(rows, measures, field) {
      this.field = field || 'Breakdown';
      this.rows = rows; this.measures = measures; this.metric = Math.min(this.metric, Math.max(0, measures.length - 1));
      const was = this.scope, svc = this.service; this.scope = null; this.assignColors();
      this.service = rows.some(x => x.service === svc) ? svc : null;
      this.$('.metric').innerHTML = measures.map((m, i) => `<option value="${i}">${esc(m.label)}`).join('');
      this.$('.metric').value = this.metric;
      this.match(); if (was) this.keepScope(was);
      if (!this.moved) this.fit(); this.refresh();
    }
    // New data arrives whenever another filter changes. Hold on to the selection if it still has data.
    keepScope(was) {
      const had = new Set(was.kids.map(p => p.code)), kids = this.pts.filter(p => was.ring ? miles(was.ll, p.ll) <= was.mi : was.st ? p.st === was.st : had.has(p.code));
      if (kids.length) this.scope = { ...was, kids }; else this.select(null);
    }
    // Remembers each service's slot for as long as the story is open.
    assignColors() {
      const tot = {}; for (const x of this.rows) tot[x.service] = (tot[x.service] || 0) + (x.values[0] || 0);
      const names = Object.keys(tot).sort((a, b) => tot[b] - tot[a]);
      if (!this.slots || !names.some(x => this.slots.has(x))) this.slots = new Map(SERVICE_ORDER.slice(0, 6).map((x, i) => [x, i]));
      for (const x of names) if (!this.slots.has(x) && this.slots.size < 6) this.slots.set(x, this.slots.size);
    }
    color(service) {
      const t = this.props.theme === 'dark' ? 'dark' : 'light', i = this.slots?.get(service);
      return i == null ? (t === 'dark' ? '#8b968c' : '#7c857e') : SERVICE_COLORS[t][i];
    }
    async start() {
      if (this.started) return; this.started = true;
      const msg = this.$('.msg');
      try {
        const g = await loadGeo(this.props.dataUrl);
        this.geo = { places: checkPlaces(g.places, g.states), states: g.states, census: g.census };
        msg.hidden = true;
      } catch (e) {
        this.geo = { places: this.fallbackPlaces || {}, states: [], failed: true };
        msg.hidden = false; msg.textContent = 'The ZIP lookup did not load, so outlines and some ZIPs are missing. ' + e.message;
      }
      for (const s of this.geo.states) {
        s.path = new Path2D(); let best = 0;
        for (const ring of s.rings) {
          const q = ring.map(p => project(p[1], p[0])); let a = 0, cx = 0, cy = 0;
          q.forEach((p, i) => { i ? s.path.lineTo(...p) : s.path.moveTo(...p); const o = q[(i + 1) % q.length], c = p[0] * o[1] - o[0] * p[1]; a += c; cx += (p[0] + o[0]) * c; cy += (p[1] + o[1]) * c; });
          s.path.closePath();
          if (Math.abs(a) > best) { best = Math.abs(a); s.mid = [cx / a / 3, cy / a / 3]; s.size = Math.sqrt(best / 2); }
        }
      }
      this.dispatchEvent(new CustomEvent('geoready'));
      this.match(); this.fit();
    }

    // Joins rows to locations. Anything that can't be placed is kept in `bad` and reported.
    match() {
      if (!this.geo) return;
      const by = new Map(), bad = new Map(); this.services = [...new Set(this.rows.map(r => r.service))];
      for (const r of this.rows) {
        const code = cleanCode(r.zip), pl = code && this.geo.places[code];
        const [map, key] = pl ? [by, code] : [bad, String(r.zip ?? '').trim() || '(blank)'];
        let p = map.get(key);
        if (!p) { p = { code: key, tot: this.measures.map(() => 0), svc: {}, ids: new Set() }; if (pl) { p.ll = pl; p.xy = project(pl[0], pl[1]); p.city = pl[2]; p.st = pl[3]; } map.set(key, p); }
        const s = p.svc[r.service] ||= this.measures.map(() => 0);
        p.ids.add(r.id ?? r.zip); r.values.forEach((v, i) => { p.tot[i] += v; s[i] += v; });
      }
      this.pts = [...by.values()]; this.bad = [...bad.values()];
      // Zoomed out, US ZIPs are grouped by their first 3 digits (Canada: first 2 characters) so bubbles don't pile up.
      const areas = new Map();
      for (const p of this.pts) {
        const us = p.code.length === 5, key = p.code.slice(0, us ? 3 : 2); let a = areas.get(key);
        if (!a) areas.set(key, a = { code: key, area: us ? 'xx' : 'x', kids: [], tot: p.tot.map(() => 0), svc: {} });
        a.kids.push(p); this.add(a, p);
      }
      for (const a of areas.values()) {
        const top = a.kids.reduce((x, y) => y.tot[0] > x.tot[0] ? y : x);
        a.city = top.city; a.st = top.st; a.xy = [0, 1].map(i => a.kids.reduce((s, p) => s + p.xy[i], 0) / a.kids.length);
      }
      this.areas = [...areas.values()]; this.byCode = by; this.gapKey = null; this.indexHomes(); this.refresh();
    }
    // --- census layer ---
    // Adds up homes for every ZIP, with or without customers, so a big gap counts against the rate.
    indexHomes() {
      if (this.geo.homes) return;
      const h = this.geo.homes = { list: [], st: {}, pre: {}, hex: {} };
      for (const [code, pl] of Object.entries(this.geo.places)) {
        if (!(pl[4] > 0)) continue;
        h.list.push({ code, ll: pl, city: pl[2], st: pl[3], homes: pl[4], income: pl[5] || 0, xy: project(pl[0], pl[1]) });
        h.st[pl[3]] = (h.st[pl[3]] || 0) + pl[4]; const k = code.slice(0, 3); h.pre[k] = (h.pre[k] || 0) + pl[4];
      }
      this.census = h.list.length > 0; if (!this.census) this.perHome = false;
      this.shadowRoot.querySelectorAll('.cen').forEach(e => e.hidden = !this.census);
    }
    homesOf(p) { return p.homes ?? (p.states ? this.geo.homes.st[p.st] : p.area ? this.geo.homes.pre[p.code] : p.ll?.[4]); }
    // Value per owner-occupied home. Under 200 homes the rate jumps around too much to trust.
    rate(p) { const h = this.homesOf(p); return h >= 200 ? this.val(p) / h : null; }
    shade(p) { return this.perHome ? this.rate(p) || 0 : this.val(p); }
    fmtShade(v) { return this.perHome ? this.fmtRate(v) : this.fmt(v); }
    fmtRate(v) { return (this.measures[this.metric]?.prefix || '') + v.toLocaleString('en-US', { maximumFractionDigits: v < .1 ? 3 : v < 100 ? 2 : 0 }); }
    get type() { return this.props.mapType === 'gap' && !this.census ? 'bubble' : this.props.mapType; }

    // A clicked ZIP, bubble or hexagon. Untapped then looks around that spot, using the distance in
    // the panel. A radius search or a state already has its own edge, so those keep it.
    get spot() { const s = this.scope; return s && !s.ring && !s.st ? s : null; }
    // Untapped ZIPs: enough homes and income, close to a ZIP you already serve, little or nothing sold.
    findGaps() {
      const g = this.gap, s = this.scope, key = JSON.stringify([g, this.metric, this.service, s?.name]);
      if (key === this.gapKey) return this.gaps; this.gapKey = key;
      const served = this.pts.filter(p => p.tot[this.metric] > 0);
      // "Typical" is the middle value per home across ZIPs where you do sell, so one huge account can't skew it.
      const rates = served.map(p => this.rate(p)).filter(x => x > 0).sort((a, b) => a - b), typical = rates[rates.length >> 1] || 0;
      const grid = new Map(), cell = (a, b) => Math.floor(a * 2) + ',' + Math.floor(b * 2); // half-degree boxes keep the distance check fast
      // Measure from the picked spot if there is one, otherwise from every ZIP with customers.
      for (const p of this.spot ? this.spot.kids : served) { const k = cell(p.ll[0], p.ll[1]); grid.has(k) ? grid.get(k).push(p.ll) : grid.set(k, [p.ll]); }
      const close = ll => {
        const a = g.near / 69, b = g.near / (69 * Math.cos(ll[0] * R));
        for (let i = Math.floor((ll[0] - a) * 2); i <= Math.floor((ll[0] + a) * 2); i++) for (let j = Math.floor((ll[1] - b) * 2); j <= Math.floor((ll[1] + b) * 2); j++)
          if (grid.get(i + ',' + j)?.some(q => miles(ll, q) <= g.near)) return true;
        return false;
      };
      const list = [];
      for (const z of this.geo.homes.list) {
        if (z.homes < g.homes || z.income < g.income) continue;
        if (s?.ring ? miles(s.ll, z.ll) > s.mi : s?.st && s.st !== z.st) continue;
        const p = this.byCode.get(z.code), now = p ? this.val(p) : 0;
        if (g.show === 'none' ? now > 0 : now / z.homes >= typical / 4) continue;
        if (close(z.ll)) list.push({ ...z, now, pot: z.homes * typical - now });
      }
      return this.gaps = { list: list.sort((a, b) => b.pot - a.pot), typical };
    }

    add(t, p) {
      p.tot.forEach((v, i) => t.tot[i] += v);
      for (const s in p.svc) { const d = t.svc[s] ||= p.tot.map(() => 0); p.svc[s].forEach((v, i) => d[i] += v); }
      return t;
    }
    sum(list) { return list.reduce((t, p) => this.add(t, p), { tot: this.measures.map(() => 0), svc: {} }); }
    val(p) { return this.service ? p.svc[this.service]?.[this.metric] || 0 : p.tot[this.metric] || 0; }
    fmt(v) {
      const m = this.measures[this.metric] || {};
      return (v < 0 ? '−' : '') + (m.prefix || '') + new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: Math.abs(v) < 1000 ? 0 : 1 }).format(Math.abs(v));
    }
    name(p) { return p.states ? p.name : p.area ? `${p.city}, ${p.st} area (${p.code}${p.area})` : `${p.city ? p.city + ', ' : ''}${p.st} ${p.code}`; }

    // --- view ---
    resize() {
      const b = this.$('.map').getBoundingClientRect(); if (!b.width || !b.height) return;
      const first = !this.W, d = this.dpr = Math.min(2, devicePixelRatio || 1); this.W = b.width; this.H = b.height;
      this.cv.width = b.width * d; this.cv.height = b.height * d;
      if (first || !this.moved) this.fit(); else this.draw();
    }
    fit(list) {
      const p = list || this.pts; if (!this.W || !p.length) return this.draw();
      if (!list) this.moved = false;
      const xs = p.map(q => q.xy[0]).sort((a, b) => a - b), ys = p.map(q => q.xy[1]).sort((a, b) => a - b), pad = 46;
      const x0 = xs[0], x1 = xs.at(-1), y0 = ys[0], y1 = ys.at(-1);
      const k = Math.min((this.W - 2 * pad) / Math.max(x1 - x0, 12), (this.H - 2 * pad) / Math.max(y1 - y0, 12), 24);
      this.view = { k, x: this.W / 2 - k * (x0 + x1) / 2, y: this.H / 2 - k * (y0 + y1) / 2 }; this.draw();
    }
    zoom(f, cx = this.W / 2, cy = this.H / 2) {
      const v = this.view, k = Math.max(.12, Math.min(60, v.k * f)); f = k / v.k;
      this.view = { k, x: cx - (cx - v.x) * f, y: cy - (cy - v.y) * f }; this.moved = true; this.draw();
    }
    draw() { this.raf ||= requestAnimationFrame(() => { this.raf = 0; this.paint(); }); }
    refresh() {
      const gap = this.type === 'gap'; if (!gap) this.lastType = this.type; // so Explore returns to the map you left
      this.$('.opts').hidden = gap; this.shadowRoot.querySelectorAll('[data-m]').forEach(b => b.setAttribute('aria-pressed', (b.dataset.m === 'gap') === gap));
      this.shadowRoot.querySelectorAll('[data-h]').forEach(b => b.setAttribute('aria-pressed', (b.dataset.h === '1') === this.perHome));
      const w = this.$('.w'); w.classList.toggle('dark', this.props.theme === 'dark');
      this.shadowRoot.querySelectorAll('[data-v]').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === this.props.mapType));
      this.$('.tip').hidden = true; this.panel(); this.draw();
    }
    bins(vals) { // five equal-count groups, so one giant market can't wash out the rest
      const s = vals.filter(v => v > 0).sort((a, b) => a - b);
      const cuts = [...new Set([.2, .4, .6, .8].map(q => s[Math.floor(q * s.length)]))];
      return { cuts, max: s.at(-1) || 0, of: v => { const i = cuts.filter(c => v >= c).length; return Math.round(i * 4 / Math.max(1, cuts.length)); } };
    }
    paint() {
      if (!this.W) return;
      const { ctx: c, view: v, dpr: d } = this, T = THEME[this.props.theme] || THEME.light, type = this.type, marks = this.marks = [];
      const world = () => c.setTransform(d * v.k, 0, 0, d * v.k, d * v.x, d * v.y), flat = () => c.setTransform(d, 0, 0, d, 0, 0);
      flat(); c.fillStyle = T.sea; c.fillRect(0, 0, this.W, this.H);
      const states = this.geo?.states || []; let bins = null;
      if (type === 'state') {
        const by = {}; for (const p of this.pts) (by[p.st] ||= []).push(p);
        for (const s of states) s.agg = by[s.code] && Object.assign(this.sum(by[s.code]), { states: true, name: s.name, st: s.code, kids: by[s.code] });
        bins = this.bins(states.map(s => s.agg ? this.shade(s.agg) : 0));
      }
      world(); c.lineWidth = .8 / v.k; c.strokeStyle = type === 'state' ? T.sea : T.line; c.lineJoin = 'round';
      for (const s of states) {
        const x = s.agg ? this.shade(s.agg) : 0;
        c.fillStyle = bins && x > 0 ? T.ramp[bins.of(x)] : T.land; c.fill(s.path); c.stroke(s.path);
      }
      flat();
      const scr = p => [p[0] * v.k + v.x, p[1] * v.k + v.y], on = (q, r) => q[0] > -r && q[1] > -r && q[0] < this.W + r && q[1] < this.H + r;
      if (type === 'hex') {
        const r = 11 / 2 ** Math.round(Math.log2(v.k)), w = Math.sqrt(3) * r, cells = new Map();
        const cellOf = p => { // nearest hexagon centre
          let y = Math.round(p.xy[1] / (1.5 * r)), bx, by, bd = 1e9;
          for (const j of [y - 1, y, y + 1]) { const o = j & 1 ? .5 : 0, i = Math.round(p.xy[0] / w - o), dd = (p.xy[0] - (i + o) * w) ** 2 + (p.xy[1] - j * 1.5 * r) ** 2; if (dd < bd) { bd = dd; bx = i + o; by = j; } }
          return [bx, by];
        };
        for (const p of this.pts) {
          const [bx, by] = cellOf(p), key = bx + ',' + by; let h = cells.get(key);
          if (!h) cells.set(key, h = { xy: [bx * w, by * 1.5 * r], kids: [] }); h.kids.push(p);
        }
        if (this.perHome) {
          const hx = this.geo.homes.hex, t = hx[r] ||= this.geo.homes.list.reduce((m, z) => { const k = cellOf(z).join(); m[k] = (m[k] || 0) + z.homes; return m; }, {});
          for (const [k, h] of cells) h.homes = t[k] || 0;
        }
        const list = [...cells.values()].map(h => { const top = h.kids.reduce((a, b) => this.val(b) > this.val(a) ? b : a); return Object.assign(this.sum(h.kids), h, { states: true, name: `Around ${top.city || top.code}, ${top.st}` }); });
        bins = this.bins(list.map(h => this.shade(h)));
        for (const h of list) {
          const q = scr(h.xy), pr = r * v.k, x = this.shade(h); if (x <= 0 || !on(q, pr)) continue;
          c.beginPath(); for (let i = 0; i < 6; i++) { const a = (i + .5) * Math.PI / 3; c.lineTo(q[0] + (pr - 1) * Math.cos(a), q[1] + (pr - 1) * Math.sin(a)); }
          c.fillStyle = T.ramp[bins.of(x)]; c.fill(); marks.push({ p: h, q, r: pr });
        }
      }
      if (states.length && v.k * 60 > 22) {
        c.font = '12px "72","Segoe UI",Arial,sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineWidth = 3; c.strokeStyle = T.halo;
        for (const s of states) if (s.mid && /^[A-Z]{2}$/.test(s.code) && s.size * v.k > 26) { const q = scr(s.mid); if (on(q, 20)) { c.globalAlpha = .85; c.strokeText(s.code, ...q); c.fillStyle = T.ink; c.fillText(s.code, ...q); c.globalAlpha = 1; } }
      }
      let max = 0;
      if (type === 'bubble') {
        const fine = this.fine = v.k * UNIT_PER_MILE > .9, size = p => this.perHome ? this.val(p) : p.tot[this.metric], list = (fine ? this.pts : this.areas || []).filter(p => size(p) > 0).sort((a, b) => size(b) - size(a));
        max = list[0] ? size(list[0]) : 0; if (this.perHome) bins = this.bins(list.map(p => this.rate(p) || 0)); const big = Math.max(14, Math.min(28, Math.min(this.W, this.H) / 17)), rad = x => Math.max(2.5, big * Math.sqrt(x / max));
        this.big = big;
        for (const p of list) {
          const q = scr(p.xy), r = rad(size(p)); if (!on(q, r)) continue;
          if (this.perHome) {
            const x = this.rate(p); c.beginPath(); c.arc(...q, r, 0, 7); c.fillStyle = x == null ? T.rest : T.ramp[bins.of(x)]; c.globalAlpha = .88; c.fill(); c.globalAlpha = 1; c.lineWidth = 1; c.strokeStyle = T.line; c.stroke(); marks.push({ p, q, r }); continue;
          }
          c.beginPath(); c.arc(...q, r, 0, 7); c.fillStyle = this.service ? T.rest : T.mark; c.globalAlpha = this.service ? .45 : .68; c.fill(); c.globalAlpha = 1; c.lineWidth = 1.2; c.strokeStyle = T.halo; c.stroke();
          const x = this.service ? this.val(p) : 0; if (x > 0) { c.beginPath(); c.arc(...q, Math.min(r, rad(x)), 0, 7); c.fillStyle = this.color(this.service); c.globalAlpha = .9; c.fill(); c.globalAlpha = 1; }
          marks.push({ p, q, r });
        }
      }
      if (type === 'gap') {
        c.fillStyle = T.here; c.globalAlpha = .6;
        for (const p of this.pts) if (p.tot[this.metric] > 0) { const q = scr(p.xy); if (on(q, 3)) { c.beginPath(); c.arc(...q, 2.2, 0, 7); c.fill(); } }
        const { list } = this.findGaps(), top = list.reduce((m, z) => Math.max(m, z.homes), 1), big = Math.max(5, Math.min(20, 5 + v.k * UNIT_PER_MILE * 6));
        c.lineWidth = 1; c.strokeStyle = T.halo;
        for (const z of list) { const q = scr(z.xy), r = Math.max(2, big * Math.sqrt(z.homes / top)); if (!on(q, r)) continue; c.beginPath(); c.arc(...q, r, 0, 7); c.fillStyle = T.pick; c.globalAlpha = .72; c.fill(); c.globalAlpha = 1; c.stroke(); marks.push({ p: z, q, r }); }
        c.globalAlpha = 1;
      }
      if (type === 'gap' && this.spot?.kids.length === 1) {
        const p = this.spot.kids[0]; c.beginPath(); circle(p.ll, this.gap.near).forEach(xy => c.lineTo(...scr(xy)));
        c.setLineDash([6, 4]); c.lineWidth = 2; c.strokeStyle = T.ink; c.stroke(); c.setLineDash([]);
        c.beginPath(); c.arc(...scr(p.xy), 4, 0, 7); c.fillStyle = T.ink; c.fill();
      }
      if (this.scope?.ring) {
        c.beginPath(); this.scope.ring.forEach(p => c.lineTo(...scr(p))); c.setLineDash([6, 4]); c.lineWidth = 2; c.strokeStyle = T.ink; c.stroke(); c.setLineDash([]);
        const q = scr(this.scope.at); c.beginPath(); c.arc(...q, 4, 0, 7); c.fillStyle = T.ink; c.fill();
      } else if (this.scope?.st) { const s = states.find(s => s.code === this.scope.st); if (s) { world(); c.lineWidth = 2.5 / v.k; c.strokeStyle = T.ink; c.stroke(s.path); flat(); } }
      this.legend(T, type, bins, max);
    }
    legend(T, type, bins, max) {
      const m = esc(this.measures[this.metric]?.label || ''), leg = this.$('.leg'); leg.hidden = !this.pts.length;
      const per = this.perHome ? ' per owner-occupied home' : '';
      const h = type === 'gap' ? `<b>Untapped ZIP codes</b><span class="dot" style="background:${T.pick}"></span>Untapped, sized by homes <span class="dot" style="background:${T.here};margin-left:8px"></span>Has customers`
        : type === 'bubble' && !this.perHome
        ? `<b>${m} by ${this.fine ? 'ZIP code' : 'ZIP area (first 3 digits)'}</b>` + (this.service ? `<span class="dot" style="background:${this.color(this.service)}"></span>${esc(this.service)} <span class="dot" style="background:${T.rest};margin-left:8px"></span>All` : `<span class="dim">Largest bubble: ${this.fmt(max)}</span>`)
        : `<b>${m}${per}${this.service ? ', ' + esc(this.service) : ''}</b>${type === 'bubble' ? '<span class="dim">Bubble size shows the total</span>' : ''}<div class="sw">${T.ramp.map((x, i) => { const lo = [0, ...bins.cuts]; const j = lo.findIndex((_, z) => Math.round(z * 4 / Math.max(1, bins.cuts.length)) === i); return j < 0 ? '' : `<span><i style="background:${x}"></i>${j ? this.fmtShade(lo[j]) + '+' : 'Low'}</span>`; }).join('')}</div>`;
      if (h !== this.legHtml) leg.innerHTML = this.legHtml = h;
    }

    // --- side panel ---
    panel() {
      const box = this.$('.side'), at = this.type + (this.scope?.name || ''); if (at !== this.panelAt) { this.panelAt = at; box.scrollTop = 0; }
      box.classList.toggle('hot', !!this.service); box.style.setProperty('--hi', this.service ? this.color(this.service) : 'var(--pick)'); if (!this.geo || !this.measures.length) { box.innerHTML = '<p class="dim">Add a ZIP code dimension and a measure to see the map.</p>'; return; }
      if (this.type === 'gap') { box.classList.add('hot'); box.style.setProperty('--hi', 'var(--pick)'); box.innerHTML = this.gapPanel(); return; }
      const list = this.scope ? this.scope.kids : this.pts, t = this.sum(list), all = this.sum(this.pts), m = this.metric;
      const svc = Object.entries(t.svc).map(([s, x]) => [s, x[m]]).sort((a, b) => b[1] - a[1]), top = [...list].sort((a, b) => this.val(b) - this.val(a)).slice(0, 8);
      const homes = this.census && this.homesIn(list);
      this.top = top; this.svcList = svc;
      // Named colors first, then everything else folded away until asked for.
      const main = svc.filter(x => this.slots.has(x[0])), rest = svc.filter(x => !this.slots.has(x[0])), open = this.openRest || !main.length || rest.some(x => x[0] === this.service);
      const bar = ([s, x]) => `<button class="row" data-s="${svc.findIndex(y => y[0] === s)}" aria-pressed="${s === this.service}"><span><span style="display:block"><i class="sq" style="display:inline-block;width:10px;height:10px;margin:0 7px 0 0;border-radius:2px;background:${this.color(s)}"></i>${esc(s)}</span><b>${this.fmt(x)}</b></span><i style="width:${Math.max(0, 100 * x / smax)}%;background:${this.color(s)}"></i></button>`;
      const smax = Math.max(...svc.map(s => s[1]), 1), tmax = Math.max(top[0] ? this.val(top[0]) : 1, 1);
      const bad = this.bad.reduce((s, p) => s + p.tot[m], 0);
      box.innerHTML = `<div class="scope"><strong>${esc(this.scope?.name || 'All locations')}</strong>${this.scope ? '<button data-clear>Clear</button>' : ''}</div>${this.filtering ? `<p class="note">${esc(this.filtering)}</p>` : ''}
        <p class="big">${this.fmt(this.val(t))}</p><p class="dim" style="margin:2px 0 0">${esc(this.measures[m].label)}${this.service ? ', ' + esc(this.service) : ''} across ${list.length.toLocaleString('en-US')} ZIP or postal areas${this.scope && this.val(all) ? `, ${(100 * this.val(t) / this.val(all)).toFixed(1)}% of total` : ''}${homes ? `. ${this.fmtRate(this.val(t) / homes)} per owner-occupied home in ${this.scope?.ring || this.scope?.st ? 'this area' : 'these ZIPs'}` : ''}</p>
        ${svc.length > 1 ? `<h3>${esc(this.field)} <span class="dim">(select to highlight)</span></h3>${main.map(bar).join('')}${rest.length ? (open ? rest.map(bar).join('') : '') + (main.length ? `<button class="more" data-more>${open ? 'Show fewer' : `Show ${rest.length} more (${this.fmt(rest.reduce((n, x) => n + x[1], 0))})`}</button>` : '') : ''}` : ''}
        <h3>Top locations</h3>${top.filter(p => this.val(p) > 0).map((p, i) => `<button class="row" data-p="${i}"><span>${esc(this.name(p))}<b>${this.fmt(this.val(p))}</b></span><i style="width:${100 * this.val(p) / tmax}%"></i></button>`).join('') || '<p class="dim">Nothing here for this selection.</p>'}
        ${this.bad.length ? `<details${this.openBad ? ' open' : ''}><summary>${this.bad.length} code${this.bad.length > 1 ? 's' : ''} not on the map (${this.fmt(bad)})</summary><p class="dim">These did not match a known ZIP or postal code: ${this.bad.slice(0, 30).map(p => esc(p.code)).join(', ')}${this.bad.length > 30 ? '…' : ''}. The totals above leave them out.</p></details>` : ''}`;
    }
    // A radius or a state counts every home inside it. Otherwise only the ZIPs in the list count.
    homesIn(list) {
      const s = this.scope, all = this.geo.homes;
      if (s?.ring) return all.list.reduce((n, z) => miles(s.ll, z.ll) <= s.mi ? n + z.homes : n, 0);
      return s?.st ? all.st[s.st] : list.reduce((n, p) => n + (p.ll[4] || 0), 0);
    }
    gapPanel() {
      const g = this.gap, { list, typical } = this.findGaps(), pick = (k, label, opts) => `<label>${label}<select data-g="${k}">${opts.map(([v, t]) => `<option value="${esc(v)}"${String(k === 'service' ? this.service ?? '' : g[k]) === String(v) ? ' selected' : ''}>${esc(t)}`).join('')}</select></label>`;
      const top = this.top = list.slice(0, 15), m = this.measures[this.metric].label, max = top[0]?.pot || 1, homes = list.reduce((n, z) => n + z.homes, 0);
      return `<div class="scope"><strong>Untapped ZIPs${this.spot ? ' near ' + esc(this.spot.name) : this.scope ? ': ' + esc(this.scope.name) : ''}</strong>${this.scope ? '<button data-clear>Clear</button>' : ''}</div>${this.filtering ? `<p class="note">${esc(this.filtering)}</p>` : ''}
        <p class="big">${list.length.toLocaleString('en-US')}</p><p class="dim" style="margin:2px 0 0">with ${homes.toLocaleString('en-US')} owner-occupied homes</p>
        <div class="set">${pick('income', 'Median income', [[0, 'Any'], [50000, '$50K+'], [75000, '$75K+'], [100000, '$100K+'], [125000, '$125K+'], [150000, '$150K+']])}${pick('homes', 'Owner homes', [[200, '200+'], [500, '500+'], [1000, '1,000+'], [2500, '2,500+'], [5000, '5,000+']])}
        ${pick('near', this.spot ? 'Within' : 'Customers within', [[10, '10 miles'], [25, '25 miles'], [50, '50 miles'], [100, '100 miles']])}${pick('show', 'Current sales', [['none', 'None'], ['few', 'None or low']])}
        ${this.services.length > 1 ? `<span style="grid-column:1/-1">${pick('service', esc(this.field), [['', 'All'], ...this.services.map(x => [x, x])])}</span>` : ''}</div>
        <h3>Biggest opportunities</h3><p class="dim" style="margin:0 0 6px">Potential ${esc(m.toLowerCase())} if you reached your typical ${this.fmtRate(typical)} per home. A rough guide for ranking, not a forecast.</p>
        ${top.map((z, i) => `<button class="row" data-p="${i}"><span>${esc(`${z.city}, ${z.st} ${z.code}`)}<b>${this.fmt(z.pot)}</b></span><i style="width:${Math.max(0, 100 * z.pot / max)}%"></i><span class="dim">${z.homes.toLocaleString('en-US')} homes, ${z.income ? '$' + Math.round(z.income / 1000) + 'K income' : 'income not published'}</span></button>`).join('') || '<p class="dim">No ZIPs match. Try a wider distance or a lower income, or set Current sales to None or low.</p>'}
        ${list.length ? `<button class="copy" data-copy>Copy all ${list.length.toLocaleString('en-US')} for Excel</button>` : ''}
        <p class="dim">Homes and income: ${esc(this.geo.census || 'US Census Bureau')}. ZIPs that only serve PO boxes have no census data.</p>`;
    }
    async copyGaps(btn) {
      const m = this.measures[this.metric].label, clean = x => String(x).replace(/[\t\n]/g, ' ');
      // ="02108" keeps Excel from dropping the leading zero
      const text = [['ZIP', 'City', 'State', 'Owner homes', 'Median income', m + ' today', 'Potential ' + m].join('\t'), ...this.findGaps().list.map(z => [`="${z.code}"`, clean(z.city), z.st, z.homes, z.income || '', Math.round(z.now), Math.round(z.pot)].join('\t'))].join('\n');
      let ok = true;
      try { await navigator.clipboard.writeText(text); } catch {
        const t = document.createElement('textarea'); t.value = text; t.style.cssText = 'position:fixed;opacity:0'; document.body.append(t); t.select(); ok = document.execCommand('copy'); t.remove();
      }
      btn.textContent = ok ? 'Copied. Paste into Excel.' : 'Copying is blocked here';
    }
    // --- story filter ---
    // SAC calls this linked analysis. It only works if the story designer has turned on
    // "Filter on Data Point Selection" for this widget; otherwise clicks just update the map.
    filterStory(scope) {
      this.filtering = null;
      try {
        const la = this.dataBindings?.getDataBinding('geoData')?.getLinkedAnalysis?.();
        if (!la || !la.isDataPointSelectionEnabled()) return;
        const fail = e => { this.filtering = 'The story filter did not work: ' + (e?.message || e); this.panel(); };
        const ids = scope ? scope.kids.flatMap(p => [...p.ids]) : [];
        if (!ids.length || !this.locationDim) { Promise.resolve(la.removeFilters()).catch(fail); if (scope && ids.length) fail('SAC did not name the ZIP field'); return; }
        if (ids.length > MAX_FILTER) { // a stale filter would mislead, so drop it
          Promise.resolve(la.removeFilters()).catch(fail);
          this.filtering = `Too many ZIPs to filter the story (${ids.length.toLocaleString('en-US')}, limit ${MAX_FILTER.toLocaleString('en-US')}). Try a smaller area.`; return;
        }
        const pick = ids.map(id => ({ [this.locationDim]: id }));
        this.filtering = 'Filtering the story';
        Promise.resolve(la.setFilters(pick.length === 1 ? pick[0] : pick)).catch(fail);
      } catch (e) { this.filtering = 'The story filter did not work: ' + e.message; }
    }
    fitSpot() {
      if (this.type !== 'gap' || !this.spot) return;
      this.back ||= { ...this.view }; this.moved = true;
      this.fit(this.spot.kids.flatMap(p => circle(p.ll, this.gap.near)).map(xy => ({ xy })));
    }
    clear() {
      const back = this.back; this.back = null; if (back) { this.view = back; }
      this.select(null);
    }
    select(scope) {
      this.scope = scope; this.filterStory(scope); const codes = (scope?.kids || []).map(p => p.code).join(',');
      this.selectedCodes = codes; this.refresh();
      // Tells SAC the property changed, then fires the event a story script can react to.
      this.dispatchEvent(new CustomEvent('propertiesChanged', { detail: { properties: { selectedCodes: codes } } }));
      this.dispatchEvent(new CustomEvent('onSelect'));
    }
    near(code, mi) {
      const z = cleanCode(code), at = z && this.geo?.places[z], m = this.$('.msg');
      if (!at) { m.hidden = false; m.textContent = `“${code}” isn't a ZIP or postal code I can find.`; return; }
      m.hidden = true;
      const kids = this.pts.filter(p => miles(at, p.ll) <= mi), ring = circle(at, mi);
      this.select({ name: `Within ${mi} miles of ${at[2] || z}, ${at[3]} (${z})`, kids, ring, ll: at, mi, at: project(at[0], at[1]) });
      this.moved = true; this.fit(ring.map(xy => ({ xy })));
    }

    // --- mouse, touch and buttons ---
    hit(x, y) {
      let best = null;
      for (const m of this.marks) { const d = Math.hypot(m.q[0] - x, m.q[1] - y); if (d <= Math.max(m.r, 6) && (!best || m.r < best.r)) best = m; }
      if (best) return best.p;
      if (this.type === 'state') { const wx = (x - this.view.x) / this.view.k, wy = (y - this.view.y) / this.view.k; this.ctx.setTransform(1, 0, 0, 1, 0, 0); return this.geo?.states.find(s => s.agg && this.ctx.isPointInPath(s.path, wx, wy))?.agg; }
    }
    wire() {
      const cv = this.cv, tip = this.$('.tip'), fingers = new Map(); let gone = 0;
      const pos = e => { const b = cv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
      const show = (p, q) => {
        if (p.pot != null) tip.innerHTML = `<b>${esc(`${p.city}, ${p.st} ${p.code}`)}</b>${p.homes.toLocaleString('en-US')} owner-occupied homes<br>${p.income ? 'Median income $' + p.income.toLocaleString('en-US') + '<br>' : ''}${esc(this.measures[this.metric].label)} today: ${this.fmt(p.now)}<br>Potential: ${this.fmt(p.pot)}`;
        else {
          const s = Object.entries(p.svc).sort((a, b) => b[1][this.metric] - a[1][this.metric])[0], x = this.census ? this.rate(p) : null;
          tip.innerHTML = `<b>${esc(this.name(p))}</b>${this.measures.map((m, i) => { const keep = this.metric; this.metric = i; const h = `${esc(m.label)}: ${this.fmt(this.val(p))}<br>`; this.metric = keep; return h; }).join('')}${x != null ? `Per home: ${this.fmtRate(x)}<br>` : ''}${s && this.services.length > 1 ? `<i class="dot" style="background:${this.color(s[0])}"></i>Top ${esc(this.field)}: ${esc(s[0])}` : ''}`;
        }
        tip.hidden = false; tip.style.left = Math.max(4, Math.min(q[0] + 14, this.W - tip.offsetWidth - 4)) + 'px'; tip.style.top = Math.max(4, q[1] + 14 + tip.offsetHeight > this.H ? q[1] - tip.offsetHeight - 10 : q[1] + 14) + 'px';
      };
      cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); if (!fingers.size) gone = 0; fingers.set(e.pointerId, pos(e)); });
      cv.addEventListener('pointermove', e => {
        const q = pos(e), was = fingers.get(e.pointerId);
        if (was) {
          tip.hidden = true;
          if (fingers.size === 2) { const o = [...fingers].find(f => f[0] !== e.pointerId)[1], a = Math.hypot(was[0] - o[0], was[1] - o[1]), b = Math.hypot(q[0] - o[0], q[1] - o[1]); if (a) this.zoom(b / a, (q[0] + o[0]) / 2, (q[1] + o[1]) / 2); gone = 99; }
          else { gone += Math.hypot(q[0] - was[0], q[1] - was[1]); if (gone > 4) { this.view.x += q[0] - was[0]; this.view.y += q[1] - was[1]; this.moved = true; this.draw(); } }
          fingers.set(e.pointerId, q); return;
        }
        const p = this.hit(...q); cv.style.cursor = p ? 'pointer' : 'grab'; if (!p) { tip.hidden = true; return; }
        show(p, q);
      });
      const up = e => { const had = fingers.delete(e.pointerId); if (e.type === 'pointerup' && had && gone <= 4) { const p = this.hit(...pos(e)); p?.pot != null ? show(p, pos(e)) : p && this.name(p) !== this.scope?.name ? this.select({ name: this.name(p), kids: p.kids || [p], st: p.states && p.st }) : this.scope && this.clear(); } };
      cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up); cv.addEventListener('pointerleave', () => tip.hidden = true);
      cv.addEventListener('wheel', e => { e.preventDefault(); this.zoom(2 ** (-e.deltaY * (e.deltaMode ? .05 : .002)), ...pos(e)); }, { passive: false });
      cv.addEventListener('dblclick', e => this.zoom(2, ...pos(e)));
      this.$('.zoom').addEventListener('click', e => { const z = e.target.dataset.z; if (z) +z ? this.zoom(+z) : this.fit(); });
      this.$('.seg').addEventListener('click', e => { if (e.target.dataset.v) { this.props.mapType = e.target.dataset.v; this.refresh(); } });
      this.$('.tabs').addEventListener('click', e => {
        const m = e.target.dataset.m; if (!m) return;
        this.props.mapType = m === 'gap' ? 'gap' : this.lastType || 'bubble';
        this.refresh(); this.fitSpot();
      });
      this.$('.per').addEventListener('click', e => { if (e.target.dataset.h) { this.perHome = e.target.dataset.h === '1'; this.refresh(); } });
      this.$('.side').addEventListener('change', e => {
        const k = e.target.dataset.g; if (!k) return;
        if (k === 'service') this.service = e.target.value || null; else this.gap[k] = k === 'show' ? e.target.value : +e.target.value;
        this.refresh(); if (k === 'near') this.fitSpot(); this.$(`[data-g="${k}"]`)?.focus();
      });
      this.$('.metric').addEventListener('change', e => { this.metric = +e.target.value; this.refresh(); });
      this.$('.near').addEventListener('submit', e => { e.preventDefault(); this.near(this.$('.zip').value, +this.$('.mi').value); });
      this.$('.mi').addEventListener('change', () => { if (this.$('.zip').value && this.scope?.ring) this.near(this.$('.zip').value, +this.$('.mi').value); });
      this.$('.side').addEventListener('toggle', e => { this.openBad = e.target.open; }, true);
      this.$('.side').addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b) return;
        if ('clear' in b.dataset) return this.clear();
        if ('more' in b.dataset) { this.openRest = !this.openRest; if (!this.openRest && !this.slots.has(this.service)) this.service = null; return this.refresh(); }
        if ('copy' in b.dataset) return this.copyGaps(b);
        if (b.dataset.s) { const s = this.svcList[b.dataset.s][0]; this.service = this.service === s ? null : s; this.refresh(); this.$(`[data-s="${this.svcList.findIndex(x => x[0] === s)}"]`)?.focus(); }
        if (b.dataset.p) { const p = this.top[b.dataset.p]; if (p.pot == null) { this.back ||= { ...this.view }; } this.moved = true; this.view = { k: 9, x: this.W / 2 - 9 * p.xy[0], y: this.H / 2 - 9 * p.xy[1] }; p.pot == null ? this.select({ name: this.name(p), kids: [p] }) : this.draw(); }
      });
    }
  }
  ZipGeomap.loadGeo = loadGeo; ZipGeomap.checkPlaces = checkPlaces; ZipGeomap.cleanCode = cleanCode; ZipGeomap.miles = miles;
  customElements.define(TAG, ZipGeomap);
})();
