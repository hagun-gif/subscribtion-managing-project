// ===== Subscription 24h Alert - main.js (yyyyMMdd 입력 + 토글 하이라이트) =====

/** ---------- Utilities ---------- **/
const $ = (sel) => document.querySelector(sel);
const now = () => Date.now();
const dayMs = 24 * 60 * 60 * 1000;
const stateKey = "subs.alert.v1";

// UUID
const uuid = () =>
  (crypto && crypto.randomUUID) ? crypto.randomUUID()
  : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c=>{
      const r = (Math.random()*16)|0, v = c==="x"? r : (r&0x3|0x8);
      return v.toString(16);
    });

// 통화/날짜 포맷
const fKRW = (n) =>
  new Intl.NumberFormat("ko-KR", { style: "currency", currency: "KRW", maximumFractionDigits: 0 }).format(n);

const fmtDate = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${(d.getMonth()+1+"").padStart(2,"0")}-${(d.getDate()+"").padStart(2,"0")} ${d.getHours().toString().padStart(2,"0")}:${d.getMinutes().toString().padStart(2,"0")}`;
};

// 화면 표시에 쓰는 yyyyMMdd
const fmtYMD = (ms) => {
  const d = new Date(ms);
  const y = String(d.getFullYear()).padStart(4, "0");
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const da = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${da}`; // ex) 20251203
};

// yyyyMMdd(+ HH:MM) → epoch ms
function ymdToEpoch(ymd, timeStr = "00:00") {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(ymd);
  if (!m) return NaN;
  const [, y, mo, da] = m;
  const [hh = "00", mm = "00"] = (timeStr || "00:00").split(":");
  const dt = new Date(Number(y), Number(mo) - 1, Number(da), Number(hh), Number(mm));
  return dt.getTime();
}

// epoch → HH:MM
function epochToTime(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// 말일 보정 + 개월 더하기
function addMonthsSafe(d, months) {
  const nd = new Date(d.getTime());
  const day = nd.getDate();
  nd.setDate(1);
  nd.setMonth(nd.getMonth() + months);
  const last = new Date(nd.getFullYear(), nd.getMonth() + 1, 0).getDate();
  nd.setDate(Math.min(day, last));
  return nd;
}

function advance(dateMs, cycle, customDays) {
  const d = new Date(dateMs);
  switch (cycle) {
    case "weekly": return new Date(d.getTime() + 7 * dayMs).getTime();
    case "monthly": return addMonthsSafe(d, 1).getTime();
    case "quarterly": return addMonthsSafe(d, 3).getTime();
    case "yearly": return addMonthsSafe(d, 12).getTime();
    case "custom_days": return new Date(d.getTime() + (Math.max(1, customDays || 1) * dayMs)).getTime();
    case "one_time":
    default: return dateMs;
  }
}

const dday = (ms) => Math.ceil((ms - now()) / dayMs);

function monthlyEquivalent(sub) {
  const amt = Number(sub.amount || 0);
  switch (sub.cycle) {
    case "weekly": return amt * (52 / 12);
    case "monthly": return amt;
    case "quarterly": return amt / 3;
    case "yearly": return amt / 12;
    case "custom_days": return amt * (30 / Math.max(1, sub.customDays || 30));
    case "one_time": return 0;
    default: return 0;
  }
}

/** ---------- Storage ---------- **/
function loadState() {
  try {
    const raw = localStorage.getItem(stateKey);
    if (!raw) return { version: 1, subscriptions: [], userPrefs: {
      listSort: { key: "nextRenewalDate", order: "asc" },
      filters: { onlyImminent: false }, hideAutoRenew: false
    }};
    const parsed = JSON.parse(raw);
    return parsed;
  } catch (e) {
    console.error("Load failed:", e);
    return { version: 1, subscriptions: [], userPrefs: { listSort: { key:"nextRenewalDate", order:"asc"}, filters:{ onlyImminent:false }, hideAutoRenew:false } };
  }
}

function saveState(st) {
  localStorage.setItem(stateKey, JSON.stringify(st));
}

/** ---------- Scheduler (Notifications) ---------- **/
const timers = new Map(); // id -> timeoutId

function canNotify() { return "Notification" in window; }

async function ensurePermission() {
  if (!canNotify()) return false;
  if (Notification.permission === "granted") return true;
  if (Notification.permission === "denied") return false;
  const r = await Notification.requestPermission();
  return r === "granted";
}

function clearTimers() {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
}

function scheduleOne(sub) {
  if (!sub.notify24h) return;
  const reminderAt = (sub.nextRenewalDate || 0) - dayMs;
  const wait = reminderAt - now();
  if (wait <= 0) return;
  const id = setTimeout(() => {
    const body = `${new Date(sub.nextRenewalDate).toLocaleString()}에 갱신 (${fKRW(sub.amount)})`;
    try { new Notification(sub.serviceName, { body, tag: sub.id, requireInteraction: false }); } catch (_){}
    const st = loadState();
    const i = st.subscriptions.findIndex(s => s.id === sub.id);
    if (i >= 0) { st.subscriptions[i].lastNotifiedAt = now(); saveState(st); }
    scheduleAll();
  }, wait);
  timers.set(sub.id, id);
}

function autoRollOverPastRenewals(st) {
  let changed = false;
  for (const s of st.subscriptions) {
    if (!s.isAutoRenew) continue;
    while (now() > s.nextRenewalDate && s.cycle !== "one_time") {
      s.nextRenewalDate = advance(s.nextRenewalDate, s.cycle, s.customDays);
      changed = true;
    }
  }
  if (changed) saveState(st);
}

// 권한은 버튼으로만 요청 (자동 요청 X)
async function scheduleAll() {
  clearTimers();
  const st = loadState();
  autoRollOverPastRenewals(st);
  if (canNotify() && Notification.permission === "granted") {
    for (const s of st.subscriptions) scheduleOne(s);
    $("#badgeNow").textContent = "🔔 Active";
    $("#badgeNow").classList.remove("warn","danger");
    $("#badgeNow").classList.add("ok");
  } else {
    $("#badgeNow").textContent = "🔕 Permission?";
    $("#badgeNow").classList.remove("ok","danger");
    $("#badgeNow").classList.add("warn");
  }
}

/** ---------- UI State ---------- **/
let editingId = null;

/** ---------- Render ---------- **/
function syncToggleButtons() {
  const st = loadState();
  const onlyImminent = !!st.userPrefs?.filters?.onlyImminent;
  const hideAuto = !!st.hideAutoRenew;
  $("#btnFilterImminent")?.classList.toggle("active", onlyImminent);
  $("#btnHideAuto")?.classList.toggle("active", hideAuto);
}

function render() {
  const st = loadState();
  // KPIs
  const monthSum = st.subscriptions.reduce((a, s) => a + monthlyEquivalent(s), 0);
  $("#kpiMonthly").textContent = fKRW(Math.round(monthSum));
  const soonCnt = st.subscriptions.filter(s => (s.nextRenewalDate - now()) <= 30*dayMs && (s.nextRenewalDate - now()) >= 0).length;
  $("#kpiSoon").textContent = `${soonCnt}건`;
  const autoPct = st.subscriptions.length ? Math.round(100 * st.subscriptions.filter(s=>s.isAutoRenew).length / st.subscriptions.length) : 0;
  $("#kpiAuto").textContent = `${autoPct}%`;

  // Filters
  const onlyImminent = !!st.userPrefs.filters?.onlyImminent;
  const hideAuto = !!st.hideAutoRenew;
  const q = $("#search").value?.trim().toLowerCase();

  // Sort
  const sortKey = st.userPrefs.listSort?.key || "nextRenewalDate";
  const order = st.userPrefs.listSort?.order || "asc";

  let arr = [...st.subscriptions];
  if (onlyImminent) arr = arr.filter(s => (s.nextRenewalDate - now()) <= 7*dayMs);
  if (hideAuto) arr = arr.filter(s => !s.isAutoRenew);
  if (q) arr = arr.filter(s => (s.serviceName || "").toLowerCase().includes(q) || (s.notes || "").toLowerCase().includes(q));

  arr.sort((a,b)=>{
    const A = a[sortKey]; const B = b[sortKey];
    if (A === B) return 0;
    return (A > B ? 1 : -1) * (order === "asc" ? 1 : -1);
  });

  const $list = $("#list");
  $list.innerHTML = "";
  if (!arr.length) {
    $list.innerHTML = `<div class="card muted">표시할 항목이 없습니다.</div>`;
    syncToggleButtons();
    return;
  }

  for (const s of arr) {
    const d = dday(s.nextRenewalDate);
    const cls = d < 0 ? "danger" : d === 0 ? "warn" : d <= 7 ? "warn" : "ok";
    const dueTxt = fmtYMD(s.nextRenewalDate); // yyyyMMdd

    const $item = document.createElement("div");
    $item.className = "item";
    $item.innerHTML = `
      <div class="title">
        ${s.serviceName}
        <div class="muted mini">${s.isAutoRenew ? "자동 갱신" : "수동 만료"} · ${s.cycle}${s.cycle==="custom_days" ? `(${s.customDays}일)`:""}</div>
      </div>
      <div class="money">${fKRW(s.amount)}</div>
      <div><span class="chip ${cls}">${d<0?"만료":d===0?"오늘":`D-${d}`}</span></div>
      <div class="hide-sm">${s.notify24h ? "🔔 24h" : "🔕 off"}</div>
      <div>
        <div class="mini muted" title="${fmtDate(s.nextRenewalDate)}">다음 갱신: ${dueTxt}</div>
        <div class="row" style="gap:6px; margin-top:8px">
          <button class="ghost" data-edit="${s.id}">수정</button>
          <button class="danger" data-del="${s.id}">삭제</button>
        </div>
      </div>
    `;
    $list.appendChild($item);
  }

  // bind actions
  $list.querySelectorAll("[data-edit]").forEach(btn=>{
    btn.addEventListener("click", ()=>{
      const id = btn.getAttribute("data-edit");
      startEdit(id);
    });
  });
  $list.querySelectorAll("[data-del]").forEach(btn=>{
    btn.addEventListener("click", ()=>{
      const id = btn.getAttribute("data-del");
      const st = loadState();
      st.subscriptions = st.subscriptions.filter(x=>x.id!==id);
      saveState(st);
      scheduleAll(); render();
    });
  });

  // 토글 버튼 색상 동기화
  syncToggleButtons();
}

/** ---------- Form Helpers ---------- **/
function resetForm() {
  editingId = null;
  $("#fName").value = "";
  $("#fAmount").value = "";
  $("#fCycle").value = "monthly";
  $("#fCustomDays").value = 30;
  $("#wrapCustomDays").hidden = true;
  $("#fNextYmd").value = "";
  $("#fNextTime").value = "00:00";
  $("#fAuto").value = "true";
  $("#fNotify").value = "true";
  $("#editHint").textContent = "신규 저장";
}

function startEdit(id) {
  const st = loadState();
  const s = st.subscriptions.find(x=>x.id===id);
  if (!s) return;
  editingId = id;
  $("#fName").value = s.serviceName || "";
  $("#fAmount").value = s.amount || 0;
  $("#fCycle").value = s.cycle;
  $("#wrapCustomDays").hidden = s.cycle !== "custom_days";
  $("#fCustomDays").value = s.customDays || 30;

  // yyyyMMdd + HH:MM 로 폼 채우기
  $("#fNextYmd").value = fmtYMD(s.nextRenewalDate);
  $("#fNextTime").value = epochToTime(s.nextRenewalDate);

  $("#fAuto").value = s.isAutoRenew ? "true":"false";
  $("#fNotify").value = s.notify24h ? "true":"false";
  $("#editHint").textContent = "편집 중 (업데이트로 저장)";
  window.scrollTo({ top: 0, behavior: "smooth" });
}

/** ---------- Events ---------- **/
$("#fCycle").addEventListener("change", ()=>{
  $("#wrapCustomDays").hidden = $("#fCycle").value !== "custom_days";
});

// yyyymmdd 숫자만 입력(8자리 제한)
$("#fNextYmd").addEventListener("input", (e)=>{
  e.target.value = e.target.value.replace(/\D/g, "").slice(0, 8);
});

$("#btnSave").addEventListener("click", ()=>{
  const name = $("#fName").value.trim();
  const amount = Number($("#fAmount").value || 0);
  const cycle = $("#fCycle").value;
  const customDays = Number($("#fCustomDays").value || 30);

  const ymd = $("#fNextYmd").value.replace(/\D/g,"");
  const timeStr = $("#fNextTime").value || "00:00";

  if (!name) { alert("서비스명을 입력하세요."); return; }
  if (!/^\d{8}$/.test(ymd)) { alert("다음 갱신(만료)일을 yyyymmdd 형식으로 입력하세요."); return; }

  const nextMs = ymdToEpoch(ymd, timeStr);
  if (isNaN(nextMs)) { alert("날짜 형식이 올바르지 않습니다."); return; }

  const isAutoRenew = $("#fAuto").value === "true";
  const notify24h = $("#fNotify").value === "true";

  const st = loadState();
  if (editingId) {
    const i = st.subscriptions.findIndex(s=>s.id===editingId);
    if (i>=0) {
      st.subscriptions[i] = {
        ...st.subscriptions[i],
        serviceName: name, amount, cycle, customDays,
        nextRenewalDate: nextMs, isAutoRenew, notify24h, updatedAt: now()
      };
    }
  } else {
    st.subscriptions.unshift({
      id: uuid(), serviceName: name, amount, currency:"KRW",
      cycle, customDays, nextRenewalDate: nextMs,
      isAutoRenew, notify24h, tags: [], createdAt: now(), updatedAt: now()
    });
  }
  saveState(st);
  resetForm();
  scheduleAll(); render();
});

$("#btnFilterImminent").addEventListener("click", ()=>{
  const st = loadState();
  st.userPrefs.filters = st.userPrefs.filters || {};
  st.userPrefs.filters.onlyImminent = !st.userPrefs.filters.onlyImminent;
  saveState(st); render();
});

$("#btnHideAuto").addEventListener("click", ()=>{
  const st = loadState();
  st.hideAutoRenew = !st.hideAutoRenew;
  saveState(st); render();
});

$("#sortKey").addEventListener("change", (e)=>{
  const st = loadState();
  st.userPrefs.listSort.key = e.target.value;
  saveState(st); render();
});
$("#sortOrder").addEventListener("change", (e)=>{
  const st = loadState();
  st.userPrefs.listSort.order = e.target.value;
  saveState(st); render();
});
$("#search").addEventListener("input", ()=> render());

// 권한 버튼(수동 요청)
$("#btnPerm").addEventListener("click", async ()=>{
  const ok = await ensurePermission();
  if (!ok) return;
  scheduleAll();
});

// Export / Import
$("#btnExport").addEventListener("click", ()=>{
  const blob = new Blob([localStorage.getItem(stateKey) || "{}"], { type:"application/json;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "subscriptions-export.json";
  a.click();
  URL.revokeObjectURL(a.href);
});

$("#importFile").addEventListener("change", async (e)=>{
  const file = e.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const imported = JSON.parse(text);
    if (!imported || !Array.isArray(imported.subscriptions)) { alert("형식이 올바르지 않습니다."); return; }
    localStorage.setItem(stateKey, JSON.stringify(imported));
    resetForm(); scheduleAll(); render();
  } catch (err) {
    alert("가져오기에 실패했습니다."); console.error(err);
  } finally {
    e.target.value = "";
  }
});

// 탭으로 돌아왔을 때 재스케줄
document.addEventListener("visibilitychange", ()=>{
  if (!document.hidden) scheduleAll();
});

// Init
(function init(){
  const st = loadState();
  st.userPrefs = st.userPrefs || { listSort:{key:"nextRenewalDate",order:"asc"}, filters:{ onlyImminent:false }, hideAutoRenew:false };
  saveState(st);

  $("#sortKey").value = st.userPrefs.listSort.key;
  $("#sortOrder").value = st.userPrefs.listSort.order;

  render();
  scheduleAll(); // 자동 권한요청 없음

  // 첫 실행 샘플
  if (!st.subscriptions.length) {
    const sample = {
      id: uuid(), serviceName:"샘플 • Netflix", amount:13500, currency:"KRW",
      cycle:"monthly", customDays:30, nextRenewalDate: addMonthsSafe(new Date(), 1).setHours(0,0,0,0),
      isAutoRenew:true, notify24h:true, tags:[], createdAt: now(), updatedAt: now()
    };
    const st2 = loadState(); st2.subscriptions.push(sample); saveState(st2);
    render(); scheduleAll();
  }
})();
