/*
 * Grade ENC — lógica da página.
 * Organização:
 *   1. Modelo (catálogo + o que você editou)      5. Visualização em lista (celular)
 *   2. Semestres e planejamento                    6. Resumo e previsão
 *   3. Navegação por abas (celular)                7. Gaveta de edição
 *   4. Fluxograma (SVG + cartões)                  8. Persistência, backup e PWA
 *                                                  9. SUAP (matrículas)
 */
(function () {
  "use strict";

  // ===================== 1. MODELO =====================
  const { CAT, PRE, BASE_DONE, BASE_CUR, BASE_PLAN } = GRADE;
  const BYCODE = {};
  CAT.forEach(([code, name, h, col, row]) => (BYCODE[code] = { code, name, h, col, row }));
  const CODES = CAT.map((c) => c[0]).sort();
  const TOTAL = CAT.reduce((s, c) => s + c[2], 0);
  const STATUS_LABEL = { feita: "Concluída", cursando: "Cursando", planejada: "Planejada", pendente: "Pendente" };
  const STANDALONE = !!window.GRADE_STANDALONE;

  const baseStatus = (c) =>
    BASE_DONE.includes(c) ? "feita" : BASE_CUR.includes(c) ? "cursando" : BASE_PLAN.includes(c) ? "planejada" : "pendente";

  // O estado guarda só o que você MUDOU em relação ao PDF ("overrides").
  function nowSem() { const d = new Date(); return d.getFullYear() + "/" + (d.getMonth() < 6 ? 1 : 2); }
  /**
   * Grava no estado a situação vinda do PDF. Assim o histórico passa a morar no navegador
   * e o código pode deixar de carregá-lo, sem que ninguém perca as matérias já concluídas.
   */
  function fixarSituacaoDoPdf(ov) {
    CODES.forEach((c) => {
      const base = baseStatus(c);
      if (base !== "pendente" && !(ov[c] && ov[c].status)) ov[c] = Object.assign({}, ov[c], { status: base });
    });
    return ov;
  }
  function freshState() {
    return { v: 1, ov: fixarSituacaoDoPdf({}), cfg: { atual: nowSem(), ingresso: "", cap: BASE_CUR.reduce((s, c) => s + BYCODE[c].h, 0), enforce: true } };
  }
  function normalize(p) {
    const f = freshState();
    return { v: 1, ov: fixarSituacaoDoPdf(p && typeof p.ov === "object" && p.ov ? p.ov : {}), cfg: Object.assign(f.cfg, (p && p.cfg) || {}) };
  }
  const LS_KEY = "grade-enc-v1";
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };

  let S = freshState();
  try { const raw = lsGet(LS_KEY); if (raw) { const p = JSON.parse(raw); if (p && p.v === 1) S = normalize(p); } } catch (e) {}
  lsSet(LS_KEY, JSON.stringify({ v: 1, ov: S.ov, cfg: S.cfg }));

  /** Disciplina "resolvida": dados do PDF + suas edições. */
  function D(c) {
    const o = S.ov[c] || {}, b = BYCODE[c];
    return {
      code: c, name: b.name, h: b.h, col: b.col, row: b.row,
      status: o.status || baseStatus(c),
      sem: o.sem || "",
      nota: o.nota === 0 || o.nota ? o.nota : "",
      notas: o.notas || "",
      datas: Array.isArray(o.datas) ? o.datas : [],
      pre: Array.isArray(o.pre) ? o.pre : PRE[c] || [],
    };
  }
  /** Grava uma alteração; remove campos que voltaram a ser iguais ao PDF. */
  function setOv(c, patch) {
    const o = Object.assign({}, S.ov[c] || {}, patch);
    Object.keys(o).forEach((k) => { if (o[k] === "" || o[k] == null) delete o[k]; });
    if (o.datas && !o.datas.length) delete o.datas;
    if (o.status === "pendente" && baseStatus(c) === "pendente") delete o.status; // a situação do PDF fica gravada, para sobreviver à remoção dela do código
    if (o.pre && JSON.stringify(o.pre.slice().sort()) === JSON.stringify((PRE[c] || []).slice().sort())) delete o.pre;
    if (Object.keys(o).length) S.ov[c] = o; else delete S.ov[c];
    scheduleSave();
  }
  const dependents = (c) => CODES.filter((x) => D(x).pre.includes(c));
  const preMissing = (d) => d.pre.filter((p) => BYCODE[p] && D(p).status !== "feita");

  // ===================== 2. SEMESTRES E PLANEJAMENTO =====================
  // "2026/2" vira um índice inteiro (ano*2 + semestre-1) para facilitar contas.
  function parseSem(s) { const m = /^\s*(\d{4})\s*[\/.\-]\s*([12])\s*$/.exec(s || ""); return m ? +m[1] * 2 + (+m[2] - 1) : null; }
  const semLabel = (i) => Math.floor(i / 2) + "/" + ((i % 2) + 1);
  const semEnd = (i) => (i % 2 === 0 ? "julho" : "dezembro") + " de " + Math.floor(i / 2);
  const fmt = (n) => n.toLocaleString("pt-BR");
  const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
  const nota2 = (n) => n.toFixed(2).replace(".", ",");
  const norm = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

  /** Tamanho da maior cadeia de pré-requisitos que começa em cada disciplina restante. */
  function chainDepths(remaining, remSet) {
    const memo = {};
    function depth(c, seen) {
      if (memo[c] != null) return memo[c];
      if (seen.has(c)) return 1; // proteção contra ciclos criados por edição
      seen.add(c);
      let m = 0;
      dependents(c).forEach((x) => { if (remSet.has(x)) m = Math.max(m, depth(x, seen)); });
      seen.delete(c);
      return (memo[c] = 1 + m);
    }
    remaining.forEach((d) => depth(d.code, new Set()));
    return memo;
  }

  /**
   * Monta o plano semestre a semestre (ordenação topológica com limite de horas):
   *  - "cursando" conta como concluída ao fim do semestre atual;
   *  - em cada semestre entram as disciplinas liberadas, priorizando as que
   *    destravam a cadeia mais longa (caminho crítico), até o teto de horas.
   */
  function computePlan() {
    const cur = parseSem(S.cfg.atual) ?? parseSem(nowSem());
    const cap = Math.max(34, +S.cfg.cap || 374);
    const all = CODES.map(D);
    const completed = new Set(all.filter((d) => d.status === "feita" || d.status === "cursando").map((d) => d.code));
    let remaining = all.filter((d) => d.status === "pendente" || d.status === "planejada");
    const remSet = new Set(remaining.map((d) => d.code));

    const memo = chainDepths(remaining, remSet);
    const crit = remaining.reduce((m, d) => Math.max(m, memo[d.code]), 0);

    const pinnedAt = (d) => (d.status === "planejada" ? parseSem(d.sem) : null);
    const plan = [];
    let sem = cur + 1, guard = 0;
    while (remaining.length && guard++ < 30) {
      const placed = []; let load = 0;
      const pinned = remaining.filter((d) => pinnedAt(d) != null && pinnedAt(d) <= sem);
      pinned.forEach((d) => { placed.push(Object.assign({ pinned: true }, d)); load += d.h; });
      const free = remaining.filter((d) => !pinned.includes(d) && !(pinnedAt(d) != null && pinnedAt(d) > sem));
      const avail = free
        .filter((d) => !S.cfg.enforce || d.pre.every((p) => completed.has(p) || !BYCODE[p]))
        .sort((a, b) => memo[b.code] - memo[a.code] || a.col - b.col || a.code.localeCompare(b.code));
      for (const d of avail) if (load + d.h <= cap) { placed.push(d); load += d.h; }
      if (!placed.length) {
        if (avail.length) { placed.push(avail[0]); load = avail[0].h; }
        else if (!remaining.some((d) => pinnedAt(d) > sem)) remaining.forEach((d) => { placed.push(d); load += d.h; });
      }
      if (placed.length) plan.push({ sem, items: placed, load });
      placed.forEach((d) => completed.add(d.code));
      const pc = new Set(placed.map((d) => d.code));
      remaining = remaining.filter((d) => !pc.has(d.code));
      sem++;
    }
    const remH = all.filter((d) => remSet.has(d.code)).reduce((s, d) => s + d.h, 0);
    return { cur, cap, plan, crit, remH };
  }

  // ===================== 3. NAVEGAÇÃO POR ABAS (celular) =====================
  const TABS = ["resumo", "matriculas", "grade", "previsao"];
  function showTab(name) {
    if (!TABS.includes(name)) name = "resumo";
    document.querySelectorAll("[data-pane]").forEach((p) => p.classList.toggle("on", p.dataset.pane === name));
    document.querySelectorAll("#tabbar a").forEach((a) => {
      if (a.dataset.tab === name) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
  }
  window.addEventListener("hashchange", () => { showTab(location.hash.slice(1)); window.scrollTo(0, 0); });
  showTab(location.hash.slice(1));

  // Lista x Fluxograma: no celular a lista é o padrão.
  const mqMobile = window.matchMedia("(max-width: 720px)");
  let view = lsGet("grade-enc-view") || (mqMobile.matches ? "lista" : "fluxo");
  function setView(v) {
    view = v;
    document.getElementById("view-lista").hidden = v !== "lista";
    document.getElementById("view-fluxo").hidden = v !== "fluxo";
    document.querySelectorAll(".switch [data-view]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === v)));
  }
  document.querySelector(".switch").addEventListener("click", (e) => {
    const b = e.target.closest("[data-view]"); if (!b) return;
    setView(b.dataset.view); lsSet("grade-enc-view", b.dataset.view);
  });
  setView(view);

  // ===================== 4. FLUXOGRAMA =====================
  const CW = 156, CH = 94, CG = 46, RG = 22, PADX = 18, PADT = 52;
  const X = (c) => PADX + c * (CW + CG), Y = (r) => PADT + r * (CH + RG);
  const flow = document.getElementById("flow"), svg = document.getElementById("edges");
  flow.style.width = PADX * 2 + 8 * CW + 7 * CG + "px";
  flow.style.height = PADT + 8 * (CH + RG) + 4 + "px";
  const NODES = {};
  for (let c = 0; c < 8; c++) {
    const h = document.createElement("div");
    h.className = "colhead"; h.style.left = X(c) + "px"; h.style.width = CW + "px"; h.dataset.col = c;
    h.innerHTML = "<span>" + (c + 1) + 'º semestre <span class="mono" data-cnt></span></span><div class="mini"><span></span></div>';
    flow.appendChild(h);
  }
  let selected = null;
  CODES.forEach((c) => {
    const b = BYCODE[c], el = document.createElement("button");
    el.type = "button"; el.className = "node"; el.dataset.code = c;
    el.style.left = X(b.col) + "px"; el.style.top = Y(b.row) + "px"; el.style.width = CW + "px"; el.style.height = CH + "px";
    el.innerHTML = '<span class="code"><span>ENC-' + c + '</span><span class="tag"></span></span><span class="nm"></span><span class="ft"><span class="pen"></span><span>' + b.h + " h</span></span>";
    el.querySelector(".nm").textContent = b.name;
    el.addEventListener("click", () => openDrawer(c));
    el.addEventListener("mouseenter", () => highlight(c));
    el.addEventListener("mouseleave", () => highlight(selected));
    el.addEventListener("focus", () => highlight(c));
    el.addEventListener("blur", () => highlight(selected));
    flow.appendChild(el); NODES[c] = el;
  });

  /** Seta ortogonal: sai pela direita da origem, anda pelos corredores entre colunas/linhas. */
  function edgePath(a, b) {
    const A = BYCODE[a], B = BYCODE[b];
    const x1 = X(A.col) + CW, y1 = Y(A.row) + CH / 2, x2 = X(B.col), y2 = Y(B.row) + CH / 2;
    if (B.col === A.col + 1) { const ch = x1 + 10 + (B.row % 6) * 5; return `M${x1} ${y1}H${ch}V${y2}H${x2 - 6}`; }
    if (B.col > A.col + 1) {
      const chA = x1 + 10 + (A.row % 6) * 5, yg = Y(B.row) - RG / 2 + ((A.row % 3) - 1) * 4, chB = x2 - 12 - (A.row % 5) * 5;
      return `M${x1} ${y1}H${chA}V${yg}H${chB}V${y2}H${x2 - 6}`;
    }
    const yb = Y(Math.max(A.row, B.row)) + CH + RG / 2;
    return `M${x1} ${y1}H${x1 + 10}V${yb}H${x2 - 14}V${y2}H${x2 - 6}`;
  }
  function renderEdges() {
    const mk = (id, color) => `<marker id="${id}" viewBox="0 0 8 8" refX="1" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="${color}"/></marker>`;
    let s = "<defs>" + mk("ah", "var(--edge)") + mk("ahh", "var(--accent)") + "</defs>";
    CODES.forEach((t) => D(t).pre.forEach((f) => { if (BYCODE[f]) s += `<path class="edge" data-f="${f}" data-t="${t}" d="${edgePath(f, t)}" marker-end="url(#ah)"/>`; }));
    svg.innerHTML = s;
    highlight(selected);
  }
  function highlight(c) {
    const on = !!c;
    flow.classList.toggle("dim", on);
    Object.values(NODES).forEach((n) => n.classList.remove("hl", "sel"));
    svg.querySelectorAll(".edge").forEach((e) => {
      const hit = on && (e.dataset.f === c || e.dataset.t === c);
      e.classList.toggle("hl", hit);
      e.setAttribute("marker-end", hit ? "url(#ahh)" : "url(#ah)");
      if (hit) { NODES[e.dataset.f].classList.add("hl"); NODES[e.dataset.t].classList.add("hl"); }
    });
    if (on) NODES[c].classList.add("hl");
    if (selected) NODES[selected].classList.add("sel");
  }
  const tagText = (d) => (d.nota !== "" ? "nota " + String(d.nota).replace(".", ",") : d.status === "pendente" ? "" : STATUS_LABEL[d.status].toLowerCase());
  function renderFlow() {
    CODES.forEach((c) => {
      const d = D(c), el = NODES[c];
      el.className = "node st-" + d.status;
      if ((d.status === "cursando" || d.status === "planejada") && preMissing(d).length) el.classList.add("warn");
      el.querySelector(".tag").textContent = tagText(d);
      el.querySelector(".pen").textContent = d.notas ? "✎ anotação" : d.sem || "";
      el.setAttribute("aria-label", "ENC-" + c + " " + d.name + ", " + d.h + " horas, " + STATUS_LABEL[d.status]);
    });
    flow.querySelectorAll(".colhead").forEach((h) => {
      const ds = CODES.map(D).filter((d) => d.col === +h.dataset.col);
      const tot = ds.reduce((s, d) => s + d.h, 0), done = ds.filter((d) => d.status === "feita").reduce((s, d) => s + d.h, 0);
      h.querySelector("[data-cnt]").textContent = "· " + ds.filter((d) => d.status === "feita").length + "/" + ds.length;
      h.querySelector(".mini span").style.width = (100 * done) / tot + "%";
    });
    renderEdges();
  }

  // ===================== 5. LISTA POR SEMESTRE =====================
  const FILTERS = [["todas", "Todas"], ["cursando", "Cursando"], ["falta", "Faltam"], ["feita", "Concluídas"], ["planejada", "Planejadas"]];
  let filter = "todas";
  const openGroups = new Set();
  let groupsInit = false;
  const qInput = document.getElementById("q");
  const matchFilter = (d) =>
    filter === "todas" || (filter === "falta" ? d.status === "pendente" || d.status === "planejada" : d.status === filter);

  function renderList() {
    const all = CODES.map(D);
    document.getElementById("filters").innerHTML = FILTERS.map(([k, label]) => {
      const n = all.filter((d) => k === "todas" || (k === "falta" ? d.status === "pendente" || d.status === "planejada" : d.status === k)).length;
      return `<button type="button" data-f="${k}" aria-pressed="${filter === k}">${label}<span>${n}</span></button>`;
    }).join("");

    const q = norm(qInput.value.trim());
    const searching = q.length > 0 || filter !== "todas";
    if (!groupsInit) { for (let c = 0; c < 8; c++) if (all.some((d) => d.col === c && d.status !== "feita")) openGroups.add(c); groupsInit = true; }

    let html = "";
    for (let c = 0; c < 8; c++) {
      const col = all.filter((d) => d.col === c).sort((a, b) => a.row - b.row);
      const shown = col.filter((d) => matchFilter(d) && (!q || norm(d.name).includes(q) || d.code.includes(q)));
      if (!shown.length) continue;
      const tot = col.reduce((s, d) => s + d.h, 0), done = col.filter((d) => d.status === "feita");
      const doneH = done.reduce((s, d) => s + d.h, 0);
      const open = searching || openGroups.has(c);
      html += `<details class="semgroup" data-col="${c}"${open ? " open" : ""}>
        <summary><b>${c + 1}º semestre</b><span class="mono">${done.length}/${col.length} · ${fmt(tot)} h</span>
          <span class="mini"><span style="width:${(100 * doneH) / tot}%"></span></span></summary>
        ${shown.map((d) => {
          const warn = (d.status === "cursando" || d.status === "planejada") && preMissing(d).length;
          return `<button type="button" class="row st-${d.status}" data-open="${d.code}">
            <span class="bar"></span>
            <span class="txt"><span class="nm">${esc(d.name)}</span>
              <span class="meta"><span>ENC-${d.code}</span><span>${d.h} h</span>${d.sem ? `<span>${esc(d.sem)}</span>` : ""}${d.notas ? '<span class="pen">✎ anotação</span>' : ""}</span></span>
            <span class="right"><span class="pill">${d.nota !== "" ? "nota " + String(d.nota).replace(".", ",") : STATUS_LABEL[d.status]}</span>${warn ? '<span class="warn-dot" title="Pré-requisito pendente">!</span>' : ""}</span>
          </button>`;
        }).join("")}
      </details>`;
    }
    document.getElementById("semlist").innerHTML = html || `<div class="empty">Nenhuma disciplina encontrada para esse filtro.</div>`;
  }
  document.getElementById("filters").addEventListener("click", (e) => { const b = e.target.closest("[data-f]"); if (!b) return; filter = b.dataset.f; renderList(); });
  qInput.addEventListener("input", renderList);
  document.getElementById("semlist").addEventListener("click", (e) => { const b = e.target.closest("[data-open]"); if (b) openDrawer(b.dataset.open); });
  document.getElementById("semlist").addEventListener("toggle", (e) => {
    const g = e.target.closest(".semgroup"); if (!g || qInput.value || filter !== "todas") return;
    if (g.open) openGroups.add(+g.dataset.col); else openGroups.delete(+g.dataset.col);
  }, true);

  // ===================== 6. RESUMO E PREVISÃO =====================
  function renderSummary(P) {
    const all = CODES.map(D);
    const sum = (st) => all.filter((d) => d.status === st).reduce((s, d) => s + d.h, 0);
    const cnt = (st) => all.filter((d) => d.status === st).length;
    const hd = sum("feita"), hc = sum("cursando"), hp = sum("planejada"), hn = sum("pendente");
    const accounted = hd + hc + hp, progress = document.getElementById("hoursbar");
    const bar = progress.children;
    bar[0].style.width = (100 * hd) / TOTAL + "%"; bar[1].style.width = (100 * hc) / TOTAL + "%"; bar[2].style.width = (100 * hp) / TOTAL + "%";
    progress.setAttribute("aria-valuenow", String(accounted));
    progress.setAttribute("aria-valuetext", `${fmt(accounted)} de ${fmt(TOTAL)} horas contabilizadas`);
    document.getElementById("hours-progress-label").textContent = `${Math.round((100 * accounted) / TOTAL)}% · ${fmt(accounted)} de ${fmt(TOTAL)} h`;
    const graded = all.filter((d) => d.status === "feita" && d.nota !== "" && !isNaN(+d.nota));
    const cr = graded.length ? graded.reduce((s, d) => s + d.nota * d.h, 0) / graded.reduce((s, d) => s + d.h, 0) : null;
    const last = P.plan.length ? P.plan[P.plan.length - 1].sem : P.cur;
    const st = [
      ['<span class="sw" style="background:var(--done)"></span>Concluídas', fmt(hd) + " h", cnt("feita") + " disciplinas · " + Math.round((100 * hd) / TOTAL) + "% do curso"],
      ['<span class="sw" style="background:var(--cur)"></span>Cursando', fmt(hc) + " h", cnt("cursando") + " disciplinas em " + semLabel(P.cur)],
      ['<span class="sw" style="background:var(--pend)"></span>Faltam depois', fmt(hp + hn) + " h", cnt("planejada") + cnt("pendente") + " disciplinas de " + fmt(TOTAL) + " h"],
      ["Conclusão prevista", semLabel(last), "fim em " + semEnd(last)],
    ];
    st.push(["Média ponderada (CR)", cr != null ? nota2(cr) : "—", cr != null ? graded.length + " de " + cnt("feita") + " concluídas com nota · peso = horas" : "Lance as notas das matérias concluídas"]);
    document.getElementById("stats").innerHTML = st.map((s, i) =>
      `<div class="stat${i === 3 ? " forecast" : ""}"><small>${s[0]}</small><b>${s[1]}</b><small>${s[2]}</small></div>`).join("");
  }

  /** Média de cada semestre e a acumulada até ele, a partir das notas com "Cursada em". */
  function renderCrHistory() {
    const box = document.getElementById("crhist");
    const graded = CODES.map(D).filter((d) => d.status === "feita" && d.nota !== "" && !isNaN(+d.nota));
    box.hidden = !graded.length;
    if (!graded.length) { box.innerHTML = ""; return; }
    const bySem = new Map();
    graded.forEach((d) => {
      const i = parseSem(d.sem); if (i == null) return;
      if (!bySem.has(i)) bySem.set(i, []);
      bySem.get(i).push(d);
    });
    let pts = 0, hrs = 0;
    const rows = [...bySem.keys()].sort((a, b) => a - b).map((i) => {
      const ds = bySem.get(i), sp = ds.reduce((s, d) => s + d.nota * d.h, 0), sh = ds.reduce((s, d) => s + d.h, 0);
      pts += sp; hrs += sh;
      const m = sp / sh;
      return `<tr><th scope="row" class="mono">${semLabel(i)}</th>
        <td class="crbar" aria-hidden="true"><span style="width:${m * 10}%"></span></td>
        <td class="mono">${nota2(m)}</td><td class="mono">${nota2(pts / hrs)}</td></tr>`;
    }).join("");
    const noSem = graded.length - [...bySem.values()].reduce((s, a) => s + a.length, 0);
    box.innerHTML = `<div class="eyebrow">Média por semestre</div>` +
      (rows ? `<table class="crtable"><thead><tr><th scope="col">Semestre</th><td aria-hidden="true"></td><th scope="col">Média</th><th scope="col">Acumulada</th></tr></thead><tbody>${rows}</tbody></table>` : "") +
      (noSem ? `<p class="msg">${noSem === 1 ? "1 nota não aparece aqui" : noSem + " notas não aparecem aqui"} por falta do semestre. Preencha “Cursada em” na matéria.</p>` : "");
  }

  /** O que dá para cursar agora e o que libera se você passar no que está cursando. */
  function renderNext() {
    const all = CODES.map(D);
    const open = all.filter((d) => d.status === "pendente" || d.status === "planejada");
    const openSet = new Set(open.map((d) => d.code));
    const chain = chainDepths(open, openSet);
    const unlocks = (c) => {
      const seen = new Set();
      (function walk(x) { dependents(x).forEach((y) => { if (openSet.has(y) && !seen.has(y)) { seen.add(y); walk(y); } }); })(c);
      seen.delete(c);
      return seen.size;
    };
    const okNow = (p) => !BYCODE[p] || D(p).status === "feita";
    const okSoon = (p) => okNow(p) || D(p).status === "cursando";
    const blocksCur = (c) => dependents(c).filter((x) => D(x).status === "cursando");
    const rank = (a, b) => blocksCur(b.code).length - blocksCur(a.code).length || chain[b.code] - chain[a.code] || unlocks(b.code) - unlocks(a.code) || a.col - b.col || a.code.localeCompare(b.code);
    const ready = open.filter((d) => d.pre.every(okNow)).sort(rank);
    const soon = open.filter((d) => !d.pre.every(okNow) && d.pre.every(okSoon)).sort(rank);
    const row = (d) => {
      const n = unlocks(d.code), k = chain[d.code], cur = blocksCur(d.code);
      return `<button type="button" class="row st-${d.status}" data-open="${d.code}">
        <span class="bar"></span>
        <span class="txt"><span class="nm">${esc(d.name)}</span>
          <span class="meta"><span>ENC-${d.code}</span><span>${d.h} h</span>${d.status === "planejada" ? "<span>planejada</span>" : ""}${k > 1 ? `<span>cadeia de ${k} sem.</span>` : ""}${cur.length ? `<span class="needcur">pré-requisito de ${cur.map((x) => "ENC-" + x).join(", ")}, que você está cursando</span>` : ""}</span></span>
        <span class="right">${n ? `<span class="pill">destrava ${n}</span>` : ""}</span>
      </button>`;
    };
    const group = (title, list, empty) => `<div class="semgroup nextgroup"><div class="nexthead"><b>${title}</b><span class="mono">${list.length}</span></div>${list.length ? list.map(row).join("") : `<p class="msg">${empty}</p>`}</div>`;
    document.getElementById("next").innerHTML =
      group("Liberadas agora", ready, "Nenhuma disciplina liberada no momento.") +
      group("Liberadas se passar no que está cursando", soon, "Nenhuma disciplina depende só do que você está cursando.");
  }
  document.getElementById("next").addEventListener("click", (e) => { const b = e.target.closest("[data-open]"); if (b) openDrawer(b.dataset.open); });

  function renderForecast(P) {
    const all = CODES.map(D);
    const hd = all.filter((d) => d.status === "feita").reduce((s, d) => s + d.h, 0);
    const hc = all.filter((d) => d.status === "cursando").reduce((s, d) => s + d.h, 0);
    const bySem = (pace) => Math.ceil(P.remH / pace);
    const ing = parseSem(S.cfg.ingresso);
    const last = P.plan.length ? P.plan[P.plan.length - 1].sem : P.cur;
    const left = P.plan.length;
    let hist;
    if (ing != null && ing < P.cur) {
      const el = P.cur - ing, pace = hd / el, total = el + 1 + left;
      hist = `<p>Seu ritmo histórico: <b class="mono">${fmt(Math.round(pace))} h/sem</b> (${fmt(hd)} h em ${el} semestres). Nesse ritmo faltariam <b>${bySem(pace)}</b> semestres. Duração total estimada do curso: <b>${total} semestres</b> (≈ ${(total / 2).toFixed(1).replace(".", ",")} anos).</p>`;
    } else hist = `<p class="msg">Preencha o semestre de ingresso para comparar com o seu ritmo histórico.</p>`;
    const critTxt = P.crit > 1 ? `a cadeia mais longa de pré-requisitos ainda pendente exige <b>${P.crit}</b> semestres seguidos` : "nenhuma cadeia de pré-requisitos obriga mais de um semestre";
    document.getElementById("why").innerHTML = `
      <div class="eyebrow">Resultado</div>
      <div class="big">${left ? `${left} semestre${left > 1 ? "s" : ""} após ${semLabel(P.cur)}` : "Termina em " + semLabel(P.cur)}</div>
      <p>Formatura prevista ao fim de <b>${semLabel(last)}</b> (≈ ${semEnd(last)}).</p>
      <div class="calc">faltam         = ${fmt(TOTAL)} − ${fmt(hd)} − ${fmt(hc)} = ${fmt(P.remH)} h
pela carga     = ⌈${fmt(P.remH)} ÷ ${fmt(P.cap)}⌉ = ${P.remH ? bySem(P.cap) : 0} sem.
pela cadeia    = ${P.crit} sem.
plano abaixo   = ${left} sem.</div>
      <p>O plano respeita o maior desses limites: ${critTxt}, e cada semestre comporta no máximo ${fmt(P.cap)} h. Se o plano ficou maior que os dois, é porque alguma disciplina só libera depois de outra ou porque as cargas não encaixam no teto.</p>
      <p>No ritmo da grade ideal (391 h/sem) faltariam <b>${bySem(391) || 0}</b> semestre(s).</p>${hist}`;
    const cols = [{ sem: P.cur, items: all.filter((d) => d.status === "cursando"), load: hc, now: true }].concat(P.plan);
    document.getElementById("plan").innerHTML = cols.map((s) => `<div class="sem${s.now ? " now" : ""}">
        <header><b>${semLabel(s.sem)}</b><span class="eyebrow">${s.now ? "agora · " : ""}${fmt(s.load)} h</span></header>
        <div class="loadbar"><span style="width:${Math.min(100, (100 * s.load) / P.cap)}%"></span></div>
        <ul>${s.items.map((d) => `<li><button type="button" data-open="${d.code}"><span class="c">${d.code}</span><span class="n">${esc(d.name)}${d.pinned ? '<span class="pin">fixada</span>' : ""}</span><span class="h">${d.h}</span></button></li>`).join("")}</ul></div>`).join("");
  }
  document.getElementById("plan").addEventListener("click", (e) => { const b = e.target.closest("[data-open]"); if (b) openDrawer(b.dataset.open); });

  function render() {
    const P = computePlan();
    renderSummary(P); renderCrHistory(); renderNext(); renderFlow(); renderList(); renderForecast(P); syncCfg();
    renderSuap();
    if (selected) fillDrawerLists();
  }

  // Configurações da previsão
  const iAt = document.getElementById("s-atual"), iIng = document.getElementById("s-ingresso"),
    iCap = document.getElementById("s-cap"), iCapR = document.getElementById("s-cap-r"), iEnf = document.getElementById("s-enforce");
  function syncCfg() {
    if (document.activeElement !== iAt) iAt.value = S.cfg.atual;
    if (document.activeElement !== iIng) iIng.value = S.cfg.ingresso;
    if (document.activeElement !== iCap) iCap.value = S.cfg.cap;
    iCapR.value = S.cfg.cap; iEnf.checked = !!S.cfg.enforce;
  }
  function cfgChange(k, v) { S.cfg[k] = v; scheduleSave(); render(); }
  iAt.addEventListener("input", () => { if (parseSem(iAt.value) != null) cfgChange("atual", iAt.value.trim()); });
  iIng.addEventListener("input", () => { const v = iIng.value.trim(); if (v === "" || parseSem(v) != null) cfgChange("ingresso", v); });
  iCap.addEventListener("input", () => { const v = +iCap.value; if (v >= 34) cfgChange("cap", v); });
  iCapR.addEventListener("input", () => cfgChange("cap", +iCapR.value));
  iEnf.addEventListener("change", () => cfgChange("enforce", iEnf.checked));
  document.getElementById("t-edges").addEventListener("change", (e) => flow.classList.toggle("noedges", !e.target.checked));

  // ===================== 7. GAVETA DE EDIÇÃO =====================
  const drawer = document.getElementById("drawer"), scrim = document.getElementById("scrim");
  const dSem = document.getElementById("d-sem"), dNota = document.getElementById("d-nota"),
    dNotas = document.getElementById("d-notas"), dAdd = document.getElementById("d-addpre");
  const dtForm = document.getElementById("d-dt-form"), dtTipo = document.getElementById("d-dt-tipo"),
    dtData = document.getElementById("d-dt-data"), dtTitulo = document.getElementById("d-dt-titulo"),
    dtMsg = document.getElementById("d-dt-msg"), dtList = document.getElementById("d-datas");
  let lastFocus = null;

  // Provas e trabalhos: guardados como { tipo, data: "AAAA-MM-DD", titulo }.
  function parseDay(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ""); if (!m) return null;
    const t = new Date(+m[1], +m[2] - 1, +m[3]);
    return t.getMonth() === +m[2] - 1 ? t : null;
  }
  function daysUntil(t) {
    const n = new Date();
    return Math.round((t - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / 864e5);
  }
  const relDay = (n) => n === 0 ? "hoje" : n === 1 ? "amanhã" : n === -1 ? "ontem" : n > 1 ? "em " + n + " dias" : "há " + -n + " dias";
  function renderDates(d) {
    const items = (d.datas.map((x, i) => {
      const t = x && parseDay(x.data);
      return t ? { i, t, n: daysUntil(t), tipo: x.tipo === "trabalho" ? "Trabalho" : "Prova", titulo: x.titulo || "" } : null;
    }).filter(Boolean).concat(suapEvents().filter((x) => x.code === d.code && x.t).map((x) => ({ fromSuap: true, t: x.t, n: daysUntil(x.t), tipo: x.tipo, titulo: x.titulo, url: x.url }))));
    const next = items.filter((x) => x.n >= 0).sort((a, b) => a.t - b.t);
    const past = items.filter((x) => x.n < 0).sort((a, b) => b.t - a.t);
    dtList.innerHTML = next.concat(past).map((x) => `<li class="ditem${x.n < 0 ? " past" : x.n <= 3 ? " soon" : ""}">
        <span class="dtype">${x.tipo}</span>
        <span class="dtxt"><b>${x.t.toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" })}</b><small>${x.titulo ? (x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.titulo)}</a>` : esc(x.titulo)) + " · " : ""}<span class="drel">${relDay(x.n)}</span></small></span>
        ${x.fromSuap ? '<span class="dsrc">SUAP</span>' : `<button type="button" data-rm-dt="${x.i}" aria-label="Remover ${x.tipo.toLowerCase()} de ${x.t.toLocaleDateString("pt-BR")}">×</button>`}
      </li>`).join("") || '<li class="msg">Nenhuma data cadastrada.</li>';
  }
  function openDrawer(c) {
    if (!selected) lastFocus = document.activeElement;
    selected = c;
    const d = D(c);
    document.getElementById("d-code").textContent = "ENC-" + c + " · " + d.h + " h · " + (d.col + 1) + "º semestre da grade";
    document.getElementById("d-name").textContent = d.name;
    dSem.value = d.sem; dNota.value = d.nota; dNotas.value = d.notas;
    dtData.value = ""; dtTitulo.value = ""; dtMsg.textContent = "";
    fillDrawerLists();
    drawer.hidden = false; scrim.hidden = false; drawer.scrollTop = 0;
    highlight(c);
    (drawer.querySelector('#d-status [aria-pressed="true"]') || document.getElementById("d-close")).focus({ preventScroll: true });
  }
  function closeDrawer() {
    drawer.hidden = true; scrim.hidden = true; selected = null; highlight(null);
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
  }
  function fillDrawerLists() {
    const c = selected; if (!c) return;
    const d = D(c);
    drawer.querySelectorAll("#d-status button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === d.status)));
    renderDates(d);
    document.getElementById("d-sem-l").textContent = d.status === "feita" ? "Cursada em" : d.status === "planejada" ? "Planejar para" : "Semestre";
    const miss = preMissing(d);
    document.getElementById("d-alert").innerHTML = (d.status === "cursando" || d.status === "planejada") && miss.length
      ? `<div class="alert">Pré-requisito ainda não concluído: ${miss.map((p) => "ENC-" + p + " " + esc(BYCODE[p].name)).join(", ")}.</div>` : "";
    document.getElementById("d-pre").innerHTML = d.pre.length
      ? d.pre.map((p) => `<span class="pchip${D(p).status === "feita" ? " ok" : ""}">ENC-${p} ${esc(BYCODE[p] ? BYCODE[p].name : "")}<button type="button" data-rm="${p}" aria-label="Remover ENC-${p}">×</button></span>`).join("")
      : '<span class="msg">Nenhum</span>';
    const lib = dependents(c);
    document.getElementById("d-libera").innerHTML = lib.length
      ? lib.map((p) => `<span class="pchip">ENC-${p} ${esc(BYCODE[p].name)}</span>`).join("")
      : '<span class="msg">Nenhuma disciplina depende desta</span>';
    dAdd.innerHTML = '<option value="">+ adicionar pré-requisito…</option>' +
      CODES.filter((x) => x !== c && !d.pre.includes(x)).map((x) => `<option value="${x}">ENC-${x} ${esc(BYCODE[x].name)}</option>`).join("");
  }
  document.getElementById("d-status").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b || !selected) return; setOv(selected, { status: b.dataset.v }); render(); });
  dSem.addEventListener("input", () => { if (!selected) return; setOv(selected, { sem: dSem.value.trim() }); render(); });
  dNota.addEventListener("input", () => { if (!selected) return; const v = dNota.value === "" ? "" : Math.max(0, Math.min(10, +dNota.value)); setOv(selected, { nota: v }); render(); });
  dNotas.addEventListener("input", () => { if (!selected) return; setOv(selected, { notas: dNotas.value }); renderFlow(); renderList(); });
  dtForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!selected) return;
    if (!parseDay(dtData.value)) { dtMsg.textContent = "Escolha uma data para adicionar."; dtData.focus(); return; }
    setOv(selected, { datas: D(selected).datas.concat({ tipo: dtTipo.value, data: dtData.value, titulo: dtTitulo.value.trim() }) });
    dtData.value = ""; dtTitulo.value = ""; dtMsg.textContent = "Data adicionada.";
    renderDates(D(selected));
  });
  dtList.addEventListener("click", (e) => {
    const b = e.target.closest("[data-rm-dt]"); if (!b || !selected) return;
    setOv(selected, { datas: D(selected).datas.filter((_, i) => i !== +b.dataset.rmDt) });
    dtMsg.textContent = "Data removida.";
    renderDates(D(selected));
  });
  document.getElementById("d-pre").addEventListener("click", (e) => { const b = e.target.closest("[data-rm]"); if (!b) return; setOv(selected, { pre: D(selected).pre.filter((p) => p !== b.dataset.rm) }); render(); });
  dAdd.addEventListener("change", () => { if (!dAdd.value) return; setOv(selected, { pre: D(selected).pre.concat(dAdd.value) }); render(); });
  document.getElementById("d-reset").addEventListener("click", () => { if (!selected) return; const datas = D(selected).datas; delete S.ov[selected]; if (datas.length) S.ov[selected] = { datas }; scheduleSave(); openDrawer(selected); render(); });
  document.getElementById("d-close").addEventListener("click", closeDrawer);
  scrim.addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !drawer.hidden) closeDrawer(); });

  // ===================== 8. PERSISTÊNCIA, BACKUP E PWA =====================
  // No site (Vercel): salva no navegador (localStorage).
  // Dentro do claude.ai: também sincroniza com o banco do artifact.
  const pill = document.getElementById("savepill"), ptxt = document.getElementById("savetxt");
  const setPill = (s, t) => { pill.dataset.s = s; ptxt.textContent = t; };
  const LOCAL_TXT = STANDALONE ? "Salvo neste aparelho" : "Salvo neste navegador";
  let docRef = null, canCloud = false, saveTimer = null, writing = false, dirty = false, lastRemote = "";
  const snapshotJSON = () => JSON.stringify({ v: 1, ov: S.ov, cfg: S.cfg });

  function scheduleSave() {
    lsSet(LS_KEY, snapshotJSON());
    if (!canCloud) { setPill("local", LOCAL_TXT); return; }
    setPill("saving", "Salvando…");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; flush(); }, 700);
  }
  async function flush() {
    if (!canCloud) return;
    if (writing) { dirty = true; return; }
    writing = true; dirty = false;
    const body = JSON.parse(snapshotJSON());
    try { await docRef.set(body); lastRemote = JSON.stringify(body); setPill("cloud", "Salvo na nuvem"); }
    catch (e) {
      if (e && e.code === "unavailable") setTimeout(flush, 800 + Math.random() * 800);
      else { canCloud = false; setPill("local", "Salvo só neste navegador"); }
    } finally { writing = false; if (dirty) flush(); }
  }
  setPill("local", lsGet(LS_KEY) ? LOCAL_TXT : "Estado do PDF");

  (async () => {
    if (!window.claude || !window.claude.use) return;
    let db = null;
    try { db = await window.claude.use("db"); } catch (e) {}
    if (!db) return;
    try { const user = await window.claude.use("user"); canCloud = user ? (await user.isOwner()) !== false : true; } catch (e) { canCloud = true; }
    docRef = db.doc("progresso/estado");
    if (canCloud) document.getElementById("backup-hint").textContent = "Aqui no claude.ai seus dados ficam salvos na nuvem. O backup em JSON serve para levar tudo para o app publicado no Vercel (ou trazer de volta).";
    const timer = setTimeout(() => { if (canCloud) setPill("local", "Nuvem indisponível · salvo neste navegador"); }, 10000);
    docRef.onSnapshot((snap) => {
      if (!snap.metadata.fromCache) clearTimeout(timer);
      if (snap.metadata.hasPendingWrites) return;
      if (snap.exists) {
        const data = snap.data(), js = JSON.stringify(data);
        if (js !== lastRemote && !writing && !dirty && !saveTimer) {
          lastRemote = js;
          const n = normalize(data);
          if (JSON.stringify({ v: 1, ov: n.ov, cfg: n.cfg }) !== snapshotJSON()) {
            S = n; lsSet(LS_KEY, snapshotJSON()); render(); if (selected) openDrawer(selected);
          }
        }
        if (canCloud) setPill("cloud", "Salvo na nuvem");
      } else if (canCloud) setPill("cloud", "Nuvem pronta");
    }, () => { clearTimeout(timer); canCloud = false; setPill("local", "Salvo só neste navegador"); });
  })();

  // Backup
  const msg = document.getElementById("toolmsg");
  document.getElementById("b-export").addEventListener("click", async () => {
    const data = JSON.stringify({ v: 1, ov: S.ov, cfg: S.cfg, exportadoEm: new Date().toISOString() }, null, 2);
    const filename = "grade-enc-backup-" + new Date().toISOString().slice(0, 10) + ".json";
    let dl = null;
    if (window.claude && window.claude.use) { try { dl = await window.claude.use("downloads"); } catch (e) {} }
    if (dl) {
      try { await dl.save({ filename, data }); msg.textContent = "Backup salvo."; }
      catch (e) { msg.textContent = e && e.code === "declined" ? "Download cancelado." : "Não foi possível salvar o arquivo aqui."; }
      return;
    }
    if (STANDALONE) { // site normal: download direto
      const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
      const a = Object.assign(document.createElement("a"), { href: url, download: filename });
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      msg.textContent = "Backup baixado: " + filename;
      return;
    }
    try { await navigator.clipboard.writeText(data); msg.textContent = "JSON copiado para a área de transferência."; }
    catch (e) { msg.textContent = "Exportação indisponível nesta visualização."; }
  });
  document.getElementById("f-import").addEventListener("change", (e) => {
    const f = e.target.files[0]; if (!f) return;
    const r = new FileReader();
    r.onload = () => {
      try { const p = JSON.parse(r.result); if (p.v !== 1) throw 0; S = normalize(p); scheduleSave(); render(); msg.textContent = "Backup importado."; }
      catch (err) { msg.textContent = "Arquivo inválido: use um JSON exportado por esta página."; }
      e.target.value = "";
    };
    r.readAsText(f);
  });
  let resetArmed = false;
  const bReset = document.getElementById("b-reset");
  bReset.addEventListener("click", () => {
    if (!resetArmed) {
      resetArmed = true; bReset.textContent = "Toque de novo para confirmar";
      setTimeout(() => { resetArmed = false; bReset.textContent = "Restaurar tudo como no PDF"; }, 4000);
      return;
    }
    resetArmed = false; bReset.textContent = "Restaurar tudo como no PDF";
    const cfg = S.cfg; S = freshState(); S.cfg = cfg; scheduleSave(); render();
    msg.textContent = "Situações, notas, anotações e datas voltaram ao estado do PDF.";
  });

  // ===================== 9. SUAP (matrículas) =====================
  // O navegador fala com o proxy local/deploy; o proxy encaminha apenas a API oficial do SUAP.
  // A senha só é usada no login. Guardamos o token de renovação e os dados em
  // uma chave separada, que não entra no backup em JSON.
  const SUAP_API = "/api/suap";
  const LS_SUAP = "grade-enc-suap";
  const SUAP_AUTO_MS = 6 * 3600 * 1000;
  const SUAP_DIAG = /[?&]diag\b/.test(location.search); // o botão de diagnóstico só aparece com ?diag=1 no endereço
  const suForm = document.getElementById("su-form"), suUser = document.getElementById("su-user"), suPass = document.getElementById("su-pass"),
    suLogin = document.getElementById("su-login"), suMsg = document.getElementById("su-msg"), suBody = document.getElementById("su-body");
  let suap = { refresh: null, data: null }, suapAccess = null, suapBusy = false, suapDiff = null, suapDiag = "", suapTimesOpen = false, suapTimesDirty = false, suapDiaSel = null, suapEventos = [];
  try { const p = JSON.parse(lsGet(LS_SUAP)); if (p && typeof p === "object") suap = { refresh: p.refresh || null, data: p.data || null }; } catch (e) {}
  const suapSave = () => lsSet(LS_SUAP, JSON.stringify(suap));
  const suapErr = (kind, status) => Object.assign(new Error(kind), { kind, status });

  function suapRequest(url, opts) {
    return fetch(url.startsWith("http") ? url : SUAP_API + url, Object.assign({ credentials: "omit", referrerPolicy: "no-referrer" }, opts));
  }
  const suapPost = (url, body) => suapRequest(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  async function suapRenew() {
    if (!suap.refresh) throw suapErr("auth");
    const r = await suapPost("/token/refresh", { refresh: suap.refresh });
    if (r.status === 400 || r.status === 401 || r.status === 403) { suap.refresh = null; suapAccess = null; suapSave(); throw suapErr("auth", r.status); }
    if (!r.ok) throw suapErr("http", r.status);
    const j = await r.json();
    suapAccess = j.access;
    if (j.refresh) { suap.refresh = j.refresh; suapSave(); }
  }
  async function suapGet(url) {
    if (!suapAccess) await suapRenew();
    const send = () => suapRequest(url, { headers: { Authorization: "Bearer " + suapAccess, Accept: "application/json" } });
    let r = await send();
    if (r.status === 401) { await suapRenew(); r = await send(); }
    if (!r.ok) throw suapErr("http", r.status);
    return r.json();
  }
  async function suapAll(url) {
    let out = [], next = url, guard = 0;
    while (next && guard++ < 10) {
      const j = await suapGet(next);
      out = out.concat(Array.isArray(j.results) ? j.results : []);
      if (typeof j.next === "string") {
        try {
          const p = new URL(j.next).pathname;
          next = p.startsWith("/api/") ? p.slice(4) : null;
        } catch (e) { next = null; }
      } else next = null;
    }
    return out;
  }
  const suapKey = (x) => x.ano_letivo + "/" + x.periodo_letivo;

  /** Coloca uma linha da rota "disciplinas" no mesmo formato do boletim. */
  function disciplinaParaBoletim(d) {
    const sit = d.situacao, medias = Array.isArray(d.medias) ? d.medias : [];
    // MFD = média final da disciplina; MD = média antes da avaliação final; NAF = nota só da avaliação final, nunca usada como média.
    const validas = medias.filter((m) => m && suapNota(m.nota) != null && !/^naf$/i.test(String(m.tipo || "").trim()));
    const media = validas.find((m) => /^mfd$/i.test(String(m.tipo || "").trim())) || validas.find((m) => /final/i.test(m.tipo || "")) || validas.find((m) => /^md$/i.test(String(m.tipo || "").trim())) || validas[validas.length - 1];
    return { codigo_diario: d.id, disciplina: d.descricao || d.sigla, situacao: sit && typeof sit === "object" ? sit.rotulo || sit.status : sit,
      carga_horaria: d.ch_total_aula, numero_faltas: d.qtd_faltas, percentual_carga_horaria_frequentada: d.frequencia,
      media_final_disciplina: media ? media.nota : null, tiposMedia: medias.map((m) => m && m.tipo).filter(Boolean) };
  }
  /** O boletim pode responder com erro no SUAP; por isso a rota "disciplinas" vem primeiro. */
  async function suapBoletim(ano, per) {
    try {
      const r = await suapAll(`/ensino/disciplinas/${ano}.${per}/`);
      if (r.length) return { linhas: r.map(disciplinaParaBoletim), fonte: "disciplinas" };
    } catch (e) { if (e.kind === "auth") throw e; }
    return { linhas: await suapAll(`/ensino/meu-boletim/${ano}/${per}/`), fonte: "boletim" };
  }

  async function suapSync(wanted) {
    if (suapBusy) return;
    suapBusy = true; suMsg.textContent = "Atualizando dados do SUAP…"; renderSuap();
    try {
      const periodos = (await suapAll("/ensino/meus-periodos-letivos/"))
        .filter((x) => Number.isInteger(x.ano_letivo) && Number.isInteger(x.periodo_letivo))
        .sort((a, b) => b.ano_letivo - a.ano_letivo || b.periodo_letivo - a.periodo_letivo);
      if (!periodos.length) throw suapErr("empty");
      const keys = periodos.map(suapKey);
      const key = keys.includes(wanted) ? wanted : keys.includes(S.cfg.atual) ? S.cfg.atual : keys[0];
      const [ano, per] = key.split("/");
      const turmasBase = await suapAll(`/ensino/minhas-turmas-virtuais/${ano}/${per}/`);
      // De cada turma guardamos só nomes de professores e locais; colegas e contatos não são salvos.
      const nomeProf = (x) => (typeof x === "string" ? x : x && (x.nome_usual || x.nome)) || "";
      const turmas = await Promise.all(turmasBase.map(async (t) => {
        if (t.id == null || t.id === "") return t;
        try {
          const det = await suapGet(`/ensino/minha-turma-virtual/${encodeURIComponent(t.id)}/`);
          const professores = (Array.isArray(det.professores) ? det.professores : []).map(nomeProf).filter(Boolean);
          const locais = Array.isArray(t.locais_de_aula) && t.locais_de_aula.filter(Boolean).length ? t.locais_de_aula : Array.isArray(det.locais_de_aula) ? det.locais_de_aula : [];
          return Object.assign({}, t, { professores, locais_de_aula: locais });
        } catch (e) { if (e.kind === "auth") throw e; return t; }
      }));
      // Boletim e avaliações são complementos: se falharem, as matérias ainda aparecem.
      const [bol, ava] = await Promise.allSettled([suapBoletim(ano, per), suapAll("/ensino/minhas-proximas-avaliacoes/")]);
      const trab = await Promise.allSettled(turmas.filter((t) => t.id != null && t.id !== "").map(async (t) =>
        (await suapAll(`/ensino/diarios/${encodeURIComponent(t.id)}/trabalhos/`)).map((x) => Object.assign({}, x, { turma: t.descricao || "" }))));
      const stat = (r) => (r.status === "fulfilled" ? "ok" : (r.reason && r.reason.status) || "falha");
      // A documentação não diz como escrever o semestre nesta rota, então tentamos os formatos comuns.
      let diarios = [], diariosFmt = null;
      for (const fmt of [ano + "." + per, ano + per, ano + "-" + per]) {
        try { const r = await suapAll(`/ensino/diarios/${encodeURIComponent(fmt)}/`); if (r.length) {
            diarios = r.map((d) => ({ id: d.id, disciplina: d.disciplina ? { descricao: d.disciplina.descricao, nome: d.disciplina.nome } : null, horarios: d.horarios, local: d.local, laboratorio: d.laboratorio, professores: (Array.isArray(d.professores) ? d.professores : []).map(nomeProf).filter(Boolean) }));
            diariosFmt = fmt.replace(/\d/g, "9"); break;
          } }
        catch (e) { if (e.kind === "auth") throw e; }
      }
      suap.data = { atualizadoEm: new Date().toISOString(), periodos: keys, periodo: key, turmas,
        boletim: bol.status === "fulfilled" ? bol.value.linhas : [], avaliacoes: ava.status === "fulfilled" ? ava.value : [],
        trabalhos: trab.flatMap((r) => (r.status === "fulfilled" ? r.value : [])), diarios,
        rotas: { boletim: stat(bol), fonteBoletim: bol.status === "fulfilled" ? bol.value.fonte : null, avaliacoes: stat(ava), trabalhos: trab.map(stat), diarios: diariosFmt || "sem dados" } };
      suapSave();
      suMsg.textContent = "";
    } catch (e) {
      suMsg.textContent = suapErrMsg(e);
    } finally { suapBusy = false; renderSuap(); }
  }
  const suapErrMsg = (e) => e.kind === "auth" ? "Sua conexão com o SUAP expirou. Entre de novo para atualizar."
    : e.kind === "empty" ? "O SUAP não retornou períodos letivos para esta conta."
    : e.kind === "http" ? "O SUAP respondeu com erro " + e.status + ". Nada foi alterado, e os últimos dados salvos continuam aqui."
    : "Não foi possível falar com o SUAP. Nada foi alterado, e os últimos dados salvos continuam aqui.";

  /** Aceita AAAA-MM-DD (com ou sem hora) e DD/MM/AAAA. */
  function suapDate(v) {
    const s = String(v || "");
    const a = /^(\d{4}-\d{2}-\d{2})/.exec(s); if (a) return parseDay(a[1]);
    const b = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(s); return b ? parseDay(b[3] + "-" + b[2] + "-" + b[1]) : null;
  }
  /** Avaliações e trabalhos do SUAP em um formato único. */
  function suapEvents() {
    const d = suap.data; if (!d) return [];
    const turmas = Array.isArray(d.turmas) ? d.turmas : [];
    const codeOf = (txt) => {
      const c = suapMatch(txt); if (c) return c;
      const t = turmas.find((x) => x.sigla && nameTokens(txt || "").includes(nameTokens(x.sigla)));
      return t ? suapMatch(t.descricao) : null;
    };
    const av = (Array.isArray(d.avaliacoes) ? d.avaliacoes : []).map((a) => ({ code: codeOf(a.diario), tipo: a.tipo || a.sigla || "Avaliação", titulo: a.descricao || a.sigla || "", ctx: a.diario || "", t: suapDate(a.data), raw: a.data }));
    const tr = (Array.isArray(d.trabalhos) ? d.trabalhos : []).map((x) => ({ code: suapMatch(x.turma), tipo: "Trabalho", titulo: x.titulo || "", ctx: x.turma || "", t: suapDate(x.data_limite), raw: x.data_limite,
      url: typeof x.url === "string" && x.url.startsWith("https://suap.ifmt.edu.br/") ? x.url : "" }));
    return av.concat(tr);
  }

  /** Limite de faltas: o IFMT exige 75% de frequência, então cabem até 25% da carga horária. */
  function faltasHtml(b) {
    if (!b || b.numero_faltas == null || isNaN(+b.numero_faltas)) return "";
    const n = +b.numero_faltas, ch = +b.carga_horaria, max = ch > 0 ? Math.floor(ch * 0.25) : null, rest = max == null ? null : max - n;
    const freq = b.percentual_carga_horaria_frequentada != null ? " · frequência " + esc(b.percentual_carga_horaria_frequentada) + "%" : "";
    const warn = rest == null ? "" : rest < 0 ? "Acima do limite de 25% de faltas" : rest <= max * 0.25 ? (rest === 0 ? "No limite: nenhuma falta a mais" : "Perto do limite: cabem só mais " + rest) : "";
    return `<span class="suinfo"><b>Faltas</b> ${n}${max != null ? " de até " + max : ""}${freq}</span>${warn ? `<span class="needcur">${warn}</span>` : ""}`;
  }

  // ---------- Horários: "2V23" = segunda, tarde, 2ª e 3ª aulas ----------
  const DIAS = { 1: "Domingo", 2: "Segunda", 3: "Terça", 4: "Quarta", 5: "Quinta", 6: "Sexta", 7: "Sábado" };
  const TURNOS = { M: "Manhã", V: "Tarde", N: "Noite" }, TURNO_ORD = { M: 0, V: 1, N: 2 };
  const CLOCK_RE = /\d{1,2}\s*[:h]\s*\d{2}/i;
  function parseHorarios(txt) {
    const itens = [], brutos = [];
    String(txt || "").split("/").map((x) => x.trim()).filter(Boolean).forEach((parte) => {
      const m = /^([1-7]+)\s*([MVTN])\s*(\d+)$/i.exec(parte);
      if (!m) { brutos.push(parte); return; }
      const turno = m[2].toUpperCase() === "T" ? "V" : m[2].toUpperCase(), aulas = [...new Set([...m[3]].map(Number))].sort((a, b) => a - b);
      const blocos = [];
      aulas.forEach((n, i) => { if (i && n === aulas[i - 1] + 1) blocos[blocos.length - 1].push(n); else blocos.push([n]); });
      [...m[1]].forEach((d) => blocos.forEach((b) => itens.push({ dia: +d, turno, aulas: b })));
    });
    return { itens, brutos };
  }
  function aulasTxt(a) {
    if (a.length === 1) return a[0] + "ª aula";
    if (a.length === 2) return a[0] + "ª e " + a[1] + "ª aulas";
    return a.every((x, i) => !i || x === a[i - 1] + 1) ? a[0] + "ª a " + a[a.length - 1] + "ª aulas" : a.map((x) => x + "ª").join(", ") + " aulas";
  }
  const horaValida = (v) => typeof v === "string" && /^\d{2}:\d{2}$/.test(v);
  /** Horários do campus (data.js); o que você preencher no app tem prioridade. */
  function tabelaAulas() {
    const meu = S.cfg.aulas && typeof S.cfg.aulas === "object" ? S.cfg.aulas : {}, out = {};
    new Set([...Object.keys(GRADE.AULAS || {}), ...Object.keys(meu)]).forEach((k) => {
      const m = Array.isArray(meu[k]) ? meu[k] : [], p = (GRADE.AULAS || {})[k] || [];
      out[k] = [0, 1].map((i) => (horaValida(m[i]) ? m[i] : p[i] || ""));
    });
    return out;
  }
  function relogio(turno, aulas) {
    const t = tabelaAulas(), ini = (t[turno + aulas[0]] || [])[0], fim = (t[turno + aulas[aulas.length - 1]] || [])[1];
    return horaValida(ini) && horaValida(fim) ? ini + "–" + fim : "";
  }
  function diaCodigo(v) {
    const n = norm(v || "").trim();
    if (/^[1-7]$/.test(n)) return +n;
    const i = ["dom", "seg", "ter", "qua", "qui", "sex", "sab"].findIndex((x) => n.startsWith(x));
    return i < 0 ? null : i + 1;
  }
  const diarioDa = (t) => {
    const l = suap.data && Array.isArray(suap.data.diarios) ? suap.data.diarios : [];
    return l.find((d) => String(d.id) === String(t.id)) || l.find((d) => { const n = d.disciplina && (d.disciplina.descricao || d.disciplina.nome); return n && nameTokens(n) === nameTokens(t.descricao); }) || null;
  };
  const nomeLocal = (x) => (!x ? "" : typeof x === "string" ? x : x.sala || x.descricao || x.nome || "");
  function infoTurma(t) {
    const d = diarioDa(t);
    const locais = Array.isArray(t.locais_de_aula) ? t.locais_de_aula.filter(Boolean) : [];
    const local = locais.length ? locais.join(" · ") : d ? [nomeLocal(d.local), nomeLocal(d.laboratorio)].filter(Boolean).join(" · ") : "";
    const profs = Array.isArray(t.professores) && t.professores.length ? t.professores : d && Array.isArray(d.professores) ? d.professores : [];
    return { local, prof: profs.filter((x) => typeof x === "string").join(", ") };
  }
  /** Aulas de uma matéria. Usa o horário de relógio do SUAP, se vier; senão, o código e a sua tabela. */
  function aulasDaTurma(t) {
    const d = diarioDa(t);
    const api = (d && Array.isArray(d.horarios) ? d.horarios : []).map((h) => ({ dia: diaCodigo(h && h.dia), hora: h && h.horario })).filter((h) => h.dia && CLOCK_RE.test(h.hora || ""));
    const cod = parseHorarios(t.horarios_de_aula);
    const coberto = cod.itens.length && cod.itens.every((x) => relogio(x.turno, x.aulas));
    if (api.length && !coberto) return { itens: api.map((h) => ({ dia: h.dia, relogio: String(h.hora).replace(/\s*[-–]\s*/, "–"), detalhe: "", ord: String(h.hora) })), brutos: [], doSuap: true };
    return { itens: cod.itens.map((x) => ({ dia: x.dia, turno: x.turno, aulas: x.aulas, relogio: relogio(x.turno, x.aulas), detalhe: TURNOS[x.turno] + " · " + aulasTxt(x.aulas), ord: TURNO_ORD[x.turno] + "-" + String(x.aulas[0]).padStart(2, "0") })), brutos: cod.brutos, doSuap: false };
  }
  /** Todas as aulas em um só formato, com início e fim em minutos quando a hora é conhecida. */
  function eventosDaSemana(turmas) {
    const ordem = turmas.slice().sort((a, b) => String(suapMatch(a.descricao) || "zz").localeCompare(String(suapMatch(b.descricao) || "zz")) || String(a.descricao).localeCompare(String(b.descricao)));
    const out = [];
    turmas.forEach((t) => {
      const code = suapMatch(t.descricao), info = infoTurma(t), i = ordem.indexOf(t), cor = i < 6 ? `var(--s${i + 1})` : "var(--pend)";
      aulasDaTurma(t).itens.forEach((x) => {
        const m = [...String(x.relogio || "").matchAll(/(\d{1,2})\s*[:h]\s*(\d{2})/gi)].map((h) => +h[1] * 60 + +h[2]);
        out.push(Object.assign({ nome: t.descricao || t.sigla || "Matéria", code, info, cor, ini: m.length >= 2 ? m[0] : null, fim: m.length >= 2 ? m[1] : null }, x));
      });
    });
    return out;
  }
  const blocoAttrs = (x) => `style="--c:${x.cor}"${x.ini != null ? ` data-d="${x.dia}" data-i="${x.ini}" data-f="${x.fim}"` : ""}`;
  function blocoInner(x, comDetalhe) {
    return `<span class="suhora">${esc(x.relogio || x.detalhe)}<span class="sutag" hidden>agora</span></span><span class="sunome">${esc(x.nome)}</span>${comDetalhe && x.relogio && x.detalhe ? `<small>${esc(x.detalhe)}</small>` : ""}${x.info.prof ? `<small>${esc(x.info.prof)}</small>` : ""}${x.info.local ? `<small>${esc(x.info.local)}</small>` : ""}`;
  }
  const PX_MIN = 1.25;
  /** Agenda da semana: a altura de cada bloco é a duração real, e os intervalos aparecem. */
  function agendaHtml(eventos) {
    const com = eventos.filter((x) => x.ini != null && x.fim > x.ini);
    const sem = eventos.filter((x) => !com.includes(x));
    const avisoSem = sem.length ? `<p class="msg stl-sem"><b>Sem hora definida:</b> ${sem.map((x) => esc(x.nome + " (" + DIAS[x.dia] + (x.detalhe ? " · " + x.detalhe : "") + ")")).join(", ")}.</p>` : "";
    if (!com.length) return avisoSem ? `<div class="stl-wrap">${avisoSem}</div>` : "";
    const diaSet = new Set([2, 3, 4, 5, 6]); com.forEach((x) => diaSet.add(x.dia));
    const dias = [...diaSet].sort((a, b) => a - b), hoje = new Date().getDay() + 1;
    const ini = Math.floor(Math.min(...com.map((x) => x.ini)) / 60) * 60, fim = Math.ceil(Math.max(...com.map((x) => x.fim)) / 60) * 60;
    const horas = []; for (let h = ini; h <= fim; h += 60) horas.push(h);
    const colunas = dias.map((dia) => {
      const lista = com.filter((x) => x.dia === dia).sort((a, b) => a.ini - b.ini || a.fim - b.fim);
      // Aulas que se sobrepõem (choque de horário) ficam lado a lado.
      const blocos = []; let grupo = [], fimGrupo = -1;
      const fecha = () => { const faixas = []; grupo.forEach((x) => { let f = faixas.findIndex((v) => v <= x.ini); if (f < 0) { f = faixas.length; faixas.push(0); } faixas[f] = x.fim; x.faixa = f; }); grupo.forEach((x) => { x.faixas = faixas.length; blocos.push(x); }); grupo = []; };
      lista.forEach((x) => { if (grupo.length && x.ini >= fimGrupo) { fecha(); fimGrupo = -1; } grupo.push(x); fimGrupo = Math.max(fimGrupo, x.fim); });
      if (grupo.length) fecha();
      const html = blocos.map((x) => {
        const pos = `top:${(x.ini - ini) * PX_MIN}px;height:${(x.fim - x.ini) * PX_MIN - 3}px;left:calc(${(x.faixa / x.faixas) * 100}% + 3px);width:calc(${100 / x.faixas}% - 6px)`;
        const titulo = esc([x.nome, x.relogio, x.info.prof, x.info.local].filter(Boolean).join(" · "));
        const tag = x.code ? "button" : "div";
        return `<${tag}${x.code ? ` type="button" data-open="${x.code}"` : ""} class="tbloco${x.faixas > 1 ? " choque" : ""}" title="${titulo}" ${blocoAttrs(x)} data-pos="${pos}">${blocoInner(x, false)}</${tag}>`.replace(/style="--c:([^"]*)"/, `style="--c:$1;${pos}"`).replace(/ data-pos="[^"]*"/, "");
      }).join("");
      return `<section class="stl-col${dia === hoje ? " hoje" : ""}" aria-label="${DIAS[dia]}">${html}</section>`;
    }).join("");
    return `<div class="stl-wrap"><div class="stl" style="--cols:${dias.length};--hora:${60 * PX_MIN}px">
      <div class="stl-head" aria-hidden="true"><span></span>${dias.map((d) => `<div class="stl-dia${d === hoje ? " hoje" : ""}">${DIAS[d]}${d === hoje ? "<em>hoje</em>" : ""}</div>`).join("")}</div>
      <div class="stl-body" style="height:${(fim - ini) * PX_MIN}px">
        <div class="stl-eixo" aria-hidden="true">${horas.map((h) => `<span style="top:${(h - ini) * PX_MIN}px">${h / 60}h</span>`).join("")}</div>${colunas}
      </div></div>${avisoSem}</div>`;
  }
  /** Celular: um dia por vez, começando por hoje ou pelo próximo dia com aula. */
  function semanaHtml(eventos) {
    const porDia = {}; eventos.forEach((x) => (porDia[x.dia] = porDia[x.dia] || []).push(x));
    const dias = Object.keys(porDia).map(Number).sort((a, b) => a - b); if (!dias.length) return "";
    const hoje = new Date().getDay() + 1;
    if (!dias.includes(suapDiaSel)) suapDiaSel = dias.find((d) => d >= hoje) || dias[0];
    const curto = (d) => DIAS[d].slice(0, 3);
    return `<div class="suweek">
      <div class="sutabs" role="group" aria-label="Dia da semana">${dias.map((d) => `<button type="button" data-dia="${d}" aria-pressed="${d === suapDiaSel}"${d === hoje ? ' class="hoje"' : ""}>${curto(d)}</button>`).join("")}</div>
      ${dias.map((dia) => `<div class="sudia${dia === hoje ? " hoje" : ""}${dia === suapDiaSel ? " sel" : ""}" data-dia-painel="${dia}"><h3>${DIAS[dia]}${dia === hoje ? '<span class="eyebrow">hoje</span>' : ""}</h3>${porDia[dia].sort((a, b) => a.ord.localeCompare(b.ord)).map((x) => {
        const tag = x.code ? "button" : "div";
        return `<${tag}${x.code ? ` type="button" data-open="${x.code}"` : ""} class="suaula" ${blocoAttrs(x)}>${blocoInner(x, true)}</${tag}>`;
      }).join("")}</div>`).join("")}
    </div>`;
  }
  /** "Agora" e "Próxima aula": recalculado a cada minuto, sem redesenhar a tela. */
  function suapAgora() {
    const el = document.getElementById("su-agora");
    const blocos = suBody.querySelectorAll("[data-d]");
    const n = new Date(), hoje = n.getDay() + 1, min = n.getHours() * 60 + n.getMinutes();
    const ativo = suap.data && suap.data.periodo === S.cfg.atual;
    blocos.forEach((b) => {
      const on = !!ativo && +b.dataset.d === hoje && +b.dataset.i <= min && min < +b.dataset.f;
      b.classList.toggle("agora", on);
      const t = b.querySelector(".sutag"); if (t) t.hidden = !on;
    });
    if (!el) return;
    const ev = ativo ? suapEventos.filter((x) => x.ini != null && x.fim > x.ini) : [];
    if (!ev.length) { el.hidden = true; el.innerHTML = ""; return; }
    const hm = (m) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
    const atual = ev.find((x) => x.dia === hoje && x.ini <= min && min < x.fim);
    const prox = ev.map((x) => { let d = (x.dia - hoje + 7) % 7; if (d === 0 && x.ini <= min) d = 7; return { x, d }; }).sort((a, b) => a.d - b.d || a.x.ini - b.x.ini)[0];
    const quando = prox.d === 0 ? "hoje" : prox.d === 1 ? "amanhã" : DIAS[prox.x.dia].toLowerCase();
    const proxTxt = `<span><b>Próxima:</b> ${esc(prox.x.nome)}, ${quando} às ${hm(prox.x.ini)}</span>`;
    el.innerHTML = (atual ? `<span class="sunow" style="--c:${atual.cor}"><b>Agora:</b> ${esc(atual.nome)}, até ${hm(atual.fim)}</span>` : "") + proxTxt;
    el.hidden = false;
  }
  setInterval(suapAgora, 60000);
  /** Tabela do campus: o SUAP só informa turno e número da aula, então cada horário é preenchido uma vez. */
  function tabelaHtml(turmas) {
    const slots = new Set();
    turmas.forEach((t) => { const a = aulasDaTurma(t); if (!a.doSuap) a.itens.forEach((x) => x.aulas.forEach((n) => slots.add(x.turno + n))); });
    if (!slots.size) return "";
    const t = tabelaAulas();
    const lista = [...slots].filter((k) => !horaValida((t[k] || [])[0]) || !horaValida((t[k] || [])[1])).sort((a, b) => TURNO_ORD[a[0]] - TURNO_ORD[b[0]] || +a.slice(1) - +b.slice(1));
    if (!lista.length) return "";
    const aberto = suapTimesOpen;
    return `<details class="panel sutimes" id="su-times"${aberto ? " open" : ""}><summary>Horários de relógio das aulas <span class="msg">${lista.length} por preencher</span></summary>
      <p class="msg">O SUAP informa turno e número da aula. Preencha uma vez com o horário do seu campus para ver a hora de cada aula.</p>
      <div class="sutimegrid">${lista.map((k) => `<div class="sutime"><span>${TURNOS[k[0]]} · ${k.slice(1)}ª aula</span><input type="time" data-slot="${k}" data-i="0" value="${esc(horaValida((t[k] || [])[0]) ? t[k][0] : "")}" aria-label="Início: ${TURNOS[k[0]]}, ${k.slice(1)}ª aula"><input type="time" data-slot="${k}" data-i="1" value="${esc(horaValida((t[k] || [])[1]) ? t[k][1] : "")}" aria-label="Fim: ${TURNOS[k[0]]}, ${k.slice(1)}ª aula"></div>`).join("")}</div>
    </details>`;
  }

  // ---------- Comparação do boletim com a grade (nada muda sem a sua aprovação) ----------
  function suapSituacao(v) {
    const n = norm(v || "");
    if (/aprov/.test(n) && /reprov/.test(n)) return "desconhecida";
    if (/^(aprovad|aproveit|dispens|certific)/.test(n)) return "feita";
    if (/^cursando/.test(n)) return "cursando";
    if (/reprov|tranc|cancel/.test(n)) return "nao-concluida";
    return "desconhecida";
  }
  const suapNota = (v) => { if (v == null || v === "") return null; const n = parseFloat(String(v).replace(",", ".")); return isNaN(n) ? null : n; };
  async function suapCompare() {
    const keys = (suap.data && suap.data.periodos || []).filter((k) => /^\d{4}\/\d+$/.test(k));
    if (suapBusy || !keys.length) return;
    suapBusy = true; suapDiff = null; renderSuap();
    try {
      const linhas = [], falhas = [];
      let ultimoErro = null;
      for (let i = 0; i < keys.length; i++) {
        suMsg.textContent = "Lendo boletim " + (i + 1) + " de " + keys.length + "…";
        try { const [ano, per] = keys[i].split("/"); (await suapBoletim(ano, per)).linhas.forEach((r) => linhas.push({ r, periodo: keys[i] })); }
        catch (e) { if (e.kind === "auth") throw e; falhas.push(keys[i]); ultimoErro = e; }
      }
      if (falhas.length === keys.length) throw ultimoErro; // sem nenhum boletim lido, não há o que comparar
      const notaDe = (r) => { const f = suapNota(r.media_final_disciplina); return f != null ? f : suapNota(r.media_disciplina); };
      const escala = linhas.some(({ r }) => (notaDe(r) || 0) > 10) ? 10 : 1; // alguns cursos usam notas de 0 a 100
      const semPar = new Set(), naoReconhecidas = new Set(), porCodigo = {};
      linhas.forEach(({ r, periodo }) => {
        const code = suapMatch(r.disciplina), sit = suapSituacao(r.situacao);
        if (!code) { if (r.disciplina) semPar.add(r.disciplina); return; }
        if (sit === "desconhecida" && r.situacao) naoReconhecidas.add(r.situacao);
        const nota = notaDe(r), item = { periodo, sit, nota: nota == null ? null : Math.round((nota / escala) * 100) / 100 };
        (porCodigo[code] = porCodigo[code] || []).push(item);
      });
      const rank = (k) => { const m = k.split("/"); return +m[0] * 10 + +m[1]; };
      const fmtSt = (st) => STATUS_LABEL[st].toLowerCase(), fmtN = (n) => (n === "" || n == null ? "—" : String(n).replace(".", ","));
      const itens = [];
      Object.keys(porCodigo).sort().forEach((code) => {
        const hist = porCodigo[code].sort((a, b) => rank(b.periodo) - rank(a.periodo));
        const alvo = hist.find((x) => x.sit === "feita") || (hist[0].sit === "cursando" && hist[0].periodo === keys[0] ? hist[0] : null);
        if (!alvo) return;
        const d = D(code), patch = {}, mudancas = [];
        if (d.status !== alvo.sit) { patch.status = alvo.sit; mudancas.push("Situação: " + fmtSt(d.status) + " → " + fmtSt(alvo.sit)); }
        if (alvo.sit === "feita" && alvo.nota != null && +d.nota !== alvo.nota) { patch.nota = alvo.nota; mudancas.push("Nota: " + fmtN(d.nota) + " → " + fmtN(alvo.nota)); }
        if (d.sem !== alvo.periodo) { patch.sem = alvo.periodo; mudancas.push("Semestre: " + (d.sem || "—") + " → " + alvo.periodo); }
        if (mudancas.length) itens.push({ code, patch, mudancas });
      });
      suapDiff = { itens, semPar: [...semPar], naoReconhecidas: [...naoReconhecidas], falhas };
      suMsg.textContent = "";
    } catch (e) { suMsg.textContent = suapErrMsg(e); }
    finally { suapBusy = false; renderSuap(); }
  }
  function suapDiffHtml() {
    const x = suapDiff; if (!x) return "";
    const nota = (rot, l) => (l.length ? `<p class="msg"><b>${rot}:</b> ${l.map(esc).join(", ")}.</p>` : "");
    return `<div class="panel sudiffs">
      <h3 class="suh">Comparação com o boletim</h3>
      ${x.itens.length ? `<p class="msg">Revise antes de aplicar. Desmarque o que não quiser mudar.</p>
        <div class="sudifflist">${x.itens.map((i) => `<label class="sudiff"><input type="checkbox" data-diff="${i.code}" checked><span><b>ENC-${i.code} ${esc(BYCODE[i.code].name)}</b><small>${i.mudancas.map(esc).join(" · ")}</small></span></label>`).join("")}</div>
        <div class="tools"><button type="button" class="btn primary" data-su="apply">Aplicar selecionadas</button><button type="button" class="btn ghost" data-su="cancel">Cancelar</button></div>`
      : `<p class="msg">${x.falhas.length ? "Nenhuma diferença nos períodos que foi possível ler." : "A grade já está igual ao boletim."}</p><div class="tools"><button type="button" class="btn ghost" data-su="cancel">Fechar</button></div>`}
      ${nota("Sem par na grade", x.semPar)}${nota("Situações não reconhecidas (ignoradas)", x.naoReconhecidas)}${nota("Períodos que falharam", x.falhas)}
    </div>`;
  }

  /** Mostra só o formato dos dados, sem nomes nem valores pessoais, para ajustar o app. */
  function suapDiagnostico() {
    const d = suap.data || {};
    const mask = (v) => (v == null ? null : String(v).replace(/[0-9]/g, "9").replace(/\p{L}/gu, "a").slice(0, 40));
    const uniq = (l) => [...new Set(l.filter((x) => x != null && x !== ""))].slice(0, 15);
    const lst = (v) => (Array.isArray(v) ? v : []);
    const chaves = (l) => [...new Set(lst(l).flatMap((x) => Object.keys(x || {})))];
    return JSON.stringify({
      periodos: lst(d.periodos).length, rotas: d.rotas || null,
      turmas: { total: lst(d.turmas).length, campos: chaves(d.turmas), comParNaGrade: lst(d.turmas).filter((t) => suapMatch(t.descricao)).length, comProfessor: lst(d.turmas).filter((t) => infoTurma(t).prof).length, comLocal: lst(d.turmas).filter((t) => infoTurma(t).local).length, horarios: uniq(lst(d.turmas).map((t) => mask(t.horarios_de_aula))), siglas: uniq(lst(d.turmas).map((t) => mask(t.sigla))) },
      boletim: { total: lst(d.boletim).length, campos: chaves(d.boletim), situacoes: uniq(lst(d.boletim).map((b) => b.situacao)), medias: uniq(lst(d.boletim).map((b) => mask(b.media_final_disciplina))), tiposMedia: uniq(lst(d.boletim).flatMap((b) => lst(b.tiposMedia))), cargas: uniq(lst(d.boletim).map((b) => b.carga_horaria)), comFaltas: lst(d.boletim).filter((b) => b.numero_faltas != null).length, ligadasATurma: lst(d.turmas).filter((t) => lst(d.boletim).some((x) => String(x.codigo_diario) === String(t.id) || (x.disciplina && suapMatch(x.disciplina) && suapMatch(x.disciplina) === suapMatch(t.descricao)))).length },
      avaliacoes: { total: lst(d.avaliacoes).length, campos: chaves(d.avaliacoes), tipos: uniq(lst(d.avaliacoes).map((a) => a.tipo)), datas: uniq(lst(d.avaliacoes).map((a) => mask(a.data))), comPar: suapEvents().filter((e) => e.code && e.tipo !== "Trabalho").length },
      diarios: { total: lst(d.diarios).length, campos: chaves(d.diarios), dias: uniq(lst(d.diarios).flatMap((x) => lst(x.horarios).map((h) => h && h.dia))), horarios: uniq(lst(d.diarios).flatMap((x) => lst(x.horarios).map((h) => mask(h && h.horario)))), camposLocal: chaves(lst(d.diarios).map((x) => (x.local && typeof x.local === "object" ? x.local : {}))), camposDisciplina: chaves(lst(d.diarios).map((x) => (x.disciplina && typeof x.disciplina === "object" ? x.disciplina : {}))) },
      trabalhos: { total: lst(d.trabalhos).length, campos: chaves(d.trabalhos), datas: uniq(lst(d.trabalhos).map((t) => mask(t.data_limite))) },
    }, null, 2);
  }

  /** Associa a matéria do SUAP a uma disciplina da grade pelo nome (o maior nome contido vence). */
  const nameTokens = (s) => " " + norm(s).replace(/[^a-z0-9]+/g, " ").trim() + " ";
  function suapMatch(descricao) {
    const t = nameTokens(descricao || "");
    let best = null, size = 0;
    CAT.forEach(([code, name]) => { const n = nameTokens(name); if (t.includes(n) && n.length > size) { best = code; size = n.length; } });
    return best;
  }
  function renderSuap() {
    const painel = document.getElementById("su-times"); if (painel) suapTimesOpen = painel.open;
    const linked = !!suap.refresh, d = suap.data;
    suForm.hidden = linked;
    suLogin.disabled = suapBusy;
    if (!d) { suBody.innerHTML = linked && !suapBusy ? `<div class="tools"><button type="button" class="btn" data-su="sync">Atualizar</button><button type="button" class="btn ghost" data-su="out">Desconectar</button></div>` : ""; return; }
    const turmas = Array.isArray(d.turmas) ? d.turmas : [], boletim = Array.isArray(d.boletim) ? d.boletim : [];
    const when = new Date(d.atualizadoEm);
    const eventos = eventosDaSemana(turmas); suapEventos = eventos;
    const found = new Set();
    const cards = turmas.map((t) => {
      const code = suapMatch(t.descricao); if (code) found.add(code);
      const b = boletim.find((x) => (x.codigo_diario != null && String(x.codigo_diario) === String(t.id)) || (x.disciplina && (nameTokens(x.disciplina) === nameTokens(t.descricao) || (code && suapMatch(x.disciplina) === code))));
      const dd = code ? D(code) : null;
      const info = infoTurma(t), locais = info.local;
      const aulasT = aulasDaTurma(t);
      const horarioLinhas = aulasT.itens.slice().sort((a, b) => a.dia - b.dia || a.ord.localeCompare(b.ord)).map((x) => `<span class="suinfo"><b>${DIAS[x.dia]}</b> ${esc([x.relogio, x.detalhe].filter(Boolean).join(" · "))}</span>`).join("")
        + aulasT.brutos.map((b) => `<span class="suinfo"><b>Horário</b> ${esc(b)}</span>`).join("");
      const inner = `<span class="suname">${esc(t.descricao || t.sigla || "Matéria sem nome")}</span>
        <span class="sucode mono">${code ? "ENC-" + code : "Sem par na grade"}${t.sigla ? " · " + esc(t.sigla) : ""}</span>
        ${horarioLinhas}
        ${info.prof ? `<span class="suinfo"><b>Professor</b> ${esc(info.prof)}</span>` : ""}
        ${locais ? `<span class="suinfo"><b>Local</b> ${esc(locais)}</span>` : ""}
        ${faltasHtml(b)}
        ${b && b.situacao ? `<span class="suinfo"><b>Situação</b> ${esc(b.situacao)}</span>` : ""}
        ${dd && dd.status !== "cursando" && d.periodo === S.cfg.atual ? `<span class="needcur">Na grade do app: ${STATUS_LABEL[dd.status].toLowerCase()}</span>` : ""}`;
      const cor = (eventos.find((x) => x.nome === (t.descricao || t.sigla || "Matéria")) || {}).cor || "var(--line)";
      return code ? `<button type="button" class="sucard" style="--c:${cor}" data-open="${code}">${inner}</button>` : `<div class="sucard" style="--c:${cor}">${inner}</div>`;
    }).join("");
    const missing = d.periodo === S.cfg.atual ? CODES.filter((c) => D(c).status === "cursando" && !found.has(c)) : [];
    const av = suapEvents().filter((x) => !x.t || daysUntil(x.t) >= 0).sort((x, y) => (x.t || Infinity) - (y.t || Infinity)).map((x) =>
      `<li class="ditem suav"><span class="dtype">${esc(x.tipo)}</span><span class="dtxt"><b>${x.t ? x.t.toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" }) : esc(x.raw || "Sem data")}</b><small>${esc([x.ctx, x.titulo].filter(Boolean).join(" · "))}${x.t ? ' · <span class="drel">' + relDay(daysUntil(x.t)) + "</span>" : ""}</small></span></li>`).join("");
    suBody.innerHTML = `
      <div class="sutools">
        <label class="sup"><span class="eyebrow">Período</span><select id="su-periodo" aria-label="Período letivo"${linked ? "" : " disabled"}>${(d.periodos || []).map((k) => `<option${k === d.periodo ? " selected" : ""}>${esc(k)}</option>`).join("")}</select></label>
        ${linked ? `<button type="button" class="btn" data-su="sync"${suapBusy ? " disabled" : ""}>Atualizar</button><button type="button" class="btn" data-su="compare"${suapBusy ? " disabled" : ""}>Comparar com a grade</button>` : ""}
        <button type="button" class="btn ghost" data-su="out"${suapBusy ? " disabled" : ""}>${linked ? "Desconectar" : "Apagar dados do SUAP"}</button>
        <span class="msg">${isNaN(when) ? "" : "Atualizado em " + when.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</span>
      </div>
      ${suapDiffHtml()}
      <div class="suagora" id="su-agora" hidden></div>
      ${agendaHtml(eventos)}
      ${semanaHtml(eventos)}
      ${tabelaHtml(turmas)}
      ${turmas.length ? `<h3 class="suh">Matérias</h3><div class="sugrid">${cards}</div>` : '<div class="empty">O SUAP não retornou matérias neste período.</div>'}
      ${missing.length ? `<div class="alert">Marcadas como “cursando” no app, mas fora desta lista: ${missing.map((c) => "ENC-" + c + " " + esc(BYCODE[c].name)).join(", ")}.</div>` : ""}
      ${av ? `<div class="suavs"><h3 class="suh">Próximas avaliações e trabalhos no SUAP</h3><ul class="dlist">${av}</ul></div>` : ""}
      ${SUAP_DIAG ? `<div class="tools"><button type="button" class="btn ghost" data-su="diag">Ver diagnóstico</button></div>` : ""}
      ${suapDiag ? `<div class="sudiag"><p class="msg">Só o formato dos dados, sem nomes, notas ou salas. Confira antes de enviar.</p><pre class="calc" id="su-diag">${esc(suapDiag)}</pre></div>` : ""}`;
    suapAgora();
  }
  suForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (suapBusy) return;
    const username = suUser.value.trim(), password = suPass.value;
    if (!username || !password) { suMsg.textContent = "Preencha matrícula e senha."; return; }
    suapBusy = true; suLogin.disabled = true; suMsg.textContent = "Conectando ao SUAP…";
    let ok = false;
    try {
      const r = await suapPost("/token/pair", { username, password });
      if (r.ok) {
        const j = await r.json();
        suapAccess = j.access; suap.refresh = j.refresh; suapSave(); ok = true;
      } else suMsg.textContent = r.status === 401 || r.status === 403
        ? "O SUAP recusou o acesso. Confira matrícula e senha. Se você só entra pelo Gov.BR ou usa verificação em duas etapas, este login pode não funcionar."
        : "O SUAP respondeu com erro " + r.status + ". Tente de novo mais tarde.";
    } catch (err) { suMsg.textContent = "Não foi possível falar com o SUAP. Confira sua internet e tente de novo."; }
    suPass.value = ""; suapBusy = false; suLogin.disabled = false;
    if (ok) { suUser.value = ""; suapSync(); }
  });
  suBody.addEventListener("click", (e) => {
    const o = e.target.closest("[data-open]"); if (o) { openDrawer(o.dataset.open); return; }
    const diaBtn = e.target.closest("[data-dia]");
    if (diaBtn) {
      suapDiaSel = +diaBtn.dataset.dia;
      suBody.querySelectorAll("[data-dia]").forEach((x) => x.setAttribute("aria-pressed", String(x === diaBtn)));
      suBody.querySelectorAll("[data-dia-painel]").forEach((x) => x.classList.toggle("sel", +x.dataset.diaPainel === suapDiaSel));
      return;
    }
    const b = e.target.closest("[data-su]"); if (!b || suapBusy) return; // sem isso, uma atualização em curso regravaria dados apagados
    if (b.dataset.su === "sync") suapSync(suap.data && suap.data.periodo);
    else if (b.dataset.su === "compare") suapCompare();
    else if (b.dataset.su === "cancel") { suapDiff = null; renderSuap(); }
    else if (b.dataset.su === "diag") {
      suapDiag = suapDiag ? "" : suapDiagnostico();
      if (suapDiag && navigator.clipboard) navigator.clipboard.writeText(suapDiag).then(() => { suMsg.textContent = "Diagnóstico copiado."; }, () => {});
      renderSuap();
    } else if (b.dataset.su === "apply") {
      const marcados = new Set([...suBody.querySelectorAll("[data-diff]:checked")].map((c) => c.dataset.diff));
      const aplicar = suapDiff.itens.filter((i) => marcados.has(i.code));
      aplicar.forEach((i) => setOv(i.code, i.patch));
      suapDiff = null;
      suMsg.textContent = aplicar.length === 1 ? "1 matéria atualizada na grade." : aplicar.length + " matérias atualizadas na grade.";
      render();
    } else { suap = { refresh: null, data: null }; suapAccess = null; suapDiff = null; suapDiag = ""; try { localStorage.removeItem(LS_SUAP); } catch (err) {} suMsg.textContent = "Desconectado. Os dados do SUAP foram apagados deste aparelho."; renderSuap(); }
  });
  suBody.addEventListener("change", (e) => {
    if (e.target.id === "su-periodo") { suapSync(e.target.value); return; }
    const k = e.target.dataset && e.target.dataset.slot; if (!k) return;
    const t = Object.assign({}, tabelaAulas()), par = (t[k] || ["", ""]).slice();
    par[+e.target.dataset.i] = e.target.value;
    if (par[0] || par[1]) t[k] = par; else delete t[k];
    S.cfg.aulas = t; scheduleSave(); suapTimesDirty = true;
  });
  // Redesenha só ao sair da tabela; assim o foco não se perde entre um campo e outro.
  suBody.addEventListener("focusout", (e) => {
    if (suapTimesDirty && !(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest("#su-times"))) { suapTimesDirty = false; renderSuap(); }
  });

  // PWA: service worker (modo offline) e botão "Instalar app"
  if (STANDALONE) {
    if ("serviceWorker" in navigator && location.protocol === "https:") {
      window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
    }
    const installed = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
    const box = document.getElementById("install"), bInstall = document.getElementById("b-install"), txt = document.getElementById("install-txt");
    let deferred = null;
    window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferred = e; box.hidden = false; bInstall.hidden = false; });
    bInstall.addEventListener("click", async () => {
      if (!deferred) return;
      deferred.prompt();
      const { outcome } = await deferred.userChoice;
      deferred = null; bInstall.hidden = true;
      txt.textContent = outcome === "accepted" ? "App instalado. Procure “Grade ENC” na tela inicial." : "Instalação cancelada. Você pode instalar depois pelo menu do navegador.";
    });
    if (!installed && /iphone|ipad|ipod/i.test(navigator.userAgent)) {
      box.hidden = false;
      txt.textContent = "No iPhone: toque em Compartilhar (□↑) no Safari e depois em “Adicionar à Tela de Início”.";
    }
  }

  render();
  if (suap.refresh && navigator.onLine !== false && (!suap.data || Date.now() - new Date(suap.data.atualizadoEm) > SUAP_AUTO_MS)) suapSync(suap.data && suap.data.periodo);
})();
