// ==UserScript==
// @name           Download Dock
// @description    Две кнопки в левой полосе (yt-dlp / aria2c): форма, прогресс по контуру, пауза/отмена, лог во вкладке, перехват загрузок Firefox в aria2c
// @include        main
// ==/UserScript==

(() => {
  "use strict";
  if (document.getElementById("dl-dock")) return;

  const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
  const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
  const HOME = Services.dirsvc.get("Home", Ci.nsIFile).path;
  const DEFAULT_DIR = HOME + "/Downloads";
  const PROFD = Services.dirsvc.get("ProfD", Ci.nsIFile).path;

  // about:config (все необязательные):
  //  userChrome.dldock.cookies        (bool, по умолчанию true)  cookies Firefox -> yt-dlp, чтобы YouTube не просил "not a bot"
  //  userChrome.dldock.cookieProfile  (строка) полный путь к профилю, где ты залогинен в YouTube; пусто = текущий профиль
  //  userChrome.dldock.autolog        (bool) открывать лог во вкладке
  //  userChrome.dldock.threads        (число 1-16) потоков aria2c
  //  userChrome.dldock.intercept      (bool, по умолчанию true) перехват загрузок Firefox в aria2c
  const PREF_COOKIES = "userChrome.dldock.cookies";
  const PREF_COOKIE_PROFILE = "userChrome.dldock.cookieProfile";
  const PREF_AUTOLOG = "userChrome.dldock.autolog";
  const PREF_THREADS = "userChrome.dldock.threads";
  const PREF_INTERCEPT = "userChrome.dldock.intercept";
  const PREF_CLAIM = "userChrome.dldock.lastClaim";

  const XHTML = "http://www.w3.org/1999/xhtml";
  const SVGNS = "http://www.w3.org/2000/svg";
  const GREEN = "#2ecc71", YELLOW = "#FFD23F", GRAY = "#919193";

  const TOOLS = {
    yt: { name: "yt-dlp", bin: "yt-dlp", color: "#EB1227", fg: "#ffffff", pkg: "yt-dlp ffmpeg" },
    ar: { name: "aria2c", bin: "aria2c", color: "#7AACFF", fg: "#10131a", pkg: "aria2" },
  };

  const FORMATS = [
    ["Лучшее качество", ["-f", "bv*+ba/b"]],
    ["До 1080p", ["-f", "bv*[height<=1080]+ba/b[height<=1080]"]],
    ["До 720p", ["-f", "bv*[height<=720]+ba/b[height<=720]"]],
    ["До 480p", ["-f", "bv*[height<=480]+ba/b[height<=480]"]],
    ["Только аудио (mp3)", ["-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", "0",
      "--embed-thumbnail", "--convert-thumbnails", "jpg",
      "--ppa", "ThumbnailsConvertor:-q:v 2 -vf crop=ih:ih"]],
    ["Только аудио (оригинал)", ["-f", "ba/b", "-x", "--embed-thumbnail", "--convert-thumbnails", "jpg"]],
    ["Свой формат (-f)…", null],
  ];

  const clampT = (n) => Math.max(1, Math.min(16, parseInt(n, 10) || 16));
  const getThreads = () => clampT(Services.prefs.getIntPref(PREF_THREADS, 16));

  // ---------- helpers ----------
  const h = (tag, props = {}, ...kids) => {
    const e = document.createElementNS(XHTML, tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") e.className = v;
      else if (k === "style") e.style.cssText = v;
      else e.setAttribute(k, v);
    }
    for (const k of kids) if (k) e.append(k);
    return e;
  };
  const node = (s) =>
    document.importNode(new DOMParser().parseFromString(s, "image/svg+xml").documentElement, true);
  const SV = (inner) =>
    `<svg xmlns="${SVGNS}" viewBox="0 0 24 24" width="16" height="16">${inner}</svg>`;
  const ICO = {
    term: () => node(SV(`<path d="M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M7 10l3 2.5L7 15M12 15h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`)),
    pause: () => node(SV(`<rect x="6.5" y="5.5" width="3.8" height="13" rx="1" fill="currentColor"/><rect x="13.7" y="5.5" width="3.8" height="13" rx="1" fill="currentColor"/>`)),
    play: () => node(SV(`<path d="M8 5.5v13a.8.8 0 0 0 1.2.7l10-6.5a.8.8 0 0 0 0-1.4l-10-6.5A.8.8 0 0 0 8 5.5z" fill="currentColor"/>`)),
    retry: () => node(SV(`<path fill="currentColor" d="M17.65 6.35A7.958 7.958 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/>`)),
    close: () => node(SV(`<path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/>`)),
    folder: () => node(SV(`<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>`)),
  };
  const SQ_SVG = `<svg xmlns="${SVGNS}" viewBox="0 0 28 28" width="28" height="28">
    <rect class="trk" x="1.5" y="1.5" width="25" height="25" rx="6.5" fill="none" stroke="${GRAY}" stroke-width="2"/>
    <rect class="bar" x="1.5" y="1.5" width="25" height="25" rx="6.5" fill="none" stroke="${GREEN}" stroke-width="2" pathLength="100" stroke-dasharray="0 100"/>
    <g class="i-plus" stroke="${GRAY}" stroke-width="2" stroke-linecap="round"><path d="M14 9v10M9 14h10"/></g>
    <g class="i-ok"><path d="M8.5 14.5l3.8 3.8L19.5 10" fill="none" stroke="${GREEN}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></g>
    <g class="i-err" transform="translate(6.8 6.8) scale(.6)"><path fill="${YELLOW}" d="M17.65 6.35A7.958 7.958 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/></g>
  </svg>`;

  const shq = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : "'" + s.replace(/'/g, "'\\''") + "'");
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const labelFor = (job) => {
    if (job.outName) return job.outName;
    try {
      const u = new URL(job.url);
      if (job.tool === "yt") return (u.hostname.replace(/^www\./, "") + u.pathname + u.search).slice(0, 80);
      return decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() || "") || u.hostname;
    } catch (e) {
      return job.url;
    }
  };

  // ---------- styles ----------
  const style = h("style");
  style.textContent = `
#dl-dock{position:fixed;z-index:9998;display:flex;flex-direction:column;gap:10px;width:28px;height:66px}
.dl-sq{position:relative;width:28px;height:28px;border-radius:8px;cursor:pointer;transition:transform .15s,filter .15s}
.dl-sq:hover{transform:scale(1.08);filter:brightness(1.1)}
.dl-sq svg{position:absolute;left:0;top:0;width:28px;height:28px;display:block}
.dl-sq .bar{transition:stroke-dasharray .35s ease}
.dl-sq .i-plus,.dl-sq .i-ok,.dl-sq .i-err{display:none}
.dl-sq[data-state=idle] .i-plus,.dl-sq[data-state=running] .i-plus{display:inline}
.dl-sq[data-state=done] .i-ok{display:inline}
.dl-sq[data-state=error] .i-err{display:inline}
.dl-sq[data-state=error] .trk{stroke:${YELLOW}}

.dl-panel{position:fixed;z-index:10000;width:350px;max-height:75vh;box-sizing:border-box;padding:12px;
  background:#1c1b22;color:#fbfbfe;border:1px solid #3a3944;border-radius:14px;
  box-shadow:0 8px 28px rgba(0,0,0,.5);font:13px system-ui,sans-serif;color-scheme:dark;
  display:flex;flex-direction:column;gap:9px;
  clip-path:inset(-24px 100% -24px -24px);opacity:0;transform:translateX(-18px);visibility:hidden;
  transition:clip-path .3s cubic-bezier(.2,.8,.2,1),transform .3s cubic-bezier(.2,.8,.2,1),opacity .22s,visibility 0s .3s}
.dl-panel.open{clip-path:inset(-24px -24px -24px -24px);opacity:1;transform:none;visibility:visible;
  transition-delay:0s}
.dl-panel .hd{display:flex;align-items:center;gap:8px;font-weight:600}
.dl-panel .dot{width:10px;height:10px;border-radius:3px;background:var(--ac)}
.dl-row{display:flex;gap:8px;align-items:center}
.dl-in{flex:1;min-width:0;background:#2b2a33;color:#fbfbfe;border:1px solid #42414d;border-radius:8px;
  padding:7px 9px;font:inherit;outline:0;box-sizing:border-box;width:100%}
.dl-in:focus{border-color:var(--ac)}
.dl-in.bad{border-color:${YELLOW}}
.dl-in.num{flex:none;width:70px;text-align:center}
.jb{width:24px;height:24px;flex:none;display:grid;place-items:center;border-radius:6px;cursor:pointer;color:#b0b0b8}
.jb:hover{background:#2f2e38;color:#fff}
.dirbtn{width:32px;height:32px;background:#2b2a33;border:1px solid #42414d;border-radius:8px}
.dirlbl{font-size:11.5px;color:#cfcfd8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dirlbl.dim{color:#8f8f9d}
.chk{display:flex;align-items:center;gap:6px;color:#b0b0b8;font-size:12px;flex:1;cursor:pointer}
.dl-ok{padding:7px 22px;border-radius:8px;font-weight:700;cursor:pointer;user-select:none;
  background:var(--ac);color:var(--fg)}
.dl-ok:hover{filter:brightness(1.1)}
.dl-list{display:flex;flex-direction:column;max-height:230px;overflow:auto}
.dl-list:empty{display:none}
.jr{display:flex;align-items:center;gap:4px;padding:4px 2px;border-top:1px solid #2e2d36}
.jn{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-right:2px}
.jr[data-state=paused] .jn{opacity:.6}
.jp{width:56px;text-align:right;color:#b0b0b8;font-variant-numeric:tabular-nums;margin-right:2px}
.jr[data-state=done] .jp{color:${GREEN}}
.jr[data-state=error] .jp,.jr[data-state=error] .jb.act{color:${YELLOW}}
.jr[data-state=running] .jb.act.go,.jr[data-state=paused] .jb.act.go{color:${GREEN}}
`;

  // ---------- log tab ----------
  const FRAME_SCRIPT = `
    addMessageListener("dldock:set", (m) => {
      try {
        const d = content.document, o = d.getElementById("o");
        if (!o) return;
        const el = d.scrollingElement;
        const stick = el.scrollHeight - el.scrollTop - content.innerHeight < 60;
        o.textContent = m.data;
        if (stick) content.scrollTo(0, d.scrollingElement.scrollHeight);
      } catch (e) {}
    });`;
  const FRAME_URL = "data:application/javascript;charset=utf-8," + encodeURIComponent(FRAME_SCRIPT);

  const logHTML = (job) => `<!doctype html><html><head><meta charset="utf-8">
<title>${esc(TOOLS[job.tool].name)} · ${esc(labelFor(job))}</title>
<style>html,body{margin:0;background:#0b0d0b;color:#d4d4d4}
pre{margin:0;padding:14px 18px;font:13px/1.5 "JetBrains Mono","Fira Code",monospace;white-space:pre-wrap;word-break:break-all}</style>
</head><body><pre id="o">${esc(job.lines.join("\n"))}</pre>
<script>scrollTo(0, document.documentElement.scrollHeight)</script></body></html>`;

  const tabAlive = (job) => job.tab && job.tab.isConnected && !job.tab.closing;

  const openLog = (job) => {
    if (tabAlive(job)) {
      gBrowser.selectedTab = job.tab;
      return;
    }
    const tab = gBrowser.addTab("data:text/html;charset=utf-8," + encodeURIComponent(logHTML(job)), {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
    job.tab = tab;
    gBrowser.selectedTab = tab;
    try {
      gBrowser.getBrowserForTab(tab).messageManager.loadFrameScript(FRAME_URL, true);
    } catch (e) {
      console.error("dl-dock: frame script", e);
    }
    job.dirty = true;
    job.pushUntil = Date.now() + 4000;
  };

  const pushLogs = () => {
    const now = Date.now();
    for (const j of jobs) {
      if (!tabAlive(j) || !(j.dirty || now < (j.pushUntil || 0))) continue;
      try {
        gBrowser.getBrowserForTab(j.tab).messageManager.sendAsyncMessage("dldock:set", j.lines.join("\n"));
      } catch (e) {}
      j.dirty = false;
    }
  };

  // ---------- jobs ----------
  const jobs = [];
  let seq = 0;
  let renderT = 0;
  const touch = (job) => {
    if (job) job.dirty = true;
    if (!renderT) renderT = setTimeout(() => { renderT = 0; renderAll(); }, 120);
  };

  const pushLine = (job, text, prog = false) => {
    if (prog && job.lastProg) job.lines[job.lines.length - 1] = text;
    else job.lines.push(text);
    job.lastProg = prog;
    if (job.lines.length > 600) job.lines.splice(0, job.lines.length - 500);
  };

  const handleLine = (job, line) => {
    const t = line.trimEnd();
    if (!t.trim()) return;
    let m;
    if (job.tool === "yt") {
      if ((m = t.match(/^\[download\]\s+(\d+(?:\.\d+)?)%/))) {
        job.pct = parseFloat(m[1]);
        pushLine(job, t, true);
        return;
      }
    } else {
      if (/^(\*\*\*|={3,}|-{3,}|[-+=]{6,})/.test(t) || /Download Progress Summary/.test(t) || /^FILE:/.test(t)) return;
      if ((m = t.match(/\((\d+)%\)/))) {
        job.pct = parseFloat(m[1]);
        pushLine(job, t, true);
        return;
      }
    }
    pushLine(job, t);
  };

  const feed = (job, s) => {
    job.buf += s;
    const parts = job.buf.split(/\r\n|\r|\n/);
    job.buf = parts.pop();
    for (const l of parts) handleLine(job, l);
    touch(job);
  };

  const buildArgs = (job) => {
    if (job.tool === "yt") {
      const prof = Services.prefs.getStringPref(PREF_COOKIE_PROFILE, "").trim() || PROFD;
      return [
        "--newline", "--progress", "--no-colors", "--no-playlist", "--embed-metadata", "--embed-chapters",
        ...(Services.prefs.getBoolPref(PREF_COOKIES, true) ? ["--cookies-from-browser", "firefox:" + prof] : []),
        "-P", job.dir, "-o", "%(title)s.%(ext)s", ...job.fmtArgs, job.url,
      ];
    }
    const n = String(clampT(job.threads));
    return [
      "-x", n, "-s", n, "-k", "1M", "-c", "--file-allocation=none", "--summary-interval=1",
      "--show-console-readout=false", "--console-log-level=warn",
      ...(job.extra || []),
      ...(job.outName ? ["-o", job.outName] : []),
      "-d", job.dir, job.url,
    ];
  };

  const run = async (job, resume = false) => {
    const t = TOOLS[job.tool];
    job.state = "running";
    if (!resume) job.pct = 0;
    job.cancelled = false;
    job.paused = false;
    job.buf = "";
    if (job.lines.length) pushLine(job, "");
    let bin;
    try { bin = await Subprocess.pathSearch(t.bin); } catch (e) { bin = "/usr/bin/" + t.bin; }
    const args = buildArgs(job);
    // cookies в лог не пишем
    const shown = args.map((a) => (/^--header=Cookie:/i.test(a) ? "--header=Cookie: ***" : a));
    pushLine(job, "$ " + [t.bin, ...shown].map(shq).join(" "));
    touch(job);
    try {
      job.proc = await Subprocess.call({ command: bin, arguments: args, environmentAppend: true, stderr: "stdout" });
    } catch (e) {
      pushLine(job, `Не удалось запустить ${t.bin}: ${e.message || e}`);
      pushLine(job, `Установка: sudo pacman -S ${t.pkg}`);
      job.state = "error";
      touch(job);
      return;
    }
    try {
      let s;
      while ((s = await job.proc.stdout.readString())) feed(job, s);
    } catch (e) {}
    if (job.buf) { handleLine(job, job.buf); job.buf = ""; }
    let code = -1;
    try { ({ exitCode: code } = await job.proc.wait()); } catch (e) {}
    job.proc = null;
    if (job.cancelled) { dismiss(job); touch(); return; }
    if (job.paused) {
      job.state = "paused";
      pushLine(job, "[пауза]");
      touch(job);
      return;
    }
    if (code === 0) {
      job.pct = 100;
      job.state = "done";
      pushLine(job, "[готово]");
    } else {
      job.state = "error";
      pushLine(job, `[завершено с кодом ${code}]`);
    }
    touch(job);
  };

  // Пауза = мягко завершить процесс (aria2c -c и yt-dlp докачивают с того же места).
  const pause = async (job) => {
    if (!job.proc || job.state !== "running") return;
    job.paused = true;
    try { await job.proc.kill(3000); } catch (e) {}
  };
  const resume = (job) => {
    if (job.state !== "paused") return;
    run(job, true);
  };
  const cancel = async (job) => {
    job.cancelled = true;
    if (!job.proc) { dismiss(job); touch(); return; } // на паузе процесса нет
    try { await job.proc.kill(); } catch (e) {}
  };

  const dismiss = (job) => {
    const i = jobs.indexOf(job);
    if (i >= 0) jobs.splice(i, 1);
    job.row?.row.remove();
  };

  // ---------- UI ----------
  const UI = {};
  let openKey = null;

  const ensureRow = (job) => {
    if (job.row) return;
    const pct = h("span", { class: "jp" });
    const btnLog = h("div", { class: "jb", title: "Лог во вкладке" }, ICO.term());
    btnLog.addEventListener("click", () => openLog(job));
    const acts = h("div", { style: "display:flex;gap:2px;flex:none" });
    const row = h("div", { class: "jr" }, h("span", { class: "jn", title: job.url }, labelFor(job)), pct, btnLog, acts);
    job.row = { row, pct, acts, st: null };
    UI[job.tool].list.prepend(row);
  };

  const mkAct = (ico, title, fn, cls = "") => {
    const b = h("div", { class: "jb act " + cls, title }, ico());
    b.addEventListener("click", fn);
    return b;
  };

  const updRow = (job) => {
    const r = job.row;
    if (!r) return;
    r.row.setAttribute("data-state", job.state);
    const p = Math.round(job.pct);
    r.pct.textContent =
      job.state === "running" ? p + "%" : job.state === "paused" ? "⏸ " + p + "%" : job.state === "done" ? "✓" : "!";
    if (r.st !== job.state) {
      r.st = job.state;
      const rm = () => { dismiss(job); touch(); };
      const set =
        job.state === "running"
          ? [mkAct(ICO.pause, "Пауза", () => pause(job), "go"), mkAct(ICO.close, "Отмена", () => cancel(job))]
        : job.state === "paused"
          ? [mkAct(ICO.play, "Продолжить", () => resume(job), "go"), mkAct(ICO.close, "Отмена", () => cancel(job))]
        : job.state === "error"
          ? [mkAct(ICO.retry, "Повторить", () => run(job)), mkAct(ICO.close, "Убрать", rm)]
          : [mkAct(ICO.close, "Убрать", rm)];
      r.acts.replaceChildren(...set);
    }
  };

  const agg = (key) => {
    const js = jobs.filter((j) => j.tool === key);
    if (!js.length) return { state: "idle", pct: 0 };
    const active = js.filter((j) => j.state === "running" || j.state === "paused");
    if (active.length) {
      const act = js.filter((j) => j.state === "running" || j.state === "paused" || j.state === "done");
      return { state: "running", pct: act.reduce((a, j) => a + (j.state === "done" ? 100 : j.pct), 0) / act.length };
    }
    if (js.some((j) => j.state === "error")) return { state: "error", pct: 0 };
    return { state: "done", pct: 100 };
  };

  const updSquare = (key) => {
    const a = agg(key), ui = UI[key];
    ui.sq.setAttribute("data-state", a.state);
    ui.bar.setAttribute("stroke-dasharray", `${a.state === "error" ? 0 : a.pct} 100`);
    ui.sq.title = TOOLS[key].name + (a.state === "running" ? ` — ${Math.round(a.pct)}%` : a.state === "done" ? " — готово" : a.state === "error" ? " — ошибка" : "");
  };

  const renderAll = () => {
    for (const j of jobs) { ensureRow(j); updRow(j); }
    for (const k of Object.keys(TOOLS)) updSquare(k);
  };

  const updDir = (key) => {
    const ui = UI[key];
    ui.dirLbl.textContent = "→ " + (ui.dir || DEFAULT_DIR).replace(HOME, "~");
    ui.dirLbl.classList.toggle("dim", !ui.dir);
  };

  const pickFolder = (start) =>
    new Promise((resolve) => {
      try {
        const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
        fp.init(window.browsingContext, "Куда сохранить", Ci.nsIFilePicker.modeGetFolder);
        try {
          const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
          f.initWithPath(start);
          if (f.exists()) fp.displayDirectory = f;
        } catch (e) {}
        fp.open((rv) => resolve(rv === Ci.nsIFilePicker.returnOK ? fp.file.path : null));
      } catch (e) {
        console.error("dl-dock: filepicker", e);
        resolve(null);
      }
    });

  const closePanel = () => {
    if (!openKey) return;
    UI[openKey].panel.classList.remove("open");
    openKey = null;
  };

  const openPanel = (key) => {
    if (openKey && openKey !== key) closePanel();
    openKey = key;
    const ui = UI[key];
    jobs.filter((j) => j.tool === key && j.state === "done").forEach(dismiss);
    ui.chk.checked = Services.prefs.getBoolPref(PREF_AUTOLOG, false);
    if (key === "ar") {
      ui.threads.value = String(getThreads());
      ui.icpt.checked = Services.prefs.getBoolPref(PREF_INTERCEPT, true);
    }
    const r = ui.sq.getBoundingClientRect();
    ui.panel.style.left = Math.round(r.right + 14) + "px";
    ui.panel.style.bottom = Math.round(window.innerHeight - r.bottom) + "px";
    ui.panel.classList.add("open");
    renderAll();
    setTimeout(() => ui.input.focus(), 80);
  };

  const submit = (key) => {
    const ui = UI[key];
    const urls = ui.input.value.trim().split(/\s+/).filter((u) => /^[a-z][a-z0-9+.-]*:/i.test(u));
    if (!urls.length) {
      ui.input.classList.add("bad");
      setTimeout(() => ui.input.classList.remove("bad"), 700);
      return;
    }
    let fmtArgs = [];
    let threads = 16;
    if (key === "yt") {
      const f = FORMATS[ui.fmtSel.value][1];
      if (f) fmtArgs = f;
      else if (ui.fmtc.value.trim()) fmtArgs = ["-f", ui.fmtc.value.trim()];
    } else {
      threads = clampT(ui.threads.value);
      ui.threads.value = String(threads);
      Services.prefs.setIntPref(PREF_THREADS, threads);
    }
    const dir = ui.dir || DEFAULT_DIR;
    const autolog = Services.prefs.getBoolPref(PREF_AUTOLOG, false);
    urls.forEach((url, i) => {
      const job = { id: ++seq, tool: key, url, dir, fmtArgs, threads, state: "running", pct: 0, lines: [], lastProg: false, buf: "", dirty: true };
      jobs.push(job);
      ensureRow(job);
      if (autolog && i === 0) openLog(job);
      run(job);
    });
    ui.input.value = "";
    ui.dir = null;
    updDir(key);
    closePanel();
    renderAll();
  };

  const dock = h("div", { id: "dl-dock" });
  const panels = [];

  for (const key of Object.keys(TOOLS)) {
    const t = TOOLS[key];
    const ui = (UI[key] = { dir: null });

    ui.sq = h("div", { class: "dl-sq", "data-state": "idle", title: t.name, style: `background:${t.color}` });
    const sv = node(SQ_SVG);
    ui.sq.append(sv);
    ui.bar = sv.querySelector(".bar");
    ui.sq.addEventListener("click", () => (openKey === key ? closePanel() : openPanel(key)));
    dock.append(ui.sq);

    ui.input = h("input", { class: "dl-in", type: "text", placeholder: "Ссылка (можно несколько через пробел)", spellcheck: "false" });
    ui.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") submit(key);
      else if (e.key === "Escape") closePanel();
    });
    const dirBtn = h("div", { class: "dirbtn jb", title: "Выбрать папку" }, ICO.folder());
    dirBtn.addEventListener("click", async () => {
      const p = await pickFolder(ui.dir || DEFAULT_DIR);
      if (p) { ui.dir = p; updDir(key); }
      ui.input.focus();
    });
    ui.dirLbl = h("div", { class: "dirlbl" });

    const rows = [h("div", { class: "dl-row" }, ui.input, dirBtn)];
    if (key === "yt") {
      ui.fmtSel = h("select", { class: "dl-in" }, ...FORMATS.map(([label], i) => h("option", { value: String(i) }, label)));
      ui.fmtc = h("input", { class: "dl-in", type: "text", placeholder: "например: bv*[height<=1440]+ba", style: "display:none", spellcheck: "false" });
      ui.fmtSel.addEventListener("change", () => {
        ui.fmtc.style.display = FORMATS[ui.fmtSel.value][1] ? "none" : "block";
      });
      rows.push(ui.fmtSel, ui.fmtc);
    } else {
      ui.threads = h("input", { class: "dl-in num", type: "number", min: "1", max: "16", value: String(getThreads()) });
      ui.threads.addEventListener("change", () => {
        ui.threads.value = String(clampT(ui.threads.value));
        Services.prefs.setIntPref(PREF_THREADS, clampT(ui.threads.value));
      });
      rows.push(h("div", { class: "dl-row" }, h("span", { class: "chk", style: "cursor:default" }, "Потоков на файл (1–16)"), ui.threads));
      ui.icpt = h("input", { type: "checkbox" });
      ui.icpt.addEventListener("change", () => Services.prefs.setBoolPref(PREF_INTERCEPT, ui.icpt.checked));
      rows.push(h("label", { class: "chk" }, ui.icpt, "Перехватывать загрузки Firefox"));
    }
    rows.push(ui.dirLbl);

    ui.chk = h("input", { type: "checkbox" });
    ui.chk.addEventListener("change", () => Services.prefs.setBoolPref(PREF_AUTOLOG, ui.chk.checked));
    const ok = h("div", { class: "dl-ok" }, "OK");
    ok.addEventListener("click", () => submit(key));
    ui.list = h("div", { class: "dl-list" });

    ui.panel = h("div", { class: "dl-panel", style: `--ac:${t.color};--fg:${t.fg}` },
      h("div", { class: "hd" }, h("span", { class: "dot" }), h("span", {}, t.name)),
      ...rows,
      h("div", { class: "dl-row" }, h("label", { class: "chk" }, ui.chk, "Открывать лог во вкладке"), ok),
      ui.list);
    ui.panel.addEventListener("focusout", (e) => {
      const to = e.relatedTarget;
      if (to && to.nodeType === 1 && !ui.panel.contains(to) && !to.closest?.("#dl-dock")) closePanel();
    });
    panels.push(ui.panel);
    updDir(key);
  }

  document.addEventListener("mousedown", (e) => {
    if (!openKey) return;
    if (e.target.closest?.("#dl-dock, .dl-panel")) return;
    closePanel();
  }, true);

  document.documentElement.append(style, dock, ...panels);

  // ---------- перехват загрузок Firefox -> aria2c ----------
  const cookieHeader = (url) => {
    try {
      const u = Services.io.newURI(url);
      const cs = Services.cookies.getCookiesFromHost(u.host, {});
      return cs
        .filter((c) => (!c.isSecure || u.scheme === "https") && u.filePath.startsWith(c.path))
        .map((c) => `${c.name}=${c.value}`)
        .join("; ");
    } catch (e) {
      return "";
    }
  };

  const takeOver = async (list, dl) => {
    try {
      if (!Services.prefs.getBoolPref(PREF_INTERCEPT, true)) return;
      if (dl.succeeded || dl.error || dl.canceled) return;
      const src = dl.source || {};
      const url = src.url;
      if (!url || !/^(https?|ftp):/i.test(url) || src.isPrivate) return;

      // окон может быть несколько: загрузку забирает только одно
      const claim = url + "|" + (+dl.startTime || 0);
      if (Services.prefs.getStringPref(PREF_CLAIM, "") === claim) return;
      Services.prefs.setStringPref(PREF_CLAIM, claim);

      const path = dl.target && dl.target.path;
      const dir = path ? PathUtils.parent(path) : DEFAULT_DIR;
      const name = path ? PathUtils.filename(path) : null;
      const extra = ["--user-agent=" + navigator.userAgent];
      const ref = src.referrerInfo && src.referrerInfo.originalReferrer && src.referrerInfo.originalReferrer.spec;
      if (ref) extra.push("--referer=" + ref);
      const ck = cookieHeader(url);
      if (ck) extra.push("--header=Cookie: " + ck);

      try { await dl.cancel(); } catch (e) {}
      try { await dl.removePartialData(); } catch (e) {}
      try { await list.remove(dl); } catch (e) {}

      const job = {
        id: ++seq, tool: "ar", url, dir, outName: name, extra, fmtArgs: [], threads: getThreads(),
        state: "running", pct: 0, lines: [], lastProg: false, buf: "", dirty: true,
      };
      jobs.push(job);
      ensureRow(job);
      run(job);
      renderAll();
    } catch (e) {
      console.error("dl-dock: перехват загрузки", e);
    }
  };

  (async () => {
    try {
      const list = await Downloads.getList(Downloads.ALL);
      const readyAt = Date.now() + 3000; // addView сначала «проигрывает» старую историю загрузок
      await list.addView({
        onDownloadAdded: (dl) => {
          if (Date.now() < readyAt) return;
          takeOver(list, dl);
        },
      });
    } catch (e) {
      console.error("dl-dock: Downloads hook", e);
    }
  })();

  // ---------- позиционирование в левой полосе ----------
  const place = () => {
    const sc = document.getElementById("sidebar-container") || document.querySelector("sidebar-main");
    const r = sc ? sc.getBoundingClientRect() : { left: 0, width: 40, bottom: window.innerHeight };
    dock.style.display = sc && r.width < 20 ? "none" : "flex";
    const pd = document.getElementById("profile-dock");
    const pr = pd ? pd.getBoundingClientRect() : null;
    const bottomEdge = pr && pr.height ? pr.top - 16 : Math.min(r.bottom, window.innerHeight) - 90;
    dock.style.left = Math.round(r.left + (Math.min(r.width || 40, 40) - 28) / 2) + "px";
    dock.style.top = Math.round(bottomEdge - 66) + "px";
  };
  place();
  window.addEventListener("resize", place);
  setInterval(() => { place(); pushLogs(); }, 400);
})();
