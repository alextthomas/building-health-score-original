/* Property Intelligence sector (buyers & realtors) + platform home. Uses helpers from app.js. */
"use strict";

const DEMO_ADDRESSES = [
  ["Miami Beach, FL", "1700 Convention Center Dr, Miami Beach, FL 33139"],
  ["Paradise, CA", "5555 Skyway, Paradise, CA 95969"],
  ["Denver, CO", "1437 Bannock St, Denver, CO 80202"],
  ["Galveston, TX", "823 Rosenberg Ave, Galveston, TX 77550"],
];
const SECTION_ICONS = { hazards: "⛈", safety: "🛡", schools: "🎓", convenience: "🛒", quiet: "🔇" };
const PRIORITY_LABEL = ["Ignore", "Low", "Medium", "High", "Top"];
const SRC_LABEL = { geocode: "Address match", flood: "Flood zone", nri: "Natural hazards", crime: "Crime", schools: "Schools",
  amenities: "Amenities", environment: "Noise & environment", housing: "Housing context" };
let PROP = null;

/* ---------------- home: sector picker ---------------- */
function viewHome() {
  $view.innerHTML = `
    <div class="page-head"><div><div class="kicker">Real estate risk intelligence platform</div>
      <h1>Know what you're buying into</h1>
      <p class="muted" style="margin:4px 0 0">AI that reads the documents and the public record, so lenders, insurers, buyers and agents see the risk before they commit.</p></div></div>
    <div class="grid g2">
      <a class="card sector" href="#/condo">
        <div class="sector-ico" style="background:var(--blue-bg);color:var(--navy)">🏢</div>
        <div class="kicker">For lenders &amp; insurers</div><h2>Condo &amp; HOA Risk Intelligence</h2>
        <p>Upload an association's document package. AI extracts and <b>citation-verifies</b> every fact, inspects photos, checks
          Fannie Mae rules (15% reserve rule from Jan 4, 2027) and forecasts special-assessment risk.</p>
        <ul class="ticks"><li>Building Health Score 0–100</li><li>Special-assessment forecast with explanations</li><li>Click any claim → highlighted source page</li></ul>
        <span class="btn primary">Open condo portfolio →</span></a>
      <a class="card sector" href="#/property">
        <div class="sector-ico" style="background:var(--green-bg);color:var(--green)">🏡</div>
        <div class="kicker">For buyers &amp; agents</div><h2>Property Intelligence</h2>
        <p>Type any US address. The platform researches the public record: <b>flood zone, 18 natural hazards, reported crime,
          nearby schools, everyday amenities, noise sources</b> and housing context, then writes a plain-English buyer brief.</p>
        <ul class="ticks"><li>Insurance &amp; inspection red flags</li><li>Your priorities → your personal fit score</li><li>Every number linked to its public source</li></ul>
        <span class="btn primary">Research an address →</span></a>
    </div>`;
}

/* ---------------- property search ---------------- */
async function viewPropertySearch() {
  const recent = await api("/api/property").catch(() => []);
  $view.innerHTML = `
    <div class="prop-hero card">
      <div class="kicker">Property Intelligence · for buyers &amp; agents</div>
      <h1>What should you know before buying this home?</h1>
      <p class="muted">Enter any US street address. We research FEMA flood &amp; hazard data, FBI crime statistics, nearby schools,
        amenities and noise sources, then summarize what matters, with sources.</p>
      <form class="addr" onsubmit="return propLookup(event)">
        <input id="addr" placeholder="123 Main St, City, ST 12345" autocomplete="street-address" maxlength="200" required/>
        <button class="btn primary" type="submit">Research address</button></form>
      <p class="err" id="addr-err"></p>
      <div class="chips"><span class="muted">Try a demo (public landmarks):</span>
        ${DEMO_ADDRESSES.map(([l, a]) => `<button class="chip-btn" type="button" data-a="${esc(a)}" onclick="document.getElementById('addr').value=this.dataset.a">${esc(l)}</button>`).join("")}</div>
    </div>
    ${recent.length ? `<h3 style="margin:22px 0 10px">Recent reports</h3><div class="bcards">${recent.map((r) => `
      <a class="card bcard rlink" href="#/property/${r.id}"><div class="top">${gauge(r.fit ?? 0, 78)}<div><b>${esc(r.address)}</b>
        <div class="muted" style="font-size:12.5px">Buyer fit (default priorities) · ${r.flags} high-priority item${r.flags === 1 ? "" : "s"}</div></div></div></a>`).join("")}</div>` : ""}`;
}

async function propLookup(e) {
  e.preventDefault();
  const err = document.getElementById("addr-err"); err.textContent = "Finding address…";
  try {
    const r = await api("/api/property/lookup", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: document.getElementById("addr").value }) });
    location.hash = r.cached ? `#/property/${r.id}` : `#/property/analyze/${r.id}`;
  } catch (x) { err.textContent = x.message; }
  return false;
}

/* ---------------- live research (SSE) ---------------- */
function viewPropertyAnalyze(id) {
  $view.innerHTML = `<div class="page-head"><div><div class="kicker">Researching the public record</div><h1>Building your property report…</h1></div>
      <a class="btn" href="#/property">Back</a></div>
    <div class="grid g2"><div class="card"><h3>Sources</h3><div class="progress"><i id="pa-bar" style="width:3%"></i></div><ul class="steps" id="pa-steps"></ul></div>
      <div class="card"><h3>What we check</h3>
        <p><b>FEMA flood maps</b>: flood zone and whether flood insurance is mandatory.</p>
        <p><b>FEMA National Risk Index</b>: 18 hazards for this census tract (hurricane, wildfire, hail, earthquake…).</p>
        <p><b>FBI Crime Data Explorer</b>: reported violent &amp; property crime vs. state and US.</p>
        <p><b>NCES</b>: nearest public schools · <b>OpenStreetMap</b>: amenities and noise sources · <b>Census ACS</b>: housing context.</p>
        <p><b>Local AI</b> writes the buyer brief from these facts only, with Fair Housing guardrails.</p></div></div>`;
  const steps = document.getElementById("pa-steps"), bar = document.getElementById("pa-bar");
  const order = ["geocode", "flood", "nri", "crime", "schools", "amenities", "environment", "housing", "summary", "complete"];
  let current = null;
  const es = new EventSource(`/api/property/${id}/analyze`);
  es.onmessage = (m) => {
    const e = JSON.parse(m.data), running = e.status === "running";
    const dot = (st) => `<span class="dot ${st === "running" ? "run" : st === "warn" ? "warn" : st === "error" ? "err" : ""}">${st === "running" ? "" : st === "warn" ? "!" : st === "error" ? "!" : "✓"}</span>`;
    const html = `${dot(e.status)}<span class="k">${esc(SRC_LABEL[e.step] || e.step)}</span><span>${esc(e.message)}</span>`;
    if (current && current.dataset.step === e.step && !running) { current.innerHTML = html; current = null; }
    else { const li = document.createElement("li"); li.dataset.step = e.step; li.innerHTML = html; steps.appendChild(li); current = running ? li : null; }
    bar.style.width = `${Math.max(3, ((order.indexOf(e.step) + (running ? 0.5 : 1)) / order.length) * 100)}%`;
    if (e.step === "complete") { es.close(); setTimeout(() => (location.hash = `#/property/${id}`), 700); }
    if (e.step === "error") es.close();
  };
  es.onerror = () => { es.close(); if (!steps.children.length) api("/api/property").catch(() => {}); };
}

/* ---------------- report ---------------- */
function fitScore(sections, w) {
  let n = 0, d = 0;
  for (const [k, s] of Object.entries(sections)) if (s.score != null) { n += (w[k] || 0) * s.score; d += w[k] || 0; }
  return d ? Math.round(n / d) : null;
}

function srcOk(r, k) { const s = r.sources[k]; return s && s.status === "ok" ? s.data : null; }

function proximitySVG(r) {
  const S = 360, C = S / 2, maxKm = 1.6, k = (C - 14) / maxKm;
  const xy = (la, lo) => [C + (lo - r.lon) * Math.cos((r.lat * Math.PI) / 180) * 111.32 * k, C - (la - r.lat) * 110.57 * k];
  const layers = [["schools", "#3b6fd4", "Schools"], ["grocery", "#1f9d6b", "Grocery"], ["park", "#57d1b0", "Parks"],
    ["healthcare", "#d4473d", "Healthcare"], ["transit", "#7a8899", "Transit"]];
  const am = srcOk(r, "amenities") || {}, sch = (srcOk(r, "schools") || []).map((s) => ({ ...s, name: s.name }));
  let dots = "";
  for (const [key, col] of layers) {
    const pts = key === "schools" ? sch : ((am[key] || {}).points || []);
    for (const p of pts.slice(0, key === "transit" ? 30 : 15)) {
      if (p.km > maxKm) continue;
      const [x, y] = xy(p.lat, p.lon);
      dots += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${key === "schools" ? 5.5 : 4}" fill="${col}" opacity=".85"><title>${esc(p.name)} · ${p.km} km</title></circle>`;
    }
  }
  const rings = [0.5, 1, 1.5].map((km) => `<circle cx="${C}" cy="${C}" r="${km * k}" fill="none" stroke="${COLORS.line}" stroke-dasharray="3 4"/>
    <text x="${C + km * k * 0.71 + 3}" y="${C - km * k * 0.71}" font-size="10" fill="${COLORS.ink3}">${km} km</text>`).join("");
  return `<svg viewBox="0 0 ${S} ${S}" width="100%" style="max-width:${S}px" role="img" aria-label="Nearby schools and amenities">${rings}${dots}
    <circle cx="${C}" cy="${C}" r="7" fill="${COLORS.navy}" stroke="#fff" stroke-width="3"/></svg>
    <div class="legend">${layers.map(([, c, l]) => `<span><i style="background:${c}"></i>${l}</span>`).join("")}</div>`;
}

function crimeBars(c) {
  if (!c) return "";
  const row = (label, d) => {
    if (!d || d.local == null) return "";
    const max = Math.max(d.local, d.state || 0, d.us || 0) || 1;
    const bar = (v, col, l) => v == null ? "" : `<div class="cbar"><span>${l}</span><div class="bar"><i style="width:${(v / max) * 100}%;background:${col}"></i></div><b>${Math.round(v).toLocaleString()}</b></div>`;
    return `<div style="margin:8px 0 12px"><div class="kicker" style="margin-bottom:4px">${label} crime per 100k (${c.year})</div>
      ${bar(d.local, d.local > (d.state || Infinity) ? COLORS.red : COLORS.navy, esc(c.agency.replace(" Police Department", " PD")))}
      ${bar(d.state, "#9fb1c4", esc(c.state_name || "State"))}${bar(d.us, "#c9d3de", "United States")}</div>`;
  };
  return row("Violent", c.violent_crime) + row("Property", c.property_crime);
}

async function viewProperty(id) {
  const r = await api(`/api/property/${id}`);
  PROP = r;
  const w = { ...r.default_weights };
  const sec = r.sections, flood = srcOk(r, "flood"), nri = srcOk(r, "nri"), crime = srcOk(r, "crime"), hs = srcOk(r, "housing");
  const sch = srcOk(r, "schools") || [], am = srcOk(r, "amenities") || {}, env = srcOk(r, "environment") || {};
  const d = 0.012, bbox = [r.lon - d * 1.6, r.lat - d, r.lon + d * 1.6, r.lat + d].map((x) => x.toFixed(5)).join(",");
  const brief = r.brief || {};
  const tag = (t) => esc(t).replace(/\[(FEMA flood map|FEMA Risk Index|FBI crime data|NCES schools|OpenStreetMap|Census ACS)\]/g, '<span class="cite">$1</span>');
  const sevOrder = { high: 0, medium: 1, low: 2 };
  const hazardRows = nri ? Object.entries(nri.hazards).filter(([, v]) => v in { "Very Low": 1, "Relatively Low": 1, "Relatively Moderate": 1, "Relatively High": 1, "Very High": 1 })
    .sort((a, b) => RATING_ORDER[b[1]] - RATING_ORDER[a[1]]).slice(0, 9) : [];

  $view.innerHTML = `
    <div class="page-head noprint"><a class="btn" href="#/property">← New search</a>
      <div style="display:flex;gap:8px"><button class="btn" onclick="location.hash='#/property/analyze/${r.id}'">Refresh data</button>
      <button class="btn" onclick="window.print()">Print / PDF</button></div></div>

    <div class="card hero">
      <div id="fit-gauge">${gauge(r.fit ?? 0, 170)}</div>
      <div><div class="kicker">Property intelligence report · buyer fit</div><h1>${esc(r.address)}</h1>
        <div class="muted">${esc(r.county || "")} · census tract ${esc(r.tract || "")}</div>
        <p class="muted" style="font-size:12.5px;margin:8px 0 6px">Your fit score reflects <b>your</b> priorities. Adjust them:</p>
        <div class="prio">${Object.keys(sec).map((k) => `<label><span>${SECTION_ICONS[k]} ${esc(sec[k].label)}</span>
          <input type="range" min="0" max="4" step="1" value="${w[k]}" data-k="${k}"/><em data-o="${k}">${PRIORITY_LABEL[w[k]]}</em></label>`).join("")}</div></div>
      <div class="muted" style="font-size:12px;text-align:right">Researched ${esc(r.analyzed_at.replace("T", " "))}<br/>${esc(r.model)}<br/>${r.elapsed_s}s</div>
    </div>

    <div class="grid g2" style="margin-top:18px">
      <div class="card"><h3>What to know before you buy <span class="sub">AI brief from public data · Fair Housing guardrails</span></h3>
        ${(brief.what_to_know || []).length ? `<ul class="brief">${brief.what_to_know.map((b) => `<li>${tag(b)}</li>`).join("")}</ul>` : `<p class="muted">AI brief unavailable${brief.error ? " (local AI offline)" : ""}.</p>`}
        ${(brief.questions || []).length ? `<h3 style="margin-top:14px">Questions to ask</h3><ul class="brief q">${brief.questions.map((b) => `<li>${tag(b)}</li>`).join("")}</ul>` : ""}</div>
      <div class="card"><h3>Insurance &amp; inspection items <span class="sub">act on these before you offer</span></h3>
        ${r.implications.length ? r.implications.sort((a, b) => sevOrder[a.severity] - sevOrder[b.severity]).map((i) => `<div class="flag"><span class="chip ${i.severity}">${i.severity}</span>
          <div><b>${esc(i.title)}</b><span>${esc(i.detail)}</span></div><span class="cite">${esc(i.source)}</span></div>`).join("") : '<p class="muted">No major insurance or inspection items detected from public data.</p>'}</div>
    </div>

    <div class="grid g5" style="margin-top:18px">${Object.entries(sec).map(([k, s]) => `<div class="card sec">
      <div class="kicker">${SECTION_ICONS[k]} ${esc(s.label)}</div><div class="big-num" style="color:${s.score == null ? COLORS.ink3 : COLORS[bandOf(s.score)]}">${s.score ?? "—"}</div>
      <div class="bar"><i style="width:${s.score ?? 0}%;background:${s.score == null ? COLORS.line : COLORS[bandOf(s.score)]}"></i></div></div>`).join("")}</div>

    <div class="grid g2" style="margin-top:18px">
      <div class="card"><h3>Map <span class="sub">© OpenStreetMap contributors</span></h3>
        <iframe class="osm" title="Map" loading="lazy" referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin"
          src="https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${r.lat.toFixed(5)},${r.lon.toFixed(5)}"></iframe>
        <a class="muted" style="font-size:12px" target="_blank" rel="noopener noreferrer" href="https://www.openstreetmap.org/?mlat=${r.lat.toFixed(5)}&mlon=${r.lon.toFixed(5)}#map=16/${r.lat.toFixed(5)}/${r.lon.toFixed(5)}">Open larger map</a></div>
      <div class="card"><h3>What's within walking distance <span class="sub">schools &amp; amenities, 1.5 km</span></h3><div style="text-align:center">${proximitySVG(r)}</div></div>
    </div>

    <div class="grid g2" style="margin-top:18px">
      <div class="card"><h3>⛈ Natural hazards &amp; flood <span class="sub">FEMA</span></h3>
        ${flood ? `<div class="callout ${flood.sfha ? "red" : "green"}"><b>Flood zone ${esc(flood.zone || "not mapped")}</b> · ${flood.sfha ? "Special Flood Hazard Area: flood insurance required for federally backed mortgages" : esc((flood.subtype || "").toLowerCase())}${flood.sfha && flood.bfe > 0 ? ` · base flood elevation ${flood.bfe} ft` : ""}</div>` : ""}
        ${nri ? `<p class="muted" style="font-size:12.5px">FEMA overall risk for this tract: <b>${esc(nri.overall_rating)}</b></p>
          ${hazardRows.map(([h, v]) => `<div class="subrow"><span>${esc(h)}</span><div class="bar"><i style="width:${(RATING_ORDER[v] + 1) * 20}%;background:${RATING_COLOR[v]}"></i></div><b style="text-align:right;font-size:11.5px;width:auto">${esc(v.replace("Relatively ", "Rel. "))}</b></div>`).join("")}`
          : `<p class="muted">${esc(r.sources.nri?.note || "Hazard index unavailable")}</p>`}
        ${reasons(sec.hazards)}</div>
      <div class="card"><h3>🛡 Reported crime <span class="sub">FBI Crime Data Explorer</span></h3>
        ${crime ? crimeBars(crime) : `<p class="muted">${esc(r.sources.crime?.note || "Unavailable")}</p>`}
        <p class="muted" style="font-size:12px">${esc(r.sources.crime?.note || "")}</p></div>
    </div>

    <div class="grid g2" style="margin-top:18px">
      <div class="card"><h3>🎓 Nearby public schools <span class="sub">NCES · distance only</span></h3>
        <table class="table"><thead><tr><th>School</th><th>Level*</th><th>Distance</th></tr></thead><tbody>
        ${sch.slice(0, 8).map((s) => `<tr><td>${esc(titleCase(s.name))}</td><td>${esc(s.level)}</td><td>${s.km.toFixed(1)} km</td></tr>`).join("") || '<tr><td colspan="3" class="muted">No schools found within 10 km</td></tr>'}</tbody></table>
        ${reasons(PROP.sections.schools)}
        <p class="muted" style="font-size:12px">*Level inferred from the school name. Attendance zones and quality ratings need a licensed source (e.g. GreatSchools API) in production; confirm assignment with the district.</p></div>
      <div class="card"><h3>🛒 Everyday convenience <span class="sub">OpenStreetMap</span></h3>
        <div class="tiles">${Object.entries(CONV_LABELS).map(([k, l]) => { const a = am[k] || {}; return `<div class="tile"><span class="muted">${l}</span>
          <b>${a.nearest_km != null ? a.nearest_km.toFixed(1) + " km" : "none found"}</b><small class="muted">${a.count ?? 0} within ${a.radius_km ?? "?"} km</small></div>`; }).join("")}</div>
        ${reasons(PROP.sections.convenience)}</div>
    </div>

    <div class="grid g2" style="margin-top:18px">
      <div class="card"><h3>🔇 Noise &amp; environment <span class="sub">OpenStreetMap</span></h3>${reasons(sec.quiet)}
        <div class="tiles">${Object.entries(env).map(([k, v]) => `<div class="tile"><span class="muted" style="text-transform:capitalize">${esc(k)}</span>
          <b>${v.nearest_km != null ? v.nearest_km.toFixed(1) + " km" : "—"}</b><small class="muted">searched ${v.radius_km} km</small></div>`).join("")}</div></div>
      <div class="card"><h3>🏠 Housing context <span class="sub">US Census · ${esc(hs?.release || "ACS")} · ${esc(hs?.geography || "")}</span></h3>
        ${hs ? `<div class="tiles">
          <div class="tile"><span class="muted">Median home value</span><b>${money(hs.median_home_value)}</b></div>
          <div class="tile"><span class="muted">Median gross rent</span><b>${hs.median_gross_rent ? money(hs.median_gross_rent) + "/mo" : "—"}</b></div>
          <div class="tile"><span class="muted">Owner-occupied homes</span><b>${hs.owner_occupied_pct != null ? hs.owner_occupied_pct + "%" : "—"}</b></div>
          <div class="tile"><span class="muted">Median year built</span><b>${hs.median_year_built ? Math.round(hs.median_year_built) : "—"}</b></div></div>
          <p class="muted" style="font-size:12px">Housing-stock facts only. Demographic data is intentionally excluded (Fair Housing).</p>` : '<p class="muted">Unavailable</p>'}
        <div class="callout blue noprint" style="margin-top:12px"><b>Is this a condo or in an HOA?</b> The association's finances matter as much as the home.
          <a href="#/condo" onclick="setTimeout(openUpload,350)">Run an HOA document analysis →</a></div></div>
    </div>

    <div class="card" style="margin-top:18px"><h3>Data sources</h3><table class="table"><thead><tr><th>Data</th><th>Source</th><th>Status</th><th>Retrieved</th></tr></thead><tbody>
      ${Object.entries(r.sources).map(([k, s]) => `<tr><td>${esc(SRC_LABEL[k] || k)}</td><td>${s.url ? `<a href="${safeUrl(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.source)}</a>` : esc(s.source)}</td>
        <td><span class="chip ${s.status === "ok" ? "pass" : "unknown"}">${s.status === "ok" ? "ok" : "unavailable"}</span></td><td>${esc((s.retrieved_at || "").replace("T", " "))}</td></tr>`).join("")}</tbody></table>
      <p class="muted" style="font-size:12px">Informational research from public data; not an appraisal, inspection, insurance quote or legal advice. Crime statistics are reported
        at the city/county agency level. This report does not use or describe demographic characteristics of residents (Fair Housing Act).
        Property-specific records (sale history, permits, tax) would come from licensed data in production (e.g. PropMix).</p></div>`;

  document.querySelectorAll(".prio input").forEach((el) => el.addEventListener("input", () => {
    w[el.dataset.k] = Number(el.value);
    document.querySelector(`[data-o="${el.dataset.k}"]`).textContent = PRIORITY_LABEL[w[el.dataset.k]];
    document.getElementById("fit-gauge").innerHTML = gauge(fitScore(sec, w) ?? 0, 170);
  }));
}

const RATING_ORDER = { "Very Low": 0, "Relatively Low": 1, "Relatively Moderate": 2, "Relatively High": 3, "Very High": 4 };
const RATING_COLOR = { "Very Low": "#1f9d6b", "Relatively Low": "#7cc3a3", "Relatively Moderate": "#d98a14", "Relatively High": "#e0683a", "Very High": "#d4473d" };
const CONV_LABELS = { grocery: "Grocery", pharmacy: "Pharmacy", healthcare: "Healthcare", park: "Park", transit: "Transit stop",
  dining: "Restaurants/cafés", library: "Library", fitness: "Gym/sports" };
function reasons(s) { return s && s.reasons ? `<ul class="reasons">${s.reasons.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""; }
function titleCase(s) { return String(s).toLowerCase().replace(/(^|[\s\-\/(])([a-z])/g, (m, p, c) => p + c.toUpperCase()); }
