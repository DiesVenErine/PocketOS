/* =========================================
   POCKETOS — Core Logic v3
   Single Balance + Daily Tracker + Manual Debt Payment
========================================= */

const STORAGE_KEY = "pocketos_data";
const THEME_KEY = "pocketos_theme";
const HISTORY_CAP = 3000;

const DEFAULT_STATE = {
    pockets: [
        { id: "main", name: "Kantong Utama", cover: null, locked: true, balance: 0, goals: [] }
    ],
    business: { balance: 0, profitTotal: 0, receivables: [] },
    interDebt: {}, // interDebt[debtorId][creditorId] = amount
    purchaseLog: [],
    paylaterDebts: [],
    history: []
};

let state = loadData();

/* ---------- SUPABASE (auth + cloud sync) ---------- */
const SUPABASE_URL = "https://qxxxturzmpavrpmdfvpz.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable__oKY-DPWaMQPuFzbULLi7g_5t7c5WVx";
const supa = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

let currentUser = null;
let authMode = "login"; // "login" | "signup"
let cloudSyncTimer = null;
let activePocketId = null;
let selectedMoveTarget = null;
let selectedTrxPocket = null;
let bizReceivableOn = false;
let pendingNewPocketCover = null;
let pendingSpend = null; // {pocketId, amount, onReady}
let selectedBorrowSource = null;
let tempUndoTransaction = null;

const BIZ_LABELS = {
    transfer: "Transfer", pulsa: "Pulsa", data: "Paket Data",
    pln: "PLN", ewallet: "E-Wallet", game: "Top Up Game"
};

/* ---------- UTIL ---------- */
function formatIDR(n) {
    n = Math.round(n || 0);
    const sign = n < 0 ? "-" : "";
    return sign + "Rp" + Math.abs(n).toLocaleString("id-ID");
}
function formatSignedIDR(n) {
    if (n === 0) return "Rp0";
    return (n > 0 ? "+" : "-") + "Rp" + Math.abs(n).toLocaleString("id-ID");
}
function generateId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
function formatDateID(dateStr) {
    if (!dateStr) return "-";
    const d = new Date(dateStr);
    return d.toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
}
function icons() { if (window.lucide) lucide.createIcons(); }
function escapeHTML(s) {
    const d = document.createElement("div");
    d.textContent = s || "";
    return d.innerHTML;
}

function getPocket(id) { return state.pockets.find(p => p.id === id); }
function customPockets() { return state.pockets.filter(p => !p.locked && !p.wishlist); }
function pocketBalance(p) { return p.balance || 0; }
function bizBalance() { return state.business.balance || 0; }
function allPocketIds() { return [...state.pockets.filter(p => !p.wishlist).map(p => p.id), "business"]; }
function getBalanceRef(id) { return id === "business" ? state.business : getPocket(id); }
function pocketLabel(id) { return id === "business" ? "Business Balance" : (getPocket(id)?.name || "Pocket Terhapus"); }

function totalWealth() {
    let t = 0;
            state.pockets.forEach(p => { if (!p.wishlist) t += pocketBalance(p); });
    t += bizBalance();
    return t;
}

/* ---------- PERSISTENCE (with migration from old cash/dana shape) ---------- */
function migratePocket(p) {
    if (p.balance === undefined) {
        p.balance = (p.cash || 0) + (p.dana || 0);
        delete p.cash;
        delete p.dana;
    }
    if (p.coverPosition === undefined) p.coverPosition = 50;
    if (!p.checklist) p.checklist = [];
    return p;
}
function loadData() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (!parsed.interDebt) parsed.interDebt = {};
            if (!parsed.purchaseLog) parsed.purchaseLog = [];
            if (!parsed.paylaterDebts) parsed.paylaterDebts = [];
            if (!parsed.business.receivables) parsed.business.receivables = [];
            parsed.pockets = parsed.pockets.map(migratePocket);
            if (parsed.business.balance === undefined) {
                parsed.business.balance = (parsed.business.cash || 0) + (parsed.business.dana || 0);
                delete parsed.business.cash;
                delete parsed.business.dana;
            }
            return parsed;
        }
    } catch (e) {}
    return JSON.parse(JSON.stringify(DEFAULT_STATE));
}
function saveData() {
    try {
        if (state.history.length > HISTORY_CAP) {
            state.history = state.history.sort((a, b) => b.timestamp - a.timestamp).slice(0, HISTORY_CAP);
        }
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
        showSnackbar("❌ Gagal simpan — storage penuh. Coba pakai cover image lebih kecil.");
        console.error("saveData failed:", e);
    }
    renderAll();
    queueCloudSync();
}

// Debounce push ke Supabase biar gak nembak request tiap ketikan/klik
function queueCloudSync() {
    if (!currentUser) return;
    clearTimeout(cloudSyncTimer);
    cloudSyncTimer = setTimeout(pushStateToCloud, 900);
}
async function pushStateToCloud() {
    if (!currentUser) return;
    const { error } = await supa.from("user_state").upsert({
        user_id: currentUser.id,
        data: state,
        updated_at: new Date().toISOString()
    });
    if (error) console.error("Cloud sync failed:", error);
}

/* ---------- THEME ---------- */
function initTheme() {
    const saved = localStorage.getItem(THEME_KEY);
    const theme = saved || (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    document.documentElement.setAttribute("data-theme", theme);
    updateThemeToggleUI(theme);
}
function toggleTheme() {
    const cur = document.documentElement.getAttribute("data-theme");
    const next = cur === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem(THEME_KEY, next);
    updateThemeToggleUI(next);
}
function updateThemeToggleUI(theme) {
    const el = document.getElementById("themeToggleLabel");
    if (el) el.textContent = theme === "dark" ? "Mode Terang" : "Mode Gelap";
    const iconEl = document.getElementById("themeToggleIcon");
    if (iconEl) iconEl.setAttribute("data-lucide", theme === "dark" ? "sun" : "moon");
    icons();
}

/* ---------- MODAL / UI HELPERS ---------- */
function openModal(id) {
    document.getElementById(id).classList.add("active");
    icons();
}
function closeModal(id, event) {
    if (event && event.target !== event.currentTarget) return;
    document.getElementById(id).classList.remove("active");
}
function selectPill(inputId, value) {
    document.getElementById(inputId).value = value;
    const group = document.getElementById("group_" + inputId);
    if (!group) return;
    group.querySelectorAll(".pill-select").forEach(el => {
        el.classList.toggle("active", el.dataset.val === value);
    });
}
function showSnackbar(msg, onUndo) {
    const bar = document.getElementById("snackbar");
    bar.innerHTML = `<span>${msg}</span>` + (onUndo ? `<button id="snackbarUndoBtn">Undo</button>` : "");
    if (onUndo) document.getElementById("snackbarUndoBtn").onclick = () => { onUndo(); hideSnackbar(); };
    bar.classList.add("show");
    clearTimeout(bar._t);
    bar._t = setTimeout(() => bar.classList.remove("show"), 3800);
}
function hideSnackbar() { document.getElementById("snackbar").classList.remove("show"); }

function showConfirm(title, text, onYes) {
    document.getElementById("confirmModalTitle").textContent = title;
    document.getElementById("confirmModalText").textContent = text;
    document.getElementById("confirmModalYesBtn").onclick = () => { closeModal("confirmModal"); onYes(); };
    openModal("confirmModal");
}

function switchTab(name) {
    document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
    document.getElementById("view-" + name).classList.add("active");
    document.querySelectorAll(".nav-item").forEach(n => n.classList.toggle("active", n.dataset.tab === name));
    icons();
}

/* ---------- RENDER ALL ---------- */
function renderAll() {
    renderHome();
    renderPocketGrid();
    renderBusiness();
    if (activePocketId) renderPocketDetail(activePocketId);
    icons();
}

/* ---------- HOME ---------- */
function renderHome() {
    document.getElementById("totalWealth").textContent = formatIDR(totalWealth());

    const main = getPocket("main");
    document.getElementById("mainBalanceTotal").textContent = formatIDR(pocketBalance(main));

    renderDailyTracker();
    renderReportSummary();

    const strip = document.getElementById("homePocketStrip");
    const cp = customPockets();
    if (!cp.length) {
        strip.innerHTML = `<div class="empty-state" style="width:100%"><i data-lucide="package-plus"></i>Belum ada pocket. <span class="link-btn" style="text-decoration:underline" onclick="switchTab('pocket')">Buat sekarang</span></div>`;
    } else {
        strip.innerHTML = cp.map(p => `
            <div class="pocket-chip neu-pressable" onclick="openPocketDetail('${p.id}')">
                <div class="pocket-chip-cover" style="${p.cover ? `background-image:url('${p.cover}');background-position:center ${p.coverPosition ?? 50}%` : ""}">${p.cover ? "" : `<i data-lucide="shopping-bag" style="width:18px;height:18px"></i>`}</div>
                <p class="pocket-chip-name">${escapeHTML(p.name)}</p>
                <p class="pocket-chip-bal">${formatIDR(pocketBalance(p))}</p>
            </div>`).join("");
    }

    const goalsWrap = document.getElementById("homeGoalsPreview");
    const allGoals = [];
    state.pockets.forEach(p => (p.goals || []).forEach(g => allGoals.push({ ...g, pocketName: p.name, balance: pocketBalance(p) })));
    if (!allGoals.length) {
        goalsWrap.innerHTML = `<div class="empty-state"><i data-lucide="target"></i>Belum ada goal aktif</div>`;
    } else {
        goalsWrap.innerHTML = allGoals.slice(0, 3).map(g => {
            const pct = g.target > 0 ? Math.min(100, (g.balance / g.target) * 100) : 0;
            return `<div class="goal-row">
                <div class="goal-head"><span>${escapeHTML(g.name)} <span class="text-secondary">· ${escapeHTML(g.pocketName)}</span></span><b>${pct.toFixed(0)}%</b></div>
                <div class="goal-track"><div class="goal-fill" style="width:${pct}%"></div></div>
            </div>`;
        }).join("");
    }

    const list = document.getElementById("homeActivityList");
    const recent = [...state.history].sort((a, b) => b.timestamp - a.timestamp).slice(0, 5);
    list.innerHTML = recent.length ? recent.map(activityRowHTML).join("") :
        `<div class="empty-state"><i data-lucide="inbox"></i>Belum ada aktivitas</div>`;
}

/* ---------- DAILY TRACKER ---------- */
function getWeekDays() {
    const now = new Date();
    const day = now.getDay(); // 0=Sun
    const mondayOffset = day === 0 ? -6 : 1 - day;
    const monday = new Date(now);
    monday.setHours(0, 0, 0, 0);
    monday.setDate(now.getDate() + mondayOffset);
    const days = [];
    for (let i = 0; i < 7; i++) {
        const d = new Date(monday);
        d.setDate(monday.getDate() + i);
        days.push(d);
    }
    return days;
}
function isSameDay(a, b) { return a.toDateString() === b.toDateString(); }
function dayNet(date) {
    const start = new Date(date); start.setHours(0, 0, 0, 0);
    const end = new Date(date); end.setHours(23, 59, 59, 999);
    let net = 0;
    state.history.forEach(h => {
        if (h.pocketId === "business") return;
        if (h.timestamp >= start.getTime() && h.timestamp <= end.getTime()) {
            if (h.type === "income") net += h.amount;
            else if (h.type === "expense") net -= h.amount;
        }
    });
    return net;
}
function computeStreak() {
    let streak = 0;
    let cursor = new Date(); cursor.setHours(0, 0, 0, 0);
    while (true) {
        const start = new Date(cursor).getTime();
        const end = new Date(cursor); end.setHours(23, 59, 59, 999);
        const hasActivity = state.history.some(h => h.pocketId !== "business" && h.timestamp >= start && h.timestamp <= end.getTime());
        if (!hasActivity) break;
        streak++;
        cursor.setDate(cursor.getDate() - 1);
    }
    return streak;
}
function renderDailyTracker() {
    const wrap = document.getElementById("dailyTrackerStrip");
    if (!wrap) return;
    const days = getWeekDays();
    const today = new Date();
    const dayNames = ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"];

    wrap.innerHTML = days.map(d => {
        const isToday = isSameDay(d, today);
        const net = dayNet(d);
        return `<div class="day-chip ${isToday ? "today" : ""}">
            <p class="day-chip-label">${dayNames[d.getDay()]}</p>
            <p class="day-chip-amount ${net < 0 ? "text-red" : net > 0 ? "text-green" : "text-secondary"}">${formatIDR(net)}</p>
            ${isToday ? `<div class="day-chip-actions">
                <button onclick="openTrxModal('income','main')"><i data-lucide="plus"></i></button>
                <button onclick="openTrxModal('expense','main')"><i data-lucide="minus"></i></button>
            </div>` : ""}
        </div>`;
    }).join("");

    const streak = computeStreak();
    const badge = document.getElementById("streakBadge");
    if (streak >= 2) { badge.style.display = "inline-flex"; badge.textContent = `🔥 Konsisten ${streak} Hari`; }
    else badge.style.display = "none";
}

/* ---------- LAPORAN (ringkasan mingguan/bulanan) ---------- */
let reportPeriod = "week"; // "week" | "month"
let reportOffset = 0; // 0 = periode ini, -1 = periode sebelumnya, dst. Gak boleh > 0 (gak bisa liat masa depan)

function getPeriodRange(period, offset = 0) {
    const now = new Date();
    if (period === "month") {
        const start = new Date(now.getFullYear(), now.getMonth() + offset, 1, 0, 0, 0, 0);
        const end = new Date(now.getFullYear(), now.getMonth() + offset + 1, 0, 23, 59, 59, 999);
        return { start: start.getTime(), end: end.getTime(), label: start.toLocaleDateString("id-ID", { month: "long", year: "numeric" }) };
    }
    const day = now.getDay();
    const mondayOffset = day === 0 ? -6 : 1 - day;
    const monday = new Date(now);
    monday.setHours(0, 0, 0, 0);
    monday.setDate(now.getDate() + mondayOffset + offset * 7);
    const start = new Date(monday);
    const end = new Date(monday); end.setDate(monday.getDate() + 6); end.setHours(23, 59, 59, 999);
    return {
        start: start.getTime(), end: end.getTime(),
        label: `${start.toLocaleDateString("id-ID", { day: "numeric", month: "short" })} - ${end.toLocaleDateString("id-ID", { day: "numeric", month: "short" })}`
    };
}

// Cuma income/expense di pocket personal (main + custom) yang dihitung — transfer & business dikecualikan,
// sama kayak Daily Tracker, karena Business udah punya Profit Tracking sendiri.
function computeReportSummary(period, offset = 0) {
    const { start, end } = getPeriodRange(period, offset);
    const perPocket = {};
    let totalIncome = 0, totalExpense = 0;

    state.history.forEach(h => {
        if (h.pocketId === "business") return;
        if (h.type !== "income" && h.type !== "expense") return;
        if (h.timestamp < start || h.timestamp > end) return;

        if (!perPocket[h.pocketId]) perPocket[h.pocketId] = { income: 0, expense: 0 };
        if (h.type === "income") { totalIncome += h.amount; perPocket[h.pocketId].income += h.amount; }
        else { totalExpense += h.amount; perPocket[h.pocketId].expense += h.amount; }
    });

    return { totalIncome, totalExpense, net: totalIncome - totalExpense, perPocket };
}

function switchReportPeriod(period, fromModal) {
    reportPeriod = period;
    reportOffset = 0;
    const prefix = fromModal ? "report" : "homeReport";
    document.querySelectorAll(`#${prefix}PeriodPills .pill-select`).forEach(el => el.classList.toggle("active", el.dataset.period === period));
    renderReportSummary();
    if (fromModal) renderReportDetail();
}

function renderReportSummary() {
    const wrap = document.getElementById("homeReportPeriodPills");
    if (!wrap) return;
    wrap.querySelectorAll(".pill-select").forEach(el => el.classList.toggle("active", el.dataset.period === reportPeriod));

    const s = computeReportSummary(reportPeriod);
    document.getElementById("homeReportIncome").textContent = formatSignedIDR(s.totalIncome);
    document.getElementById("homeReportExpense").textContent = formatSignedIDR(-s.totalExpense);
    document.getElementById("homeReportNet").textContent = formatSignedIDR(s.net);
    document.getElementById("homeReportNet").className = s.net < 0 ? "text-red" : "text-green";
}

function openReportPage() {
    reportOffset = 0;
    document.getElementById("reportPage").classList.add("active");
    history.pushState({ solpay: true, sheet: "reportPage" }, "", location.href);
    document.querySelectorAll("#reportPeriodPills .pill-select").forEach(el => el.classList.toggle("active", el.dataset.period === reportPeriod));
    renderReportDetail();
}
function shiftReportPeriod(delta) {
    reportOffset = Math.min(0, reportOffset + delta);
    renderReportDetail();
}
function closeReportPage() {
    document.getElementById("reportPage").classList.remove("active");
}

function renderReportDetail() {
    const s = computeReportSummary(reportPeriod, reportOffset);
    const range = getPeriodRange(reportPeriod, reportOffset);

    document.getElementById("reportRangeLabel").textContent = range.label;
    document.getElementById("reportNextBtn").disabled = reportOffset >= 0;
    document.getElementById("reportTotalIncome").textContent = formatSignedIDR(s.totalIncome);
    document.getElementById("reportTotalExpense").textContent = formatSignedIDR(-s.totalExpense);
    document.getElementById("reportTotalNet").textContent = formatSignedIDR(s.net);
    document.getElementById("reportTotalNet").className = "stat-value " + (s.net < 0 ? "text-red" : "text-green");

    const listWrap = document.getElementById("reportPerPocketList");
    const entries = Object.entries(s.perPocket).filter(([, v]) => v.income > 0 || v.expense > 0);

    if (!entries.length) {
        listWrap.innerHTML = `<div class="empty-state"><i data-lucide="inbox"></i>Belum ada transaksi di periode ini</div>`;
    } else {
        entries.sort((a, b) => (b[1].expense + b[1].income) - (a[1].expense + a[1].income));
        listWrap.innerHTML = entries.map(([pocketId, v]) => {
            const net = v.income - v.expense;
            return `<div class="receivable-row">
                <div class="receivable-info">
                    <b>${escapeHTML(pocketLabel(pocketId))}</b>
                    <span>Masuk ${formatIDR(v.income)} · Keluar ${formatIDR(v.expense)}</span>
                </div>
                <b class="${net < 0 ? "text-red" : "text-green"}">${formatSignedIDR(net)}</b>
            </div>`;
        }).join("");
    }
    icons();
}

function activityRowHTML(h) {
    const icon = h.type === "income" ? "arrow-down-left" : h.type === "expense" ? "arrow-up-right" : h.type === "business" ? "briefcase" : "arrow-left-right";
    const cls = h.type === "income" ? "income" : h.type === "expense" ? "expense" : h.type === "business" ? "income" : "transfer";
    const amt = h.type === "expense" ? -h.amount : h.amount;
    const pocketName = h.pocketId === "business" ? "Business" : pocketLabel(h.pocketId);
    return `<div class="activity-row">
        <div class="activity-icon ${cls}"><i data-lucide="${icon}"></i></div>
        <div class="activity-body">
            <p class="activity-title">${escapeHTML(h.desc || pocketName)}</p>
            <p class="activity-sub">${escapeHTML(pocketName)} · ${new Date(h.timestamp).toLocaleDateString("id-ID", { day: "numeric", month: "short" })}</p>
        </div>
        <div class="activity-amount ${amt < 0 ? "text-red" : "text-green"}">${formatSignedIDR(amt)}</div>
        <button class="row-delete-btn" onclick="deleteLog('${h.id}')"><i data-lucide="x"></i></button>
    </div>`;
}

/* ---------- POCKET TAB ---------- */
let wishlistOpen = false;

function pocketCardHTML(p) {
    const sub = p.wishlist ? `${(p.checklist || []).length} barang` : formatIDR(pocketBalance(p));
    const icon = p.locked ? "shield-check" : (p.wishlist ? "list-checks" : "shopping-bag");
    return `<div class="pocket-card ${p.locked ? "locked" : ""}" onclick="openPocketDetail('${p.id}')">
        <div class="pocket-cover" style="${p.cover ? `background-image:url('${p.cover}');background-position:center ${p.coverPosition ?? 50}%` : ""}">${p.cover ? "" : `<i data-lucide="${icon}"></i>`}</div>
        <p class="pocket-name">${p.locked ? `<i data-lucide="lock"></i>` : ""}${escapeHTML(p.name)}</p>
        <p class="pocket-bal">${sub}</p>
    </div>`;
}
function toggleWishlistSection() {
    wishlistOpen = !wishlistOpen;
    renderPocketGrid();
    icons();
}
function renderPocketGrid() {
    const grid = document.getElementById("pocketGrid");
    const money = state.pockets.filter(p => !p.wishlist);
    const wish = state.pockets.filter(p => p.wishlist);
    let html = money.map(pocketCardHTML).join("");
    html += `<div class="pocket-card locked" onclick="openPocketDetail('business')">
        <div class="pocket-cover" style="background:var(--green-soft);color:var(--green)"><i data-lucide="briefcase"></i></div>
        <p class="pocket-name"><i data-lucide="lock"></i>Business Balance</p>
        <p class="pocket-bal">${formatIDR(bizBalance())}</p>
    </div>`;
    html += `<div class="add-pocket-card" onclick="openCreatePocketModal()"><i data-lucide="plus"></i>Buat Pocket</div>`;
    if (wish.length) {
        html += `<div class="wishlist-header" onclick="toggleWishlistSection()"><i data-lucide="${wishlistOpen ? "chevron-down" : "chevron-right"}"></i>Wishlist &amp; Lemari (${wish.length})</div>`;
        if (wishlistOpen) html += wish.map(pocketCardHTML).join("");
    }
    grid.innerHTML = html;
}

let newPocketWishlist = false;
function toggleNewPocketWishlist() {
    newPocketWishlist = !newPocketWishlist;
    const el = document.getElementById("newPocketWishlistToggle");
    el.textContent = newPocketWishlist ? "On" : "Off";
    el.classList.toggle("active", newPocketWishlist);
    document.getElementById("newPocketGoalGroup").style.display = newPocketWishlist ? "none" : "";
}

function openCreatePocketModal() {
    document.getElementById("newPocketName").value = "";
        document.getElementById("newPocketGoal").value = "";
    newPocketWishlist = false;
    document.getElementById("newPocketWishlistToggle").textContent = "Off";
    document.getElementById("newPocketWishlistToggle").classList.remove("active");
    document.getElementById("newPocketGoalGroup").style.display = "";
    pendingNewPocketCover = null;
    document.getElementById("newPocketCoverBox").style.backgroundImage = "";
    document.getElementById("newPocketCoverBox").innerHTML = `<i data-lucide="image-plus"></i><span>Upload gambar</span>`;
    openModal("createPocketModal");
}
function handleNewPocketCover(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
        pendingNewPocketCover = ev.target.result;
        const box = document.getElementById("newPocketCoverBox");
        box.style.backgroundImage = `url('${pendingNewPocketCover}')`;
        box.innerHTML = "";
    };
    reader.readAsDataURL(file);
}
function saveNewPocket() {
    const name = document.getElementById("newPocketName").value.trim();
    if (!name) { showSnackbar("❌ Nama pocket wajib diisi"); return; }
    const goalTarget = parseInt(document.getElementById("newPocketGoal").value) || 0;
        const pocket = { id: generateId(), name, cover: pendingNewPocketCover, coverPosition: 50, locked: false, balance: 0, goals: [], checklist: [], wishlist: newPocketWishlist };
    if (goalTarget > 0 && !newPocketWishlist) pocket.goals.push({ id: generateId(), name: "Goal Utama", target: goalTarget });
    state.pockets.push(pocket);
    closeModal("createPocketModal");
    showSnackbar(`✅ Pocket "${name}" dibuat`);
    saveData();
}

/* ---------- POCKET DETAIL ---------- */
function openPocketDetail(id) {
    activePocketId = id;
    checklistShowChecked = false;
    document.getElementById("pocketDetailPage").classList.add("active");
    history.pushState({ solpay: true, sheet: "pocketDetail" }, "", location.href);
    renderPocketDetail(id);
}
function closePocketDetail() {
    document.getElementById("pocketDetailPage").classList.remove("active");
    activePocketId = null;
}
function triggerCoverUpload() {
    if (activePocketId === "business") return;
    document.getElementById("coverUploadInput").click();
}
function handleCoverUpload(e) {
    const file = e.target.files[0];
    if (!file || !activePocketId) return;
    const reader = new FileReader();
    reader.onload = ev => {
        const p = getPocket(activePocketId);
        if (p) { p.cover = ev.target.result; p.coverPosition = 50; saveData(); }
    };
    reader.readAsDataURL(file);
}
function adjustCoverPosition(delta) {
    const p = getPocket(activePocketId);
    if (!p || !p.cover) return;
    p.coverPosition = Math.max(0, Math.min(100, (p.coverPosition ?? 50) + delta));
    saveData();
}
function removeCover() {
    const p = getPocket(activePocketId);
    if (!p || !p.cover) return;
    showConfirm("Hapus Foto Cover?", "Cover pocket ini akan dibalikin ke placeholder default.", () => {
        p.cover = null;
        p.coverPosition = 50;
        showSnackbar("🗑️ Cover dihapus");
        saveData();
    });
}

function renderPocketDetail(id) {
    const isBiz = id === "business";
    const p = isBiz ? { name: "Business Balance", cover: null, balance: state.business.balance, goals: [], checklist: [], locked: true } : getPocket(id);
    if (!p) { closePocketDetail(); return; }

    document.getElementById("detailPocketName").textContent = p.name;
    document.getElementById("detailPocketMeta").textContent = p.locked ? "Pocket wajib · tidak bisa dihapus" : "Dialokasikan dari Kantong Utama";
    document.getElementById("detailBalanceAmount").textContent = formatIDR(p.balance || 0);

    const cover = document.getElementById("detailCover");
    cover.style.backgroundImage = p.cover ? `url('${p.cover}')` : "";
    cover.style.backgroundPosition = `center ${p.coverPosition ?? 50}%`;
    cover.querySelector(".cover-placeholder").style.display = p.cover ? "none" : "block";
    cover.querySelector(".cover-edit-btn").style.display = isBiz ? "none" : "flex";
    document.getElementById("coverPositionControls").style.display = (!isBiz && p.cover) ? "flex" : "none";
    document.getElementById("removeCoverBtn").style.display = (!isBiz && p.cover) ? "flex" : "none";

    const goalsWrap = document.getElementById("detailGoalsList");
    if (isBiz) {
        goalsWrap.innerHTML = `<div class="empty-state">Business balance tidak memiliki goal</div>`;
    } else if (!p.goals.length) {
        goalsWrap.innerHTML = `<div class="empty-state"><i data-lucide="target"></i>Belum ada goal</div>`;
    } else {
        const bal = pocketBalance(p);
        goalsWrap.innerHTML = p.goals.map(g => {
            const pct = g.target > 0 ? Math.min(100, (bal / g.target) * 100) : 0;
            return `<div class="goal-row">
                <div class="goal-head"><span>${escapeHTML(g.name)}</span><b>${formatIDR(bal)} / ${formatIDR(g.target)}</b></div>
                <div class="goal-track"><div class="goal-fill" style="width:${pct}%"></div></div>
                <button class="link-btn" style="margin-top:6px;padding:0;color:var(--red)" onclick="deleteGoal('${g.id}')">Hapus Goal</button>
            </div>`;
        }).join("");
    }

    renderDebtInfo(id);
    renderPaylaterList(id);

    document.getElementById("checklistSection").style.display = isBiz ? "none" : "block";
    if (!isBiz) renderChecklist(id);

    document.getElementById("purchaseLogSection").style.display = isBiz ? "none" : "block";
    if (!isBiz) renderPurchaseLog(id);

    const histWrap = document.getElementById("detailHistoryList");
    const filtered = state.history.filter(h => h.pocketId === id || h.toPocketId === id).sort((a, b) => b.timestamp - a.timestamp).slice(0, 20);
    histWrap.innerHTML = filtered.length ? filtered.map(activityRowHTML).join("") : `<div class="empty-state"><i data-lucide="inbox"></i>Belum ada riwayat</div>`;

    document.getElementById("deletePocketBtn").style.display = p.locked ? "none" : "block";
        document.getElementById("detailAllocBtn").style.display = (id === "main") ? "none" : "flex";

    const wl = !!p.wishlist;
    document.querySelector(".detail-balance").style.display = wl ? "none" : "";
    document.querySelector(".detail-actions").style.display = wl ? "none" : "";
    ["detailGoalsList", "detailPaylaterList", "detailHistoryList"].forEach(x => {
        document.getElementById(x).closest(".section-block").style.display = wl ? "none" : "";
    });
    if (wl) {
        document.getElementById("detailDebtInfo").style.display = "none";
        document.getElementById("purchaseLogSection").style.display = "none";
        document.getElementById("detailPocketMeta").textContent = "Wishlist · tanpa saldo";
    }
    icons();
}

function confirmDeletePocket() {
    const p = getPocket(activePocketId);
    if (!p || p.locked) return;
    showConfirm(`Hapus "${p.name}"?`, `Saldo ${formatIDR(pocketBalance(p))} akan dikembalikan ke Kantong Utama. Aksi ini tidak bisa dibatalkan.`, () => {
        const main = getPocket("main");
        main.balance += p.balance;
        if (p.balance) {
            state.history.push({ id: generateId(), type: "transfer", pocketId: p.id, toPocketId: "main", amount: p.balance, desc: `Pocket "${p.name}" dihapus`, timestamp: Date.now() });
        }
        state.pockets = state.pockets.filter(x => x.id !== p.id);
        delete state.interDebt[p.id];
        Object.keys(state.interDebt).forEach(d => { if (state.interDebt[d]) delete state.interDebt[d][p.id]; });
        closePocketDetail();
        showSnackbar(`🗑️ Pocket "${p.name}" dihapus, saldo kembali ke Kantong Utama`);
        saveData();
    });
}

/* ---------- TRANSACTION (income/expense) ---------- */
function openTrxModal(type, pocketId) {
    document.getElementById("trxType").value = type;
    document.getElementById("trxPocketId").value = pocketId;
    document.getElementById("trxAmount").value = "";
    document.getElementById("trxDesc").value = "";

    document.getElementById("trxModalTitle").textContent = type === "income" ? "Catat Pemasukan" : "Catat Pengeluaran";

    const pillsWrap = document.getElementById("trxPocketPills");
    const group = document.getElementById("trxPocketGroup");

    if (type === "income") {
        group.querySelector("label").textContent = "Masuk ke";
        const name = pocketId === "business" ? "Business Balance" : getPocket(pocketId).name;
        pillsWrap.innerHTML = `<div class="pill-select active">${name}</div>`;
        selectedTrxPocket = pocketId;
    } else {
        group.querySelector("label").textContent = "Pilih Pocket";
        const options = pocketId === "business" ? [{ id: "business", name: "Business Balance" }] : state.pockets.filter(p => !p.wishlist);
        pillsWrap.innerHTML = options.map(p => `<div class="pill-select ${p.id === pocketId ? "active" : ""}" data-val="${p.id}" onclick="pickTrxPocket('${p.id}')">${escapeHTML(p.name)}</div>`).join("");
        selectedTrxPocket = pocketId;
    }
    openModal("trxModal");
}
function pickTrxPocket(id) {
    selectedTrxPocket = id;
    document.querySelectorAll("#trxPocketPills .pill-select").forEach(el => el.classList.toggle("active", el.dataset.val === id));
}
function openDetailExpense() {
    if (!activePocketId) return;
    openTrxModal("expense", activePocketId);
}
function saveTransaction() {
    const type = document.getElementById("trxType").value;
    const amount = parseInt(document.getElementById("trxAmount").value);
    const desc = document.getElementById("trxDesc").value.trim();
    const pocketId = selectedTrxPocket || document.getElementById("trxPocketId").value;

    if (!amount || amount <= 0) { showSnackbar("❌ Nominal tidak valid"); return; }
    const target = getBalanceRef(pocketId);
    if (!target) { showSnackbar("❌ Pocket tidak ditemukan"); return; }
    const finalDesc = desc || (type === "income" ? "Pemasukan" : "Pengeluaran");

    if (type === "expense") {
        ensureFunds(pocketId, amount, () => {
            getBalanceRef(pocketId).balance -= amount;
            state.history.push({ id: generateId(), type, pocketId, amount, desc: finalDesc, timestamp: Date.now() });
            if (pocketId !== "business") {
                state.purchaseLog.push({ id: generateId(), pocketId, name: finalDesc, purchaseDate: new Date().toISOString().split("T")[0], expiryDate: null });
            }
            closeModal("trxModal");
            showSnackbar("✅ Pengeluaran tercatat");
            saveData();
        });
    } else {
        repayDebtAuto(pocketId, amount);
        state.history.push({ id: generateId(), type, pocketId, amount, desc: finalDesc, timestamp: Date.now() });
        closeModal("trxModal");
        showSnackbar("✅ Pemasukan tercatat");
        saveData();
    }
}

/* ---------- ALLOCATE (Main -> Pocket) ---------- */
function openAllocateModal() {
    if (activePocketId === "business" || activePocketId === "main" || !activePocketId) { showSnackbar("❌ Alokasi hanya untuk pocket selain Kantong Utama"); return; }
    const main = getPocket("main");
    document.getElementById("allocatePocketName").textContent = getPocket(activePocketId).name;
    document.getElementById("allocMainBalance").textContent = formatIDR(main.balance);
    document.getElementById("allocAmount").value = "";
    openModal("allocateModal");
}
function processAllocate() {
    const amount = parseInt(document.getElementById("allocAmount").value);
    if (!amount || amount <= 0) { showSnackbar("❌ Nominal tidak valid"); return; }
    const main = getPocket("main");
    const target = getPocket(activePocketId);
    if (main.balance < amount) { showSnackbar(`❌ Saldo Kantong Utama tidak cukup`); return; }

    main.balance -= amount;
    target.balance += amount;
    state.history.push({ id: generateId(), type: "transfer", pocketId: "main", toPocketId: target.id, amount, desc: `Alokasi ke ${target.name}`, timestamp: Date.now() });

    closeModal("allocateModal");
    showSnackbar(`✅ ${formatIDR(amount)} dialokasikan ke ${target.name}`);
    saveData();
}

/* ---------- MOVE (Pocket -> Pocket) ---------- */
function openMoveModal() {
    if (!activePocketId) return;
    const source = activePocketId === "business" ? { name: "Business Balance" } : getPocket(activePocketId);
    document.getElementById("moveFromLabel").textContent = `Dari ${source.name}`;
        const targets = state.pockets.filter(p => p.id !== activePocketId && !p.wishlist);
    if (activePocketId !== "business") targets.push({ id: "business", name: "Business Balance" });
    selectedMoveTarget = targets[0]?.id || null;
    document.getElementById("moveTargetPills").innerHTML = targets.map(t => `<div class="pill-select ${t.id === selectedMoveTarget ? "active" : ""}" data-val="${t.id}" onclick="pickMoveTarget('${t.id}')">${escapeHTML(t.name)}</div>`).join("");
    document.getElementById("moveAmount").value = "";
    openModal("moveModal");
}
function pickMoveTarget(id) {
    selectedMoveTarget = id;
    document.querySelectorAll("#moveTargetPills .pill-select").forEach(el => el.classList.toggle("active", el.dataset.val === id));
}
function processMove() {
    const amount = parseInt(document.getElementById("moveAmount").value);
    if (!amount || amount <= 0) { showSnackbar("❌ Nominal tidak valid"); return; }
    if (!selectedMoveTarget) { showSnackbar("❌ Pilih tujuan dulu"); return; }

    const source = getBalanceRef(activePocketId);
    const target = getBalanceRef(selectedMoveTarget);
    if ((source.balance || 0) < amount) { showSnackbar("❌ Saldo tidak cukup"); return; }

    source.balance -= amount;
    target.balance = (target.balance || 0) + amount;

    const targetName = pocketLabel(selectedMoveTarget);
    state.history.push({ id: generateId(), type: "transfer", pocketId: activePocketId, toPocketId: selectedMoveTarget, amount, desc: `Pindah ke ${targetName}`, timestamp: Date.now() });

    closeModal("moveModal");
    showSnackbar(`✅ ${formatIDR(amount)} dipindahkan ke ${targetName}`);
    saveData();
}

/* ---------- GOALS ---------- */
function openGoalModal() {
    if (activePocketId === "business") { showSnackbar("❌ Business balance tidak punya goal"); return; }
    document.getElementById("goalName").value = "";
    document.getElementById("goalTarget").value = "";
    openModal("goalModal");
}
function saveGoal() {
    const name = document.getElementById("goalName").value.trim();
    const target = parseInt(document.getElementById("goalTarget").value);
    if (!name || !target || target <= 0) { showSnackbar("❌ Lengkapi nama & target goal"); return; }
    getPocket(activePocketId).goals.push({ id: generateId(), name, target });
    closeModal("goalModal");
    showSnackbar("✅ Goal ditambahkan");
    saveData();
}
function deleteGoal(goalId) {
    const p = getPocket(activePocketId);
    if (!p) return;
    p.goals = p.goals.filter(g => g.id !== goalId);
    showSnackbar("🗑️ Goal dihapus");
    saveData();
}

/* ---------- CHECKLIST BELANJA (planning, gak nyentuh saldo/history) ---------- */
let checklistShowChecked = false;

function openChecklistModal() {
    if (!activePocketId || activePocketId === "business") return;
    document.getElementById("checklistItemName").value = "";
    document.getElementById("checklistItemPrice").value = "";
    openModal("checklistAddModal");
}
function saveChecklistItem() {
    const name = document.getElementById("checklistItemName").value.trim();
    const price = parseInt(document.getElementById("checklistItemPrice").value) || 0;
    if (!name) { showSnackbar("❌ Nama barang wajib diisi"); return; }
    const p = getPocket(activePocketId);
    if (!p) return;
    if (!p.checklist) p.checklist = [];
    p.checklist.push({ id: generateId(), name, price, checked: false });
    closeModal("checklistAddModal");
    showSnackbar("✅ Barang ditambahkan ke checklist");
    saveData();
}
function toggleChecklistItem(itemId) {
    const p = getPocket(activePocketId);
    if (!p) return;
    const item = p.checklist.find(c => c.id === itemId);
    if (!item) return;
    item.checked = !item.checked;
    saveData();
}
function deleteChecklistItem(itemId) {
    const p = getPocket(activePocketId);
    if (!p) return;
    p.checklist = p.checklist.filter(c => c.id !== itemId);
    showSnackbar("🗑️ Barang dihapus dari checklist");
    saveData();
}
function toggleChecklistCheckedSection() {
    checklistShowChecked = !checklistShowChecked;
    renderChecklist(activePocketId);
}
function renderChecklist(pocketId) {
    const wrap = document.getElementById("detailChecklistList");
    if (!wrap) return;
    const p = getPocket(pocketId);
    if (!p) return;
    const list = p.checklist || [];
    const unchecked = list.filter(c => !c.checked);
    const checked = list.filter(c => c.checked);
    const totalRemaining = unchecked.reduce((s, c) => s + (c.price || 0), 0);
    const totalBought = checked.reduce((s, c) => s + (c.price || 0), 0);

    document.getElementById("checklistTotalRemaining").textContent = formatIDR(totalRemaining);
    document.getElementById("checklistTotalBought").textContent = formatIDR(totalBought);

    let html = "";
    if (!list.length) {
        html = `<div class="empty-state" style="padding:14px 0"><i data-lucide="shopping-cart"></i>Checklist kosong</div>`;
    } else if (!unchecked.length) {
        html = `<div class="empty-state" style="padding:10px 0">Semua barang udah kebeli 🎉</div>`;
    } else {
        html = unchecked.map(c => `
            <div class="checklist-row">
                <div class="checklist-check" onclick="toggleChecklistItem('${c.id}')"><i data-lucide="square"></i></div>
                <div class="checklist-info" onclick="toggleChecklistItem('${c.id}')">
                    <span class="checklist-name">${escapeHTML(c.name)}</span>
                    <span class="checklist-price">${formatIDR(c.price)}</span>
                </div>
                <button class="row-delete-btn" onclick="deleteChecklistItem('${c.id}')"><i data-lucide="x"></i></button>
            </div>`).join("");
    }

    if (checked.length) {
        html += `<button class="link-btn w-100 mt-3" style="text-align:center" onclick="toggleChecklistCheckedSection()">${checklistShowChecked ? "Sembunyikan" : `Lihat ${checked.length} yang udah dibeli`} →</button>`;
        if (checklistShowChecked) {
            html += checked.map(c => `
                <div class="checklist-row checked">
                    <div class="checklist-check" onclick="toggleChecklistItem('${c.id}')"><i data-lucide="check-square"></i></div>
                    <div class="checklist-info" onclick="toggleChecklistItem('${c.id}')">
                        <span class="checklist-name">${escapeHTML(c.name)}</span>
                        <span class="checklist-price">${formatIDR(c.price)}</span>
                    </div>
                    <button class="row-delete-btn" onclick="deleteChecklistItem('${c.id}')"><i data-lucide="x"></i></button>
                </div>`).join("");
        }
    }

    wrap.innerHTML = html;
    icons();
}

/* ---------- GENERIC INTER-POCKET DEBT ---------- */
function addDebt(debtor, creditor, amount) {
    if (!state.interDebt[debtor]) state.interDebt[debtor] = {};
    state.interDebt[debtor][creditor] = (state.interDebt[debtor][creditor] || 0) + amount;
}
function getDebt(debtor, creditor) {
    return (state.interDebt[debtor] && state.interDebt[debtor][creditor]) || 0;
}
function reduceDebt(debtor, creditor, amount) {
    if (!state.interDebt[debtor]) return;
    state.interDebt[debtor][creditor] = Math.max(0, (state.interDebt[debtor][creditor] || 0) - amount);
}

function ensureFunds(pocketId, amount, onReady) {
    const bal = getBalanceRef(pocketId);
    const available = (bal && bal.balance) || 0;
    if (available >= amount) { onReady(); return; }
    const shortage = amount - available;
    pendingSpend = { pocketId, shortage, onReady };
    selectedBorrowSource = null;
    openBorrowModal();
}
function openBorrowModal() {
    if (!pendingSpend) return;
    const { pocketId, shortage } = pendingSpend;
    document.getElementById("borrowShortageText").textContent =
        `Saldo ${pocketLabel(pocketId)} kurang ${formatIDR(shortage)}. Pinjam dari mana?`;
    const others = allPocketIds().filter(id => id !== pocketId);
    document.getElementById("borrowSourceOptions").innerHTML = others.map(id => {
        const avail = (getBalanceRef(id).balance) || 0;
        return `<div class="pill-select" data-source="${id}" onclick="selectBorrowSource('${id}')">${pocketLabel(id)}<br><span style="font-size:11px;opacity:.7">${formatIDR(avail)}</span></div>`;
    }).join("");
    openModal("borrowModal");
}
function selectBorrowSource(source) {
    selectedBorrowSource = source;
    document.querySelectorAll("#borrowSourceOptions .pill-select").forEach(el => el.classList.toggle("active", el.dataset.source === source));
}
function confirmBorrow() {
    if (!pendingSpend) return;
    if (!selectedBorrowSource) { showSnackbar("❌ Pilih dulu mau pinjam dari mana"); return; }
    const { pocketId, shortage, onReady } = pendingSpend;
    const source = selectedBorrowSource;
    const srcBal = getBalanceRef(source);
    if ((srcBal.balance || 0) < shortage) { showSnackbar(`❌ Saldo ${pocketLabel(source)} juga tidak cukup`); return; }

    srcBal.balance -= shortage;
    getBalanceRef(pocketId).balance = (getBalanceRef(pocketId).balance || 0) + shortage;
    addDebt(pocketId, source, shortage);
    state.history.push({ id: generateId(), type: "transfer", pocketId: source, toPocketId: pocketId, amount: shortage, desc: `Pinjaman ke ${pocketLabel(pocketId)}`, isDebt: true, timestamp: Date.now() });

    showSnackbar(`⚠️ ${pocketLabel(pocketId)} pinjam ${formatIDR(shortage)} dari ${pocketLabel(source)}`);
    closeModal("borrowModal");
    pendingSpend = null;
    selectedBorrowSource = null;
    saveData();
    onReady();
}
function cancelBorrow() { pendingSpend = null; selectedBorrowSource = null; closeModal("borrowModal"); }

function repayDebtAuto(pocketId, amount) {
    let remaining = amount;
    const debts = state.interDebt[pocketId] || {};
    Object.keys(debts).forEach(creditor => {
        if (remaining <= 0) return;
        const owed = debts[creditor] || 0;
        if (owed <= 0) return;
        const creditorRef = getBalanceRef(creditor);
        if (!creditorRef) return;
        const repay = Math.min(remaining, owed);
        state.interDebt[pocketId][creditor] -= repay;
        creditorRef.balance = (creditorRef.balance || 0) + repay;
        remaining -= repay;
        if (repay > 0) showSnackbar(`💰 ${formatIDR(repay)} otomatis bayar hutang ${pocketLabel(pocketId)} ke ${pocketLabel(creditor)}`);
    });
    if (remaining > 0) getBalanceRef(pocketId).balance = (getBalanceRef(pocketId).balance || 0) + remaining;
}

// Manual: bayar hutang langsung dari halaman detail pocket
function openPayDebtModal(debtorId, creditorId) {
    const amt = getDebt(debtorId, creditorId);
    if (amt <= 0) return;
    document.getElementById("debtPayDebtor").value = debtorId;
    document.getElementById("debtPayCreditor").value = creditorId;
    document.getElementById("debtPayCreditorName").textContent = pocketLabel(creditorId);
    document.getElementById("debtPayRemaining").textContent = formatIDR(amt);
    document.getElementById("debtPayAmount").value = "";
    openModal("debtPayModal");
}
function processDebtPay() {
    const debtor = document.getElementById("debtPayDebtor").value;
    const creditor = document.getElementById("debtPayCreditor").value;
    const amt = parseInt(document.getElementById("debtPayAmount").value);
    if (!amt || amt <= 0) { showSnackbar("❌ Nominal tidak valid"); return; }
    const owed = getDebt(debtor, creditor);
    if (owed <= 0) { showSnackbar("❌ Hutang sudah lunas"); closeModal("debtPayModal"); return; }
    const pay = Math.min(amt, owed);
    const debtorRef = getBalanceRef(debtor);
    if ((debtorRef.balance || 0) < pay) { showSnackbar("❌ Saldo pocket ini tidak cukup untuk bayar hutang"); return; }

    debtorRef.balance -= pay;
    getBalanceRef(creditor).balance = (getBalanceRef(creditor).balance || 0) + pay;
    reduceDebt(debtor, creditor, pay);

    state.history.push({ id: generateId(), type: "transfer", pocketId: debtor, toPocketId: creditor, amount: pay, desc: `Bayar hutang ke ${pocketLabel(creditor)}`, timestamp: Date.now() });

    showSnackbar(pay >= owed ? "✅ Hutang lunas!" : `🟠 Hutang dibayar sebagian. Sisa ${formatIDR(owed - pay)}`);
    closeModal("debtPayModal");
    saveData();
}

function renderDebtInfo(id) {
    const wrap = document.getElementById("detailDebtInfo");
    const owes = state.interDebt[id] || {};
    const owedRows = Object.entries(owes).filter(([, v]) => v > 0);
    const owedToMeRows = allPocketIds().filter(x => x !== id).map(x => [x, getDebt(x, id)]).filter(([, v]) => v > 0);

    if (!owedRows.length && !owedToMeRows.length) { wrap.innerHTML = ""; wrap.style.display = "none"; return; }
    wrap.style.display = "block";
    let html = "";
    owedRows.forEach(([creditor, amt]) => {
        html += `<div class="receivable-row"><div class="receivable-info"><b>Hutang ke ${escapeHTML(pocketLabel(creditor))}</b><span>${formatIDR(amt)}</span></div><button class="mini-pay-btn" onclick="openPayDebtModal('${id}','${creditor}')">Bayar</button></div>`;
    });
    owedToMeRows.forEach(([debtor, amt]) => {
        html += `<div class="receivable-row"><div class="receivable-info"><b>${escapeHTML(pocketLabel(debtor))} berhutang ke sini</b><span>Lunas otomatis saat ${escapeHTML(pocketLabel(debtor))} terima uang, atau dibayar manual dari sana</span></div><b class="text-green">${formatIDR(amt)}</b></div>`;
    });
    wrap.innerHTML = html;
}

/* ---------- PAYLATER (generic per pocket) ---------- */
function openPaylaterModal() {
    if (!activePocketId) return;
    document.getElementById("paylaterPocketId").value = activePocketId;
    document.getElementById("paylaterDesc").value = "";
    document.getElementById("paylaterAmount").value = "";
    openModal("paylaterAddModal");
}
function savePaylaterDebt() {
    const pocketId = document.getElementById("paylaterPocketId").value;
    const desc = document.getElementById("paylaterDesc").value.trim();
    const amount = parseInt(document.getElementById("paylaterAmount").value);
    if (!desc || !amount || amount <= 0) { showSnackbar("❌ Lengkapi nama & nominal paylater"); return; }

    state.paylaterDebts.push({ id: generateId(), pocketId, desc, totalAmount: amount, paidAmount: 0, status: "pending", createdAt: Date.now(), paymentLog: [] });
    state.purchaseLog.push({ id: generateId(), pocketId, name: desc, purchaseDate: new Date().toISOString().split("T")[0], expiryDate: null });

    closeModal("paylaterAddModal");
    showSnackbar("✅ Paylater tercatat (belum mengurangi saldo)");
    saveData();
}
function openPayCicilan(debtId) {
    const debt = state.paylaterDebts.find(d => d.id === debtId);
    if (!debt) return;
    document.getElementById("cicilanDebtId").value = debtId;
    document.getElementById("cicilanDebtName").textContent = debt.desc;
    document.getElementById("cicilanRemaining").textContent = formatIDR(debt.totalAmount - debt.paidAmount);
    document.getElementById("cicilanAmount").value = "";
    openModal("payCicilanModal");
}
function processPayCicilan() {
    const id = document.getElementById("cicilanDebtId").value;
    const amt = parseInt(document.getElementById("cicilanAmount").value);
    if (!amt || amt <= 0) { showSnackbar("❌ Nominal tidak valid"); return; }
    const debt = state.paylaterDebts.find(d => d.id === id);
    if (!debt) return;
    const rem = debt.totalAmount - debt.paidAmount;
    const pay = Math.min(amt, rem);

    ensureFunds(debt.pocketId, pay, () => {
        getBalanceRef(debt.pocketId).balance -= pay;
        debt.paidAmount += pay;
        debt.paymentLog.push({ amount: pay, timestamp: Date.now() });
        if (debt.paidAmount >= debt.totalAmount) { debt.status = "paid"; showSnackbar("✅ Cicilan lunas!"); }
        else showSnackbar(`🟠 Cicilan tersimpan. Sisa ${formatIDR(debt.totalAmount - debt.paidAmount)}`);

        state.history.push({ id: generateId(), type: "expense", pocketId: debt.pocketId, amount: pay, desc: `Cicilan: ${debt.desc}`, paylaterId: debt.id, timestamp: Date.now() });
        closeModal("payCicilanModal");
        saveData();
    });
}
function renderPaylaterList(pocketId) {
    const wrap = document.getElementById("detailPaylaterList");
    const debts = state.paylaterDebts.filter(d => d.pocketId === pocketId && d.status !== "paid");
    if (!debts.length) { wrap.innerHTML = `<div class="empty-state" style="padding:14px 0">Tidak ada cicilan aktif</div>`; return; }
    wrap.innerHTML = debts.map(d => {
        const rem = d.totalAmount - d.paidAmount;
        const pct = Math.round((d.paidAmount / d.totalAmount) * 100);
        return `<div class="goal-row">
            <div class="goal-head"><span>${escapeHTML(d.desc)}</span><b class="text-red">${formatIDR(rem)}</b></div>
            <div class="goal-track"><div class="goal-fill" style="width:${pct}%;background:linear-gradient(90deg,var(--red),#8a3a33)"></div></div>
            <div style="display:flex;gap:12px;margin-top:6px">
                <button class="link-btn" style="padding:0" onclick="openPayCicilan('${d.id}')">Bayar Cicilan →</button>
                <button class="link-btn" style="padding:0;color:var(--red)" onclick="deletePaylaterDebt('${d.id}')">Hapus</button>
            </div>
        </div>`;
    }).join("");
}

function deletePaylaterDebt(debtId) {
    const debt = state.paylaterDebts.find(d => d.id === debtId);
    if (!debt) return;
    const doDelete = () => {
        const related = state.history.filter(h => h.paylaterId === debtId);
        related.forEach(h => reverseLogEffect(h));
        state.history = state.history.filter(h => h.paylaterId !== debtId);
        state.paylaterDebts = state.paylaterDebts.filter(d => d.id !== debtId);
        showSnackbar("🗑️ Paylater dihapus, saldo cicilan yang udah dibayar dikembalikan");
        saveData();
    };
    if (debt.paidAmount > 0) {
        showConfirm("Hapus Paylater?", `Cicilan yang udah dibayar (${formatIDR(debt.paidAmount)}) bakal dikembalikan otomatis ke saldo pocket.`, doDelete);
    } else {
        doDelete();
    }
}

/* ---------- PURCHASE LOG (generic per pocket) ---------- */
function renderPurchaseLog(pocketId) {
    const wrap = document.getElementById("detailPurchaseLog");
    const items = state.purchaseLog.filter(x => x.pocketId === pocketId).sort((a, b) => new Date(b.purchaseDate) - new Date(a.purchaseDate));
    if (!items.length) { wrap.innerHTML = `<div class="empty-state" style="padding:14px 0">Belum ada catatan barang</div>`; return; }
    wrap.innerHTML = items.map(it => `
        <div class="receivable-row">
            <div class="receivable-info">
                <b>${escapeHTML(it.name)}</b>
                <span>Dibeli ${formatDateID(it.purchaseDate)}${it.expiryDate ? " · Habis " + formatDateID(it.expiryDate) : ""}</span>
            </div>
            <div style="display:flex;gap:6px;align-items:center">
                <input type="date" class="input-field" style="padding:7px;font-size:11px;width:118px" value="${it.expiryDate || ""}" onchange="updateExpiryDate('${it.id}', this.value)" />
                <button class="mini-pay-btn" style="background:var(--red-soft);color:var(--red)" onclick="deletePurchaseItem('${it.id}')"><i data-lucide="trash-2" style="width:12px;height:12px"></i></button>
            </div>
        </div>`).join("");
    icons();
}
function updateExpiryDate(id, value) {
    const it = state.purchaseLog.find(x => x.id === id);
    if (it) { it.expiryDate = value; saveData(); }
}
function deletePurchaseItem(id) {
    state.purchaseLog = state.purchaseLog.filter(x => x.id !== id);
    saveData();
}

/* ---------- BUSINESS (simplified: nominal + manual profit, no wallet, no harga jual) ---------- */
function renderBusiness() {
    document.getElementById("bizBalanceTotal").textContent = formatIDR(bizBalance());
    document.getElementById("bizProfitTotal").textContent = formatIDR(state.business.profitTotal);

    const activeBills = state.business.receivables.filter(r => r.status !== "paid");
    const recvTotal = activeBills.reduce((s, r) => s + (r.totalDebt - r.paidAmount), 0);
    document.getElementById("bizReceivableTotal").textContent = formatIDR(recvTotal);

    const recvWrap = document.getElementById("receivableList");
    recvWrap.innerHTML = activeBills.length ? activeBills.map(r => {
        const pct = Math.round((r.paidAmount / r.totalDebt) * 100);
        return `<div class="receivable-row">
            <div class="receivable-info"><b>${escapeHTML(r.name)}</b><span>${r.items.length} transaksi · ${formatIDR(r.paidAmount)}/${formatIDR(r.totalDebt)} (${pct}%)</span></div>
            <div style="display:flex;gap:6px">
                <button class="mini-pay-btn" onclick="openReceivableInstallment('${r.id}')">Bayar</button>
                <button class="mini-pay-btn" style="background:var(--red-soft);color:var(--red)" onclick="deleteReceivableBill('${r.id}')"><i data-lucide="trash-2" style="width:12px;height:12px"></i></button>
            </div>
        </div>`;
    }).join("") : `<div class="empty-state"><i data-lucide="check-circle"></i>Tidak ada piutang aktif</div>`;

    const bizHist = state.history.filter(h => h.pocketId === "business").sort((a, b) => b.timestamp - a.timestamp).slice(0, 10);
    document.getElementById("bizActivityList").innerHTML = bizHist.length ? bizHist.map(activityRowHTML).join("") : `<div class="empty-state"><i data-lucide="inbox"></i>Belum ada aktivitas business</div>`;
}

function openBizAction(category) {
    document.getElementById("bizActionCategory").value = category;
    document.getElementById("bizActionTitle").textContent = `Transaksi ${BIZ_LABELS[category]}`;
    document.getElementById("bizCustomer").value = "";
    document.getElementById("bizNominal").value = "";
    document.getElementById("bizProfit").value = "";
    bizReceivableOn = false;
    document.getElementById("bizReceivableToggle").textContent = "Off";
    document.getElementById("bizReceivableToggle").classList.remove("active");
    openModal("bizActionModal");
}
function toggleBizReceivable() {
    bizReceivableOn = !bizReceivableOn;
    const el = document.getElementById("bizReceivableToggle");
    el.textContent = bizReceivableOn ? "On" : "Off";
    el.classList.toggle("active", bizReceivableOn);
}
function addOrUpdateReceivableBill(customerName, category, amount, profit) {
    const name = customerName || "Tanpa Nama";
    let bill = state.business.receivables.find(r => r.status !== "paid" && r.name.toLowerCase() === name.toLowerCase());
    if (!bill) {
        bill = { id: generateId(), name, items: [], totalDebt: 0, totalProfit: 0, paidAmount: 0, status: "pending", paymentLog: [] };
        state.business.receivables.push(bill);
    }
    bill.items.push({ category, amount, profit, timestamp: Date.now() });
    bill.totalDebt += amount;
    bill.totalProfit += profit;
    return bill;
}
function processBizAction() {
    const category = document.getElementById("bizActionCategory").value;
    const customer = document.getElementById("bizCustomer").value.trim();
    const nominal = parseInt(document.getElementById("bizNominal").value) || 0;
    const profit = parseInt(document.getElementById("bizProfit").value) || 0;

    if (!nominal || nominal <= 0) { showSnackbar("❌ Isi nominal dulu"); return; }
    const sell = nominal + profit;

    ensureFunds("business", nominal, () => {
        state.business.balance -= nominal;

        if (bizReceivableOn) {
            const newBill = addOrUpdateReceivableBill(customer, category, sell, profit);
            state.history.push({ id: generateId(), type: "business", pocketId: "business", amount: -nominal, desc: `${BIZ_LABELS[category]}${customer ? " — " + customer : ""} (piutang)`, category, billId: newBill.id, timestamp: Date.now() });
            showSnackbar(`⏳ Piutang dicatat: ${formatIDR(sell)}`);
        } else {
            state.business.balance += sell;
            state.business.profitTotal += profit;
            state.history.push({ id: generateId(), type: "business", pocketId: "business", amount: profit, desc: `${BIZ_LABELS[category]}${customer ? " — " + customer : ""}`, category, profit, timestamp: Date.now() });
            showSnackbar(`✅ Profit ${formatIDR(profit)} tercatat`);
        }
        closeModal("bizActionModal");
        saveData();
    });
}

function deleteReceivableBill(id) {
    const bill = state.business.receivables.find(r => r.id === id);
    if (!bill) return;
    showConfirm("Hapus Tagihan Piutang?", `Tagihan "${bill.name}" akan dihapus. Modal yang keluar & cicilan yang udah masuk bakal dikembalikan otomatis ke Business Balance.`, () => {
        const related = state.history.filter(h => h.billId === id);
        related.forEach(h => reverseLogEffect(h));
        state.history = state.history.filter(h => h.billId !== id);
        state.business.receivables = state.business.receivables.filter(r => r.id !== id);
        showSnackbar("🗑️ Tagihan piutang dihapus, saldo dikoreksi otomatis");
        saveData();
    });
}
function openReceivableInstallment(id) {
    const bill = state.business.receivables.find(r => r.id === id);
    if (!bill) return;
    document.getElementById("instBillId").value = id;
    document.getElementById("instCustomerName").textContent = bill.name;
    document.getElementById("instRemaining").textContent = formatIDR(bill.totalDebt - bill.paidAmount);
    document.getElementById("instAmount").value = "";
    openModal("installmentModal");
}
function processInstallment() {
    const id = document.getElementById("instBillId").value;
    const amt = parseInt(document.getElementById("instAmount").value);
    if (!amt || amt <= 0) { showSnackbar("❌ Nominal tidak valid"); return; }
    const bill = state.business.receivables.find(r => r.id === id);
    if (!bill) return;
    const rem = bill.totalDebt - bill.paidAmount;
    const pay = Math.min(amt, rem);
    const profitRatio = bill.totalDebt > 0 ? bill.totalProfit / bill.totalDebt : 0;
    const profitPortion = pay * profitRatio;

    state.business.balance += pay;
    state.business.profitTotal += profitPortion;
    bill.paidAmount += pay;
    bill.paymentLog.push({ amount: pay, timestamp: Date.now() });

    state.history.push({ id: generateId(), type: "business", pocketId: "business", amount: pay, desc: `Cicilan piutang — ${bill.name}`, profit: profitPortion, billId: bill.id, timestamp: Date.now() });

    if (bill.paidAmount >= bill.totalDebt) { bill.status = "paid"; showSnackbar("✅ Piutang lunas!"); }
    else { bill.status = "partial"; showSnackbar(`🟠 Cicilan tersimpan. Sisa ${formatIDR(bill.totalDebt - bill.paidAmount)}`); }

    closeModal("installmentModal");
    saveData();
}

/* ---------- DELETE / UNDO TRANSACTION ---------- */
function reverseLogEffect(log) {
    const ref = getBalanceRef(log.pocketId);
    if (log.type === "income") { if (ref) ref.balance -= log.amount; }
    else if (log.type === "expense") { if (ref) ref.balance += log.amount; }
    else if (log.type === "transfer") {
        const toRef = getBalanceRef(log.toPocketId);
        if (ref) ref.balance += log.amount;
        if (toRef) toRef.balance -= log.amount;
        if (log.isDebt) reduceDebt(log.toPocketId, log.pocketId, log.amount);
    } else if (log.type === "business") {
        state.business.balance -= log.amount;
        if (log.profit) state.business.profitTotal -= log.profit;
    }
}
function applyLogEffect(log) {
    const ref = getBalanceRef(log.pocketId);
    if (log.type === "income") { if (ref) ref.balance += log.amount; }
    else if (log.type === "expense") { if (ref) ref.balance -= log.amount; }
    else if (log.type === "transfer") {
        const toRef = getBalanceRef(log.toPocketId);
        if (ref) ref.balance -= log.amount;
        if (toRef) toRef.balance += log.amount;
        if (log.isDebt) addDebt(log.toPocketId, log.pocketId, log.amount);
    } else if (log.type === "business") {
        state.business.balance += log.amount;
        if (log.profit) state.business.profitTotal += log.profit;
    }
}
function deleteLog(id) {
    const idx = state.history.findIndex(h => h.id === id);
    if (idx === -1) return;
    const log = state.history[idx];
    const risky = /cicilan|piutang|hutang/i.test(log.desc || "");
    if (risky) {
        showConfirm("Hapus Transaksi?", "Transaksi ini terkait hutang/piutang/cicilan. Saldo akan dikembalikan, tapi status hutang/piutang/cicilan TIDAK otomatis dipulihkan — cek manual di daftar terkait.", () => doDeleteLog(id));
    } else {
        doDeleteLog(id);
    }
}
function doDeleteLog(id) {
    const idx = state.history.findIndex(h => h.id === id);
    if (idx === -1) return;
    const log = state.history[idx];
    tempUndoTransaction = { index: idx, log: JSON.parse(JSON.stringify(log)) };

    reverseLogEffect(log);
    state.history.splice(idx, 1);
    saveData();

    showSnackbar("🗑️ Transaksi dihapus", () => {
        if (!tempUndoTransaction) return;
        const restored = tempUndoTransaction.log;
        state.history.splice(tempUndoTransaction.index, 0, restored);
        applyLogEffect(restored);
        saveData();
    });
}

/* ---------- SETTINGS / RESET ---------- */
function processSoftReset() {
    showConfirm("Hapus Riwayat?", "Semua riwayat transaksi akan dihapus. Saldo pocket tidak berubah.", () => {
        state.history = [];
        closeModal("settingsModal");
        showSnackbar("🗑️ Riwayat dihapus");
        saveData();
    });
}
function processFullReset() {
    localStorage.removeItem(STORAGE_KEY);
    state = JSON.parse(JSON.stringify(DEFAULT_STATE));
    closeModal("fullResetModal");
    closePocketDetail();
    showSnackbar("🗑️ Aplikasi direset");
    saveData();
}

/* ---------- WEALTH BREAKDOWN ---------- */
function renderWealthBreakdown() {
    const wrap = document.getElementById("wealthBreakdownList");
    let html = "";
        state.pockets.filter(p => !p.wishlist).forEach(p => {
        html += `<div style="display:flex;justify-content:space-between;padding:10px 0;border-bottom:1px solid rgba(0,0,0,.05)"><span class="fw-600">${escapeHTML(p.name)}</span><b>${formatIDR(pocketBalance(p))}</b></div>`;
    });
    html += `<div style="display:flex;justify-content:space-between;padding:10px 0;border-bottom:1px solid rgba(0,0,0,.05)"><span class="fw-600">Business Balance</span><b>${formatIDR(bizBalance())}</b></div>`;
    html += `<div style="display:flex;justify-content:space-between;padding:14px 0 4px"><span style="font-weight:700">TOTAL</span><b class="text-accent" style="font-size:17px">${formatIDR(totalWealth())}</b></div>`;
    wrap.innerHTML = html;
}
document.addEventListener("click", e => {
    if (e.target.closest('[onclick*="wealthBreakdownModal"]')) renderWealthBreakdown();
});

/* ---------- BACK BUTTON HANDLER ---------- */
let backPressArmed = false;
let backPressTimer = null;
function setupBackButtonHandler() {
    history.pushState({ solpay: true }, "", location.href);
    window.addEventListener("popstate", () => {
        const activeModal = document.querySelector(".modal-overlay.active");
        if (activeModal) { closeModal(activeModal.id); history.pushState({ solpay: true }, "", location.href); return; }
        const detailPage = document.getElementById("pocketDetailPage");
        if (detailPage.classList.contains("active")) { closePocketDetail(); history.pushState({ solpay: true }, "", location.href); return; }
        const reportPage = document.getElementById("reportPage");
        if (reportPage.classList.contains("active")) { closeReportPage(); history.pushState({ solpay: true }, "", location.href); return; }
        if (!backPressArmed) {
            backPressArmed = true;
            showSnackbar("Tekan sekali lagi untuk keluar aplikasi");
            history.pushState({ solpay: true }, "", location.href);
            clearTimeout(backPressTimer);
            backPressTimer = setTimeout(() => { backPressArmed = false; }, 2000);
        } else clearTimeout(backPressTimer);
    });
}

/* ---------- AUTH FLOW ---------- */
function openAuthModal() {
    authMode = "login";
    switchAuthMode("login");
    document.getElementById("authEmail").value = "";
    document.getElementById("authPassword").value = "";
    document.getElementById("authError").textContent = "";
    closeModal("settingsModal");
    openModal("authModal");
}
function switchAuthMode(mode) {
    authMode = mode;
    document.getElementById("authTabLogin").classList.toggle("active", mode === "login");
    document.getElementById("authTabSignup").classList.toggle("active", mode === "signup");
    document.getElementById("authSubmitBtn").textContent = mode === "login" ? "Masuk" : "Buat Akun";
    document.getElementById("authError").textContent = "";
}
function setAuthLoading(loading) {
    document.getElementById("authSubmitBtn").disabled = loading;
    document.getElementById("authSubmitBtn").textContent = loading ? "Memproses..." : (authMode === "login" ? "Masuk" : "Buat Akun");
}
async function submitAuthForm() {
    const email = document.getElementById("authEmail").value.trim();
    const password = document.getElementById("authPassword").value;
    const errEl = document.getElementById("authError");
    errEl.textContent = "";

    if (!email || !password) { errEl.textContent = "Isi email & password dulu"; return; }
    if (password.length < 6) { errEl.textContent = "Password minimal 6 karakter"; return; }

    setAuthLoading(true);
    try {
        if (authMode === "signup") {
            const { data, error } = await supa.auth.signUp({ email, password });
            if (error) throw error;
            if (data.session) {
                await onAuthReady(data.session.user);
                closeModal("authModal");
                showSnackbar("✅ Akun dibuat & data tersimpan ke cloud");
            } else {
                errEl.textContent = "✅ Cek email kamu buat konfirmasi akun dulu, baru login.";
            }
        } else {
            const { data, error } = await supa.auth.signInWithPassword({ email, password });
            if (error) throw error;
            await onAuthReady(data.session.user);
            closeModal("authModal");
            showSnackbar("✅ Berhasil masuk, data tersinkron");
        }
    } catch (err) {
        errEl.textContent = err.message || "Gagal, coba lagi.";
    }
    setAuthLoading(false);
}
async function logout() {
    showConfirm("Keluar Akun?", "App tetap bisa dipakai secara lokal di device ini. Login lagi kapan aja buat sync data cloud.", async () => {
        await supa.auth.signOut();
        currentUser = null;
        closeModal("settingsModal");
        updateAuthSettingsUI();
        showSnackbar("👋 Keluar akun. Data lokal di device ini tetap aman.");
    });
}

// Update tampilan status login di Settings (dipanggil tiap buka Settings & tiap auth state berubah)
function updateAuthSettingsUI() {
    const loggedOutEl = document.getElementById("authSettingsLoggedOut");
    const loggedInEl = document.getElementById("authSettingsLoggedIn");
    if (!loggedOutEl || !loggedInEl) return;
    if (currentUser) {
        loggedOutEl.style.display = "none";
        loggedInEl.style.display = "block";
        document.getElementById("authUserEmail").textContent = currentUser.email;
    } else {
        loggedOutEl.style.display = "block";
        loggedInEl.style.display = "none";
    }
}

// Dipanggil setelah login/signup sukses, ATAU saat ada session aktif pas app dibuka
// silent=true → dipanggil otomatis saat app dibuka (gak perlu notif berisik)
async function onAuthReady(user, silent) {
    currentUser = user;
    const { data, error } = await supa.from("user_state").select("data").eq("user_id", user.id).maybeSingle();

    if (error) {
        if (!silent) showSnackbar("❌ Gagal ambil data cloud: " + error.message);
    }

    if (data && data.data && Object.keys(data.data).length) {
        // Sudah ada data di cloud → pakai itu (migrasi field lama biar aman)
        const cloud = data.data;
        if (!cloud.interDebt) cloud.interDebt = {};
        if (!cloud.purchaseLog) cloud.purchaseLog = [];
        if (!cloud.paylaterDebts) cloud.paylaterDebts = [];
        if (!cloud.business) cloud.business = { balance: 0, profitTotal: 0, receivables: [] };
        cloud.pockets = (cloud.pockets || []).map(migratePocket);
        state = cloud;
    } else {
        // User baru / belum ada data cloud → pakai data lokal device ini (kalau ada), lalu push ke cloud
        await pushStateToCloud();
    }

    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    updateAuthSettingsUI();
    renderAll();
}

async function checkExistingSession() {
    const { data } = await supa.auth.getSession();
    if (data.session) {
        // udah pernah login sebelumnya di device ini → sync data cloud diam-diam
        await onAuthReady(data.session.user, true);
    } else {
        updateAuthSettingsUI();
    }
}

window.onload = () => {
    initTheme();
    renderAll();
    setupBackButtonHandler();
    checkExistingSession();
};


if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
        navigator.serviceWorker.register("./service-worker.js")
            .then(() => console.log("Service Worker aktif ✨"))
            .catch(() => {});
    });
}
