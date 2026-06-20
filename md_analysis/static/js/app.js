/* MD Analysis Pipeline — frontend logic */

const MODULE_DESCRIPTIONS = {
  rmsd:           "Backbone RMSD over time",
  rmsf:           "Root mean square fluctuation per residue",
  rg:             "Protein compactness over time",
  fel:            "RMSD vs Rg free energy surface",
  sasa:           "Solvent accessible surface area",
  bfactor:        "Per-residue B-factor from RMSF",
  binding_energy: "Protein-ligand interaction energy (proxy)",
  pldist:         "Minimum atom-atom distance over time",
  ligand_rmsd:    "Ligand pose stability in binding pocket",
  hbond:          "Protein-ligand H-bond count (geometry-based, no charges needed)",
  ifp:            "Per-residue contact types across trajectory",
  lig_diagram:    "2D ligand-residue interaction maps, split by interaction type",
  res_distance:   "Min distance: one specific residue vs ligand",
  res_interact:   "All residues contacting ligand within cutoff",
};

const MODULE_GROUPS = {
  protein:  ["rmsd", "rmsf", "rg", "fel", "sasa", "bfactor"],
  ligand:   ["binding_energy", "pldist", "ligand_rmsd", "hbond", "ifp", "lig_diagram"],
  residue:  ["res_distance", "res_interact"],
};
const DEFAULT_ON = new Set(["rmsd", "rmsf", "rg", "fel", "pldist", "ligand_rmsd", "hbond"]);

const FORMAT_LABELS = { pdb: "PDB", gro: "GRO", tpr: "TPR", xtc: "XTC", trr: "TRR", dcd: "DCD" };

const DIAGRAM_CATEGORY_KEYS = {
  plot_electrostatic: "Electrostatic (H-bond + Salt bridge)",
  plot_hydrophobic:   "Hydrophobic",
  plot_aromatic:      "Aromatic (π–π stack + Cation–π)",
  plot_vdw:           "Van der Waals",
};

const state = {
  sessionId: null, topoFilename: null, trajFilename: null,
  jobId: null, pollTimer: null,
};

/* ── Build the requirement tables for each module group ──────────────────── */
function buildModuleTables() {
  const tables = {
    protein: document.getElementById("tableProtein"),
    ligand:  document.getElementById("tableLigand"),
    residue: document.getElementById("tableResidue"),
  };

  Object.entries(MODULE_GROUPS).forEach(([group, keys]) => {
    const table = tables[group];
    const thead = document.createElement("thead");
    thead.innerHTML = `<tr>
      <th class="col-check"></th>
      <th>Analysis</th>
      <th>Topology input</th>
      <th>Trajectory input</th>
    </tr>`;
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    keys.forEach(key => {
      if (!window.MODULE_LABELS[key]) return;
      const label = window.MODULE_LABELS[key];
      const isNew = window.NEW_MODULES.includes(key);
      const req = window.MODULE_REQUIREMENTS[key] || {};
      const topoFormats = req.topology || ["pdb", "gro", "tpr"];
      const trajFormats = req.trajectory || ["xtc", "trr", "dcd"];
      const note = req.note || "";

      const topoPills = topoFormats.map(f => {
        const reqClass = (f === "tpr" && key === "binding_energy") ? " tpr-req" : "";
        return `<span class="file-pill${reqClass}">${FORMAT_LABELS[f] || f.toUpperCase()}</span>`;
      }).join("");
      const trajPills = trajFormats.map(f =>
        `<span class="file-pill">${FORMAT_LABELS[f] || f.toUpperCase()}</span>`
      ).join("");

      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td class="col-check"><input type="checkbox" data-key="${key}" data-group="${group}" ${DEFAULT_ON.has(key) ? "checked" : ""}></td>
        <td>
          <div class="mod-name">${label}${isNew ? ' <span class="badge-new">NEW</span>' : ""}</div>
          <div class="mod-desc">${MODULE_DESCRIPTIONS[key] || ""}</div>
        </td>
        <td>${topoPills}${note ? `<div class="file-note">${note}</div>` : ""}</td>
        <td>${trajPills}</td>
      `;
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
  });

  document.querySelectorAll(".module-table")
    .forEach(t => t.addEventListener("change", () => { checkWarnings(); updateRunButton(); }));
}

function getSelected() {
  return Array.from(document.querySelectorAll(".module-table input[type=checkbox]:checked"))
    .map(cb => cb.dataset.key);
}

function checkWarnings() {
  const ligand = document.getElementById("ligandSel").value.trim();
  const resName = document.getElementById("resName").value.trim();
  const resId   = document.getElementById("resId").value.trim();
  const selected = getSelected();
  const needsLig = selected.some(k => MODULE_GROUPS.ligand.includes(k) || MODULE_GROUPS.residue.includes(k));
  const needsRes = selected.includes("res_distance");
  document.getElementById("ligandWarning").style.display = (needsLig && !ligand) ? "flex" : "none";
  document.getElementById("resWarning").style.display = (needsRes && (!resName || !resId || resId === "0")) ? "flex" : "none";

  // Output folder live preview
  const folderInput = document.getElementById("outputFolder").value.trim();
  const banner = document.getElementById("outputFolderBanner");
  if (folderInput) {
    document.getElementById("outputFolderDisplay").textContent = sanitizeFolderPreview(folderInput);
    banner.style.display = "flex";
  } else {
    banner.style.display = "none";
  }
}

function sanitizeFolderPreview(name) {
  return name.replace(/[^A-Za-z0-9_\-]+/g, "_").replace(/^_+|_+$/g, "") || "(auto-generated name)";
}

function updateRunButton() {
  document.getElementById("runBtn").disabled = !state.sessionId || getSelected().length === 0;
}

function setupUploadZone(zoneId, inputId, filenameId) {
  const zone = document.getElementById(zoneId);
  const input = document.getElementById(inputId);
  const fnEl = document.getElementById(filenameId);
  input.addEventListener("change", () => {
    if (!input.files.length) return;
    fnEl.textContent = input.files[0].name;
    zone.classList.add("has-file");
    maybeUpload();
  });
  zone.addEventListener("dragover", e => { e.preventDefault(); zone.style.background = "#ddf3e7"; });
  zone.addEventListener("dragleave", () => { zone.style.background = ""; });
  zone.addEventListener("drop", e => {
    e.preventDefault();
    if (e.dataTransfer.files.length) { input.files = e.dataTransfer.files; input.dispatchEvent(new Event("change")); }
  });
}

async function maybeUpload() {
  const ti = document.getElementById("topoInput");
  const xi = document.getElementById("trajInput");
  if (!ti.files.length || !xi.files.length) return;
  const fd = new FormData();
  fd.append("topology", ti.files[0]);
  fd.append("trajectory", xi.files[0]);
  try {
    const r = await fetch("/api/upload", { method: "POST", body: fd });
    const d = await r.json();
    if (!r.ok) { alert(d.error || "Upload failed"); return; }
    state.sessionId    = d.session_id;
    state.topoFilename = d.topology_filename;
    state.trajFilename = d.trajectory_filename;

    // Pre-fill output folder with a sensible default based on the topology filename
    const folderField = document.getElementById("outputFolder");
    if (!folderField.value.trim()) {
      const base = d.topology_filename.replace(/\.[^.]+$/, "");
      folderField.value = `${base}_results`;
      checkWarnings();
    }
    updateRunButton();
  } catch (e) { alert("Upload failed: " + e); }
}

async function runAnalysis() {
  const modules = getSelected();
  if (!state.sessionId || !modules.length) return;
  const payload = {
    session_id: state.sessionId,
    topology_filename: state.topoFilename,
    trajectory_filename: state.trajFilename,
    analyses: modules,
    protein_selection: document.getElementById("proteinSel").value.trim() || "protein",
    ligand_selection: document.getElementById("ligandSel").value.trim(),
    timestep_ps: parseFloat(document.getElementById("timestepOverride").value) || 0,
    temperature_K: parseFloat(document.getElementById("temperatureK").value) || 300,
    frame_start: parseInt(document.getElementById("frameStart").value) || 0,
    frame_end:   parseInt(document.getElementById("frameEnd").value) || 0,
    stride:      parseInt(document.getElementById("strideInput").value) || 1,
    res_name: document.getElementById("resName").value.trim(),
    res_id:   parseInt(document.getElementById("resId").value) || 0,
    cutoff_distance: parseFloat(document.getElementById("cutoffDistance").value) || 3.5,
    lig_min_freq: parseFloat(document.getElementById("ligMinFreq").value) || 10,
    output_folder: document.getElementById("outputFolder").value.trim(),
  };
  document.getElementById("runBtn").disabled = true;
  document.getElementById("runBtn").textContent = "⏳ Running...";
  document.getElementById("progressCard").style.display = "block";
  document.getElementById("resultsSection").style.display = "none";
  setProgress(0, "Starting analysis...");
  try {
    const r = await fetch("/api/run", {
      method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify(payload)
    });
    const d = await r.json();
    if (!r.ok) { alert(d.error || "Failed to start analysis"); resetBtn(); return; }
    state.jobId = d.job_id;
    if (d.output_folder) {
      document.getElementById("outputFolderDisplay").textContent = d.output_folder;
      document.getElementById("outputFolderBanner").style.display = "flex";
    }
    pollStatus();
  } catch (e) { alert("Error: " + e); resetBtn(); }
}

function resetBtn() {
  const btn = document.getElementById("runBtn");
  btn.disabled = false; btn.textContent = "▶ Run Analysis";
}
function setProgress(pct, msg, meta) {
  document.getElementById("progressFill").style.width = pct + "%";
  document.getElementById("progressPct").textContent = pct + "%";
  document.getElementById("progressStatus").textContent = msg;
  if (meta) {
    document.getElementById("progressMeta").innerHTML =
      Object.entries(meta).map(([k,v]) => `<span><b>${v}</b> ${k}</span>`).join("");
  }
}

async function pollStatus() {
  if (!state.jobId) return;
  try {
    const r = await fetch(`/api/status/${state.jobId}`);
    const d = await r.json();
    if (d.status === "error") { setProgress(100, "❌ " + (d.error || "Failed")); resetBtn(); return; }
    setProgress(d.progress || 0, d.message || "Running...", buildMeta(d));
    if (d.output_folder) {
      document.getElementById("outputFolderDisplay").textContent = d.output_folder;
      document.getElementById("outputFolderBanner").style.display = "flex";
    }
    if (d.status === "done") {
      setProgress(100, "✅ Analysis complete!");
      renderResults(d.results);
      resetBtn();
      document.getElementById("resultsSection").style.display = "block";
      document.getElementById("resultsSection").scrollIntoView({ behavior: "smooth" });
      return;
    }
    state.pollTimer = setTimeout(pollStatus, 900);
  } catch { state.pollTimer = setTimeout(pollStatus, 1500); }
}

function buildMeta(data) {
  const m = {};
  if (data.meta) {
    if (data.meta.n_frames) m["Frames"] = data.meta.n_frames;
    if (data.meta.dt_ps)    m["Timestep (ps)"] = data.meta.dt_ps;
    if (data.meta.n_frames && data.meta.dt_ps)
      m["Total Time (ns)"] = ((data.meta.n_frames * data.meta.dt_ps)/1000).toFixed(2);
    if (data.meta.protein_atoms) m["Protein Atoms"] = data.meta.protein_atoms;
    if (data.meta.ligand_atoms)  m["Ligand Atoms"]  = data.meta.ligand_atoms;
  }
  return m;
}

function fmtKey(k) {
  return k.replace(/_/g," ").replace(/\b\w/g,c=>c.toUpperCase())
          .replace(/\bA\b/,"(Å)").replace(/Pct/i,"%");
}

/* ── Render results, with special multi-plot handling for lig_diagram ──────── */
function renderResults(results) {
  const grid = document.getElementById("resultsGrid");
  grid.innerHTML = "";

  Object.entries(results).forEach(([key, res]) => {
    const label = window.MODULE_LABELS[key] || key;
    const isNew = window.NEW_MODULES.includes(key);

    if (key === "lig_diagram" && !res.error) {
      renderLigDiagramCards(grid, res, label, isNew);
      return;
    }

    const wide = ["res_interact", "ifp"].includes(key);
    const card  = document.createElement("div");
    card.className = "result-card" + (wide ? " wide" : "");
    let body = "";
    if (res.error) {
      body = `<div class="result-error">⚠ ${res.error}</div>`;
    } else {
      if (res.plot) body += `<img src="${res.plot}" alt="${label}">`;
      if (res.plot_bar) body += `<img src="${res.plot_bar}" alt="${label} breakdown">`;
      const scalars = Object.entries(res).filter(([k,v]) =>
        !["plot","plot_bar","data","note"].includes(k) && typeof v !== "object");
      if (scalars.length) body += `<div class="result-stats">`
        + scalars.map(([k,v]) => `<span><b>${fmtKey(k)}:</b> ${v}</span>`).join("") + `</div>`;
      if (res.note) body += `<div class="banner info" style="font-size:.76rem">${res.note}</div>`;
      const dicts = Object.entries(res).filter(([k,v]) => v && typeof v==="object" && !Array.isArray(v));
      dicts.forEach(([k,v]) => {
        const rows = Object.entries(v).map(([a,b]) =>
          `<tr><td>${a}</td><td>${typeof b==="number"?b.toFixed(1):b}</td></tr>`).join("");
        body += `<div style="font-size:.78rem;margin-bottom:.6rem"><b>${fmtKey(k)}</b>
          <table style="width:100%;margin-top:.3rem;border-collapse:collapse">${rows}</table></div>`;
      });
      if (res.data) {
        const tid = `table-${key}`;
        body += `<button class="table-toggle" onclick="toggleTable('${tid}','${res.data}')">View data table</button>
                 <div class="data-table-wrap" id="${tid}"></div>`;
      }
      body += `<div class="result-btn-row">`;
      if (res.plot) body += `<a class="dl-btn" href="${res.plot}" download>⬇ PNG</a>`;
      if (res.data) body += `<a class="dl-btn" href="${res.data}" download>⬇ CSV</a>`;
      body += `</div>`;
    }
    card.innerHTML = `
      <div class="result-card-header">${label}${isNew ? ' <span class="badge-new">NEW</span>' : ""}</div>
      <div class="result-card-body">${body}</div>`;
    grid.appendChild(card);
  });
}

/* Renders one card per interaction category (Electrostatic, Hydrophobic,
   Aromatic, Van der Waals) plus a final wide card for the stacked-bar
   summary, instead of cramming everything into a single diagram. */
function renderLigDiagramCards(grid, res, label, isNew) {
  Object.entries(DIAGRAM_CATEGORY_KEYS).forEach(([plotKey, categoryLabel]) => {
    const plotPath = res[plotKey];
    const breakdown = (res.category_breakdown || {})[categoryLabel] || "";
    const card = document.createElement("div");
    card.className = "result-card";
    let body = "";
    if (plotPath) {
      body += `<img src="${plotPath}" alt="${categoryLabel}">`;
      if (breakdown) body += `<div class="result-stats"><span>${breakdown}</span></div>`;
      body += `<div class="result-btn-row"><a class="dl-btn" href="${plotPath}" download>⬇ PNG</a></div>`;
    } else {
      body = `<div class="result-error">⚠ No ${categoryLabel} contacts found above threshold</div>`;
    }
    card.innerHTML = `
      <div class="result-card-header">${categoryLabel}${isNew ? ' <span class="badge-new">NEW</span>' : ""}</div>
      <div class="result-card-body">${body}</div>`;
    grid.appendChild(card);
  });

  // Summary stacked-bar card (wide) + data table
  if (res.plot_bar || res.data) {
    const wideCard = document.createElement("div");
    wideCard.className = "result-card wide";
    let body = "";
    if (res.plot_bar) body += `<img src="${res.plot_bar}" alt="Interaction breakdown">`;
    const scalars = Object.entries(res).filter(([k,v]) =>
      !Object.keys(DIAGRAM_CATEGORY_KEYS).includes(k) &&
      !["plot_bar","data"].includes(k) && typeof v !== "object");
    if (scalars.length) body += `<div class="result-stats">`
      + scalars.map(([k,v]) => `<span><b>${fmtKey(k)}:</b> ${v}</span>`).join("") + `</div>`;
    const dicts = Object.entries(res).filter(([k,v]) =>
      v && typeof v === "object" && !Array.isArray(v) && !Object.keys(DIAGRAM_CATEGORY_KEYS).includes(k));
    dicts.forEach(([k,v]) => {
      const rows = Object.entries(v).map(([a,b]) =>
        `<tr><td>${a}</td><td>${typeof b==="number"?b.toFixed(1):b}</td></tr>`).join("");
      body += `<div style="font-size:.78rem;margin-bottom:.6rem"><b>${fmtKey(k)}</b>
        <table style="width:100%;margin-top:.3rem;border-collapse:collapse">${rows}</table></div>`;
    });
    if (res.data) {
      body += `<button class="table-toggle" onclick="toggleTable('table-lig_diagram','${res.data}')">View data table</button>
               <div class="data-table-wrap" id="table-lig_diagram"></div>`;
    }
    body += `<div class="result-btn-row">`;
    if (res.plot_bar) body += `<a class="dl-btn" href="${res.plot_bar}" download>⬇ PNG</a>`;
    if (res.data) body += `<a class="dl-btn" href="${res.data}" download>⬇ CSV</a>`;
    body += `</div>`;
    wideCard.innerHTML = `
      <div class="result-card-header">Interaction Summary — All Types${isNew ? ' <span class="badge-new">NEW</span>' : ""}</div>
      <div class="result-card-body">${body}</div>`;
    grid.appendChild(wideCard);
  }
}

async function toggleTable(tid, csvUrl) {
  const el = document.getElementById(tid);
  if (el.classList.contains("open")) { el.classList.remove("open"); return; }
  if (!el.dataset.loaded) {
    try {
      const r = await fetch(csvUrl);
      const txt = await r.text();
      const rows = txt.trim().split("\n").map(r => r.split(","));
      const head = rows[0]; const body = rows.slice(1, 201);
      el.innerHTML = `<table>
        <thead><tr>${head.map(h=>`<th>${h}</th>`).join("")}</tr></thead>
        <tbody>${body.map(r=>`<tr>${r.map(c=>`<td>${c}</td>`).join("")}</tr>`).join("")}</tbody>
      </table>`;
      el.dataset.loaded = "1";
    } catch { el.innerHTML = `<div style="padding:.6rem;color:#a5291f">Failed to load</div>`; }
  }
  el.classList.add("open");
}

function downloadAll() { if (state.jobId) window.location.href = `/api/download_all/${state.jobId}`; }

function resetForNewRun() {
  state.sessionId = state.jobId = state.topoFilename = state.trajFilename = null;
  ["topoFilename","trajFilename"].forEach(id => document.getElementById(id).textContent = "");
  ["topoZone","trajZone"].forEach(id => document.getElementById(id).classList.remove("has-file"));
  ["topoInput","trajInput"].forEach(id => document.getElementById(id).value = "");
  document.getElementById("outputFolder").value = "";
  document.getElementById("outputFolderBanner").style.display = "none";
  document.getElementById("progressCard").style.display = "none";
  document.getElementById("resultsSection").style.display = "none";
  updateRunButton();
}

document.addEventListener("DOMContentLoaded", () => {
  buildModuleTables();
  setupUploadZone("topoZone", "topoInput", "topoFilename");
  setupUploadZone("trajZone",  "trajInput", "trajFilename");
  ["ligandSel","resName","resId","outputFolder"].forEach(id =>
    document.getElementById(id).addEventListener("input", checkWarnings));
  document.getElementById("runBtn").addEventListener("click", runAnalysis);
  document.getElementById("downloadAllBtn").addEventListener("click", downloadAll);
  document.getElementById("newRunLink").addEventListener("click", e => { e.preventDefault(); resetForNewRun(); });
  checkWarnings(); updateRunButton();
});
