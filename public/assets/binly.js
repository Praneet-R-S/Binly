/* binly shared client helpers. Each portal calls Binly.init({ role, tokenKey }). */
(function () {
  const B = {};
  let cfg = { role: null, tokenKey: "binly_token" };

  B.init = (c) => { cfg = Object.assign(cfg, c); };

  // ---- token ----
  B.token = () => { try { return localStorage.getItem(cfg.tokenKey) || ""; } catch (e) { return ""; } };
  B.setToken = (t) => { try { t ? localStorage.setItem(cfg.tokenKey, t) : localStorage.removeItem(cfg.tokenKey); } catch (e) {} };
  B.user = () => {
    const t = B.token(); if (!t) return null;
    try {
      const p = JSON.parse(atob(t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
      if (p.exp && p.exp * 1000 < Date.now()) { B.setToken(""); return null; }
      return p;
    } catch (e) { return null; }
  };
  B.profile = () => { try { return JSON.parse(localStorage.getItem(cfg.tokenKey + "_user") || "null"); } catch (e) { return null; } };
  B.setProfile = (u) => { try { u ? localStorage.setItem(cfg.tokenKey + "_user", JSON.stringify(u)) : localStorage.removeItem(cfg.tokenKey + "_user"); } catch (e) {} };

  // ---- api ----
  B.api = async (path, opts = {}) => {
    const headers = { "Content-Type": "application/json" };
    if (B.token()) headers.Authorization = "Bearer " + B.token();
    let res;
    try {
      res = await fetch(path, { method: opts.method || (opts.body ? "POST" : "GET"), headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
    } catch (e) {
      throw Object.assign(new Error("Can't reach the server. Check your connection."), { status: 0 });
    }
    let data = null;
    try { data = await res.json(); } catch (e) {}
    if (res.status === 401 && B.token() && !opts.noAuthRedirect) {
      B.setToken(""); B.setProfile(null);
      B.toast("Your session ended. Please sign in again.", "err");
      setTimeout(() => location.reload(), 900);
    }
    if (!res.ok) throw Object.assign(new Error((data && (data.error || data.message)) || "Something went wrong"), { status: res.status, data });
    return data;
  };

  B.logout = async () => {
    try { if (B.token()) await B.api("/api/auth/logout", { method: "POST", noAuthRedirect: true }); } catch (e) {}
    B.setToken(""); B.setProfile(null); location.hash = ""; location.reload();
  };

  // ---- escaping + rendering ----
  B.esc = (v) => (v == null ? "" : String(v)).replace(/[&<>"'`]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" }[c]));
  // tagged template: html`<p>${userValue}</p>` escapes values; wrap trusted markup with B.raw()
  B.raw = (s) => ({ __raw: String(s) });
  B.html = (strings, ...vals) => strings.reduce((out, s, i) => {
    let v = vals[i - 1];
    if (Array.isArray(v)) v = v.map((x) => (x && x.__raw != null ? x.__raw : B.esc(x))).join("");
    else v = v && v.__raw != null ? v.__raw : B.esc(v);
    return out + v + s;
  });
  B.$ = (sel, root = document) => root.querySelector(sel);
  B.$$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  // ---- formatting ----
  B.rupees = (n) => "₹" + Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  B.n = (n, d = 0) => Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: d });
  B.kg = (n) => Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 1 }) + " kg";
  B.date = (s) => { if (!s) return "—"; const d = new Date(String(s).replace(" ", "T") + (String(s).includes("Z") ? "" : "Z")); return isNaN(d) ? s : d.toLocaleDateString("en-IN", { day: "numeric", month: "short" }); };
  B.time = (s) => { if (!s) return ""; const d = new Date(String(s).replace(" ", "T") + "Z"); return isNaN(d) ? "" : d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }); };
  B.initials = (name) => (name || "?").trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  B.greeting = () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"; };

  // ---- feedback ----
  B.toast = (msg, kind = "") => {
    let box = B.$(".toasts");
    if (!box) { box = document.createElement("div"); box.className = "toasts"; box.setAttribute("role", "status"); document.body.appendChild(box); }
    const t = document.createElement("div");
    t.className = "toast " + kind; t.textContent = msg; box.appendChild(t);
    setTimeout(() => { t.style.opacity = "0"; t.style.transition = "opacity .3s"; setTimeout(() => t.remove(), 300); }, 3200);
  };
  B.busy = async (btn, fn) => {
    if (btn.disabled) return;
    const label = btn.innerHTML;
    btn.disabled = true; btn.innerHTML = '<span class="spin"></span>';
    try { return await fn(); } finally { btn.disabled = false; btn.innerHTML = label; }
  };
  B.sheet = (inner, container) => {
    const s = document.createElement("div");
    s.className = "scrim";
    s.innerHTML = '<div class="sheet" role="dialog" aria-modal="true"><div class="grab"></div>' + inner + "</div>";
    s.addEventListener("click", (e) => { if (e.target === s || e.target.closest("[data-close]")) s.remove(); });
    document.addEventListener("keydown", function k(e) { if (e.key === "Escape") { s.remove(); document.removeEventListener("keydown", k); } });
    (container || B.sheetHost || document.body).appendChild(s);
    return s;
  };

  // ---- view router (hash based) ----
  B.router = (onShow) => {
    const go = () => {
      const views = B.$$(".view");
      if (!views.length) return;
      const id = (location.hash || "").slice(1);
      const target = views.find((v) => v.id === "v-" + id) || views[0];
      views.forEach((v) => v.classList.toggle("on", v === target));
      const name = target.id.slice(2);
      B.$$("[data-go]").forEach((a) => a.classList.toggle("on", a.dataset.go === name));
      window.scrollTo(0, 0);
      onShow && onShow(name);
    };
    addEventListener("hashchange", go);
    document.addEventListener("click", (e) => {
      const a = e.target.closest("[data-go]");
      if (a) { e.preventDefault(); if (location.hash !== "#" + a.dataset.go) location.hash = a.dataset.go; else go(); }
    });
    go();
  };

  // ---- phone OTP sign-in flow, shared by household + collector ----
  B.otpLogin = (root, { role, onDone }) => {
    const phoneIn = B.$("[name=phone]", root), codeIn = B.$("[name=code]", root);
    const step1 = B.$("[data-step=phone]", root), step2 = B.$("[data-step=code]", root);
    const sentTo = B.$("[data-sent-to]", root);
    const clean = (p) => p.replace(/[\s-]/g, "");
    async function send(btn) {
      const phone = clean(phoneIn.value);
      if (!/^\+?\d{10,13}$/.test(phone)) { B.toast("Enter a 10-digit mobile number", "err"); phoneIn.focus(); return; }
      await B.busy(btn, async () => {
        try {
          await B.api("/api/auth/login", { body: { phone }, noAuthRedirect: true });
          sentTo.textContent = phone;
          step1.hidden = true; step2.hidden = false; codeIn.value = ""; codeIn.focus();
        } catch (e) { B.toast(e.message, "err"); }
      });
    }
    B.$("[data-send]", root).addEventListener("click", (e) => send(e.currentTarget));
    phoneIn.addEventListener("keydown", (e) => { if (e.key === "Enter") send(B.$("[data-send]", root)); });
    B.$("[data-resend]", root).addEventListener("click", (e) => send(e.currentTarget));
    B.$("[data-change]", root).addEventListener("click", () => { step2.hidden = true; step1.hidden = false; phoneIn.focus(); });
    async function verify(btn) {
      const otp = codeIn.value.replace(/\D/g, "");
      if (otp.length !== 6) { B.toast("Enter the 6-digit code", "err"); return; }
      await B.busy(btn, async () => {
        try {
          const r = await B.api("/api/auth/verify-otp", { body: { phone: clean(phoneIn.value), otp, role }, noAuthRedirect: true });
          B.setToken(r.token); B.setProfile(r.user); onDone(r.user);
        } catch (e) { B.toast(e.message, "err"); codeIn.select(); }
      });
    }
    B.$("[data-verify]", root).addEventListener("click", (e) => verify(e.currentTarget));
    codeIn.addEventListener("input", () => { if (codeIn.value.replace(/\D/g, "").length === 6) verify(B.$("[data-verify]", root)); });
  };

  // ---- small inline icon set (stroke icons, 24px grid) ----
  const P = {
    home: "M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
    wallet: "M3 7h15a3 3 0 0 1 3 3v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 7l12-3v3M16 14h2",
    list: "M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01",
    camera: "M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
    qr: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM14 18h2M18 14h2",
    users: "M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM22 19v-1a4 4 0 0 0-3-3.9M16 4.1a3 3 0 0 1 0 5.8",
    leaf: "M5 19c0-9 6-14 15-14 0 9-5 15-14 15M5 19l7-7",
    user: "M20 21v-1a5 5 0 0 0-5-5H9a5 5 0 0 0-5 5v1M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
    route: "M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM8 17h7a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h7",
    plus: "M12 5v14M5 12h14",
    chart: "M4 20V10M10 20V4M16 20v-7M22 20H2",
    alert: "M12 3l10 18H2zM12 10v5M12 18h.01",
    map: "M9 4L3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14",
    file: "M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8zM14 3v5h5M9 13h6M9 17h6",
    truck: "M3 6h11v10H3zM14 9h4l3 3v4h-7M7 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
    coin: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM15 9h-4.5a1.5 1.5 0 0 0 0 3h3a1.5 1.5 0 0 1 0 3H9M12 7v2M12 15v2",
    out: "M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 17l5-5-5-5M15 12H3",
    check: "M5 12l5 5L20 7",
    more: "M5 12h.01M12 12h.01M19 12h.01",
    pin: "M12 21s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12zM12 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
    refresh: "M20 11a8 8 0 0 0-14.5-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.5 4.5L20 16M20 20v-4h-4",
    trophy: "M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4",
  };
  B.icon = (n) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + (P[n] || "") + '"/></svg>';
  B.fillIcons = (root = document) => B.$$("[data-icon]", root).forEach((el) => { el.insertAdjacentHTML("afterbegin", B.icon(el.dataset.icon)); el.removeAttribute("data-icon"); });

  B.logo = '<svg width="28" height="28" viewBox="0 0 30 30" aria-hidden="true"><rect x="6" y="9" width="18" height="18" rx="3" fill="currentColor" opacity=".9"/><rect x="4" y="6" width="22" height="4" rx="2" fill="currentColor"/><path d="M15 13c-3 2.5-3.5 6-1 9 3-1 4.5-4.5 1-9z" fill="#9bbf5c"/></svg>';

  // Search + paging for any data table (ward office)
  B.enhanceTable = (t) => {
    if (t.id === "hhTable" || t.rows.length < 2) return;
    let box = t.closest(".card").previousElementSibling;
    if (!box || !box.classList.contains("tbl-tools")) {
      box = document.createElement("div"); box.className = "tbl-tools";
      box.innerHTML = '<input class="input" type="search" placeholder="Search this table" aria-label="Search this table" style="max-width:320px;margin:0 0 10px">';
      t.closest(".card").before(box);
      box.firstChild.addEventListener("input", () => B.enhanceTable(t));
    }
    const q = box.firstChild.value.trim().toLowerCase(), lim = +(t.dataset.lim || 25);
    const rows = [...t.querySelectorAll("tr")].filter((r) => !r.querySelector("th"));
    let shown = 0;
    rows.forEach((r) => { const hit = !q || r.textContent.toLowerCase().includes(q); r.hidden = !hit || ++shown > lim; if (!hit) r.hidden = true; });
    let more = box.parentNode.querySelector("#more-" + t.id);
    if (!more) { more = document.createElement("button"); more.id = "more-" + t.id; more.className = "btn ghost small"; more.style.margin = "10px 0";
      more.onclick = () => { t.dataset.lim = +(t.dataset.lim || 25) + 25; B.enhanceTable(t); };
      t.closest(".card").after(more); }
    const total = rows.filter((r) => !q || r.textContent.toLowerCase().includes(q)).length;
    more.hidden = total <= +(t.dataset.lim || 25); more.textContent = "Show more (" + (total - Math.min(total, +(t.dataset.lim || 25))) + " left)";
  };
  if (typeof MutationObserver !== "undefined") document.addEventListener("DOMContentLoaded", () => {
    document.querySelectorAll("table.t[id]").forEach((t) => new MutationObserver(() => { if (!t._busy) { t._busy = 1; B.enhanceTable(t); t._busy = 0; } }).observe(t, { childList: true, subtree: true }));
  });

  window.Binly = B;
})();
