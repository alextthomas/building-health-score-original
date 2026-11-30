/* Building Health Score - single-page dashboard (vanilla JS, no external deps). */
"use strict";

const $view = document.getElementById("view");
const COLORS = { green: "#1f9d6b", amber: "#d98a14", red: "#d4473d", navy: "#0f3d5e", teal: "#1fa98a", line: "#e3e8ef", ink3: "#7a8899" };
const BAND_LABEL = { green: "Low risk", amber: "Elevated risk", red: "High risk" };
let STATUS = { ollama: false };

/* ---------- utils ---------- */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (x, d = 0) => `${(x * 100).toFixed(d)}%`;
const safeUrl = (u) => (/^https?:\/\//i.test(String(u || "")) ? esc(u) : "#");
const money = (x) => (x == null ? "—" : "$" + Math.round(x).toLocaleString());
const bandOf = (s) => (s >= 70 ? "green" : s >= 45 ? "amber" : "red");
const riskBand = (p) => (p < 0.25 ? "green" : p < 0.5 ? "amber" : "red");

async function api(path, opts = {}) {
  const r = await fetch(path, { credentials: "same-origin", ...opts });
  if (r.status === 401) { showLogin(); throw new Error("unauthorized"); }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
  return r.json();
}

/* ---------- auth ---------- */
function showLogin() { document.getElementById("login").classList.remove("hidden"); document.getElementById("pass").focus(); }
async function doLogin(e) {
  e.preventDefault();
  const r = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ passphrase: document.getElementById("pass").value }) });
  if (r.ok) { document.getElementById("login").classList.add("hidden"); route(); }
  else document.getElementById("login-err").textContent = "Wrong passphrase";
  return false;
}

/* ---------- modal ---------- */
function openModal(html) { document.getElementById("modal-body").innerHTML = html; document.getElementById("modal").classList.remove("hidden"); }
function closeModal() { document.getElementById("modal").classList.add("hidden"); }
document.getElementById("modal").addEventListener("click", (e) => { if (e.target.id === "modal") closeModal(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(); });

/* ---------- SVG charts ---------- */
function gauge(score, size = 150) {
  const r = size / 2 - 12, c = size / 2, circ = 2 * Math.PI * r, arc = circ * 0.75;
  const val = arc * Math.max(0, Math.min(100, score)) / 100, col = COLORS[bandOf(score)];
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="Score ${score}">
    <g transform="rotate(135 ${c} ${c})">
      <circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${COLORS.line}" stroke-width="12" stroke-linecap="round" stroke-dasharray="${arc} ${circ}"/>
      <circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${col}" stroke-width="12" stroke-linecap="round" stroke-dasharray="${val} ${circ}">
        <animate attributeName="stroke-dasharray" from="0 ${circ}" to="${val} ${circ}" dur="0.9s" fill="freeze"/></circle>
    </g>
    <text x="50%" y="${c + 4}" text-anchor="middle" font-size="${size / 3.4}" font-weight="700" fill="${COLORS.navy}">${score}</text>
    <text x="50%" y="${c + size / 5.5}" text-anchor="middle" font-size="${size / 13}" fill="${COLORS.ink3}">of 100</text></svg>`;
}

function lineChart(points, { w = 420, h = 200, xLabel = "", yLabel = "", diag = false, marker = null, xFmt = (x) => x, yFmt = (y) => y, yMax = 1, xMax = null } = {}) {
  const pad = { l: 44, r: 12, t: 12, b: 36 }, iw = w - pad.l - pad.r, ih = h - pad.t - pad.b;
  const xs = points.map((p) => p.x), xmin = Math.min(...xs, 0), xmax = xMax ?? Math.max(...xs);
  const X = (x) => pad.l + ((x - xmin) / (xmax - xmin || 1)) * iw, Y = (y) => pad.t + ih - (y / yMax) * ih;
  const d = points.map((p, i) => `${i ? "L" : "M"}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join("");
  const area = `${d}L${X(points.at(-1).x)},${Y(0)}L${X(points[0].x)},${Y(0)}Z`;
  let grid = "";
  for (let i = 0; i <= 4; i++) { const yv = (yMax * i) / 4; grid += `<line x1="${pad.l}" x2="${w - pad.r}" y1="${Y(yv)}" y2="${Y(yv)}" stroke="${COLORS.line}"/><text x="${pad.l - 6}" y="${Y(yv) + 4}" font-size="10.5" text-anchor="end" fill="${COLORS.ink3}">${yFmt(yv)}</text>`; }
  for (let i = 0; i <= 4; i++) { const xv = xmin + ((xmax - xmin) * i) / 4; grid += `<text x="${X(xv)}" y="${h - pad.b + 15}" font-size="10.5" text-anchor="middle" fill="${COLORS.ink3}">${xFmt(xv)}</text>`; }
  const dg = diag ? `<line x1="${X(0)}" y1="${Y(0)}" x2="${X(xmax)}" y2="${Y(yMax)}" stroke="${COLORS.ink3}" stroke-dasharray="4 4"/>` : "";
  const mk = marker ? `<line x1="${X(marker.x)}" x2="${X(marker.x)}" y1="${pad.t}" y2="${Y(0)}" stroke="${COLORS.amber}" stroke-dasharray="3 3"/><circle cx="${X(marker.x)}" cy="${Y(marker.y)}" r="5" fill="${COLORS.amber}" stroke="#fff" stroke-width="2"/><text x="${X(marker.x) + 7}" y="${Y(marker.y) - 8}" font-size="11" fill="${COLORS.amber}" font-weight="600">${esc(marker.label || "")}</text>` : "";
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" role="img">${grid}${dg}
    <path d="${area}" fill="${COLORS.teal}" opacity=".10"/><path d="${d}" fill="none" stroke="${COLORS.navy}" stroke-width="2.4"/>
    ${points.map((p) => `<circle cx="${X(p.x)}" cy="${Y(p.y)}" r="2.6" fill="${COLORS.navy}"/>`).join("")}${mk}
    <text x="${pad.l + iw / 2}" y="${h - 4}" font-size="11" text-anchor="middle" fill="${COLORS.ink3}">${esc(xLabel)}</text>
    <text x="12" y="${pad.t + ih / 2}" font-size="11" text-anchor="middle" fill="${COLORS.ink3}" transform="rotate(-90 12 ${pad.t + ih / 2})">${esc(yLabel)}</text></svg>`;
}

function driverChart(drivers) {
  if (!drivers.length) return `<p class="muted">No strong drivers.</p>`;
  const max = Math.max(...drivers.map((d) => Math.abs(d.impact)), 0.5);
  return drivers.map((d) => {
    const w = (Math.abs(d.impact) / max) * 50, up = d.impact > 0;
    const val = Number.isInteger(d.value) ? d.value : Number(d.value).toFixed(d.value < 5 ? 2 : 0);
    return `<div style="display:grid;grid-template-columns:200px 1fr;gap:10px;align-items:center;margin:7px 0;font-size:13px">
      <div>${esc(d.label)} <span class="muted">(${esc(val)})</span></div>
      <div style="position:relative;height:16px;background:linear-gradient(90deg,transparent 49.6%,${COLORS.line} 49.6%,${COLORS.line} 50.4%,transparent 50.4%)">
        <i style="position:absolute;top:2px;height:12px;border-radius:4px;${up ? `left:50%;width:${w}%;background:${COLORS.red}` : `right:50%;width:${w}%;background:${COLORS.green}`}"></i></div></div>`;
  }).join("") + `<div style="display:grid;grid-template-columns:200px 1fr 1fr;font-size:11.5px;color:${COLORS.ink3}"><span></span><span style="text-align:right;padding-right:8px">◀ lowers risk</span><span style="padding-left:8px">raises risk ▶</span></div>
    <p class="muted" style="font-size:11.5px;margin:8px 0 0">Contributions are relative to the average building in the training portfolio (TreeSHAP).</p>`;
}

function subBars(subs) {
  return subs.map((s) => `<div class="subrow"><span>${esc(s.label)} <span class="muted" style="font-size:11.5px">${Math.round(s.weight * 100)}%</span></span>
    <div class="bar"><i style="width:${s.score}%;background:${COLORS[s.band]}"></i></div><b style="text-align:right">${s.score}</b></div>`).join("");
}

/* ---------- router ---------- */
window.addEventListener("hashchange", route);
async function route() {
  const h = location.hash || "#/";
  const sector = h.startsWith("#/property") ? "property" : h.startsWith("#/model") ? "model"
    : /^#\/(condo|b\/|analyze\/)/.test(h) ? "condo" : "home";
  document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("active", a.dataset.nav === sector));
  window.scrollTo(0, 0);
  try {
    let m;
    if ((m = h.match(/^#\/property\/analyze\/([a-z0-9-]+)/))) return viewPropertyAnalyze(m[1]);
    if ((m = h.match(/^#\/property\/([a-z0-9-]+)/))) return await viewProperty(m[1]);
    if (h.startsWith("#/property")) return await viewPropertySearch();
    if ((m = h.match(/^#\/b\/([a-z0-9-]+)/))) return await viewReport(m[1]);
    if ((m = h.match(/^#\/analyze\/([a-z0-9-]+)/))) return viewAnalyze(m[1]);
    if (h.startsWith("#/model")) return await viewModel();
    if (h.startsWith("#/condo")) return await viewPortfolio();
    return viewHome();
  } catch (e) { if (e.message !== "unauthorized") $view.innerHTML = `<div class="card"><h3>Something went wrong</h3><p>${esc(e.message)}</p></div>`; }
}

async function refreshStatus() {
  try {
    STATUS = await fetch("/api/status").then((r) => r.json());
    const el = document.getElementById("status");
    el.className = "pill " + (STATUS.ollama ? "live" : "demo");
    el.textContent = STATUS.ollama ? "● Local AI online" : "● Demo mode (cached results)";
    el.title = STATUS.ollama ? STATUS.models.join(", ") : "Ollama not reachable - showing cached analyses";
  } catch { /* ignore */ }
}

/* ---------- portfolio ---------- */
async function viewPortfolio() {
  const list = await api("/api/buildings");
  const done = list.filter((b) => b.analyzed);
  const avg = done.length ? Math.round(done.reduce((s, b) => s + b.score, 0) / done.length) : "—";
  const high = done.filter((b) => b.band === "red").length;
  const notEligible = done.filter((b) => (b.fannie || "").startsWith("Not eligible")).length;
  $view.innerHTML = `
    <div class="page-head"><div><div class="kicker">Lender condo review queue</div><h1>Portfolio</h1>
      <p class="muted" style="margin:4px 0 0">AI reads each association's document package, verifies every fact against its source page, inspects photos, and forecasts special-assessment risk.</p></div></div>
    <div class="stats">
      <div class="stat"><span class="muted">Buildings</span><b>${list.length}</b></div>
      <div class="stat"><span class="muted">Average score</span><b>${avg}</b></div>
      <div class="stat"><span class="muted">High risk</span><b style="color:${COLORS.red}">${high}</b></div>
      <div class="stat"><span class="muted">Not Fannie-eligible as submitted</span><b style="color:${COLORS.amber}">${notEligible}</b></div>
    </div>
    <div class="bcards">${list.map(cardHTML).join("")}
      <div class="card addcard" onclick="openUpload()"><span class="plus">+</span><b>Add a building</b><span class="muted">Upload an HOA document package</span></div>
    </div>`;
}

function cardHTML(b) {
  if (!b.analyzed) return `<div class="card bcard"><div class="top"><div><h2>${esc(b.short)}</h2><div class="muted">${esc(b.address)}</div></div></div>
    <p class="muted">${b.documents} documents · ${b.photos} photos · not analyzed yet</p>
    <div class="actions"><a class="btn primary" href="#/analyze/${b.id}">Analyze with AI</a></div></div>`;
  return `<div class="card bcard">
    <div class="top">${gauge(b.score, 92)}<div><h2>${esc(b.short)}</h2><div class="muted" style="font-size:13px">${esc(b.address)}</div>
      <span class="chip ${b.band}" style="margin-top:6px">${BAND_LABEL[b.band]}</span></div></div>
    <div class="meta">
      <div><span class="muted">Special assessment (3 yr)</span><b style="color:${COLORS[riskBand(b.sa_probability)]}">${pct(b.sa_probability)}</b></div>
      <div><span class="muted">High-severity flags</span><b>${b.flags}</b></div>
      <div style="grid-column:span 2"><span class="muted">Fannie Mae review</span><b style="font-size:13.5px">${esc(b.fannie)}</b></div>
    </div>
    <div class="actions"><a class="btn primary" href="#/b/${b.id}">Open report</a><a class="btn" href="#/analyze/${b.id}">Re-run analysis</a></div></div>`;
}

function openUpload() {
  openModal(`<h2>Add a building</h2><p class="muted">Upload the association's document package (budget, reserve study, minutes, insurance, engineering reports) and optional photos.</p>
    <form class="form" id="upform">
      <label>Association name<input name="name" required maxlength="120" placeholder="e.g. Ocean Crest Condominium Association"/></label>
      <div class="grid g2"><label>Address<input name="address" maxlength="200"/></label><label>State<input name="state" maxlength="2" placeholder="FL"/></label></div>
      <label style="display:flex;gap:8px;align-items:center;font-weight:500"><input type="checkbox" name="coastal" value="true" style="width:auto"/> Coastal location</label>
      <label>Documents (PDF)<input type="file" name="files" accept="application/pdf" multiple required/></label>
      <label>Photos (optional)<input type="file" name="photos" accept="image/*" multiple/></label>
      <button class="btn primary" type="submit">Upload &amp; analyze</button><p class="err" id="uperr"></p></form>`);
  document.getElementById("upform").onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    if (!fd.get("coastal")) fd.set("coastal", "false");
    try { const r = await api("/api/buildings", { method: "POST", body: fd }); closeModal(); location.hash = `#/analyze/${r.id}`; }
    catch (err) { document.getElementById("uperr").textContent = err.message; }
  };
}

/* ---------- analyze (live SSE) ---------- */
function viewAnalyze(id) {
  $view.innerHTML = `<div class="page-head"><div><div class="kicker">AI analysis</div><h1 id="an-title">Analyzing…</h1></div>
      <a class="btn" href="#/condo">Back to portfolio</a></div>
    <div class="grid g2"><div class="card"><h3>Pipeline <span class="sub" id="an-mode"></span></h3>
      <div class="progress"><i id="an-bar" style="width:3%"></i></div><ul class="steps" id="an-steps"></ul></div>
      <div class="card"><h3>What's happening</h3>
        <p><b>1 · Document AI.</b> A local LLM (Qwen 2.5 32B) reads every page and extracts reserves, budget, insurance, litigation, engineering findings and special assessments.</p>
        <p><b>2 · Citation verification.</b> Every extracted fact must quote its source page. The quote is checked against the PDF text; anything unverifiable is excluded from scoring.</p>
        <p><b>3 · Vision.</b> A local vision model rates roof &amp; facade condition from photos.</p>
        <p><b>4 · Forecast.</b> A gradient-boosted model estimates the probability of a special assessment &gt; $5k/unit within 3 years, with explanations.</p>
        <p><b>5 · Rules &amp; score.</b> Fannie Mae condo checks (incl. the 15% reserve rule effective Jan 4, 2027) and the 0–100 Building Health Score.</p></div></div>`;
  api("/api/buildings").then((l) => { const b = l.find((x) => x.id === id); if (b) document.getElementById("an-title").textContent = b.short; });
  const steps = document.getElementById("an-steps"), bar = document.getElementById("an-bar");
  const order = ["read", "extract", "verify", "vision", "forecast", "score", "summary", "complete"];
  let current = null;
  const es = new EventSource(`/api/buildings/${id}/analyze`);
  es.onmessage = (m) => {
    const e = JSON.parse(m.data);
    if (e.demo) document.getElementById("an-mode").textContent = "demo mode · replaying cached run";
    const running = e.status === "running", dotHTML = (st) => `<span class="dot ${st === "running" ? "run" : st === "error" ? "err" : ""}">${st === "running" ? "" : st === "error" ? "!" : "✓"}</span>`;
    if (current && current.dataset.step === e.step && !running) {
      // the result of the in-flight row replaces it (one row per document)
      current.innerHTML = `${dotHTML(e.status)}<span class="k">${esc(e.step)}</span><span>${esc(e.message)}</span>`;
      current = null;
    } else {
      if (current) { const d = current.querySelector(".dot"); d.className = "dot"; d.textContent = "✓"; }
      const li = document.createElement("li");
      li.dataset.step = e.step;
      li.innerHTML = `${dotHTML(e.status)}<span class="k">${esc(e.step)}</span><span>${esc(e.message)}</span>`;
      steps.appendChild(li); current = running ? li : null;
    }
    const idx = order.indexOf(e.step), sub = e.progress ? e.progress / order.length : 0;
    bar.style.width = `${Math.max(3, ((idx + (e.status === "done" ? 1 : 0)) / order.length + sub) * 100)}%`;
    if (e.step === "complete") { es.close(); bar.style.width = "100%"; setTimeout(() => (location.hash = `#/b/${id}`), 900); }
    if (e.step === "error") es.close();
  };
  es.onerror = () => {
    es.close();
    if (!steps.children.length) api("/api/buildings").catch(() => {}); // surfaces the login if the session expired
  };
}

/* ---------- report ---------- */
let CUR = null;
async function viewReport(id) {
  const r = await api(`/api/buildings/${id}`);
  CUR = r;
  const sa = r.special_assessment, sc = r.score, v = r.verification, f = r.facts;
  const fv = (k) => (f[k] && f[k].verified ? f[k].value : null);
  const contribPct = r.features.reserve_contrib_pct;
  const summary = esc(r.summary).replace(/\[([^\]]+?) p\.(\d+)\]/g, '<span class="cite">$1 p.$2</span>');
  $view.innerHTML = `
    <div class="page-head noprint"><a class="btn" href="#/condo">← Portfolio</a>
      <div style="display:flex;gap:8px"><a class="btn" href="#/analyze/${r.id}">Re-run analysis</a><button class="btn" onclick="window.print()">Print / PDF</button></div></div>
    <div class="card hero">
      <div>${gauge(sc.overall, 170)}</div>
      <div><div class="kicker">Building Health Score · condo project risk report</div><h1>${esc(r.name)}</h1><div class="muted">${esc(r.address)}</div>
        <div style="display:flex;gap:8px;align-items:center;margin-top:8px"><span class="chip ${sc.band}">${BAND_LABEL[sc.band]}</span>
          <span class="verified">✔ ${v.facts_verified}/${v.facts_total} facts citation-verified</span></div>
        <div class="facts">
          <div class="fact"><span class="muted">Special assessment risk (3 yr)</span><b style="color:${COLORS[riskBand(sa.probability)]}">${pct(sa.probability)}</b></div>
          <div class="fact"><span class="muted">Percent funded</span><b>${r.features.pct_funded.toFixed(0)}%</b></div>
          <div class="fact"><span class="muted">Reserve contribution</span><b>${contribPct.toFixed(1)}% <span class="muted" style="font-size:12px">of assessments</span></b></div>
          <div class="fact"><span class="muted">Fannie Mae</span><b style="font-size:14px">${esc(r.fannie.summary)}</b></div>
        </div></div>
      <div class="muted" style="font-size:12px;text-align:right">Analyzed ${esc(r.analyzed_at.replace("T", " "))}<br/>${esc(r.models.text)}${r.models.vision ? " · " + esc(r.models.vision) : ""}<br/>${r.elapsed_s}s</div>
    </div>

    <div class="grid g2" style="margin-top:18px">
      <div class="card"><h3>Executive summary <span class="sub">AI-written from verified facts only</span></h3><p class="summary">${summary}</p></div>
      <div class="card"><h3>Score breakdown</h3>${subBars(sc.subscores)}
        <p class="muted" style="font-size:12.5px;margin-top:12px">Overall = 75% weighted sub-scores + 25% (1 − special-assessment probability).</p></div>
    </div>

    <div class="grid g2" style="margin-top:18px">
      <div class="card"><h3>Why the model says ${pct(sa.probability)} <span class="sub">per-feature contributions (log-odds)</span></h3>${driverChart(sa.drivers)}</div>
      <div class="card"><h3>What-if: board actions <span class="sub">live model re-score</span></h3>
        <div class="slider"><span>Percent funded</span><input type="range" min="5" max="120" value="${Math.round(r.features.pct_funded)}" data-k="pct_funded"/><b data-o="pct_funded">${Math.round(r.features.pct_funded)}%</b></div>
        <div class="slider"><span>Reserve contribution %</span><input type="range" min="1" max="30" step="0.5" value="${contribPct.toFixed(1)}" data-k="reserve_contrib_pct"/><b data-o="reserve_contrib_pct">${contribPct.toFixed(1)}%</b></div>
        <div class="slider"><span>Contribution vs. study</span><input type="range" min="0.1" max="1.5" step="0.01" value="${r.features.contrib_vs_recommended.toFixed(2)}" data-k="contrib_vs_recommended"/><b data-o="contrib_vs_recommended">${pct(r.features.contrib_vs_recommended)}</b></div>
        <div class="slider"><span>Structural issue resolved</span><input type="range" min="0" max="1" step="1" value="${1 - r.features.structural_finding}" data-k="structural_resolved"/><b data-o="structural_resolved">${r.features.structural_finding ? "No" : "Yes"}</b></div>
        <div style="display:flex;gap:28px;margin-top:14px;align-items:flex-end">
          <div><span class="muted">Special assessment risk</span><div class="big-num" id="wi-p">${pct(sa.probability)}</div><span class="delta" id="wi-pd"></span></div>
          <div><span class="muted">Health score</span><div class="big-num" id="wi-s">${sc.overall}</div><span class="delta" id="wi-sd"></span></div>
          <button class="btn small noprint" onclick="route()" style="margin-left:auto">Reset</button></div></div>
    </div>

    <div class="card" style="margin-top:18px"><h3>Fannie Mae condo project review <span class="sub">deterministic rules · 15% reserve minimum effective Jan 4, 2027</span></h3>
      <table class="table"><thead><tr><th>Check</th><th>Status</th><th>Detail</th><th>Source</th></tr></thead><tbody>
      ${r.fannie.results.map((x) => `<tr><td>${esc(x.rule)}${x.effective ? ` <span class="chip neutral">from ${esc(x.effective)}</span>` : ""}</td>
        <td><span class="chip ${x.status}">${esc(x.status)}</span></td><td>${esc(x.detail)}</td><td>${citeBtn(x.citation)}</td></tr>`).join("")}
      </tbody></table></div>

    <div class="grid g2" style="margin-top:18px">
      <div class="card"><h3>Red flags <span class="sub">every flag links to its source page</span></h3>
        ${r.red_flags.filter((x) => x.verified).map((x) => `<div class="flag"><span class="chip ${esc(x.severity)}">${esc(x.severity)}</span>
          <div><b>${esc(x.title)}</b><span>${esc(x.detail)}</span><div class="q">“${esc(x.quote)}”</div></div>${citeBtn(x)}</div>`).join("") || '<p class="muted">No verified red flags.</p>'}
        ${r.red_flags.some((x) => !x.verified) ? `<p class="muted" style="font-size:12px">${r.red_flags.filter((x) => !x.verified).length} additional AI flag(s) excluded because their quotes could not be verified against the documents.</p>` : ""}</div>
      <div class="card"><h3>Key facts extracted <span class="sub">value · source · verification</span></h3>
        <table class="table"><tbody>${factRows(f)}</tbody></table></div>
    </div>

    <div class="grid g2" style="margin-top:18px">
      <div class="card"><h3>Special-assessment risk vs. reserve funding <span class="sub">model sensitivity</span></h3>
        ${lineChart(sa.sensitivity_pct_funded.map((p) => ({ x: p.x, y: p.p })), { xLabel: "Percent funded", yLabel: "P(special assessment)", yFmt: (y) => pct(y), xFmt: (x) => `${Math.round(x)}%`,
          marker: { x: Math.min(100, r.features.pct_funded), y: sa.probability, label: "this building" } })}</div>
      <div class="card"><h3>Climate exposure <span class="sub">composite ${r.climate.composite}</span></h3>
        ${Object.entries(r.climate.perils).map(([k, val]) => `<div class="subrow"><span style="text-transform:capitalize">${esc(k)}</span><div class="bar"><i style="width:${val}%;background:${COLORS[val >= 66 ? "red" : val >= 33 ? "amber" : "green"]}"></i></div><b style="text-align:right">${val}</b></div>`).join("")}
        <p class="muted" style="font-size:12px">${esc(r.climate.source)}</p></div>
    </div>

    ${r.vision ? `<div class="card" style="margin-top:18px"><h3>Photo inspection <span class="sub">roof ${r.vision.roof_condition ?? "—"}/5 · facade ${r.vision.facade_condition ?? "—"}/5</span></h3>
      <div class="photos">${r.vision.photos.map((p) => `<div class="photo"><img src="/api/buildings/${r.id}/photo/${encodeURIComponent(p.photo)}" alt="${esc(p.photo)}"/>
        <div><b style="text-transform:capitalize">${esc(p.view || "")}</b> · roof ${p.roof_condition ?? "—"} · facade ${p.facade_condition ?? "—"}<br/><span class="muted">${(p.observations || []).map(esc).join("; ")}</span>
        ${p.credit ? `<br/><span class="muted" style="font-size:10.5px">Photo: <a href="${safeUrl(p.credit.source_url)}" target="_blank" rel="noopener noreferrer">“${esc(p.credit.title)}”</a> by ${esc(p.credit.creator || "unknown")}, <a href="${safeUrl(p.credit.license_url)}" target="_blank" rel="noopener noreferrer">${esc(p.credit.license)}</a> · illustrative</span>` : ""}</div></div>`).join("")}</div></div>`
      : `<div class="card" style="margin-top:18px"><h3>Photo inspection</h3><p class="muted">No photos supplied - neutral condition (3/5) assumed for roof and facade.</p></div>`}

    <div class="card noprint" style="margin-top:18px"><h3>Ask the documents <span class="sub">local retrieval + LLM, answers cite pages</span></h3>
      <form class="ask" onsubmit="return askDocs(event)"><input id="q" placeholder="e.g. Has the board discussed a special assessment? How much per unit?"/><button class="btn primary">Ask</button></form>
      <div id="ans"></div></div>

    <div class="card" style="margin-top:18px"><h3>Documents reviewed</h3><table class="table"><thead><tr><th>Document</th><th>Type</th><th>Pages</th><th>Facts (verified)</th></tr></thead><tbody>
      ${r.documents.map((d) => `<tr><td>${esc(d.doc)}</td><td>${esc(d.document_type.replace("_", " "))}</td><td>${d.pages}</td><td>${d.facts} (${d.verified})</td></tr>`).join("")}</tbody></table></div>`;

  document.querySelectorAll(".slider input").forEach((el) => el.addEventListener("input", whatIf));
}

function citeBtn(c) {
  if (!c || !c.doc) return "";
  return `<button class="src" data-doc="${esc(c.doc)}" data-page="${c.page}" data-q="${esc(c.quote || "")}" onclick="showSource(this)">${esc(c.doc)} p.${c.page}</button>`;
}

const FACT_LABELS = {
  year_built: "Year built", stories: "Stories", units: "Units", annual_assessment_income: "Annual assessment income",
  annual_reserve_contribution: "Annual reserve contribution", recommended_reserve_contribution: "Recommended contribution (study)",
  reserve_balance: "Reserve balance", fully_funded_balance: "Fully funded balance", percent_funded: "Percent funded",
  reserve_study_date: "Reserve study date", reserve_study_independent: "Independent preparer", insurance_premium_current: "Insurance premium",
  insurance_premium_prior: "Prior premium", insurance_nonrenewal_or_surplus: "Non-renewal / surplus lines", insurance_deductible: "Deductible",
  structural_concern: "Structural concern", major_repair_cost: "Major repair cost", litigation: "Active litigation",
  special_assessment_discussed: "Special assessment discussed", special_assessment_per_unit: "Special assessment / unit",
  prior_special_assessment_5y: "Special assessment in last 5 yrs", deferred_maintenance: "Deferred projects",
};
const MONEY_FIELDS = new Set(["annual_assessment_income", "annual_reserve_contribution", "recommended_reserve_contribution", "reserve_balance",
  "fully_funded_balance", "insurance_premium_current", "insurance_premium_prior", "major_repair_cost", "special_assessment_per_unit"]);

function fmtFact(k, v) {
  if (v === true) return "Yes"; if (v === false) return "No";
  if (Array.isArray(v)) return v.map(esc).join("; ");
  if (MONEY_FIELDS.has(k)) return money(v);
  if (k === "percent_funded") return `${Math.round(v <= 1.5 ? v * 100 : v)}%`;
  return esc(v);
}
function factRows(f) {
  return Object.keys(FACT_LABELS).filter((k) => f[k]).map((k) => `<tr><td>${FACT_LABELS[k]}</td><td><b>${fmtFact(k, f[k].value)}</b></td>
    <td>${f[k].verified ? citeBtn(f[k]) : '<span class="chip unknown">unverified</span>'}</td></tr>`).join("");
}

function showSource(btn) {
  const { doc, page, q } = btn.dataset;
  openModal(`<div class="kicker">Source document</div><h2>${esc(doc)} · page ${esc(page)}</h2>
    ${q ? `<p class="q" style="margin:8px 0 0;font-style:italic">“${esc(q)}”</p>` : ""}
    <img class="page" alt="page" src="/api/buildings/${CUR.id}/page?doc=${encodeURIComponent(doc)}&page=${page}&q=${encodeURIComponent(q)}"/>`);
}

let wiTimer = null;
function whatIf() {
  document.querySelectorAll(".slider input").forEach((el) => {
    const k = el.dataset.k, o = document.querySelector(`[data-o="${k}"]`), v = Number(el.value);
    o.textContent = k === "contrib_vs_recommended" ? pct(v) : k === "structural_resolved" ? (v ? "Yes" : "No") : k === "pct_funded" ? `${v}%` : `${v.toFixed(1)}%`;
  });
  clearTimeout(wiTimer);
  wiTimer = setTimeout(async () => {
    const ov = {};
    document.querySelectorAll(".slider input").forEach((el) => {
      if (el.dataset.k === "structural_resolved") ov.structural_finding = 1 - Number(el.value); else ov[el.dataset.k] = Number(el.value);
    });
    const r = await api(`/api/buildings/${CUR.id}/whatif`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ overrides: ov }) });
    const p0 = CUR.special_assessment.probability, s0 = CUR.score.overall, p = r.special_assessment.probability, s = r.score.overall;
    const pe = document.getElementById("wi-p"); pe.textContent = pct(p); pe.style.color = COLORS[riskBand(p)];
    const se = document.getElementById("wi-s"); se.textContent = s; se.style.color = COLORS[bandOf(s)];
    const pd = document.getElementById("wi-pd"); pd.textContent = `${p >= p0 ? "▲" : "▼"} ${Math.abs((p - p0) * 100).toFixed(0)} pts`; pd.className = "delta " + (p > p0 ? "up" : "down");
    const sd = document.getElementById("wi-sd"); sd.textContent = `${s >= s0 ? "▲" : "▼"} ${Math.abs(s - s0)}`; sd.className = "delta " + (s >= s0 ? "down" : "up");
  }, 120);
}

async function askDocs(e) {
  e.preventDefault();
  const q = document.getElementById("q").value.trim(); if (!q) return false;
  const out = document.getElementById("ans"); out.innerHTML = `<div class="answer muted">Searching the document package…</div>`;
  try {
    const r = await api(`/api/buildings/${CUR.id}/ask`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question: q }) });
    out.innerHTML = `<div class="answer">${esc(r.answer).replace(/\[([^\]]+?) p\.(\d+)\]/g, '<span class="cite">$1 p.$2</span>')}</div>`;
  } catch (err) { out.innerHTML = `<div class="answer">${esc(err.message)}</div>`; }
  return false;
}

/* ---------- model card ---------- */
async function viewModel() {
  const m = await api("/api/model-card");
  const mt = m.metrics;
  const bars = [["Rule: % funded only", mt.auc_rule_pct_funded_only], ["Logistic regression", mt.auc_logistic_regression],
    ["Our model (LightGBM)", mt.auc], ["Theoretical ceiling", mt.auc_oracle_true_probability]];
  const maxShare = Math.max(...m.importance.map((d) => d.share));
  $view.innerHTML = `
    <div class="page-head"><div><div class="kicker">Transparency</div><h1>Model card · special-assessment forecast</h1>
      <p class="muted" style="margin:4px 0 0">${esc(m.target)} · ${esc(m.model)}</p></div></div>
    <div class="card" style="background:var(--amber-bg);border-color:#f1dcb4;margin-bottom:18px"><b>Data note.</b> ${esc(m.data)}. The synthetic portfolio (${(m.n_train + m.n_test).toLocaleString()} buildings) is calibrated to public statistics (e.g. 74% of associations &lt;70% funded) with a documented ground-truth simulation; with a lender or insurer data partner the same pipeline retrains on real outcomes.</div>
    <div class="stats">
      <div class="stat"><span class="muted">ROC AUC (held-out)</span><b>${mt.auc.toFixed(3)}</b></div>
      <div class="stat"><span class="muted">Brier score</span><b>${mt.brier.toFixed(3)}</b></div>
      <div class="stat"><span class="muted">Base rate</span><b>${pct(m.base_rate)}</b></div>
      <div class="stat"><span class="muted">Train / test</span><b>${m.n_train.toLocaleString()} / ${m.n_test.toLocaleString()}</b></div>
    </div>
    <div class="grid g2">
      <div class="card"><h3>Discrimination vs. baselines <span class="sub">ROC AUC</span></h3>
        ${bars.map(([l, v]) => `<div class="subrow" style="grid-template-columns:190px 1fr 48px"><span>${l}</span><div class="bar"><i style="width:${((v - 0.5) / 0.5) * 100}%;background:${l.startsWith("Our") ? COLORS.navy : "#9fb1c4"}"></i></div><b>${v.toFixed(3)}</b></div>`).join("")}
        <p class="muted" style="font-size:12.5px">Bars start at AUC 0.5 (random). The ceiling is the best possible score given the simulation's irreducible noise.</p></div>
      <div class="card"><h3>ROC curve</h3>${lineChart(m.roc.map((p) => ({ x: p.fpr, y: p.tpr })), { xLabel: "False positive rate", yLabel: "True positive rate", diag: true, xFmt: (x) => x.toFixed(2), yFmt: (y) => y.toFixed(2), xMax: 1 })}</div>
      <div class="card"><h3>Calibration <span class="sub">predicted vs. observed</span></h3>${lineChart(m.calibration.map((p) => ({ x: p.predicted, y: p.observed })), { xLabel: "Predicted probability", yLabel: "Observed frequency", diag: true, xFmt: (x) => pct(x), yFmt: (y) => pct(y), xMax: 1 })}</div>
      <div class="card"><h3>Feature importance <span class="sub">share of total gain</span></h3>
        ${m.importance.map((d) => `<div class="subrow" style="grid-template-columns:230px 1fr 46px"><span>${esc(d.label)}</span><div class="bar"><i style="width:${(d.share / maxShare) * 100}%;background:${COLORS.teal}"></i></div><b>${pct(d.share, 1)}</b></div>`).join("")}</div>
    </div>`;
}

/* ---------- boot ---------- */
(async function boot() {
  await refreshStatus();
  setInterval(refreshStatus, 15000);
  route();
})();

