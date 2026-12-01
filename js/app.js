let allCategories = [];
let catMgrType = "expense";

function localYearMonth() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

let isInitialized = true;
let activeMonth = localYearMonth();
let isAllMonths = true;
let activeType = "income";
let activeCategory = "全部";
let currentPage = 1;
const pageSize = 14;
let totalTx = 0;
let accountsList = [];
let currentTxItems = [];
let currentBudget = 3000;

function toast(msg, kind) {
    const el = document.getElementById('toast');
    if (!el) return;
    const text = String(msg || '').trim();
    if (!text) return;

    let tone = kind;
    if (!tone) {
        if (/失败|错误|无效|不一致|无法|已关闭|已删除/.test(text)) {
            tone = 'error';
        } else if (/请先|请输入|请点击|手动作|提示/.test(text)) {
            tone = 'warn';
        } else {
            tone = 'info';
        }
    }

    el.className = 'hidden fixed top-5 left-1/2 -translate-x-1/2 z-[100] candy-toast px-4 py-2 rounded-full text-xs sm:text-sm font-bold flex items-center gap-2 pointer-events-none';
    if (tone === 'warn') {
        el.classList.add('candy-toast-warn');
    } else if (tone === 'error') {
        el.classList.add('candy-toast-error');
    }

    el.innerHTML = `<span class="candy-toast-dot"></span><span>${escapeHTML(text)}</span>`;
    el.classList.remove('hidden');

    // Replay pop-in animation cleanly
    el.style.animation = 'none';
    void el.offsetWidth;
    el.style.animation = '';

    clearTimeout(window._toastTimer);
    window._toastTimer = setTimeout(() => {
        el.classList.add('hidden');
    }, 2400);
}

function escapeHTML(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function fmtMoney(n) {
    return '¥' + Number(n || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

function clearValidationBoxHints() {
    document.querySelectorAll('.candy-input-invalid').forEach(el => el.classList.remove('candy-input-invalid'));
    document.querySelectorAll('.cat-pill-missing-hint').forEach(el => el.classList.remove('cat-pill-missing-hint'));
}

function candyWarn(el, msg) {
    toast(msg, 'warn');
    if (el) {
        el.classList.remove('candy-input-invalid');
        void el.offsetWidth;
        el.classList.add('candy-input-invalid');
        el.focus();
        const clearInvalid = () => el.classList.remove('candy-input-invalid');
        el.addEventListener('input', clearInvalid, { once: true });
        el.addEventListener('change', clearInvalid, { once: true });
    }
}

function candyConfirm(message, options = {}) {
    return new Promise((resolve) => {
        const modal = document.getElementById('candyConfirmModal');
        const titleEl = document.getElementById('candyConfirmTitle');
        const msgEl = document.getElementById('candyConfirmMessage');
        const okBtn = document.getElementById('candyConfirmOkBtn');
        const cancelBtn = document.getElementById('candyConfirmCancelBtn');
        if (!modal || !okBtn || !cancelBtn) {
            resolve(window.confirm(message));
            return;
        }
        titleEl.textContent = options.title || '豚宝宝提醒';
        msgEl.textContent = message || '确定要继续这项操作吗？';
        okBtn.textContent = options.okText || '确定';
        cancelBtn.textContent = options.cancelText || '取消';
        okBtn.className = options.tone === 'ocean'
            ? 'flex-1 py-2.5 rounded-2xl btn-candy-ocean text-white font-bold text-xs sm:text-sm transition cursor-pointer'
            : 'flex-1 py-2.5 rounded-2xl btn-candy-coral text-white font-bold text-xs sm:text-sm transition cursor-pointer';

        const cleanup = (result) => {
            modal.classList.add('hidden');
            okBtn.removeEventListener('click', onOk);
            cancelBtn.removeEventListener('click', onCancel);
            modal.removeEventListener('click', onBackdrop);
            document.removeEventListener('keydown', onKey);
            resolve(result);
        };
        const onOk = () => cleanup(true);
        const onCancel = () => cleanup(false);
        const onBackdrop = (e) => { if (e.target === modal) cleanup(false); };
        const onKey = (e) => { if (e.key === 'Escape') cleanup(false); };

        okBtn.addEventListener('click', onOk);
        cancelBtn.addEventListener('click', onCancel);
        modal.addEventListener('click', onBackdrop);
        document.addEventListener('keydown', onKey);
        modal.classList.remove('hidden');
    });
}

function pad2(n) {
    return String(n).padStart(2, '0');
}

function nowForDatetimeLocal() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function toDatetimeLocal(str) {
    if (!str) return nowForDatetimeLocal();
    let s = String(str).trim().replace(/[\/\.]/g, '-').replace('T', ' ');
    const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+.*)?$/);
    if (!m) return nowForDatetimeLocal();
    const y = m[1];
    const mo = pad2(Math.min(12, Math.max(1, parseInt(m[2], 10))));
    const d = pad2(Math.min(31, Math.max(1, parseInt(m[3], 10))));
    return `${y}-${mo}-${d}`;
}

function fromDatetimeLocal(val) {
    return toDatetimeLocal(val);
}


// Theme toggle
function initTheme() {
    const saved = localStorage.getItem('dolphin_finance_theme');
    if (saved === 'dark') {
        document.documentElement.classList.add('dark');
        document.documentElement.classList.remove('light');
    }
    document.getElementById('themeToggleBtn').addEventListener('click', () => {
        const isDark = document.documentElement.classList.toggle('dark');
        document.documentElement.classList.toggle('light', !isDark);
        document.documentElement.style.backgroundColor = isDark ? '#061326' : '#eef9ff';
        document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
        localStorage.setItem('dolphin_finance_theme', isDark ? 'dark' : 'light');
    });
}

// Auth
function setLoginLockedUI(locked, msg) {
    const uEl = document.getElementById('authUsername');
    const pEl = document.getElementById('authPassword');
    const tEl = document.getElementById('authTOTPCode');
    const btn = document.getElementById('authSubmitBtn');
    if (uEl) uEl.disabled = !!locked;
    if (pEl) pEl.disabled = !!locked;
    if (tEl) tEl.disabled = !!locked;
    if (btn) {
        btn.disabled = !!locked;
        btn.classList.toggle('opacity-60', !!locked);
        btn.classList.toggle('cursor-not-allowed', !!locked);
    }
    if (locked && msg) {
        setAuthError(msg);
    }
}

async function checkAuth() {
    let res, d;
    try {
        res = await fetch('/api/auth/status');
        d = await res.json();
    } catch (e) {
        toast('网络连接异常，请检查服务是否正常运行', 'error');
        return;
    }
    isInitialized = d.initialized;

    if (d.authenticated && !d.ip_blocked) {
        setLoginLockedUI(false, '');
        setAuthError('');
        document.getElementById('authScreen').classList.add('hidden');
        document.getElementById('mainApp').classList.remove('hidden');
        if (typeof d.remaining_seconds === 'number' && d.remaining_seconds > 0) {
            scheduleSessionAutoLogout(d.remaining_seconds);
        }
        await refreshAll();
    } else {
        if (typeof sessionExpireTimer !== 'undefined' && sessionExpireTimer) {
            clearTimeout(sessionExpireTimer);
            sessionExpireTimer = null;
        }
        clearAuthFormInputs();
        document.getElementById('mainApp').classList.add('hidden');
        document.getElementById('authScreen').classList.remove('hidden');
        if (!d.initialized) {
            setLoginLockedUI(false, '');
            document.getElementById('authTitle').textContent = '首次部署 · 设置管理员';
            document.getElementById('authSubtitle').textContent = '创建您的专属账本账号与密码';
            document.getElementById('authConfirmWrap').classList.remove('hidden');
            document.getElementById('authConfirmPassword').required = true;
            document.getElementById('authSubmitBtn').textContent = '初始化并进入账本';
        } else {
            document.getElementById('authTitle').textContent = '豚宝宝个人财务管家';
            document.getElementById('authSubtitle').textContent = '请登录以管理您的个人账本';
            document.getElementById('authConfirmWrap').classList.add('hidden');
            document.getElementById('authConfirmPassword').required = false;
            document.getElementById('authSubmitBtn').textContent = '立即登录';
            if (d.ip_blocked) {
                const mins = d.block_minutes || 15;
                setLoginLockedUI(true, `呜呜～你正在非法入侵他人计算机，豚宝宝已经报告主人啦！还要等约 ${mins} 分钟才能再试哦～`);
            } else {
                setLoginLockedUI(false, '');
            }
        }
    }
}

function setAuthError(msg) {
    const errEl = document.getElementById('authErrorMsg');
    if (!errEl) return;
    if (msg) {
        errEl.textContent = msg;
        errEl.classList.remove('hidden');
    } else {
        errEl.textContent = '';
        errEl.classList.add('hidden');
    }
}

function clearAuthFormInputs() {
    const form = document.getElementById('authForm');
    if (form) form.reset();
    ['authUsername', 'authPassword', 'authConfirmPassword', 'authTOTPCode'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
    });
    const wrap = document.getElementById('auth2FAWrap');
    if (wrap) wrap.classList.add('hidden');
    setAuthError('');
}

document.getElementById('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    setAuthError('');
    const username = document.getElementById('authUsername').value.trim();
    const password = document.getElementById('authPassword').value;
    const totpEl = document.getElementById('authTOTPCode');
    const totp_code = totpEl ? totpEl.value.trim() : '';
    if (!username || !password) {
        setAuthError('请输入管理员账号和密码');
        return;
    }
    if (!isInitialized) {
        if (password.length < 6) {
            setAuthError('初始密码长度不能少于 6 位');
            return;
        }
        const confirm = document.getElementById('authConfirmPassword').value;
        if (password !== confirm) {
            setAuthError('两次输入的密码不一致');
            return;
        }
    }
    const endpoint = isInitialized ? '/api/auth/login' : '/api/auth/setup';
    const body = isInitialized ? { username, password, totp_code } : { username, password };
    const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const d = await res.json();
    if (d.ok) {
        clearAuthFormInputs();
        toast(isInitialized ? '欢迎回来 ' : '初始化成功，开始记账吧~');
        checkAuth();
    } else {
        if (d.requires_2fa) {
            const wrap = document.getElementById('auth2FAWrap');
            if (wrap) wrap.classList.remove('hidden');
            if (totpEl) setTimeout(() => totpEl.focus(), 40);
        }
        if (d.ip_blocked) {
            setLoginLockedUI(true, d.error || '呜呜～你正在非法入侵他人计算机，豚宝宝已经报告主人啦！');
        } else {
            setAuthError(d.error || '呀！账号或密码不对哦～');
        }
    }
});

async function logout() {
    if (typeof sessionExpireTimer !== 'undefined' && sessionExpireTimer) {
        clearTimeout(sessionExpireTimer);
        sessionExpireTimer = null;
    }
    try {
        await fetch('/api/auth/logout', { method: 'POST' });
    } catch (_) {}
    resetTxQueryDateSilent();
    resetSummaryDatesToNow();
    clearAuthFormInputs();
    await checkAuth();
    setTimeout(clearAuthFormInputs, 50);
}

// Data loading
async function refreshAll() {
    try {
        await loadCategories();
        await loadAccounts();
        await loadOverview();
        if (activeType === 'summary') {
            if (summarySubTab === 'today') {
                await loadTodaySummaryStats();
            } else {
                await loadSummaryStats();
            }
        } else if (activeType === 'expense_summary') {
            await loadExpenseSummaryStats();
        } else {
            await loadTransactions();
        }
    } catch (e) {
        toast('加载数据时网络异常，请稍后重试', 'error');
    }
}

async function loadCategories() {
    const res = await fetch('/api/categories');
    if (!res.ok) return;
    const d = await res.json();
    allCategories = d.items || [];
    renderCategoryFilterBar();
    renderCatManageList();
    if (!document.getElementById('inlineEntryView').classList.contains('hidden')) {
        renderInlineQuickCats(document.getElementById('inlineTxType').value || 'income');
    }
}

function getCatsByType(type) {
    return allCategories.filter(c => c.type === type);
}

function renderCategoryFilterBar() {
    const bar = document.getElementById('categoryFilterBar');
    if (!bar) return;
    if (!activeType) {
        bar.innerHTML = `<span class="text-xs text-slate-400">当前查看全部收支流水，切换到「收入界面」或「支出界面」可按分类筛选</span>`;
        return;
    }
    const cats = getCatsByType(activeType);
    const pillCls = (isAct) => isAct
        ? (activeType === 'income'
            ? 'px-3 py-1 rounded-full text-xs font-bold bg-mint-500 text-white shadow-sm transition cursor-pointer'
            : 'px-3 py-1 rounded-full text-xs font-bold bg-ocean-500 text-white shadow-sm transition cursor-pointer')
        : 'px-3 py-1 rounded-full text-xs font-bold bg-sky-50 dark:bg-slate-800 border border-sky-200/80 dark:border-sky-700/70 text-slate-600 dark:text-sky-200 hover:border-ocean-400 transition cursor-pointer';

    let html = `<button type="button" onclick="selectCategoryFilter('全部')" class="${pillCls(activeCategory === '全部')}">全部</button>`;
    html += cats.map(c => `
        <button type="button" data-cat="${escapeHTML(c.name)}" onclick="selectCategoryFilter(this.dataset.cat)" class="${pillCls(activeCategory === c.name)}">
            ${escapeHTML(c.name)}
        </button>
    `).join('');
    bar.innerHTML = html;
}
function selectCategoryFilter(cat) {
    activeCategory = cat;
    currentPage = 1;
    renderCategoryFilterBar();
    loadTransactions();
}

async function loadAccounts() {
    const res = await fetch('/api/accounts');
    if (!res.ok) return;
    const d = await res.json();
    accountsList = d.items || [];

    // Pills in overview (optional if overview section is hidden)
    const pills = document.getElementById('accountPills');
    if (pills) {
        pills.innerHTML = accountsList.map(a => `
            <span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-sky-50 dark:bg-slate-800 border border-sky-200/80 dark:border-sky-700/70 text-xs font-bold">
                <span>${escapeHTML(a.name)}</span>
                <span class="font-mono text-ocean-600 dark:text-sky-300">${fmtMoney(a.current_balance)}</span>
            </span>
        `).join('');
    }

    // Filter select & Tx modal select
    const filterSel = document.getElementById('accountFilter');
    const prevVal = filterSel.value;
    filterSel.innerHTML = `<option value="0">全部账户</option>` + accountsList.map(a => `<option value="${a.id}">${escapeHTML(a.name)}</option>`).join('');
    filterSel.value = prevVal || '0';

    const txSel = document.getElementById('txAccount');
    txSel.innerHTML = accountsList.map(a => `<option value="${a.id}">${escapeHTML(a.name)}</option>`).join('');
    const inlineSel = document.getElementById('inlineTxAccount');
    if (inlineSel) {
        const prevInl = inlineSel.value;
        inlineSel.innerHTML = accountsList.map(a => `<option value="${a.id}">${escapeHTML(a.name)}</option>`).join('');
        if (prevInl) inlineSel.value = prevInl;
    }

    // Manage list
    renderAccountManageList();
}

async function loadOverview() {
    if (!document.getElementById('statIncome')) return;
    const m = isAllMonths ? 'all' : activeMonth;
    const res = await fetch('/api/overview?month=' + encodeURIComponent(m));
    if (!res.ok) return;
    const d = await res.json();

    document.getElementById('statIncome').textContent = fmtMoney(d.income);
    document.getElementById('statExpense').textContent = fmtMoney(d.expense);
    document.getElementById('statBalance').textContent = fmtMoney(d.balance);
    document.getElementById('statNetWorth').textContent = fmtMoney(d.net_worth);

    // Budget progress
    currentBudget = Number(d.monthly_budget || 0);
    const exp = Number(d.expense || 0);
    const bar = document.getElementById('budgetBar');
    if (currentBudget > 0) {
        const pct = Math.min(100, (exp / currentBudget) * 100);
        bar.style.width = pct.toFixed(1) + '%';
        bar.className = 'h-full rounded-full transition-all duration-500 ' + (pct >= 90 ? 'bg-coral-500' : pct >= 70 ? 'bg-amber-400' : 'bg-ocean-500');
        document.getElementById('budgetUsedText').textContent = `已支出 ${fmtMoney(exp)} / 预算 ${fmtMoney(currentBudget)}`;
        const remain = currentBudget - exp;
        const remainEl = document.getElementById('budgetRemainText');
        if (remain >= 0) {
            remainEl.textContent = `剩余 ${fmtMoney(remain)}`;
            remainEl.className = 'font-bold text-mint-500';
        } else {
            remainEl.textContent = `已超支 ${fmtMoney(-remain)}`;
            remainEl.className = 'font-bold text-rose-600 dark:text-rose-400';
        }
    } else {
        bar.style.width = '0%';
        document.getElementById('budgetUsedText').textContent = '未设置月度预算';
        document.getElementById('budgetRemainText').textContent = '';
    }

    // Category breakdown
    const catBox = document.getElementById('catStatsList');
    const cats = d.expense_cats || [];
    if (!cats.length) {
        catBox.innerHTML = `<div class="text-center py-8 text-xs text-slate-400">当前周期暂无支出记录 🫧</div>`;
    } else {
        catBox.innerHTML = cats.map(c => `
            <div class="space-y-1">
                <div class="flex items-center justify-between text-xs font-bold">
                    <span>${escapeHTML(c.category)}</span>
                    <span class="font-mono text-slate-600 dark:text-sky-200">${fmtMoney(c.amount)} (${c.percent.toFixed(1)}%)</span>
                </div>
                <div class="w-full h-2 rounded-full bg-sky-100 dark:bg-slate-800 overflow-hidden">
                    <div class="h-full rounded-full bg-gradient-to-r from-ocean-400 to-mint-400" style="width:${Math.max(2, c.percent).toFixed(1)}%"></div>
                </div>
            </div>
        `).join('');
    }
}

let selectedTxDate = '';

function syncTxQueryDateUI() {
    const inp = document.getElementById('txQueryDateInput');
    const clrBtn = document.getElementById('txQueryDateClearBtn');
    if (inp && document.activeElement !== inp) {
        inp.value = selectedTxDate || '';
    }
    if (clrBtn) {
        clrBtn.classList.toggle('hidden', !selectedTxDate);
    }
}

let txPickerState = {
    year: new Date().getFullYear(),
    month: new Date().getMonth() + 1,
};

function syncTxPickerStateFromDate(ymd) {
    const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) {
        txPickerState.year = parseInt(m[1], 10);
        txPickerState.month = parseInt(m[2], 10);
    } else {
        const now = new Date();
        txPickerState.year = now.getFullYear();
        txPickerState.month = now.getMonth() + 1;
    }
}

function renderTxDayPopover() {
    const yrEl = document.getElementById('txPickerYearLabel');
    const mGrid = document.getElementById('txPickerMonths');
    const dGrid = document.getElementById('txPickerDays');
    const yr = txPickerState.year || new Date().getFullYear();
    const mo = txPickerState.month || (new Date().getMonth() + 1);
    if (yrEl) yrEl.textContent = `${yr}年`;

    if (mGrid) {
        const btns = [];
        for (let m = 1; m <= 12; m++) {
            const active = (m === mo);
            const cls = active
                ? 'py-1 rounded-lg bg-ocean-500 text-white font-mono text-[11px] font-bold shadow-sm transition cursor-pointer'
                : 'py-1 rounded-lg bg-sky-50/80 dark:bg-slate-800 hover:bg-sky-100 dark:hover:bg-slate-700 text-sky-900 dark:text-sky-100 font-mono text-[11px] font-bold transition cursor-pointer';
            btns.push(`<button type="button" onclick="pickTxPickerMonth(${m})" class="${cls}">${m}月</button>`);
        }
        mGrid.innerHTML = btns.join('');
    }

    if (dGrid) {
        const daysInMonth = new Date(yr, mo, 0).getDate();
        const btns = [];
        for (let d = 1; d <= daysInMonth; d++) {
            const ymd = `${pad2(yr)}-${pad2(mo)}-${pad2(d)}`;
            const active = (ymd === selectedTxDate);
            const cls = active
                ? 'py-1 rounded-lg bg-ocean-500 text-white font-mono text-[11px] font-bold shadow-sm transition cursor-pointer'
                : 'py-1 rounded-lg bg-sky-50/60 dark:bg-slate-800/70 hover:bg-sky-100 dark:hover:bg-slate-700 text-sky-900 dark:text-sky-100 font-mono text-[11px] font-bold transition cursor-pointer';
            btns.push(`<button type="button" onclick="pickTxPickerDay(${d})" class="${cls}">${d}</button>`);
        }
        dGrid.innerHTML = btns.join('');
    }
}

function fitTxDayPopoverToBounds() {
    const pop = document.getElementById('txDayPopover');
    if (!pop || pop.classList.contains('hidden')) return;
    pop.style.left = '0px';
    pop.style.right = 'auto';
    pop.style.transform = '';
    void pop.offsetWidth;
    const container = pop.closest('.candy-card');
    const cRect = container ? container.getBoundingClientRect() : null;
    const minLeft = Math.max(8, cRect ? (cRect.left + 8) : 8);
    const maxRight = Math.min(window.innerWidth - 8, cRect ? (cRect.right - 8) : (window.innerWidth - 8));
    const pRect = pop.getBoundingClientRect();
    const baseW = pop.offsetWidth || pRect.width;
    const availW = Math.max(120, maxRight - minLeft);

    // 手机端与「当日总计」日期弹窗保持一致的缩放比例，避免手机端显得偏大
    let scale = 1;
    if (window.innerWidth <= 640 && baseW > 0) {
        const refCardW = cRect ? cRect.width : window.innerWidth;
        const todayRefAvailW = Math.max(180, refCardW - 122);
        scale = Math.max(0.55, Math.min(1, todayRefAvailW / baseW));
    }
    if (baseW * scale > availW) {
        scale = Math.max(0.55, Math.min(scale, availW / baseW));
    }

    const visualW = baseW * scale;
    let shiftX = 0;
    if (pRect.left + visualW > maxRight) {
        shiftX = maxRight - (pRect.left + visualW);
    }
    if (pRect.left + shiftX < minLeft) {
        shiftX = minLeft - pRect.left;
    }
    if (shiftX !== 0) {
        pop.style.left = `${shiftX.toFixed(1)}px`;
    }
    if (scale < 0.999) {
        pop.style.transform = `scale(${scale.toFixed(3)})`;
    }
}

function toggleTxDayPopover() {
    const pop = document.getElementById('txDayPopover');
    if (!pop) return;
    const willOpen = pop.classList.contains('hidden');
    closeTxDayPopover();
    closeTodayDayPopover();
    closeCandyMonthPopover('summary');
    closeCandyMonthPopover('exp');
    if (willOpen) {
        syncTxPickerStateFromDate(selectedTxDate);
        renderTxDayPopover();
        pop.classList.remove('hidden');
        requestAnimationFrame(fitTxDayPopoverToBounds);
    }
}

function closeTxDayPopover() {
    const pop = document.getElementById('txDayPopover');
    if (pop) {
        pop.style.left = '';
        pop.style.right = '';
        pop.style.transform = '';
        pop.classList.add('hidden');
    }
}

function stepTxPickerYear(delta) {
    txPickerState.year = (txPickerState.year || new Date().getFullYear()) + delta;
    renderTxDayPopover();
}

function pickTxPickerMonth(mo) {
    txPickerState.month = mo;
    renderTxDayPopover();
}

function pickTxPickerDay(day) {
    const yr = txPickerState.year || new Date().getFullYear();
    const mo = txPickerState.month || (new Date().getMonth() + 1);
    const maxDay = new Date(yr, mo, 0).getDate();
    const safeDay = Math.min(day, maxDay);
    selectedTxDate = `${pad2(yr)}-${pad2(mo)}-${pad2(safeDay)}`;
    syncTxQueryDateUI();
    closeTxDayPopover();
    currentPage = 1;
    loadTransactions();
}

function setTxQueryDateToNow() {
    selectedTxDate = todayDateStr();
    syncTxPickerStateFromDate(selectedTxDate);
    syncTxQueryDateUI();
    closeTxDayPopover();
    currentPage = 1;
    loadTransactions();
}

function resetTxQueryDateSilent() {
    selectedTxDate = '';
    const inp = document.getElementById('txQueryDateInput');
    if (inp) inp.value = '';
    syncTxQueryDateUI();
    closeTxDayPopover();
}

function clearTxQueryDate(closePop = false) {
    selectedTxDate = '';
    const inp = document.getElementById('txQueryDateInput');
    if (inp) inp.value = '';
    syncTxQueryDateUI();
    if (closePop) closeTxDayPopover();
    currentPage = 1;
    loadTransactions();
}

(function bindTxQueryDateInput() {
    const bind = () => {
        const inp = document.getElementById('txQueryDateInput');
        if (!inp || inp.dataset.bound) return;
        inp.dataset.bound = '1';
        ['change', 'blur'].forEach(evt => {
            inp.addEventListener(evt, () => {
                const raw = inp.value.trim();
                if (!raw) {
                    selectedTxDate = '';
                    syncTxQueryDateUI();
                    currentPage = 1;
                    loadTransactions();
                    return;
                }
                const norm = normalizeDayInput(raw);
                if (!norm) {
                    inp.value = selectedTxDate || '';
                    return;
                }
                selectedTxDate = norm;
                syncTxPickerStateFromDate(norm);
                syncTxQueryDateUI();
                currentPage = 1;
                loadTransactions();
            });
        });
        inp.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                inp.blur();
            }
        });
        const txPop = document.getElementById('txDayPopover');
        if (txPop) {
            txPop.addEventListener('click', (e) => e.stopPropagation());
        }
        document.addEventListener('click', (e) => {
            const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
            const inWrap = (e.target && e.target.closest && e.target.closest('.tx-day-picker-wrap')) ||
                path.some(el => el && el.classList && el.classList.contains('tx-day-picker-wrap'));
            if (!inWrap) {
                closeTxDayPopover();
            }
        });
        window.addEventListener('resize', () => {
            fitTxDayPopoverToBounds();
        });
    };
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bind);
    } else {
        bind();
    }
})();

async function loadTransactions() {
    const m = selectedTxDate ? selectedTxDate : (isAllMonths ? 'all' : activeMonth);
    const effectivePageSize = selectedTxDate ? 200 : pageSize;
    const params = new URLSearchParams({
        month: m,
        type: activeType,
        category: activeCategory,
        account_id: document.getElementById('accountFilter').value || '0',
        q: document.getElementById('searchInput').value.trim(),
        page: String(currentPage),
        page_size: String(effectivePageSize),
    });
    const res = await fetch('/api/transactions?' + params.toString());
    if (res.status === 401) { checkAuth(); return; }
    const d = await res.json();
    currentTxItems = d.items || [];
    totalTx = d.total || 0;

    const listEl = document.getElementById('txList');
    if (!currentTxItems.length) {
        listEl.innerHTML = `<div class="tx-empty-state flex items-center justify-center px-4 text-center text-sm text-slate-400 dark:text-sky-300/60">暂无账单记录，点击上方「记收入」或「记支出」开始吧 🫧</div>`;
    } else {
        listEl.innerHTML = currentTxItems.map(t => {
            const isInc = t.type === 'income';
            const sign = isInc ? '+' : '-';
            const amtClass = isInc ? 'text-mint-500' : 'text-rose-600 dark:text-rose-400';
            const badgeClass = isInc
                ? 'bg-mint-50 dark:bg-emerald-900/40 text-mint-500 border-mint-100 dark:border-emerald-800'
                : 'bg-rose-50 dark:bg-rose-900/30 text-rose-600 dark:text-rose-400 border-rose-100 dark:border-rose-800';
            const remarkHTML = t.remark ? `<span class="text-xs text-slate-500 dark:text-sky-300/80 break-words leading-tight" title="${escapeHTML(t.remark)}">· ${escapeHTML(t.remark)}</span>` : '';
            return `
            <div class="auth-plain-font py-1.5 px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-3 hover:bg-sky-50/60 dark:hover:bg-slate-800/50 transition">
                <div class="flex items-center gap-2 min-w-0 flex-1">
                    <span class="shrink-0 px-2 py-0.5 rounded-lg border text-xs font-normal leading-tight ${badgeClass}">
                        ${isInc ? '收入' : '支出'}
                    </span>
                    <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0 flex-1 leading-tight">
                        <span class="font-normal text-xs text-slate-800 dark:text-sky-100 shrink-0">${escapeHTML(t.category)}</span>
                        <span class="px-2 py-0.5 rounded-full bg-sky-100/80 dark:bg-slate-800 text-sky-700 dark:text-sky-300 text-[11px] font-normal leading-none shrink-0">${escapeHTML(t.account_name)}</span>
                        <span class="text-xs text-slate-400 font-mono shrink-0">${escapeHTML(String(t.tx_date || '').replace(/^(\d{4}-\d{2}-\d{2}).*$/, '$1'))}</span>
                        ${remarkHTML}
                    </div>
                </div>
                <div class="flex items-center justify-between sm:justify-end gap-2.5 shrink-0">
                    ${Number(t.cost || 0) > 0 ? `<span class="px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-900/30 text-amber-600 dark:text-amber-300 text-[11px] font-mono font-bold">成本 ${fmtMoney(t.cost)}</span>` : ''}
                    ${Number(t.extra_amount || 0) > 0 ? `<span class="px-2 py-0.5 rounded-full bg-sky-50 dark:bg-sky-900/30 text-ocean-600 dark:text-sky-300 text-[11px] font-mono font-bold">额外 ${fmtMoney(t.extra_amount)}</span>` : ''}
                    <span class="font-mono text-sm font-bold ${amtClass}">${sign}${fmtMoney(t.amount)}</span>
                    <div class="flex items-center gap-1.5 sm:gap-1">
                        <button type="button" onclick="openEditTx(${t.id})" class="px-2.5 py-1 sm:px-2 sm:py-0.5 rounded-lg bg-sky-50 dark:bg-slate-800 text-ocean-600 dark:text-sky-300 text-xs font-bold hover:bg-ocean-500 hover:text-white transition">编辑</button>
                        <button type="button" onclick="deleteTx(${t.id})" class="px-2.5 py-1 sm:px-2 sm:py-0.5 rounded-lg bg-rose-50 dark:bg-rose-900/30 text-rose-600 dark:text-rose-400 text-xs font-bold hover:bg-coral-500 hover:text-white transition">删除</button>
                    </div>
                </div>
            </div>`;
        }).join('');
    }

    const totalPages = Math.max(1, Math.ceil(totalTx / effectivePageSize));
    document.getElementById('pageInfo').textContent = `共 ${totalTx} 条账单 · 第 ${currentPage} / ${totalPages} 页`;
    document.getElementById('btnPrevPage').disabled = currentPage <= 1;
    document.getElementById('btnNextPage').disabled = currentPage >= totalPages;
}

// Month & Filters
function toggleAllMonths() {
    isAllMonths = !isAllMonths;
    const btn = document.getElementById('btnAllMonths');
    if (isAllMonths) {
        btn.classList.add('bg-ocean-500', 'text-white', 'border-ocean-500');
        btn.textContent = '已选：全部';
    } else {
        btn.classList.remove('bg-ocean-500', 'text-white', 'border-ocean-500');
        btn.textContent = '查看全部';
    }
    currentPage = 1;
    loadOverview();
    loadTransactions();
}

const monthFilterEl = document.getElementById('monthFilter');
if (monthFilterEl) monthFilterEl.addEventListener('change', (e) => {
    if (!e.target.value) return;
    activeMonth = e.target.value;
    isAllMonths = false;
    const btn = document.getElementById('btnAllMonths');
    btn.classList.remove('bg-ocean-500', 'text-white', 'border-ocean-500');
    btn.textContent = '查看全部';
    currentPage = 1;
    loadOverview();
    loadTransactions();
});

document.querySelectorAll('.type-tab').forEach(btn => {
    btn.addEventListener('click', () => {
        inlineEntryOriginView = 'tx';
        document.querySelectorAll('.type-tab').forEach(b => {
            b.className = 'type-tab px-4 py-1.5 rounded-full text-xs sm:text-sm font-bold bg-sky-50 dark:bg-slate-800 text-slate-600 dark:text-sky-200 hover:bg-sky-100 transition';
        });
        const t = btn.getAttribute('data-type') || '';
        const activeColor = t === 'expense' ? 'bg-coral-500' : t === 'income' ? 'bg-mint-500' : 'bg-ocean-500';
        btn.className = `type-tab px-4 py-1.5 rounded-full text-xs sm:text-sm font-bold ${activeColor} text-white shadow-sm transition`;
        activeType = t;

        const logsView = document.getElementById('logsView'); if (logsView) logsView.classList.add('hidden'); setMainTopCardsHidden(false);
        const inlineEntryView = document.getElementById('inlineEntryView');
        if (inlineEntryView) inlineEntryView.classList.add('hidden');
        const txListView = document.getElementById('txListView');
        const todaySummaryView = document.getElementById('todaySummaryView');
        const totalSummaryView = document.getElementById('totalSummaryView');
        const expenseSummaryView = document.getElementById('expenseSummaryView');
        const catFilterBar = document.getElementById('categoryFilterBar');
        const txRightFilters = document.getElementById('txRightFilters');

        if (t === 'summary') {
            resetTxQueryDateSilent();
            txListView.classList.add('hidden');
            if (expenseSummaryView) expenseSummaryView.classList.add('hidden');
            catFilterBar.classList.add('hidden');
            txRightFilters.classList.add('hidden');
            switchSummarySubTab(summarySubTab || 'today');
        } else {
            resetSummaryDatesToNow();
            if (todaySummaryView) todaySummaryView.classList.add('hidden');
            totalSummaryView.classList.add('hidden');
            if (expenseSummaryView) expenseSummaryView.classList.add('hidden');
            txListView.classList.remove('hidden');
            catFilterBar.classList.remove('hidden');
            txRightFilters.classList.remove('hidden');
            activeCategory = '全部';
            currentPage = 1;
            const accFilterEl = document.getElementById('accountFilter');
            if (accFilterEl) accFilterEl.value = '0';
            const searchEl = document.getElementById('searchInput');
            if (searchEl) searchEl.value = '';
            renderCategoryFilterBar();
            loadTransactions();
        }
    });
});

document.getElementById('accountFilter').addEventListener('change', () => { currentPage = 1; loadTransactions(); });
document.getElementById('searchInput').addEventListener('input', () => {
    clearTimeout(window._searchTimer);
    window._searchTimer = setTimeout(() => { currentPage = 1; loadTransactions(); }, 260);
});
document.getElementById('btnPrevPage').addEventListener('click', () => { if (currentPage > 1) { currentPage--; loadTransactions(); } });
document.getElementById('btnNextPage').addEventListener('click', () => {
    const effectivePageSize = selectedTxDate ? 200 : pageSize;
    const totalPages = Math.max(1, Math.ceil(totalTx / effectivePageSize));
    if (currentPage < totalPages) { currentPage++; loadTransactions(); }
});

// Tx Modal
function setTxType(type) {
    document.getElementById('txType').value = type;
    const btnExp = document.getElementById('btnTypeExpense');
    const btnInc = document.getElementById('btnTypeIncome');
    const amtGrid = document.getElementById('txAmountGrid');
    const costWrap = document.getElementById('txCostWrap');
    const extraWrap = document.getElementById('txExtraWrap');
    const custWrap = document.getElementById('txCustomerWrap');
    if (type === 'expense') {
        btnExp.className = 'py-2 rounded-xl text-sm font-bold bg-coral-500 text-white shadow-sm transition';
        btnInc.className = 'py-2 rounded-xl text-sm font-bold text-slate-500 dark:text-sky-300 transition';
        if (costWrap) costWrap.classList.add('hidden');
        if (extraWrap) extraWrap.classList.add('hidden');
        if (custWrap) custWrap.classList.add('hidden');
        if (amtGrid) { amtGrid.classList.remove('grid-cols-2', 'grid-cols-3'); amtGrid.classList.add('grid-cols-1'); }
    } else {
        btnInc.className = 'py-2 rounded-xl text-sm font-bold bg-mint-500 text-white shadow-sm transition';
        btnExp.className = 'py-2 rounded-xl text-sm font-bold text-slate-500 dark:text-sky-300 transition';
        if (costWrap) costWrap.classList.remove('hidden');
        if (extraWrap) extraWrap.classList.remove('hidden');
        if (custWrap) custWrap.classList.remove('hidden');
        if (amtGrid) { amtGrid.classList.remove('grid-cols-1', 'grid-cols-2'); amtGrid.classList.add('grid-cols-3'); }
    }
    renderQuickCats(type);
}

function renderQuickCats(type) {
    const cats = getCatsByType(type);
    const currentVal = document.getElementById('txCategory').value;
    const isInc = type === 'income';
    document.getElementById('quickCats').innerHTML = cats.map(c => {
        const selected = currentVal === c.name;
        const cls = selected
            ? (isInc
                ? 'px-3 py-1.5 rounded-full bg-mint-500 text-white border border-mint-500 text-xs font-bold shadow-sm transition'
                : 'px-3 py-1.5 rounded-full bg-coral-500 text-white border border-coral-500 text-xs font-bold shadow-sm transition')
            : 'px-3 py-1.5 rounded-full bg-sky-50 dark:bg-slate-800 border border-sky-200 dark:border-sky-700 text-xs font-bold text-sky-700 dark:text-sky-200 hover:border-ocean-400 transition';
        return `<button type="button" data-cat="${escapeHTML(c.name)}" onclick="selectTxCategory(this.dataset.cat)" class="${cls}">${escapeHTML(c.name)}</button>`;
    }).join('');
}

function selectTxCategory(name) {
    document.getElementById('txCategory').value = name;
    renderQuickCats(document.getElementById('txType').value);
}

function openTxModal(defaultType = 'expense') {
    clearValidationBoxHints();
    document.getElementById('txModalTitle').textContent = '记一笔';
    document.getElementById('txId').value = '0';
    document.getElementById('txAmount').value = '';
    document.getElementById('txCost').value = '';
    document.getElementById('txExtraAmount').value = '';
    document.getElementById('txCategory').value = '';
    document.getElementById('txDate').value = nowForDatetimeLocal();
    document.getElementById('txRemark').value = '';
    document.getElementById('txCustomerName').value = '';
    document.getElementById('txCustomerPhone').value = '';
    document.getElementById('txCustomerAddress').value = '';
    setTxType(defaultType);
    openModal('txModal');
    setTimeout(() => document.getElementById('txAmount').focus(), 50);
}

function openEditTx(id) {
    const t = currentTxItems.find(x => x.id === id);
    if (!t) return;
    clearValidationBoxHints();
    document.getElementById('txModalTitle').textContent = '编辑账单 #' + t.id;
    document.getElementById('txId').value = String(t.id);
    document.getElementById('txAmount').value = t.amount;
    document.getElementById('txCost').value = Number(t.cost || 0) > 0 ? t.cost : '';
    document.getElementById('txExtraAmount').value = Number(t.extra_amount || 0) > 0 ? t.extra_amount : '';
    document.getElementById('txCategory').value = t.category;
    setTxType(t.type);
    document.getElementById('txAccount').value = String(t.account_id);
    document.getElementById('txDate').value = toDatetimeLocal(t.tx_date);
    document.getElementById('txRemark').value = t.remark || '';
    document.getElementById('txCustomerName').value = t.customer_name || '';
    document.getElementById('txCustomerPhone').value = t.customer_phone || '';
    document.getElementById('txCustomerAddress').value = t.customer_address || '';
    openModal('txModal');
}

let isSubmittingTxForm = false;
document.getElementById('txForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSubmittingTxForm) return;
    const id = Number(document.getElementById('txId').value);
    const amtEl = document.getElementById('txAmount');
    const amountVal = parseFloat(amtEl.value);
    if (!amtEl.value.trim() || isNaN(amountVal) || amountVal <= 0) {
        candyWarn(amtEl, '请输入大于 0 的金额哦～');
        return;
    }
    const category = document.getElementById('txCategory').value.trim();
    if (!category) {
        toast('还没选择分类哦~ 🫧', 'warn');
        const catBox = document.getElementById('quickCats');
        if (catBox) {
            catBox.querySelectorAll('button').forEach(b => {
                b.classList.remove('cat-pill-missing-hint');
                void b.offsetWidth;
                b.classList.add('cat-pill-missing-hint');
            });
        }
        return;
    }
    const dateEl = document.getElementById('txDate');
    if (!dateEl.value.trim()) {
        candyWarn(dateEl, '请填写日期哦～');
        return;
    }
    const txType = document.getElementById('txType').value;
    const isInc = txType === 'income';
    const payload = {
        id,
        type: txType,
        amount: amountVal,
        cost: isInc ? (parseFloat(document.getElementById('txCost').value) || 0) : 0,
        extra_amount: isInc ? (parseFloat(document.getElementById('txExtraAmount').value) || 0) : 0,
        category,
        account_id: Number(document.getElementById('txAccount').value),
        tx_date: fromDatetimeLocal(document.getElementById('txDate').value),
        remark: document.getElementById('txRemark').value.trim(),
        customer_name: isInc ? document.getElementById('txCustomerName').value.trim() : '',
        customer_phone: isInc ? document.getElementById('txCustomerPhone').value.trim() : '',
        customer_address: isInc ? document.getElementById('txCustomerAddress').value.trim() : '',
    };
    const submitBtn = e.target.querySelector('button[type="submit"]');
    isSubmittingTxForm = true;
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.classList.add('opacity-60', 'cursor-not-allowed');
    }
    try {
        const res = await fetch('/api/transactions', {
            method: id > 0 ? 'PUT' : 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        const d = await res.json();
        if (d.ok) {
            if (document.activeElement && typeof document.activeElement.blur === 'function') {
                document.activeElement.blur();
            }
            closeModal('txModal');
            toast(id > 0 ? '账单已更新 ' : '记账成功 ');
            await refreshAll();
            scrollToPageTop();
            setTimeout(scrollToPageTop, 80);
            setTimeout(scrollToPageTop, 260);
        } else {
            toast(d.error || '保存失败');
        }
    } catch (err) {
        toast('网络异常，请稍后重试', 'error');
    } finally {
        isSubmittingTxForm = false;
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.classList.remove('opacity-60', 'cursor-not-allowed');
        }
    }
});

async function deleteTx(id) {
    const ok = await candyConfirm('确定要删除这条账单吗？删除后将无法恢复哦～', {
        title: '删除账单',
        okText: '确认删除',
        cancelText: '再想想',
    });
    if (!ok) return;
    const res = await fetch('/api/transactions?id=' + id, { method: 'DELETE' });
    const d = await res.json();
    if (d.ok) {
        toast('已删除账单');
        await refreshAll();
    } else {
        toast(d.error || '删除失败', 'error');
    }
}

// Budget (managed via settings API if enabled)



// ---------- Monthly Category Stats & Total Summary ----------
let statsMonth = localYearMonth();
let statsSelectedCat = '全部';
let statsDataCache = null;

function getShareRateMap() {
    try {
        return JSON.parse(localStorage.getItem('dolphin_finance_share_rates') || '{}') || {};
    } catch {
        return {};
    }
}

function getCatShareRate(catName) {
    const map = getShareRateMap();
    if (map[catName] !== undefined) {
        return Math.max(0, Math.min(100, parseFloat(map[catName]) || 0));
    }
    const fallback = localStorage.getItem('dolphin_finance_share_rate');
    return Math.max(0, Math.min(100, parseFloat(fallback || '0') || 0));
}

function setCatShareRate(catName, val) {
    const map = getShareRateMap();
    map[catName] = val;
    localStorage.setItem('dolphin_finance_share_rates', JSON.stringify(map));
    if (catName === '全部') {
        localStorage.setItem('dolphin_finance_share_rate', val);
    }
}

async function openCatStatsInline() {
    await loadCatStats();
}

async function loadCatStats() { await loadSummaryStats(); }

function selectStatsCategory(cat) {
    statsSelectedCat = cat;
    renderCatStatsView();
}


function normalizeMonthInput(raw) {
    const s = String(raw || '').trim().replace(/[\/\.年]/g, '-').replace(/月/g, '');
    if (/^\d{4}-\d{2}$/.test(s)) {
        const m = parseInt(s.slice(5, 7), 10);
        if (m >= 1 && m <= 12) return s;
    }
    if (/^\d{4}-\d{1}$/.test(s)) {
        const m = parseInt(s.slice(5, 6), 10);
        if (m >= 1 && m <= 12) return s.slice(0, 5) + '0' + m;
    }
    if (/^\d{6}$/.test(s)) {
        const m = parseInt(s.slice(4, 6), 10);
        if (m >= 1 && m <= 12) return s.slice(0, 4) + '-' + s.slice(4, 6);
    }
    return '';
}

let popoverYearState = {
    summary: parseInt((String(new Date().getFullYear())), 10) || 2026,
    exp: parseInt((String(new Date().getFullYear())), 10) || 2026,
};

function syncAllMonthControls(ym) {
    statsMonth = ym;
    const parts = ym.split('-');
    const yr = parseInt(parts[0], 10);
    if (!isNaN(yr)) {
        popoverYearState.summary = yr;
        popoverYearState.exp = yr;
    }
    ['summaryMonthInput', 'expSummaryMonthInput'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = ym;
    });
    renderCandyMonthPopover('summary');
    renderCandyMonthPopover('exp');
}

function getMonthPopoverIds(scope) {
    return scope === 'exp'
        ? { pop: 'expSummaryMonthPopover', yr: 'expPopoverYear', grid: 'expPopoverMonths' }
        : { pop: 'summaryMonthPopover', yr: 'summaryPopoverYear', grid: 'summaryPopoverMonths' };
}

function renderCandyMonthPopover(scope) {
    const ids = getMonthPopoverIds(scope);
    const yrEl = document.getElementById(ids.yr);
    const gridEl = document.getElementById(ids.grid);
    const yr = popoverYearState[scope] || 2026;
    if (yrEl) yrEl.textContent = `${yr}年`;
    if (!gridEl) return;

    const curParts = (statsMonth || '').split('-');
    const curYr = parseInt(curParts[0], 10);
    const curMo = parseInt(curParts[1], 10);

    const months = [];
    for (let m = 1; m <= 12; m++) {
        const mm = String(m).padStart(2, '0');
        const ym = `${yr}-${mm}`;
        const active = (yr === curYr && m === curMo);
        const cls = active
            ? 'py-1.5 rounded-xl bg-ocean-500 text-white font-mono text-xs font-bold shadow-sm transition cursor-pointer'
            : 'py-1.5 rounded-xl bg-sky-50/80 dark:bg-slate-800 hover:bg-sky-100 dark:hover:bg-slate-700 text-sky-900 dark:text-sky-100 font-mono text-xs font-bold transition cursor-pointer';
        months.push(`<button type="button" onclick="pickCandyMonth('${scope}', '${ym}')" class="${cls}">${m}月</button>`);
    }
    gridEl.innerHTML = months.join('');
}

function toggleCandyMonthPopover(scope) {
    const ids = getMonthPopoverIds(scope);
    const pop = document.getElementById(ids.pop);
    if (!pop) return;
    const willOpen = pop.classList.contains('hidden');
    closeCandyMonthPopover('summary');
    closeCandyMonthPopover('exp');
    if (willOpen) {
        const parts = (statsMonth || '').split('-');
        const yr = parseInt(parts[0], 10);
        if (!isNaN(yr)) popoverYearState[scope] = yr;
        renderCandyMonthPopover(scope);
        pop.classList.remove('hidden');
    }
}

function closeCandyMonthPopover(scope) {
    const ids = getMonthPopoverIds(scope);
    const pop = document.getElementById(ids.pop);
    if (pop) pop.classList.add('hidden');
}

function stepCandyMonthYear(scope, delta) {
    popoverYearState[scope] = (popoverYearState[scope] || 2026) + delta;
    renderCandyMonthPopover(scope);
}

function pickCandyMonth(scope, ym) {
    syncAllMonthControls(ym);
    closeCandyMonthPopover(scope);
    if (scope === 'exp') {
        loadExpenseSummaryStats();
    } else {
        loadSummaryStats();
    }
}

function pickCandyCurrentMonth(scope) {
    const nowYm = localYearMonth();
    pickCandyMonth(scope, nowYm);
}

document.addEventListener('click', (e) => {
    if (!e.target.closest('.month-picker-wrap')) {
        closeCandyMonthPopover('summary');
        closeCandyMonthPopover('exp');
    }
});

let summarySubTab = 'today';

function updateSummarySubTabButtons() {
    const activeCls = 'px-3.5 py-1 rounded-full text-xs font-bold bg-ocean-500 text-white shadow-sm transition cursor-pointer';
    const idleCls = 'px-3.5 py-1 rounded-full text-xs font-bold bg-sky-50 dark:bg-slate-800 border border-sky-200/80 dark:border-sky-700/70 text-slate-600 dark:text-sky-200 hover:border-ocean-400 transition cursor-pointer';
    document.querySelectorAll('#summarySubTabToday, #summarySubTabTodayAll').forEach(btn => {
        btn.className = summarySubTab === 'today' ? activeCls : idleCls;
    });
    document.querySelectorAll('#summarySubTabAll, #summarySubTabAllAll').forEach(btn => {
        btn.className = summarySubTab === 'all' ? activeCls : idleCls;
    });
}

function resetSummaryDatesToNow() {
    selectedTodayDate = todayDateStr();
    syncTodayPickerStateFromDate(selectedTodayDate);
    const todayInp = document.getElementById('todayDateInput');
    if (todayInp) todayInp.value = selectedTodayDate;
    closeTodayDayPopover();

    statsMonth = localYearMonth();
    syncAllMonthControls(statsMonth);
    closeCandyMonthPopover('summary');
    closeCandyMonthPopover('exp');
}

function switchSummarySubTab(subTab) {
    resetSummaryDatesToNow();
    summarySubTab = subTab === 'all' ? 'all' : 'today';
    updateSummarySubTabButtons();
    const todayView = document.getElementById('todaySummaryView');
    const allView = document.getElementById('totalSummaryView');
    if (summarySubTab === 'today') {
        if (allView) allView.classList.add('hidden');
        if (todayView) todayView.classList.remove('hidden');
        openTodaySummaryInline();
    } else {
        if (todayView) todayView.classList.add('hidden');
        if (allView) allView.classList.remove('hidden');
        openSummaryInline();
    }
}

// ---------- Today Summary & 30-Day Report View (当天总计) ----------
let todayIncStatsCache = null;
let todayExpStatsCache = null;
let today30DataCache = null;
let today30Metric = 'income';
let selectedTodayDate = '';

function todayDateStr() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function getSelectedTodayDate() {
    if (!selectedTodayDate) {
        selectedTodayDate = todayDateStr();
    }
    return selectedTodayDate;
}

function normalizeDayInput(raw) {
    const s = String(raw || '').trim().replace(/[\/\.年]/g, '-').replace(/月/g, '-').replace(/日/g, '');
    const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (!m) return '';
    const y = parseInt(m[1], 10);
    const mo = parseInt(m[2], 10);
    const d = parseInt(m[3], 10);
    if (y < 1970 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return '';
    return `${pad2(y)}-${pad2(mo)}-${pad2(d)}`;
}

let todayPickerState = {
    year: new Date().getFullYear(),
    month: new Date().getMonth() + 1,
};

function syncTodayPickerStateFromDate(ymd) {
    const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) {
        todayPickerState.year = parseInt(m[1], 10);
        todayPickerState.month = parseInt(m[2], 10);
    }
}

function renderTodayDayPopover() {
    const yrEl = document.getElementById('todayPickerYearLabel');
    const mGrid = document.getElementById('todayPickerMonths');
    const dGrid = document.getElementById('todayPickerDays');
    const yr = todayPickerState.year || new Date().getFullYear();
    const mo = todayPickerState.month || (new Date().getMonth() + 1);
    if (yrEl) yrEl.textContent = `${yr}年`;

    const curYmd = getSelectedTodayDate();
    if (mGrid) {
        const btns = [];
        for (let m = 1; m <= 12; m++) {
            const active = (m === mo);
            const cls = active
                ? 'py-1 rounded-lg bg-ocean-500 text-white font-mono text-[11px] font-bold shadow-sm transition cursor-pointer'
                : 'py-1 rounded-lg bg-sky-50/80 dark:bg-slate-800 hover:bg-sky-100 dark:hover:bg-slate-700 text-sky-900 dark:text-sky-100 font-mono text-[11px] font-bold transition cursor-pointer';
            btns.push(`<button type="button" onclick="pickTodayPickerMonth(${m})" class="${cls}">${m}月</button>`);
        }
        mGrid.innerHTML = btns.join('');
    }

    if (dGrid) {
        const daysInMonth = new Date(yr, mo, 0).getDate();
        const btns = [];
        for (let d = 1; d <= daysInMonth; d++) {
            const ymd = `${pad2(yr)}-${pad2(mo)}-${pad2(d)}`;
            const active = (ymd === curYmd);
            const cls = active
                ? 'py-1 rounded-lg bg-ocean-500 text-white font-mono text-[11px] font-bold shadow-sm transition cursor-pointer'
                : 'py-1 rounded-lg bg-sky-50/60 dark:bg-slate-800/70 hover:bg-sky-100 dark:hover:bg-slate-700 text-sky-900 dark:text-sky-100 font-mono text-[11px] font-bold transition cursor-pointer';
            btns.push(`<button type="button" onclick="pickTodayPickerDay(${d})" class="${cls}">${d}</button>`);
        }
        dGrid.innerHTML = btns.join('');
    }
}

function fitTodayDayPopoverToBounds() {
    const pop = document.getElementById('todayDayPopover');
    if (!pop || pop.classList.contains('hidden')) return;
    pop.style.transform = '';
    void pop.offsetWidth;
    const container = pop.closest('#todaySummaryView') || pop.closest('.candy-card');
    const cRect = container ? container.getBoundingClientRect() : null;
    const maxRight = cRect ? (cRect.right - 16) : (window.innerWidth - 16);
    const pRect = pop.getBoundingClientRect();
    const baseW = pop.offsetWidth || pRect.width;
    if (baseW > 0 && (pRect.left + baseW) > maxRight) {
        const availW = Math.max(120, maxRight - pRect.left);
        const scale = Math.max(0.45, Math.min(1, availW / baseW));
        pop.style.transform = `scale(${scale.toFixed(3)})`;
    } else {
        pop.style.transform = '';
    }
}

function toggleTodayDayPopover() {
    const pop = document.getElementById('todayDayPopover');
    if (!pop) return;
    const willOpen = pop.classList.contains('hidden');
    closeCandyMonthPopover('summary');
    closeCandyMonthPopover('exp');
    if (willOpen) {
        syncTodayPickerStateFromDate(getSelectedTodayDate());
        renderTodayDayPopover();
        pop.classList.remove('hidden');
        requestAnimationFrame(fitTodayDayPopoverToBounds);
    } else {
        pop.style.transform = '';
        pop.classList.add('hidden');
    }
}

function closeTodayDayPopover() {
    const pop = document.getElementById('todayDayPopover');
    if (pop) {
        pop.style.transform = '';
        pop.classList.add('hidden');
    }
}

window.addEventListener('resize', () => {
    fitTodayDayPopoverToBounds();
});

function stepTodayPickerYear(delta) {
    todayPickerState.year = (todayPickerState.year || new Date().getFullYear()) + delta;
    renderTodayDayPopover();
}

function pickTodayPickerMonth(mo) {
    todayPickerState.month = mo;
    renderTodayDayPopover();
}

function pickTodayPickerDay(day) {
    const yr = todayPickerState.year || new Date().getFullYear();
    const mo = todayPickerState.month || (new Date().getMonth() + 1);
    const maxDay = new Date(yr, mo, 0).getDate();
    const safeDay = Math.min(day, maxDay);
    const prevYm = String(getSelectedTodayDate() || '').slice(0, 7);
    const nextYm = `${pad2(yr)}-${pad2(mo)}`;
    const ymd = `${nextYm}-${pad2(safeDay)}`;
    selectedTodayDate = ymd;
    const inp = document.getElementById('todayDateInput');
    if (inp) inp.value = ymd;
    closeTodayDayPopover();
    loadTodaySummaryStats(prevYm !== nextYm);
}

function setTodayDateToNow() {
    selectedTodayDate = todayDateStr();
    syncTodayPickerStateFromDate(selectedTodayDate);
    const inp = document.getElementById('todayDateInput');
    if (inp) inp.value = selectedTodayDate;
    closeTodayDayPopover();
    loadTodaySummaryStats(false);
}

async function openTodaySummaryInline() {
    const tDate = getSelectedTodayDate();
    syncTodayPickerStateFromDate(tDate);
    const inp = document.getElementById('todayDateInput');
    if (inp) inp.value = tDate;
    await loadTodaySummaryStats(true);
}

async function loadTodaySummaryStats(reload30 = true) {
    const tDate = getSelectedTodayDate();
    const inp = document.getElementById('todayDateInput');
    if (inp && document.activeElement !== inp) inp.value = tDate;

    const [incRes, expRes] = await Promise.all([
        fetch('/api/category-stats?type=income&date=' + encodeURIComponent(tDate), { cache: 'no-store' }),
        fetch('/api/category-stats?type=expense&date=' + encodeURIComponent(tDate), { cache: 'no-store' }),
    ]);
    const incJson = incRes.ok ? await incRes.json() : { items: [] };
    const expJson = expRes.ok ? await expRes.json() : { items: [] };

    todayIncStatsCache = incJson.items || [];
    todayExpStatsCache = expJson.items || [];

    renderTodaySummaryView();
    const targetMonth = tDate.slice(0, 7);
    const cachedMonth = (today30DataCache && today30DataCache.month) || '';
    if (reload30 || !today30DataCache || cachedMonth !== targetMonth) {
        await loadToday30MonthStats();
    } else {
        renderToday30MonthCharts();
    }
}

(function bindTodayDateInput() {
    const bind = () => {
        const inp = document.getElementById('todayDateInput');
        if (!inp || inp.dataset.bound) return;
        inp.dataset.bound = '1';
        ['change', 'blur'].forEach(evt => {
            inp.addEventListener(evt, () => {
                const norm = normalizeDayInput(inp.value);
                if (!norm) {
                    inp.value = getSelectedTodayDate();
                    return;
                }
                selectedTodayDate = norm;
                syncTodayPickerStateFromDate(norm);
                inp.value = norm;
                loadTodaySummaryStats(false);
            });
        });
        inp.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                inp.blur();
            }
        });
        const todayPop = document.getElementById('todayDayPopover');
        if (todayPop) {
            todayPop.addEventListener('click', (e) => e.stopPropagation());
        }
        document.addEventListener('click', (e) => {
            const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
            const inWrap = (e.target && e.target.closest && e.target.closest('.day-picker-wrap')) ||
                path.some(el => el && el.classList && el.classList.contains('day-picker-wrap'));
            if (!inWrap) {
                closeTodayDayPopover();
            }
        });
    };
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bind);
    } else {
        bind();
    }
})();

function renderTodaySummaryView() {
    const incomeCats = getCatsByType('income');
    const incMerged = new Map();
    incomeCats.forEach(c => {
        incMerged.set(c.name, { name: c.name, icon: c.icon || '💰', amount: 0, cost: 0, extra_amount: 0, count: 0 });
    });
    (todayIncStatsCache || []).forEach(it => {
        const cname = it.category || '未分类';
        if (incMerged.has(cname)) {
            const cur = incMerged.get(cname);
            cur.amount = Number(it.amount || 0);
            cur.cost = Number(it.cost || 0);
            cur.extra_amount = Number(it.extra_amount || 0);
            cur.count = Number(it.count || 0);
        } else {
            incMerged.set(cname, {
                name: cname,
                icon: '💰',
                amount: Number(it.amount || 0),
                cost: Number(it.cost || 0),
                extra_amount: Number(it.extra_amount || 0),
                count: Number(it.count || 0),
            });
        }
    });
    const incRows = Array.from(incMerged.values()).map(cur => {
        const amount = Math.round(Number(cur.amount || 0) * 100) / 100;
        const cost = Math.round(Number(cur.cost || 0) * 100) / 100;
        const extra = Math.round(Number(cur.extra_amount || 0) * 100) / 100;
        const rate = getCatShareRate(cur.name);
        const shareAmt = Math.round(amount * (rate / 100) * 100) / 100;
        const profit = Math.round((amount - cost - shareAmt) * 100) / 100;
        return { name: cur.name, icon: cur.icon || '💰', amount, cost, extra, count: cur.count || 0, rate, profit };
    });

    const cardsBox = document.getElementById('todaySummaryCatCards');
    if (cardsBox) {
        if (!incRows.length) {
            cardsBox.innerHTML = `<div class="col-span-full text-center py-6 text-xs text-slate-400">暂无收入分类 🫧</div>`;
        } else {
            cardsBox.innerHTML = incRows.map(r => `
                <div class="p-4 rounded-2xl bg-sky-50/70 dark:bg-slate-800/80 border border-sky-200/80 dark:border-sky-700/70 space-y-2">
                    <div class="flex items-center justify-between gap-2">
                        <span class="font-bold text-sm text-sky-900 dark:text-sky-100">${escapeHTML(r.name)}</span>
                        <span class="text-[11px] font-mono text-slate-400">分成 ${r.rate}%</span>
                    </div>
                    <div class="grid grid-cols-2 gap-2 pt-1 text-xs">
                        <div>
                            <div class="text-[11px] text-slate-400">当天收入</div>
                            <div class="font-mono font-bold text-emerald-600 dark:text-emerald-400">${fmtMoney(r.amount)}</div>
                        </div>
                        <div>
                            <div class="text-[11px] text-slate-400">当天利润</div>
                            <div class="font-mono font-bold text-sky-600 dark:text-sky-400">${fmtMoney(r.profit)}</div>
                        </div>
                    </div>
                    <div class="flex items-center justify-between text-[11px] font-mono text-slate-400 pt-1 border-t border-sky-100 dark:border-sky-800/70">
                        <span>成本 ${fmtMoney(r.cost)}</span>
                        <span>额外 ${fmtMoney(r.extra)}</span>
                    </div>
                </div>
            `).join('');
        }
    }

    const totalIncome = Math.round(incRows.reduce((s, r) => s + r.amount, 0) * 100) / 100;
    const totalCost = Math.round(incRows.reduce((s, r) => s + r.cost, 0) * 100) / 100;
    const totalProfit = Math.round(incRows.reduce((s, r) => s + r.profit, 0) * 100) / 100;
    const totalExtra = Math.round(incRows.reduce((s, r) => s + r.extra, 0) * 100) / 100;

    const expCats = getCatsByType('expense');
    const expMerged = new Map();
    expCats.forEach(c => {
        expMerged.set(c.name, { name: c.name, icon: c.icon || '🏷️', amount: 0, count: 0 });
    });
    (todayExpStatsCache || []).forEach(it => {
        const cname = it.category || '未分类';
        if (expMerged.has(cname)) {
            const cur = expMerged.get(cname);
            cur.amount = Number(it.amount || 0);
            cur.count = Number(it.count || 0);
        } else {
            expMerged.set(cname, {
                name: cname,
                icon: '🏷️',
                amount: Number(it.amount || 0),
                count: Number(it.count || 0),
            });
        }
    });
    const expRows = Array.from(expMerged.values()).map(cur => ({
        name: cur.name,
        icon: cur.icon || '🏷️',
        amount: Math.round(Number(cur.amount || 0) * 100) / 100,
        count: cur.count || 0,
    }));
    const totalExpense = Math.round(expRows.reduce((s, r) => s + r.amount, 0) * 100) / 100;
    const totalExpCount = expRows.reduce((s, r) => s + r.count, 0);

    const pftEl = document.getElementById('todayTotalProfitTop');
    if (pftEl) pftEl.textContent = fmtMoney(totalProfit);
    const extEl = document.getElementById('todayTotalExtraTop');
    if (extEl) extEl.textContent = fmtMoney(totalExtra);
    const expEl = document.getElementById('todayTotalExpenseTop');
    if (expEl) expEl.textContent = fmtMoney(totalExpense);
    const hintEl = document.getElementById('todayTotalIncomeHint');
    if (hintEl) hintEl.textContent = `当天收入 ${fmtMoney(totalIncome)} · 当天成本 ${fmtMoney(totalCost)}`;

    const expCountEl = document.getElementById('todayExpCountHint');
    if (expCountEl) expCountEl.textContent = `共 ${totalExpCount} 笔支出`;

    const expCardsBox = document.getElementById('todayExpCategoryReportCards');
    if (expCardsBox) {
        if (!expRows.length) {
            expCardsBox.innerHTML = `<div class="col-span-full text-center py-4 text-xs text-slate-400">暂无支出分类 🫧</div>`;
        } else {
            expCardsBox.innerHTML = expRows.map(r => {
                const pct = totalExpense > 0 ? ((r.amount / totalExpense) * 100).toFixed(1) : '0.0';
                return `
                <div class="p-4 rounded-2xl bg-rose-50/60 dark:bg-slate-800/80 border border-rose-200/80 dark:border-rose-900/60 space-y-2">
                    <div class="flex items-center justify-between gap-2">
                        <span class="font-bold text-sm text-slate-800 dark:text-sky-100">${escapeHTML(r.name)}</span>
                        <span class="px-2 py-0.5 rounded-full bg-white/90 dark:bg-slate-900/80 border border-rose-200/80 dark:border-rose-800/70 font-mono text-[11px] font-bold text-rose-600 dark:text-rose-400">${pct}%</span>
                    </div>
                    <div class="flex items-baseline justify-between gap-2 pt-0.5">
                        <span class="text-[11px] text-slate-400">当天支出（${r.count} 笔）</span>
                        <span class="font-mono text-sm font-bold text-rose-600 dark:text-rose-400">${fmtMoney(r.amount)}</span>
                    </div>
                </div>`;
            }).join('');
        }
    }

    const todayFormulaEl = document.getElementById('todayExpSummaryFormula');
    if (todayFormulaEl) {
        if (!expRows.length) {
            todayFormulaEl.innerHTML = `<span class="text-xs text-slate-400">暂无数据</span>`;
        } else {
            const parts = expRows.map(r => `
                <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white/90 dark:bg-slate-900/80 border border-rose-200 dark:border-rose-900/60 text-xs sm:text-sm">
                    <span>${escapeHTML(r.name)}</span>
                    <span class="font-mono text-rose-600 dark:text-rose-400">${fmtMoney(r.amount)}</span>
                </span>
            `).join('<span class="text-slate-400 font-bold">+</span>');
            todayFormulaEl.innerHTML = parts + `
                <span class="text-slate-400 font-bold">=</span>
                <span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-rose-100/90 dark:bg-rose-900/50 border border-rose-300/80 dark:border-rose-700/70 text-rose-600 dark:text-rose-200">
                    <span class="text-xs">合计</span>
                    <span class="font-mono text-sm sm:text-base font-bold">${fmtMoney(totalExpense)}</span>
                </span>`;
        }
    }
}

function setToday30Metric(metric) {
    if (metric === 'profit' || metric === 'expense' || metric === 'extra') {
        today30Metric = metric;
    } else {
        today30Metric = 'income';
    }
    const incBtn = document.getElementById('today30MetricIncomeBtn');
    const pftBtn = document.getElementById('today30MetricProfitBtn');
    const expBtn = document.getElementById('today30MetricExpenseBtn');
    const extBtn = document.getElementById('today30MetricExtraBtn');
    if (incBtn) incBtn.className = today30Metric === 'income' ? 'px-2.5 py-1 rounded-lg text-xs font-bold bg-emerald-500 text-white shadow-sm transition cursor-pointer' : 'px-2.5 py-1 rounded-lg text-xs font-bold text-slate-500 dark:text-sky-300 transition cursor-pointer';
    if (pftBtn) pftBtn.className = today30Metric === 'profit' ? 'px-2.5 py-1 rounded-lg text-xs font-bold bg-sky-600 text-white shadow-sm transition cursor-pointer' : 'px-2.5 py-1 rounded-lg text-xs font-bold text-slate-500 dark:text-sky-300 transition cursor-pointer';
    if (expBtn) expBtn.className = today30Metric === 'expense' ? 'px-2.5 py-1 rounded-lg text-xs font-bold bg-rose-600 text-white shadow-sm transition cursor-pointer' : 'px-2.5 py-1 rounded-lg text-xs font-bold text-slate-500 dark:text-sky-300 transition cursor-pointer';
    if (extBtn) extBtn.className = today30Metric === 'extra' ? 'px-2.5 py-1 rounded-lg text-xs font-bold bg-amber-500 text-white shadow-sm transition cursor-pointer' : 'px-2.5 py-1 rounded-lg text-xs font-bold text-slate-500 dark:text-sky-300 transition cursor-pointer';
    loadToday30MonthStats();
}

async function loadToday30MonthStats() {
    const ym = getSelectedTodayDate().slice(0, 7);
    const apiType = today30Metric === 'expense' ? 'expense' : 'income';
    const rateMap = getShareRateMap();
    const res = await fetch('/api/month-30d-stats?month=' + encodeURIComponent(ym) + '&type=' + encodeURIComponent(apiType) + '&rates=' + encodeURIComponent(JSON.stringify(rateMap)), { cache: 'no-store' });
    if (!res.ok) return;
    today30DataCache = await res.json();
    const daysCount = (today30DataCache && Array.isArray(today30DataCache.days) && today30DataCache.days.length) ? today30DataCache.days.length : 30;
    const hint = document.getElementById('today30MonthHint');
    if (hint) hint.textContent = `${ym} · 1日 ~ ${daysCount}日逐日对比`;
    renderToday30MonthCharts();
}

function buildCategory30DaySVG(values, metric) {
    const w = 480;
    const h = 152;
    const padL = 10;
    const padR = 10;
    const padT = 18;
    const padB = 22;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const daysCount = (Array.isArray(values) && values.length >= 28 && values.length <= 31) ? values.length : 30;
    const nums = Array.from({ length: daysCount }, (_, idx) => Number((values && values[idx]) || 0));
    const maxPos = Math.max(0, ...nums);
    const minNeg = Math.min(0, ...nums);
    const span = (maxPos - minNeg) > 0 ? (maxPos - minNeg) : 1;

    const yForVal = (v) => {
        const ratio = (v - minNeg) / span;
        return padT + (1 - ratio) * plotH;
    };
    const zeroY = yForVal(0);
    const slotW = plotW / daysCount;
    const barW = Math.max(4, Math.min(10, slotW * 0.56));

    const strokeColor = metric === 'profit' ? '#0284c7' : metric === 'expense' ? '#e11d48' : metric === 'extra' ? '#d97706' : '#10b981';
    const posFill = metric === 'profit' ? '#38bdf8' : metric === 'expense' ? '#f43f5e' : metric === 'extra' ? '#fbbf24' : '#34d399';
    const negFill = '#e11d48';

    let barsAndDots = '';
    for (let i = 0; i < daysCount; i++) {
        const v = nums[i];
        const cx = padL + i * slotW + slotW / 2;
        const yVal = yForVal(v);
        const xBar = cx - barW / 2;

        if (Math.abs(v) > 0.0001) {
            const topY = Math.min(zeroY, yVal);
            const barH = Math.max(2, Math.abs(zeroY - yVal));
            const fill = v >= 0 ? posFill : negFill;
            barsAndDots += `<rect x="${xBar.toFixed(1)}" y="${topY.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="2" fill="${fill}" fill-opacity="0.28"/>`;
        }

        if ((i + 1) % 5 === 0 || i === 0) {
            barsAndDots += `<text x="${cx.toFixed(1)}" y="${(h - 5).toFixed(1)}" text-anchor="middle" font-size="8.5" fill="#94a3b8">${i + 1}日</text>`;
        }
    }

    const dots = nums.map((v, i) => {
        const cx = padL + i * slotW + slotW / 2;
        const cy = yForVal(v);
        const dotFill = v < 0 ? negFill : strokeColor;
        return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.2" fill="${dotFill}" stroke="#ffffff" stroke-width="1"><title>${i + 1}日: ${fmtMoney(v)}</title></circle>`;
    }).join('');

    const zeroLine = `<line x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${(w - padR).toFixed(1)}" y2="${zeroY.toFixed(1)}" stroke="#cbd5e1" stroke-width="1" stroke-dasharray="3,2"/>`;
    return `<svg viewBox="0 0 ${w} ${h}" class="w-full h-36 overflow-visible select-none">${zeroLine}${barsAndDots}${dots}</svg>`;
}

function renderToday30MonthCharts() {
    const grid = document.getElementById('today30MonthChartsGrid');
    if (!grid) return;

    const catType = today30Metric === 'expense' ? 'expense' : 'income';
    const defaultIcon = catType === 'expense' ? '🏷️' : '💰';
    const baseCats = getCatsByType(catType);
    const apiItems = (today30DataCache && today30DataCache.items) || [];
    const daysCount = (today30DataCache && Array.isArray(today30DataCache.days) && today30DataCache.days.length >= 28 && today30DataCache.days.length <= 31)
        ? today30DataCache.days.length
        : 30;

    const merged = new Map();
    baseCats.forEach(c => {
        merged.set(c.name, {
            category: c.name,
            icon: c.icon || defaultIcon,
            amounts: Array(daysCount).fill(0),
            costs: Array(daysCount).fill(0),
            extras: Array(daysCount).fill(0),
            profits: Array(daysCount).fill(0),
            total_amount: 0,
            total_extra: 0,
            total_profit: 0,
        });
    });

    apiItems.forEach(it => {
        const cname = it.category || '未分类';
        const cur = merged.get(cname) || {
            category: cname,
            icon: it.icon || defaultIcon,
            amounts: Array(daysCount).fill(0),
            costs: Array(daysCount).fill(0),
            extras: Array(daysCount).fill(0),
            profits: Array(daysCount).fill(0),
            total_amount: 0,
            total_extra: 0,
            total_profit: 0,
        };
        cur.icon = it.icon || cur.icon;
        cur.amounts = Array.from({ length: daysCount }, (_, i) => Number((it.amounts && it.amounts[i]) || 0));
        cur.costs = Array.from({ length: daysCount }, (_, i) => Number((it.costs && it.costs[i]) || 0));
        cur.extras = Array.from({ length: daysCount }, (_, i) => Number((it.extras && it.extras[i]) || 0));
        cur.profits = Array.from({ length: daysCount }, (_, i) => Number((it.profits && it.profits[i]) || 0));
        cur.total_amount = Number(it.total_amount || 0);
        cur.total_extra = Number(it.total_extra || 0);
        cur.total_profit = Number(it.total_profit || 0);
        merged.set(cname, cur);
    });

    const list = Array.from(merged.values());
    if (!list.length) {
        grid.innerHTML = `<div class="col-span-full text-center py-6 text-xs text-slate-400">暂无${catType === 'expense' ? '支出' : '收入'}分类可生成当月每日报表 🫧</div>`;
        return;
    }

    const selDateParts = getSelectedTodayDate().split('-');
    const selDayNum = parseInt(selDateParts[2], 10) || new Date().getDate();
    const activeDayIdx = Math.max(0, Math.min(daysCount - 1, selDayNum - 1));
    const metricLabel = today30Metric === 'profit' ? '利润' : today30Metric === 'expense' ? '支出' : today30Metric === 'extra' ? '额外收入' : '收入';
    const sumColorCls = today30Metric === 'profit'
        ? 'text-sky-600 dark:text-sky-400'
        : today30Metric === 'expense'
            ? 'text-rose-600 dark:text-rose-400'
            : today30Metric === 'extra'
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-emerald-600 dark:text-emerald-400';

    grid.innerHTML = list.map(cat => {
        const ratePct = getCatShareRate(cat.category);
        const computedProfits = cat.amounts.map((amt, idx) => {
            const a = Number(amt || 0);
            const c = Number((cat.costs && cat.costs[idx]) || 0);
            const shareAmt = Math.round(a * (ratePct / 100) * 100) / 100;
            return Math.round((a - c - shareAmt) * 100) / 100;
        });
        const computedExtras = cat.extras.map(ex => Math.round(Number(ex || 0) * 100) / 100);
        const series = today30Metric === 'profit' ? computedProfits : today30Metric === 'extra' ? computedExtras : cat.amounts;
        const monthSum = today30Metric === 'profit'
            ? Math.round(computedProfits.reduce((acc, x) => acc + Number(x || 0), 0) * 100) / 100
            : today30Metric === 'extra'
                ? Math.round(computedExtras.reduce((acc, x) => acc + Number(x || 0), 0) * 100) / 100
                : cat.total_amount;
        const curVal = series[activeDayIdx] || 0;
        const prevVal = activeDayIdx > 0 ? (series[activeDayIdx - 1] || 0) : 0;
        const diff = Math.round((curVal - prevVal) * 100) / 100;
        const diffText = activeDayIdx === 0
            ? '首日基准'
            : (diff > 0 ? `较昨日 +${fmtMoney(diff)}` : diff < 0 ? `较昨日 -${fmtMoney(Math.abs(diff))}` : '较昨日持平');

        return `
        <div class="p-4 rounded-2xl bg-sky-50/75 dark:bg-slate-800/80 border border-sky-200/80 dark:border-sky-700/70 space-y-2.5">
            <div class="flex items-start justify-between gap-2">
                <div>
                    <div class="text-sm font-bold text-sky-900 dark:text-sky-100">${escapeHTML(cat.category)}</div>
                    <div class="text-[11px] font-bold text-slate-500 dark:text-sky-300">${activeDayIdx + 1}日 ${fmtMoney(curVal)} · ${diffText}</div>
                </div>
                <div class="text-right">
                    <div class="text-[10px] text-slate-400">当月${metricLabel}</div>
                    <div class="font-mono text-xs sm:text-sm font-bold ${sumColorCls}">${fmtMoney(monthSum)}</div>
                </div>
            </div>
            <div class="bg-white/60 dark:bg-slate-900/45 rounded-xl p-2 border border-sky-100/80 dark:border-slate-800">
                ${buildCategory30DaySVG(series, today30Metric)}
            </div>
        </div>`;
    }).join('');
}

// ---------- Total Summary View (总计) ----------
async function openSummaryInline() {
    syncAllMonthControls(statsMonth);
    await loadSummaryStats();
}

async function loadSummaryStats() {
    const res = await fetch('/api/category-stats?type=income&month=' + encodeURIComponent(statsMonth));
    if (res.ok) {
        statsDataCache = await res.json();
        renderSummaryView();
    }
    await loadExpenseSummaryStats();
    await loadIncome12MonthStats();
}

let income12DataCache = null;
let income12Metric = 'income';

function setIncome12Metric(metric) {
    if (metric === 'profit' || metric === 'expense' || metric === 'extra') {
        income12Metric = metric;
    } else {
        income12Metric = 'income';
    }
    const incBtn = document.getElementById('chartMetricIncomeBtn');
    const pftBtn = document.getElementById('chartMetricProfitBtn');
    const expBtn = document.getElementById('chartMetricExpenseBtn');
    const extBtn = document.getElementById('chartMetricExtraBtn');
    if (incBtn) {
        incBtn.className = income12Metric === 'income'
            ? 'px-2.5 py-1 rounded-lg text-xs font-bold bg-emerald-500 text-white shadow-sm transition cursor-pointer'
            : 'px-2.5 py-1 rounded-lg text-xs font-bold text-slate-500 dark:text-sky-300 transition cursor-pointer';
    }
    if (pftBtn) {
        pftBtn.className = income12Metric === 'profit'
            ? 'px-2.5 py-1 rounded-lg text-xs font-bold bg-sky-600 text-white shadow-sm transition cursor-pointer'
            : 'px-2.5 py-1 rounded-lg text-xs font-bold text-slate-500 dark:text-sky-300 transition cursor-pointer';
    }
    if (expBtn) {
        expBtn.className = income12Metric === 'expense'
            ? 'px-2.5 py-1 rounded-lg text-xs font-bold bg-rose-600 text-white shadow-sm transition cursor-pointer'
            : 'px-2.5 py-1 rounded-lg text-xs font-bold text-slate-500 dark:text-sky-300 transition cursor-pointer';
    }
    if (extBtn) {
        extBtn.className = income12Metric === 'extra'
            ? 'px-2.5 py-1 rounded-lg text-xs font-bold bg-amber-500 text-white shadow-sm transition cursor-pointer'
            : 'px-2.5 py-1 rounded-lg text-xs font-bold text-slate-500 dark:text-sky-300 transition cursor-pointer';
    }
    loadIncome12MonthStats();
}

async function loadIncome12MonthStats() {
    const parsedYr = parseInt(String(statsMonth || '').slice(0, 4), 10);
    const yrPart = (!isNaN(parsedYr) && parsedYr >= 1970 && parsedYr <= 2100) ? parsedYr : new Date().getFullYear();
    const apiType = income12Metric === 'expense' ? 'expense' : 'income';
    const rateMap = getShareRateMap();
    const res = await fetch('/api/income-12m-stats?year=' + encodeURIComponent(String(yrPart)) + '&type=' + encodeURIComponent(apiType) + '&rates=' + encodeURIComponent(JSON.stringify(rateMap)), { cache: 'no-store' });
    if (!res.ok) return;
    income12DataCache = await res.json();
    const yrHint = document.getElementById('income12YearHint');
    if (yrHint) {
        yrHint.textContent = `${yrPart} 年 · 1月 ~ 12月对比`;
    }
    renderIncome12MonthCharts();
}

function formatDeltaCompact(delta) {
    const rounded = Math.round(Number(delta || 0) * 100) / 100;
    if (Math.abs(rounded - Math.round(rounded)) < 0.001) {
        return String(Math.round(rounded));
    }
    return rounded.toFixed(2).replace(/\.0+$/, '');
}

function buildCategory12MonthSVG(values, metric) {
    const w = 420;
    const h = 152;
    const padL = 12;
    const padR = 12;
    const padT = 18;
    const padB = 24;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const nums = Array.from({ length: 12 }, (_, idx) => Number((values && values[idx]) || 0));
    const maxPos = Math.max(0, ...nums);
    const minNeg = Math.min(0, ...nums);
    const span = (maxPos - minNeg) > 0 ? (maxPos - minNeg) : 1;

    const yForVal = (v) => {
        const ratio = (v - minNeg) / span;
        return padT + (1 - ratio) * plotH;
    };
    const zeroY = yForVal(0);
    const slotW = plotW / 12;
    const barW = Math.max(8, Math.min(20, slotW * 0.56));

    // 收入=绿色, 利润=蓝色, 支出=红色, 额外=黄色
    const strokeColor = metric === 'profit' ? '#0284c7' : metric === 'expense' ? '#e11d48' : metric === 'extra' ? '#d97706' : '#10b981';
    const posFill = metric === 'profit' ? '#38bdf8' : metric === 'expense' ? '#f43f5e' : metric === 'extra' ? '#fbbf24' : '#34d399';
    const negFill = '#e11d48';

    let barsAndDots = '';
    const pts = [];

    for (let i = 0; i < 12; i++) {
        const v = nums[i];
        const cx = padL + i * slotW + slotW / 2;
        const yVal = yForVal(v);
        const xBar = cx - barW / 2;

        let barRect = '';
        if (Math.abs(v) > 0.0001) {
            const topY = Math.min(zeroY, yVal);
            const barH = Math.max(2, Math.abs(zeroY - yVal));
            const fill = v >= 0 ? posFill : negFill;
            barRect = `<rect x="${xBar.toFixed(1)}" y="${topY.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="3" fill="${fill}" fill-opacity="0.28"/>`;
        }

        barsAndDots += barRect;
        pts.push(`${cx.toFixed(1)},${yVal.toFixed(1)}`);

        const mLabel = `${i + 1}月`;
        barsAndDots += `<text x="${cx.toFixed(1)}" y="${(h - 6).toFixed(1)}" text-anchor="middle" font-size="9.5" fill="#94a3b8">${mLabel}</text>`;
    }

    const linePath = '';
    const dots = nums.map((v, i) => {
        const cx = padL + i * slotW + slotW / 2;
        const cy = yForVal(v);
        const dotFill = v < 0 ? negFill : strokeColor;
        return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.8" fill="${dotFill}" stroke="#ffffff" stroke-width="1.2"><title>${i + 1}月: ${fmtMoney(v)}</title></circle>`;
    }).join('');

    const zeroLine = `<line x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${(w - padR).toFixed(1)}" y2="${zeroY.toFixed(1)}" stroke="#cbd5e1" stroke-width="1" stroke-dasharray="3,2"/>`;

    return `<svg viewBox="0 0 ${w} ${h}" class="w-full h-36 overflow-visible select-none">${zeroLine}${barsAndDots}${linePath}${dots}</svg>`;
}

function renderIncome12MonthCharts() {
    const grid = document.getElementById('income12MonthChartsGrid');
    if (!grid) return;

    const catType = income12Metric === 'expense' ? 'expense' : 'income';
    const defaultIcon = catType === 'expense' ? '🏷️' : '💰';
    const baseCats = getCatsByType(catType);
    const apiItems = (income12DataCache && income12DataCache.items) || [];

    const merged = new Map();
    baseCats.forEach(c => {
        merged.set(c.name, {
            category: c.name,
            icon: c.icon || defaultIcon,
            amounts: Array(12).fill(0),
            costs: Array(12).fill(0),
            extras: Array(12).fill(0),
            profits: Array(12).fill(0),
            total_amount: 0,
            total_extra: 0,
            total_profit: 0,
        });
    });

    apiItems.forEach(it => {
        const cname = it.category || '未分类';
        const cur = merged.get(cname) || {
            category: cname,
            icon: it.icon || defaultIcon,
            amounts: Array(12).fill(0),
            costs: Array(12).fill(0),
            extras: Array(12).fill(0),
            profits: Array(12).fill(0),
            total_amount: 0,
            total_extra: 0,
            total_profit: 0,
        };
        cur.icon = it.icon || cur.icon;
        cur.amounts = Array.from({ length: 12 }, (_, i) => Number((it.amounts && it.amounts[i]) || 0));
        cur.costs = Array.from({ length: 12 }, (_, i) => Number((it.costs && it.costs[i]) || 0));
        cur.extras = Array.from({ length: 12 }, (_, i) => Number((it.extras && it.extras[i]) || 0));
        cur.profits = Array.from({ length: 12 }, (_, i) => Number((it.profits && it.profits[i]) || 0));
        cur.total_amount = Number(it.total_amount || 0);
        cur.total_extra = Number(it.total_extra || 0);
        cur.total_profit = Number(it.total_profit || 0);
        merged.set(cname, cur);
    });

    const list = Array.from(merged.values());
    if (!list.length) {
        grid.innerHTML = `<div class="col-span-full text-center py-6 text-xs text-slate-400">暂无${catType === 'expense' ? '支出' : '收入'}分类可生成 12 个月统计图 🫧</div>`;
        return;
    }

    const parsedMo = parseInt(String(statsMonth || '').slice(5, 7), 10);
    const activeMoIdx = (!isNaN(parsedMo) && parsedMo >= 1 && parsedMo <= 12) ? (parsedMo - 1) : Math.max(0, Math.min(11, new Date().getMonth()));
    const metricLabel = income12Metric === 'profit' ? '利润' : income12Metric === 'expense' ? '支出' : income12Metric === 'extra' ? '额外收入' : '收入';
    const sumColorCls = income12Metric === 'profit'
        ? 'text-sky-600 dark:text-sky-400'
        : income12Metric === 'expense'
            ? 'text-rose-600 dark:text-rose-400'
            : income12Metric === 'extra'
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-emerald-600 dark:text-emerald-400';

    grid.innerHTML = list.map(cat => {
        const ratePct = getCatShareRate(cat.category);
        const computedProfits = cat.amounts.map((amt, idx) => {
            const a = Number(amt || 0);
            const c = Number((cat.costs && cat.costs[idx]) || 0);
            const shareAmt = Math.round(a * (ratePct / 100) * 100) / 100;
            return Math.round((a - c - shareAmt) * 100) / 100;
        });
        const computedExtras = cat.extras.map(ex => Math.round(Number(ex || 0) * 100) / 100);
        const series = income12Metric === 'profit'
            ? computedProfits
            : income12Metric === 'extra'
                ? computedExtras
                : cat.amounts;
        const yearSum = income12Metric === 'profit'
            ? Math.round(computedProfits.reduce((acc, x) => acc + Number(x || 0), 0) * 100) / 100
            : income12Metric === 'extra'
                ? Math.round(computedExtras.reduce((acc, x) => acc + Number(x || 0), 0) * 100) / 100
                : cat.total_amount;
        const curVal = series[activeMoIdx] || 0;
        const prevVal = activeMoIdx > 0 ? (series[activeMoIdx - 1] || 0) : 0;
        const diff = Math.round((curVal - prevVal) * 100) / 100;
        const diffText = activeMoIdx === 0
            ? '首月基准'
            : (diff > 0 ? `较上月 +${fmtMoney(diff)}` : diff < 0 ? `较上月 -${fmtMoney(Math.abs(diff))}` : '较上月持平');
        const diffColor = activeMoIdx === 0
            ? 'text-slate-400'
            : (diff > 0 ? 'text-emerald-600 dark:text-emerald-400' : diff < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-400');

        return `
        <div class="p-4 rounded-2xl bg-sky-50/75 dark:bg-slate-800/80 border border-sky-200/80 dark:border-sky-700/70 space-y-2.5">
            <div class="flex items-start justify-between gap-2">
                <div>
                    <div class="text-sm font-bold text-sky-900 dark:text-sky-100">${escapeHTML(cat.category)}</div>
                    <div class="text-[11px] font-bold ${diffColor}">${activeMoIdx + 1}月 ${fmtMoney(curVal)} · ${diffText}</div>
                </div>
                <div class="text-right">
                    <div class="text-[10px] text-slate-400">全年${metricLabel}</div>
                    <div class="font-mono text-xs sm:text-sm font-bold ${sumColorCls}">${fmtMoney(yearSum)}</div>
                </div>
            </div>
            <div class="bg-white/60 dark:bg-slate-900/45 rounded-xl p-2 border border-sky-100/80 dark:border-slate-800">
                ${buildCategory12MonthSVG(series, income12Metric)}
            </div>
        </div>`;
    }).join('');
}

function buildSummaryRows() {
    const incomeCats = getCatsByType('income');
    const apiItems = (statsDataCache && statsDataCache.items) || [];

    const mergedMap = new Map();
    incomeCats.forEach(c => {
        mergedMap.set(c.name, { name: c.name, icon: c.icon || '💰', amount: 0, cost: 0, extra: 0, count: 0 });
    });
    apiItems.forEach(it => {
        if (mergedMap.has(it.category)) {
            const cur = mergedMap.get(it.category);
            cur.amount = Number(it.amount || 0);
            cur.cost = Number(it.cost || 0);
            cur.extra = Number(it.extra_amount || 0);
            cur.count = Number(it.count || 0);
        } else {
            mergedMap.set(it.category, {
                name: it.category,
                icon: '💰',
                amount: Number(it.amount || 0),
                cost: Number(it.cost || 0),
                extra: Number(it.extra_amount || 0),
                count: Number(it.count || 0),
            });
        }
    });

    return Array.from(mergedMap.values()).map(r => {
        const rate = getCatShareRate(r.name);
        const shareAmt = Math.round(r.amount * (rate / 100) * 100) / 100;
        const profit = Math.round((r.amount - r.cost - shareAmt) * 100) / 100;
        return { ...r, rate, shareAmt, profit };
    });
}

function applySummaryCalculations(catName, rawVal) {
    const cleaned = String(rawVal ?? '').replace(/[^0-9.]/g, '');
    setCatShareRate(catName, cleaned || '0');
    const rows = buildSummaryRows();

    rows.forEach(r => {
        const profEl = document.querySelector(`.summary-cat-profit[data-cat="${CSS.escape(r.name)}"]`);
        if (profEl) profEl.textContent = fmtMoney(r.profit);
    });

    const totalIncome = Math.round(rows.reduce((s, r) => s + r.amount, 0) * 100) / 100;
    const totalCost = Math.round(rows.reduce((s, r) => s + r.cost, 0) * 100) / 100;
    const totalProfit = Math.round(rows.reduce((s, r) => s + r.profit, 0) * 100) / 100;
    const totalExtra = Math.round(rows.reduce((s, r) => s + r.extra, 0) * 100) / 100;

    const topProfitEl = document.getElementById('summaryTotalProfitTop');
    if (topProfitEl) topProfitEl.textContent = fmtMoney(totalProfit);
    const topExtraEl = document.getElementById('summaryTotalExtraTop');
    if (topExtraEl) topExtraEl.textContent = fmtMoney(totalExtra);
    const hintEl = document.getElementById('summaryTotalIncomeHint');
    if (hintEl) hintEl.textContent = `总收入 ${fmtMoney(totalIncome)} · 总成本 ${fmtMoney(totalCost)}`;

    if (income12DataCache) {
        renderIncome12MonthCharts();
    }
}

let _rateDebounceTimer = null;
function updateSummaryCatRate(catName, val) {
    applySummaryCalculations(catName, val);
    clearTimeout(_rateDebounceTimer);
    _rateDebounceTimer = setTimeout(() => {
        loadIncome12MonthStats();
    }, 180);
}

function renderSummaryView() {
    if (!statsDataCache) return;
    const rows = buildSummaryRows();

    const cardsBox = document.getElementById('summaryCatCards');
    if (!rows.length) {
        cardsBox.innerHTML = `<div class="col-span-full text-center py-6 text-xs text-slate-400">暂无收入分类 🫧</div>`;
    } else {
        cardsBox.innerHTML = rows.map(r => `
            <div class="p-4 rounded-2xl bg-sky-50/70 dark:bg-slate-800/80 border border-sky-200/80 dark:border-sky-700/70 space-y-2">
                <div class="flex items-center justify-between gap-2">
                    <span class="font-bold text-sm text-sky-900 dark:text-sky-100">${escapeHTML(r.name)}</span>
                    <div class="inline-flex items-center gap-1">
                        <span class="text-[11px] text-slate-400">分成</span>
                        <input type="text" inputmode="decimal" value="${r.rate}"
                            data-cat="${escapeHTML(r.name)}" oninput="updateSummaryCatRate(this.dataset.cat, this.value)" onchange="updateSummaryCatRate(this.dataset.cat, this.value)"
                            class="w-14 px-1.5 py-0.5 rounded-lg bg-white dark:bg-slate-900 border border-sky-200 dark:border-sky-700 text-[11px] font-mono font-bold text-center focus:border-ocean-400 focus:outline-none">
                        <span class="text-[11px] text-slate-400">%</span>
                    </div>
                </div>
                <div class="grid grid-cols-2 gap-2 pt-1 text-xs">
                    <div>
                        <div class="text-[11px] text-slate-400">当月收入</div>
                        <div class="font-mono font-bold text-emerald-600 dark:text-emerald-400">${fmtMoney(r.amount)}</div>
                    </div>
                    <div>
                        <div class="text-[11px] text-slate-400">当月利润</div>
                        <div class="summary-cat-profit font-mono font-bold text-sky-600 dark:text-sky-400" data-cat="${escapeHTML(r.name)}">${fmtMoney(r.profit)}</div>
                    </div>
                </div>
                <div class="flex items-center justify-between text-[11px] font-mono text-slate-400 pt-1 border-t border-sky-100 dark:border-sky-800/70">
                    <span>成本 ${fmtMoney(r.cost)}</span>
                    <span>额外 ${fmtMoney(r.extra)}</span>
                </div>
            </div>
        `).join('');
    }

    const totalIncome = Math.round(rows.reduce((s, r) => s + r.amount, 0) * 100) / 100;
    const totalCost = Math.round(rows.reduce((s, r) => s + r.cost, 0) * 100) / 100;
    const totalProfit = Math.round(rows.reduce((s, r) => s + r.profit, 0) * 100) / 100;
    const totalExtra = Math.round(rows.reduce((s, r) => s + r.extra, 0) * 100) / 100;

    const topProfitEl = document.getElementById('summaryTotalProfitTop');
    if (topProfitEl) topProfitEl.textContent = fmtMoney(totalProfit);
    const topExtraEl = document.getElementById('summaryTotalExtraTop');
    if (topExtraEl) topExtraEl.textContent = fmtMoney(totalExtra);
    document.getElementById('summaryTotalIncomeHint').textContent = `总收入 ${fmtMoney(totalIncome)} · 总成本 ${fmtMoney(totalCost)}`;

}

['change', 'blur'].forEach(evt => {
    document.getElementById('summaryMonthInput').addEventListener(evt, (e) => {
        const ym = normalizeMonthInput(e.target.value);
        if (!ym) {
            e.target.value = statsMonth;
            return;
        }
        syncAllMonthControls(ym);
        loadSummaryStats();
    });
});
document.getElementById('summaryMonthInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        e.preventDefault();
        e.target.blur();
    }
});



const CATEGORY_ICON_POOL = ["💰", "💵", "💴", "💶", "💷", "💸", "💳", "🐋", "🏦", "🏧", "💎", "📈", "📉", "💹", "🧾", "🧮", "🐰", "🎁", "🎀", "🧧", "🏆", "👑", "🍜", "🍚", "🍱", "🍣", "🍔", "🍕", "🍟", "🌮", "🥗", "🍲", "🥟", "🍤", "🍗", "🥩", "🍰", "🧁", "🍩", "🍪", "🍫", "🍦", "☕", "🧋", "🍵", "🍺", "🛒", "👗", "👔", "👕", "👖", "👟", "👜", "🎒", "👒", "💄", "🧴", "🧼", "🐻", "🐨", "🧹", "🧺", "🔑", "🔦", "📦", "🚇", "🚗", "🚕", "🚌", "🚄", "🚲", "🛵", "⛽", "🚦", "🧳", "🏨", "🎡", "🎢", "⛵", "🚀", "🎮", "🎬", "🎵", "🎤", "🎧", "🎨", "📚", "📖", "📝", "💻", "📱", "📷", "🎥", "⌚", "🔋", "🔌", "💡", "🏥", "💊", "🐾", "🌙", "⭐", "🌈", "🔥", "💧", "🌸", "🍀", "🐶", "🐱", "🐼", "🦊", "🦁", "🐸", "🐯", "🐳", "🐧", "🦋", "💚", "💙", "💛", "✅", "⚡", "🍇", "🍈", "🍉", "🍊", "🍋", "🍌", "🍍", "🥭", "🍎", "🍏", "🍐", "🍑", "🍒", "🍓", "🥝", "🍅", "🥥", "🥑", "🍆", "🥔", "🥕", "🌽", "🥒", "🥬", "🥦", "🧄", "🧅", "🥜", "🌰", "🍞", "🥐", "🥖", "🥨", "🥞", "🧇", "🧀", "🍖", "🥓", "🌭", "🥪", "🐮", "🧆", "🥘", "🐷", "🥫", "🧂", "🧈", "🍷", "🥂", "🥃", "🍸", "🍹", "🧉", "🍾", "🧊", "🥤", "🥢", "🍴", "🥄", "🔪", "🏺", "💈", "🎪", "🎭", "🐵", "🎫", "🏅", "🥇", "🥈", "🥉", "⚽", "🏀", "🏈", "⚾", "🥎", "🎾", "🏐", "🏉", "🥏", "🎱", "🐔", "🏓", "🏸", "🏒", "🏑", "🥍", "🏏", "🐦", "🥅", "⛳", "🐤", "🏹", "🎣", "🤿", "🥊", "🥋", "🎽", "🛹", "🛼", "🛷", "🥌", "🎿", "🏂", "🐣", "🤼", "🤸", "🤺", "🤾", "🏇", "🧘", "🛀", "🌍", "🌎", "🌏", "🌐", "🧭", "🌋", "🧱", "🏠", "🏡", "🏢", "🏣", "🏤", "🏩", "🏪", "🏫", "🏬", "🏭", "🏯", "🏰", "💒", "🗼", "🗽", "⛪", "🕌", "🛕", "🕍", "🕋", "⛲", "⛺", "🌁", "🌃", "🌄", "🌅", "🌆", "🌇", "🌉", "🎠", "🚂", "🚃", "🚅", "🚆", "🚈", "🚉", "🚊", "🚝", "🚞", "🚋", "🚍", "🚐", "🚑", "🚒", "🚓", "🚔", "🚖", "🚘", "🚙", "🛻", "🚚", "🚛", "🚜", "🐥", "🦆", "🛺", "🛴", "🚏", "🚨", "🚥", "🛑", "🚧", "⚓", "🛟", "🛶", "🚤", "🚢", "🛫", "🛬", "💺", "🚁", "🚟", "🚠", "🚡", "⌛", "⏳", "⏰", "🌂", "⛄", "🌀", "🌊", "🎃", "🎄", "🎆", "🎇", "🧨", "✨", "🎈", "🎉", "🎊", "🎋", "🎍", "🎎", "🎏", "🎐", "🎑", "🔮", "🧿", "👾", "🧸", "🦅", "🦉", "🦇", "🧵", "🐺", "🧶", "🐗", "👓", "🥽", "🥼", "🐴", "🦄", "🐝", "🐛", "👘", "🥻", "🐌", "🐞", "🐜", "👙", "👚", "👛", "👝", "👞", "🥾", "🥿", "👠", "👡", "👢", "🎩", "🎓", "🧢", "🐢", "📿", "💍", "💐", "🌷", "🌹", "🥀", "🌺", "🌻", "🌼", "🌱", "🌲", "🌳", "🌴", "🌵", "🌾", "🌿", "🍁", "🍂", "🍃", "🍄", "🐍", "🦎", "🐙", "🦀", "🐡", "🐠", "🔇", "🔈", "🔉", "🔊", "📢", "📣", "📯", "🔔", "🔕", "🎼", "🎶", "📻", "🎷", "🐟", "🎸", "🎹", "🎺", "🎻", "🐊", "🥁", "🐒", "🦍", "🐓", "💽", "💾", "💿", "📀", "📺", "📸", "📹", "📼", "🦃", "🐉", "🐲", "🐪", "🐫", "🐘", "🐁", "🐀", "🐹", "🐩", "🐑", "🐐", "🐇", "🐈", "🐕", "📊", "📌", "📍", "📎", "📏", "📐", "📁", "📂", "📅", "📆", "📇", "📋", "🔍", "🔎", "🔏", "🔐", "🔒", "🔓", "🔨", "🔧", "🔩", "🔗", "💼", "🎰", "🎲", "🎯", "🎳", "📲", "🏮", "📔", "📕", "📗", "📘", "📙", "📰", "🔖", "📫", "📪", "📬", "📭", "📮", "📜", "📄", "📃", "📑", "🍧", "🍨", "🎂", "🍬", "🍭", "🍮", "🍯", "🍼", "🍶", "🍻", "🍥", "🍡", "🍘", "🍙", "🍛", "🍝", "🍠", "🍢", "🍳", "🍿", "🥛", "🌟", "💫", "☔", "💮", "🌑", "🌒", "🌓", "🌔", "🌕", "🌖", "🌗", "🌘", "🌚", "🌛", "🌜", "🌝", "🌞", "🌌", "⛅", "🚎", "🧡", "💜", "💔", "💕", "💞", "💓", "💗", "💖", "💘", "💝", "💟"];

let editingIconCatId = null;

function getActiveIconSelection() {
    if (editingIconCatId) {
        const target = allCategories.find(c => c.id === editingIconCatId);
        return target ? target.icon : '💰';
    }
    const inp = document.getElementById('newCatIcon');
    return inp ? inp.value : '💰';
}

function openIconPickerForNew() {
    editingIconCatId = null;
    const lbl = document.getElementById('catIconPickerTargetLabel');
    if (lbl) lbl.textContent = '选择新分类图标';
    toggleIconPicker(true);
}

function openIconPickerForCategory(catId) {
    editingIconCatId = catId;
    const target = allCategories.find(c => c.id === catId);
    const lbl = document.getElementById('catIconPickerTargetLabel');
    if (lbl) lbl.textContent = target ? `更换「${target.name}」的图标` : '更换分类图标';
    toggleIconPicker(true);
}

function toggleIconPicker(forceState) {
    const panel = document.getElementById('catIconPickerPanel');
    if (!panel) return;
    const shouldShow = typeof forceState === 'boolean' ? forceState : panel.classList.contains('hidden');
    if (shouldShow) {
        renderIconPickerGrid();
        panel.classList.remove('hidden');
    } else {
        editingIconCatId = null;
        panel.classList.add('hidden');
    }
}

async function handlePickCategoryIcon(icon) {
    if (editingIconCatId) {
        const catId = editingIconCatId;
        const res = await fetch('/api/categories', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: catId, icon }),
        });
        const d = await res.json();
        if (d.ok) {
            toast('分类图标已更新 ✨');
            editingIconCatId = null;
            const panel = document.getElementById('catIconPickerPanel');
            if (panel) panel.classList.add('hidden');
            await loadCategories();
            renderCatManageList();
        } else {
            toast(d.error || '更新失败');
        }
        return;
    }
    const inp = document.getElementById('newCatIcon');
    if (inp) inp.value = icon;
    const prev = document.getElementById('newCatIconPreview');
    if (prev) prev.textContent = icon;
    renderIconPickerGrid();
}

function renderIconPickerGrid() {
    const grid = document.getElementById('catIconGrid');
    const lbl = document.getElementById('catIconCountLabel');
    if (!grid) return;
    if (lbl) lbl.textContent = `图标库（共 ${CATEGORY_ICON_POOL.length} 款）`;
    const curIcon = getActiveIconSelection();
    grid.innerHTML = CATEGORY_ICON_POOL.map(ic => {
        const active = curIcon === ic;
        const cls = active
            ? 'w-8 h-8 rounded-xl bg-ocean-500 text-white flex items-center justify-center text-base shadow-sm transition cursor-pointer'
            : 'w-8 h-8 rounded-xl bg-white dark:bg-slate-900 hover:bg-sky-100 dark:hover:bg-slate-700 flex items-center justify-center text-base transition cursor-pointer';
        return `<button type="button" data-icon="${escapeHTML(ic)}" onclick="handlePickCategoryIcon(this.dataset.icon)" class="${cls}" title="${escapeHTML(ic)}">${escapeHTML(ic)}</button>`;
    }).join('');
}


// ---------- Unified Menu Manager Modal (菜单管理) ----------
let activeMenuMgrTab = 'categories';

function openMenuManagerModal(defaultTab = 'categories') {
    switchMenuManagerTab(defaultTab);
    openModal('menuManagerModal');
}

function switchMenuManagerTab(tab) {
    activeMenuMgrTab = tab === 'accounts' ? 'accounts' : 'categories';
    const btnCat = document.getElementById('menuTabCategories');
    const btnAcc = document.getElementById('menuTabAccounts');
    const panCat = document.getElementById('menuPanelCategories');
    const panAcc = document.getElementById('menuPanelAccounts');

    if (activeMenuMgrTab === 'accounts') {
        if (btnAcc) btnAcc.className = 'py-2 rounded-xl text-xs font-bold bg-ocean-500 text-white shadow-sm transition';
        if (btnCat) btnCat.className = 'py-2 rounded-xl text-xs font-bold text-slate-500 dark:text-sky-300 transition';
        if (panAcc) panAcc.classList.remove('hidden');
        if (panCat) panCat.classList.add('hidden');
        editingIconAccId = null;
        document.getElementById('accName').value = '';
        document.getElementById('accIcon').value = '';
        renderAccountManageList();
    } else {
        if (btnCat) btnCat.className = 'py-2 rounded-xl text-xs font-bold bg-ocean-500 text-white shadow-sm transition';
        if (btnAcc) btnAcc.className = 'py-2 rounded-xl text-xs font-bold text-slate-500 dark:text-sky-300 transition';
        if (panCat) panCat.classList.remove('hidden');
        if (panAcc) panAcc.classList.add('hidden');
        catMgrType = (activeType === 'expense') ? 'expense' : 'income';
        editingIconCatId = null;
        switchCatMgrType(catMgrType);
        toggleIconPicker(false);
    }
}

// Category Management (inside 菜单管理)
function openCatModal(type) {
    if (type === 'income' || type === 'expense') {
        activeType = type;
    }
    openMenuManagerModal('categories');
    if (type === 'income' || type === 'expense') {
        switchCatMgrType(type);
    }
}

function switchCatMgrType(type) {
    catMgrType = type;
    editingIconCatId = null;
    const btnExp = document.getElementById('catMgrTabExpense');
    const btnInc = document.getElementById('catMgrTabIncome');
    document.getElementById('newCatIcon').value = '';
    if (type === 'expense') {
        btnExp.className = 'py-2 rounded-xl text-xs font-bold bg-coral-500 text-white shadow-sm transition';
        btnInc.className = 'py-2 rounded-xl text-xs font-bold text-slate-500 dark:text-sky-300 transition';
        document.getElementById('newCatName').placeholder = '输入支出分类（如：吃饭、购物、房租）';
    } else {
        btnInc.className = 'py-2 rounded-xl text-xs font-bold bg-mint-500 text-white shadow-sm transition';
        btnExp.className = 'py-2 rounded-xl text-xs font-bold text-slate-500 dark:text-sky-300 transition';
        document.getElementById('newCatName').placeholder = '输入收入分类（如：收入1、收入2、收入4）';
    }
    renderCatManageList();
}

async function moveCategoryOrder(catId, direction) {
    const list = getCatsByType(catMgrType);
    const idx = list.findIndex(c => c.id === catId);
    if (idx < 0) return;
    const targetIdx = idx + direction;
    if (targetIdx < 0 || targetIdx >= list.length) return;
    const reordered = list.slice();
    const [moved] = reordered.splice(idx, 1);
    reordered.splice(targetIdx, 0, moved);
    const ids = reordered.map(c => c.id);
    const res = await fetch('/api/categories', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reorder', ids }),
    });
    const d = await res.json();
    if (d.ok) {
        await loadCategories();
        renderCatManageList();
    } else {
        toast(d.error || '排序失败');
    }
}

function renderCatManageList() {
    const box = document.getElementById('catManageList');
    if (!box) return;
    const list = getCatsByType(catMgrType);
    if (!list.length) {
        box.innerHTML = `<div class="text-center py-6 text-xs text-slate-400">暂无分类，请在上方添加</div>`;
        return;
    }
    box.innerHTML = list.map((c, idx) => `
        <div class="flex items-center justify-between gap-2 px-3.5 py-2 rounded-2xl bg-sky-50/60 dark:bg-slate-800/60 border border-sky-100 dark:border-sky-800">
            <div class="flex items-center gap-2 text-sm font-bold min-w-0">
                <span class="truncate">${escapeHTML(c.name)}</span>
            </div>
            <div class="flex items-center gap-1 shrink-0">
                <button type="button" onclick="moveCategoryOrder(${c.id}, -1)" ${idx === 0 ? 'disabled' : ''} title="上移"
                    class="px-2 py-1 rounded-xl bg-sky-50 dark:bg-slate-700/80 text-slate-600 dark:text-sky-200 text-xs font-bold hover:bg-sky-200 disabled:opacity-30 transition">↑</button>
                <button type="button" onclick="moveCategoryOrder(${c.id}, 1)" ${idx === list.length - 1 ? 'disabled' : ''} title="下移"
                    class="px-2 py-1 rounded-xl bg-sky-50 dark:bg-slate-700/80 text-slate-600 dark:text-sky-200 text-xs font-bold hover:bg-sky-200 disabled:opacity-30 transition">↓</button>
                <button type="button" onclick="deleteCategory(${c.id})" class="px-2.5 py-1 rounded-xl bg-rose-50 dark:bg-rose-900/30 text-rose-600 dark:text-rose-400 text-xs font-bold hover:bg-coral-500 hover:text-white transition">删除</button>
            </div>
        </div>
    `).join('');
}

document.getElementById('catForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const nameEl = document.getElementById('newCatName');
    const name = nameEl.value.trim();
    const icon = document.getElementById('newCatIcon').value.trim();
    if (!name) {
        candyWarn(nameEl, '请输入新分类名称哦～');
        return;
    }
    const res = await fetch('/api/categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: catMgrType, name, icon }),
    });
    const d = await res.json();
    if (d.ok) {
        document.getElementById('newCatName').value = '';
        toggleIconPicker(false);
        toast('已添加分类：' + name);
        await loadCategories();
        if (!document.getElementById('txModal').classList.contains('hidden')) {
            setTxType(document.getElementById('txType').value);
        }
        renderCatManageList();
    } else {
        toast(d.error || '添加失败');
    }
});

async function deleteCategory(id) {
    const target = allCategories.find(c => c.id === id);
    const label = target ? `「${target.name}」` : '该分类';
    const ok = await candyConfirm(`确定要删除分类${label}吗？`, {
        title: '删除分类',
        okText: '确认删除',
        cancelText: '再想想',
    });
    if (!ok) return;
    const res = await fetch('/api/categories?id=' + id, { method: 'DELETE' });
    const d = await res.json();
    if (d.ok) {
        toast('分类已删除');
        await loadCategories();
        renderCatManageList();
    }
}
// Export CSV
function exportCSV() {
    const m = selectedTxDate ? selectedTxDate : (isAllMonths ? 'all' : activeMonth);
    const params = new URLSearchParams({
        month: m,
        type: activeType,
        category: activeCategory,
        account_id: document.getElementById('accountFilter').value || '0',
        q: document.getElementById('searchInput').value.trim(),
    });
    window.location.href = '/api/transactions/export?' + params.toString();
}

// ---------- System Settings (改密 + 2FA 验证) ----------
let current2FASecret = '';

function openSysSettingsModal(tab = 'password') {
    document.getElementById('oldPwd').value = '';
    document.getElementById('newPwd').value = '';
    const confEl = document.getElementById('newPwdConfirm');
    if (confEl) confEl.value = '';
    const disPwdEl = document.getElementById('twoFADisablePwd');
    if (disPwdEl) disPwdEl.value = '';
    const disTotpEl = document.getElementById('twoFADisableTOTPCode');
    if (disTotpEl) disTotpEl.value = '';
    switchSysTab(tab);
    openModal('sysSettingsModal');
}

function openPwdModal() {
    openSysSettingsModal('password');
}

function switchSysTab(tab) {
    const activeTab = (tab === '2fa' || tab === 'session') ? tab : 'password';
    const btnPwd = document.getElementById('sysTabPassword');
    const btn2FA = document.getElementById('sysTab2FA');
    const btnSes = document.getElementById('sysTabSession');
    const panPwd = document.getElementById('sysPanelPassword');
    const pan2FA = document.getElementById('sysPanel2FA');
    const panSes = document.getElementById('sysPanelSession');

    const activeCls = 'py-2 rounded-xl text-xs font-bold bg-ocean-500 text-white shadow-sm transition cursor-pointer';
    const idleCls = 'py-2 rounded-xl text-xs font-bold text-slate-500 dark:text-sky-300 transition cursor-pointer';

    if (btnPwd) btnPwd.className = activeTab === 'password' ? activeCls : idleCls;
    if (btn2FA) btn2FA.className = activeTab === '2fa' ? activeCls : idleCls;
    if (btnSes) btnSes.className = activeTab === 'session' ? activeCls : idleCls;

    if (panPwd) panPwd.classList.toggle('hidden', activeTab !== 'password');
    if (pan2FA) pan2FA.classList.toggle('hidden', activeTab !== '2fa');
    if (panSes) panSes.classList.toggle('hidden', activeTab !== 'session');

    if (activeTab === '2fa') {
        load2FAStatus();
    } else if (activeTab === 'session') {
        loadSessionTimeoutSetting();
    }
}

async function loadSessionTimeoutSetting() {
    const res = await fetch('/api/auth/session-timeout', { cache: 'no-store' });
    if (!res.ok) return;
    const d = await res.json();
    const mins = Number(d.minutes) || 10;
    const inp = document.getElementById('sessionTimeoutMinutes');
    const badge = document.getElementById('currentSessionTimeoutBadge');
    if (inp) inp.value = String(mins);
    if (badge) badge.textContent = `${mins} 分钟`;
    if (typeof d.remaining_seconds === 'number' && d.remaining_seconds > 0) {
        scheduleSessionAutoLogout(d.remaining_seconds);
    }
}

document.getElementById('sessionTimeoutForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const inp = document.getElementById('sessionTimeoutMinutes');
    const raw = Number(inp?.value);
    if (!inp?.value.trim() || !Number.isInteger(raw) || raw < 1 || raw > 43200) {
        candyWarn(inp, '请输入 1 ~ 43200 之间的整数分钟哦～');
        return;
    }
    const res = await fetch('/api/auth/session-timeout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minutes: raw }),
    });
    const d = await res.json();
    if (d.ok) {
        const badge = document.getElementById('currentSessionTimeoutBadge');
        if (badge) badge.textContent = `${d.minutes} 分钟`;
        if (typeof d.remaining_seconds === 'number' && d.remaining_seconds > 0) {
            scheduleSessionAutoLogout(d.remaining_seconds);
        }
        closeModal('sysSettingsModal');
        toast(`会话过期时间已更新为 ${d.minutes} 分钟`);
    } else {
        toast(d.error || '保存失败', 'error');
    }
});

document.getElementById('pwdForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const oldEl = document.getElementById('oldPwd');
    const newEl = document.getElementById('newPwd');
    const confEl = document.getElementById('newPwdConfirm');
    const old_password = oldEl.value;
    const new_password = newEl.value;
    const confirm_password = confEl.value;
    if (!old_password) {
        candyWarn(oldEl, '请输入原密码哦～');
        return;
    }
    if (new_password.length < 6) {
        candyWarn(newEl, '新密码至少需要 6 位哦～');
        return;
    }
    if (new_password !== confirm_password) {
        candyWarn(confEl, '两次输入的新密码不一致');
        return;
    }
    const res = await fetch('/api/auth/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            old_password,
            new_password,
        }),
    });
    const d = await res.json();
    if (d.ok) { closeModal('sysSettingsModal'); toast('密码修改成功 🔑'); }
    else { toast(d.error || '修改失败'); }
});

async function load2FAStatus() {
    const res = await fetch('/api/auth/2fa/status');
    if (!res.ok) return;
    const d = await res.json();
    render2FAState(!!d.enabled);
}

function render2FAState(enabled) {
    const badge = document.getElementById('twoFAStatusBadge');
    const setupBox = document.getElementById('twoFASetupBox');
    const enabledBox = document.getElementById('twoFAEnabledBox');
    if (badge) {
        badge.textContent = enabled ? '已开启' : '未开启';
        badge.className = enabled
            ? 'px-2.5 py-1 rounded-full text-xs font-bold bg-mint-500 text-white'
            : 'px-2.5 py-1 rounded-full text-xs font-bold bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-sky-200';
    }
    if (setupBox) setupBox.classList.toggle('hidden', enabled);
    if (enabledBox) enabledBox.classList.toggle('hidden', !enabled);
}

async function generate2FASecret() {
    const res = await fetch('/api/auth/2fa/generate', { method: 'POST' });
    const d = await res.json();
    if (!d.ok) {
        toast(d.error || '生成密钥失败');
        return;
    }
    current2FASecret = d.secret || '';
    const card = document.getElementById('twoFASecretCard');
    const secEl = document.getElementById('twoFASecretText');
    if (card) card.classList.remove('hidden');
    if (secEl) secEl.textContent = current2FASecret;
    const codeInp = document.getElementById('twoFAVerifyCode');
    if (codeInp) {
        codeInp.value = '';
        codeInp.focus();
    }
    toast('已生成新的 2FA 密钥 🛡️');
}

function copy2FASecret() {
    if (!current2FASecret) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(current2FASecret).then(() => toast('密钥已复制')).catch(() => toast('请手动长按复制密钥'));
    } else {
        toast('请手动长按复制密钥');
    }
}

document.getElementById('twoFAEnableForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const codeEl = document.getElementById('twoFAVerifyCode');
    const code = codeEl.value.trim();
    if (!/^[0-9]{6}$/.test(code)) {
        candyWarn(codeEl, '请输入 6 位数字验证码哦～');
        return;
    }
    const res = await fetch('/api/auth/2fa/enable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret: current2FASecret, code }),
    });
    const d = await res.json();
    if (d.ok) {
        document.getElementById('twoFAVerifyCode').value = '';
        current2FASecret = '';
        const card = document.getElementById('twoFASecretCard');
        if (card) card.classList.add('hidden');
        render2FAState(true);
        toast('2FA 两步验证已开启 🛡️');
    } else {
        toast(d.error || '开启失败');
    }
});

document.getElementById('twoFADisableForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pwdEl = document.getElementById('twoFADisablePwd');
    const totpEl = document.getElementById('twoFADisableTOTPCode');
    const password = pwdEl.value;
    const totp_code = totpEl ? totpEl.value.trim() : '';
    if (!password) {
        candyWarn(pwdEl, '请输入当前登录密码哦～');
        return;
    }
    if (!/^[0-9]{6}$/.test(totp_code)) {
        candyWarn(totpEl, '请输入 6 位动态验证码哦～');
        return;
    }
    const res = await fetch('/api/auth/2fa/disable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, totp_code }),
    });
    const d = await res.json();
    if (d.ok) {
        pwdEl.value = '';
        if (totpEl) totpEl.value = '';
        render2FAState(false);
        toast('2FA 验证已关闭');
    } else {
        toast(d.error || '关闭失败');
    }
});


// ---------- Account Management Modal ----------
let editingIconAccId = null;

function getActiveAccIconSelection() {
    if (editingIconAccId) {
        const target = accountsList.find(a => a.id === editingIconAccId);
        return target ? (target.icon || '💳') : '💳';
    }
    const inp = document.getElementById('accIcon');
    return inp ? inp.value : '💳';
}

function openAccIconPickerForNew() {
    editingIconAccId = null;
    const lbl = document.getElementById('accIconPickerTargetLabel');
    if (lbl) lbl.textContent = '选择新账户图标';
    toggleAccIconPicker(true);
}

function openAccIconPickerForAccount(accId) {
    editingIconAccId = accId;
    const target = accountsList.find(a => a.id === accId);
    const lbl = document.getElementById('accIconPickerTargetLabel');
    if (lbl) lbl.textContent = target ? `更换「${target.name}」的图标` : '更换账户图标';
    toggleAccIconPicker(true);
}

function toggleAccIconPicker(forceState) {
    const panel = document.getElementById('accIconPickerPanel');
    if (!panel) return;
    const shouldShow = typeof forceState === 'boolean' ? forceState : panel.classList.contains('hidden');
    if (shouldShow) {
        renderAccIconPickerGrid();
        panel.classList.remove('hidden');
    } else {
        editingIconAccId = null;
        panel.classList.add('hidden');
    }
}

async function handlePickAccountIcon(icon) {
    if (editingIconAccId) {
        const accId = editingIconAccId;
        const res = await fetch('/api/accounts', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: accId, icon }),
        });
        const d = await res.json();
        if (d.ok) {
            toast('账户图标已更新 ✨');
            editingIconAccId = null;
            const panel = document.getElementById('accIconPickerPanel');
            if (panel) panel.classList.add('hidden');
            await loadAccounts();
            renderAccountManageList();
        } else {
            toast(d.error || '更新失败');
        }
        return;
    }
    const inp = document.getElementById('accIcon');
    if (inp) inp.value = icon;
    const prev = document.getElementById('accIconPreview');
    if (prev) prev.textContent = icon;
    renderAccIconPickerGrid();
}

function renderAccIconPickerGrid() {
    const grid = document.getElementById('accIconGrid');
    const lbl = document.getElementById('accIconCountLabel');
    if (!grid) return;
    if (lbl) lbl.textContent = `图标库（共 ${CATEGORY_ICON_POOL.length} 款）`;
    const curIcon = getActiveAccIconSelection();
    grid.innerHTML = CATEGORY_ICON_POOL.map(ic => {
        const active = curIcon === ic;
        const cls = active
            ? 'w-8 h-8 rounded-xl bg-ocean-500 text-white flex items-center justify-center text-base shadow-sm transition cursor-pointer'
            : 'w-8 h-8 rounded-xl bg-sky-50/70 dark:bg-slate-800 hover:bg-sky-100 dark:hover:bg-slate-700 flex items-center justify-center text-base transition cursor-pointer';
        return `<button type="button" data-icon="${escapeHTML(ic)}" onclick="handlePickAccountIcon(this.dataset.icon)" class="${cls}" title="${escapeHTML(ic)}">${escapeHTML(ic)}</button>`;
    }).join('');
}

function openAccountModal() {
    openMenuManagerModal('accounts');
}

function renderAccountManageList() {
    const box = document.getElementById('accountManageList');
    if (!box) return;
    if (!accountsList.length) {
        box.innerHTML = `<div class="text-center py-4 text-xs text-slate-400">暂无账户，请在上方添加</div>`;
        return;
    }
    box.innerHTML = accountsList.map(a => `
        <div class="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-sky-50/60 dark:bg-slate-800/60 border border-sky-100 dark:border-sky-800">
            <div class="flex items-center gap-2.5 min-w-0">
                <div class="min-w-0">
                    <div class="text-sm font-bold text-slate-800 dark:text-sky-100 truncate">${escapeHTML(a.name)}</div>
                </div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
                <button type="button" onclick="deleteAccount(${a.id})" class="px-2.5 py-1 rounded-xl bg-rose-50 dark:bg-rose-900/30 text-rose-600 dark:text-rose-400 text-xs font-bold hover:bg-coral-500 hover:text-white transition">删除</button>
            </div>
        </div>
    `).join('');
}

document.getElementById('accountForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const nameEl = document.getElementById('accName');
    const name = nameEl.value.trim();
    const icon = (document.getElementById('accIcon').value || '').trim();
    const initial_balance = 0;
    if (!name) {
        candyWarn(nameEl, '请输入账户名称哦～');
        return;
    }
    const res = await fetch('/api/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, icon, initial_balance }),
    });
    const d = await res.json();
    if (d.ok) {
        document.getElementById('accName').value = '';
            toggleAccIconPicker(false);
        toast('账户已添加 💳');
        await loadAccounts();
        renderAccountManageList();
    } else {
        toast(d.error || '添加失败');
    }
});

async function deleteAccount(id) {
    const target = accountsList.find(a => a.id === id);
    const label = target ? `「${target.name}」` : '该账户';
    const ok = await candyConfirm(`确定要删除账户${label}吗？`, {
        title: '删除账户',
        okText: '确认删除',
        cancelText: '再想想',
    });
    if (!ok) return;
    const res = await fetch('/api/accounts?id=' + id, { method: 'DELETE' });
    const d = await res.json();
    if (d.ok) {
        toast('账户已删除');
        await loadAccounts();
        renderAccountManageList();
    } else {
        toast(d.error || '删除失败');
    }
}


['inlineTxDate', 'txDate'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    ['change', 'blur'].forEach(evt => {
        el.addEventListener(evt, () => {
            if (el.value.trim() !== '') {
                el.value = toDatetimeLocal(el.value);
            }
        });
    });
});

// Init
if (document.getElementById('monthFilter')) document.getElementById('monthFilter').value = activeMonth;
initTheme();
initBackgroundBubbles();
checkAuth().catch((err) => {
    console.error('checkAuth error:', err);
    const authEl = document.getElementById('authScreen');
    if (authEl) authEl.classList.remove('hidden');
});


// ---------- Expense Summary View (支出总计) ----------
async function openExpenseSummaryInline() {
    syncAllMonthControls(statsMonth);
    await loadExpenseSummaryStats();
}

async function loadExpenseSummaryStats() {
    const res = await fetch('/api/category-stats?type=expense&month=' + encodeURIComponent(statsMonth));
    if (!res.ok) return;
    const data = await res.json();
    renderExpenseSummaryView(data);
}

function renderExpenseSummaryView(data) {
    const expCats = getCatsByType('expense');
    const apiItems = (data && data.items) || [];

    const mergedMap = new Map();
    expCats.forEach(c => {
        mergedMap.set(c.name, { name: c.name, icon: c.icon || '🏷️', amount: 0, count: 0 });
    });
    apiItems.forEach(it => {
        if (mergedMap.has(it.category)) {
            const cur = mergedMap.get(it.category);
            cur.amount = Number(it.amount || 0);
            cur.count = Number(it.count || 0);
        } else {
            mergedMap.set(it.category, {
                name: it.category,
                icon: '🏷️',
                amount: Number(it.amount || 0),
                count: Number(it.count || 0),
            });
        }
    });

    const rows = Array.from(mergedMap.values());
    const totalExpense = Math.round(rows.reduce((s, r) => s + r.amount, 0) * 100) / 100;
    const totalCount = rows.reduce((s, r) => s + r.count, 0);

    const topExpEl = document.getElementById('summaryTotalExpenseTop');
    if (topExpEl) topExpEl.textContent = fmtMoney(totalExpense);

    const countHint = document.getElementById('expSummaryCountHint');
    if (countHint) countHint.textContent = `共 ${totalCount} 笔支出`;

    const reportBox = document.getElementById('expCategoryReportCards');
    if (reportBox) {
        if (!rows.length) {
            reportBox.innerHTML = `<div class="col-span-full text-center py-4 text-xs text-slate-400">暂无支出分类 🫧</div>`;
        } else {
            reportBox.innerHTML = rows.map(r => {
                const amt = Math.round(Number(r.amount || 0) * 100) / 100;
                const pct = totalExpense > 0 ? ((amt / totalExpense) * 100).toFixed(1) : '0.0';
                return `
                <div class="p-4 rounded-2xl bg-rose-50/60 dark:bg-slate-800/80 border border-rose-200/80 dark:border-rose-900/60 space-y-2">
                    <div class="flex items-center justify-between gap-2">
                        <span class="font-bold text-sm text-slate-800 dark:text-sky-100">${escapeHTML(r.name)}</span>
                        <span class="px-2 py-0.5 rounded-full bg-white/90 dark:bg-slate-900/80 border border-rose-200/80 dark:border-rose-800/70 font-mono text-[11px] font-bold text-rose-600 dark:text-rose-400">${pct}%</span>
                    </div>
                    <div class="flex items-baseline justify-between gap-2 pt-0.5">
                        <span class="text-[11px] text-slate-400">当月支出（${Number(r.count || 0)} 笔）</span>
                        <span class="font-mono text-sm font-bold text-rose-600 dark:text-rose-400">${fmtMoney(amt)}</span>
                    </div>
                </div>`;
            }).join('');
        }
    }

    const formulaEl = document.getElementById('expSummaryFormula');
    if (!formulaEl) return;
    if (!rows.length) {
        formulaEl.innerHTML = `<span class="text-xs text-slate-400">暂无数据</span>`;
    } else {
        const parts = rows.map(r => `
            <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white/90 dark:bg-slate-900/80 border border-rose-200 dark:border-rose-900/60 text-xs sm:text-sm">
                <span>${escapeHTML(r.name)}</span>
                <span class="font-mono text-rose-600 dark:text-rose-400">${fmtMoney(r.amount)}</span>
            </span>
        `).join('<span class="text-slate-400 font-bold">+</span>');
        formulaEl.innerHTML = parts + `
            <span class="text-slate-400 font-bold">=</span>
            <span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-rose-100/90 dark:bg-rose-900/50 border border-rose-300/80 dark:border-rose-700/70 text-rose-600 dark:text-rose-200">
                <span class="text-xs">合计</span>
                <span class="font-mono text-sm sm:text-base font-bold">${fmtMoney(totalExpense)}</span>
            </span>`;
    }
}





// ---------- Inline Entry View (非弹窗，像总计界面一样直接记收入/支出) ----------
let inlineEntryOriginView = 'tx';

function scrollToPageTop() {
    try {
        window.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
    } catch (_) {
        window.scrollTo(0, 0);
    }
    if (document.documentElement) document.documentElement.scrollTop = 0;
    if (document.body) document.body.scrollTop = 0;
}

function switchToTxTypeView(targetType) {
    const normType = (targetType === 'income' || targetType === 'expense' || targetType === '') ? targetType : 'income';
    activeType = normType;

    document.querySelectorAll('.type-tab').forEach(b => {
        b.className = 'type-tab px-4 py-1.5 rounded-full text-xs sm:text-sm font-bold bg-sky-50 dark:bg-slate-800 text-slate-600 dark:text-sky-200 hover:bg-sky-100 transition';
    });
    const activeColor = normType === 'expense' ? 'bg-coral-500' : normType === 'income' ? 'bg-mint-500' : 'bg-ocean-500';
    const targetTab = document.querySelector(`.type-tab[data-type="${normType}"]`);
    if (targetTab) {
        targetTab.className = `type-tab px-4 py-1.5 rounded-full text-xs sm:text-sm font-bold ${activeColor} text-white shadow-sm transition`;
    }

    const logsView = document.getElementById('logsView');
    if (logsView) logsView.classList.add('hidden');
    setMainTopCardsHidden(false);
    const inlineEntryView = document.getElementById('inlineEntryView');
    if (inlineEntryView) inlineEntryView.classList.add('hidden');
    const todaySummaryView = document.getElementById('todaySummaryView');
    if (todaySummaryView) todaySummaryView.classList.add('hidden');
    const totalSummaryView = document.getElementById('totalSummaryView');
    if (totalSummaryView) totalSummaryView.classList.add('hidden');
    const expenseSummaryView = document.getElementById('expenseSummaryView');
    if (expenseSummaryView) expenseSummaryView.classList.add('hidden');

    const txListView = document.getElementById('txListView');
    const catFilterBar = document.getElementById('categoryFilterBar');
    const txRightFilters = document.getElementById('txRightFilters');
    if (txListView) txListView.classList.remove('hidden');
    if (catFilterBar) catFilterBar.classList.remove('hidden');
    if (txRightFilters) txRightFilters.classList.remove('hidden');

    activeCategory = '全部';
    currentPage = 1;
    const accFilterEl = document.getElementById('accountFilter');
    if (accFilterEl) accFilterEl.value = '0';
    const searchEl = document.getElementById('searchInput');
    if (searchEl) searchEl.value = '';
    renderCategoryFilterBar();
    loadTransactions();
}

function openInlineEntry(defaultType = 'income') {
    const logsView = document.getElementById('logsView');
    const todaySummaryView = document.getElementById('todaySummaryView');
    const totalSummaryView = document.getElementById('totalSummaryView');
    if (logsView && !logsView.classList.contains('hidden')) {
        inlineEntryOriginView = 'logs';
    } else if ((todaySummaryView && !todaySummaryView.classList.contains('hidden')) || (totalSummaryView && !totalSummaryView.classList.contains('hidden'))) {
        inlineEntryOriginView = 'summary';
    } else {
        inlineEntryOriginView = 'tx';
    }

    resetTxQueryDateSilent();
    resetSummaryDatesToNow();
    if (logsView) logsView.classList.add('hidden');
    setMainTopCardsHidden(false);
    const txListView = document.getElementById('txListView');
    const expenseSummaryView = document.getElementById('expenseSummaryView');
    const inlineEntryView = document.getElementById('inlineEntryView');
    const catFilterBar = document.getElementById('categoryFilterBar');
    const txRightFilters = document.getElementById('txRightFilters');

    if (txListView) txListView.classList.add('hidden');
    if (todaySummaryView) todaySummaryView.classList.add('hidden');
    if (totalSummaryView) totalSummaryView.classList.add('hidden');
    if (expenseSummaryView) expenseSummaryView.classList.add('hidden');
    if (catFilterBar) catFilterBar.classList.add('hidden');
    if (txRightFilters) txRightFilters.classList.add('hidden');
    if (inlineEntryView) inlineEntryView.classList.remove('hidden');

    document.querySelectorAll('.type-tab').forEach(b => {
        b.className = 'type-tab px-4 py-1.5 rounded-full text-xs sm:text-sm font-bold bg-sky-50 dark:bg-slate-800 text-slate-600 dark:text-sky-200 hover:bg-sky-100 transition';
    });

    setInlineEntryType(defaultType);
    resetInlineEntryForm();
    setTimeout(() => document.getElementById('inlineTxAmount').focus(), 50);
}

function exitInlineEntryView(preferredType) {
    const inlineEntryView = document.getElementById('inlineEntryView');
    if (inlineEntryView) inlineEntryView.classList.add('hidden');

    // 保存成功后：按所记类型回到收入界面或支出界面，并自动返回页面顶部
    if (preferredType === 'income' || preferredType === 'expense') {
        switchToTxTypeView(preferredType);
        scrollToPageTop();
        return;
    }

    // 取消（未保存）：保持在进入记账前所在的界面
    if (inlineEntryOriginView === 'logs') {
        const logsView = document.getElementById('logsView');
        const txListView = document.getElementById('txListView');
        const todaySummaryView = document.getElementById('todaySummaryView');
        const totalSummaryView = document.getElementById('totalSummaryView');
        const catFilterBar = document.getElementById('categoryFilterBar');
        const txRightFilters = document.getElementById('txRightFilters');
        if (txListView) txListView.classList.add('hidden');
        if (todaySummaryView) todaySummaryView.classList.add('hidden');
        if (totalSummaryView) totalSummaryView.classList.add('hidden');
        if (catFilterBar) catFilterBar.classList.add('hidden');
        if (txRightFilters) txRightFilters.classList.add('hidden');
        setMainTopCardsHidden(true);
        if (logsView) logsView.classList.remove('hidden');
        if (typeof loadOperationLogs === 'function') loadOperationLogs();
        return;
    }

    if (inlineEntryOriginView === 'summary') {
        activeType = 'summary';
        document.querySelectorAll('.type-tab').forEach(b => {
            b.className = 'type-tab px-4 py-1.5 rounded-full text-xs sm:text-sm font-bold bg-sky-50 dark:bg-slate-800 text-slate-600 dark:text-sky-200 hover:bg-sky-100 transition';
        });
        const sumTab = document.querySelector('.type-tab[data-type="summary"]');
        if (sumTab) {
            sumTab.className = 'type-tab px-4 py-1.5 rounded-full text-xs sm:text-sm font-bold bg-ocean-500 text-white shadow-sm transition';
        }
        const txListView = document.getElementById('txListView');
        const catFilterBar = document.getElementById('categoryFilterBar');
        const txRightFilters = document.getElementById('txRightFilters');
        if (txListView) txListView.classList.add('hidden');
        if (catFilterBar) catFilterBar.classList.add('hidden');
        if (txRightFilters) txRightFilters.classList.add('hidden');
        setMainTopCardsHidden(false);
        if (typeof switchSummarySubTab === 'function') {
            switchSummarySubTab(summarySubTab || 'today');
        } else {
            const totalSummaryView = document.getElementById('totalSummaryView');
            if (totalSummaryView) totalSummaryView.classList.remove('hidden');
            openSummaryInline();
        }
        return;
    }

    const fallbackType = (activeType === 'income' || activeType === 'expense' || activeType === '') ? activeType : 'income';
    switchToTxTypeView(fallbackType);
}

function setInlineEntryType(type) {
    document.getElementById('inlineTxType').value = type;
    const btnInc = document.getElementById('inlineBtnIncome');
    const btnExp = document.getElementById('inlineBtnExpense');
    const grid = document.getElementById('inlineAmountGrid');
    const costWrap = document.getElementById('inlineCostWrap');
    const extraWrap = document.getElementById('inlineExtraWrap');
    const custWrap = document.getElementById('inlineCustomerWrap');
    const submitBtn = document.getElementById('inlineTxSubmitBtn');

    if (type === 'income') {
        btnInc.className = 'px-4 py-1.5 rounded-xl text-xs sm:text-sm font-bold bg-mint-500 text-white shadow-sm transition';
        btnExp.className = 'px-4 py-1.5 rounded-xl text-xs sm:text-sm font-bold text-slate-500 dark:text-sky-300 transition';
        if (grid) { grid.classList.remove('sm:grid-cols-1'); grid.classList.add('sm:grid-cols-3'); }
        if (costWrap) costWrap.classList.remove('hidden');
        if (extraWrap) extraWrap.classList.remove('hidden');
        if (custWrap) custWrap.classList.remove('hidden');
        if (submitBtn) {
            submitBtn.className = 'px-4 py-1.5 rounded-xl bg-mint-500 hover:bg-mint-400 text-white font-bold text-xs transition';
            submitBtn.textContent = '保存收入';
        }
    } else {
        btnExp.className = 'px-4 py-1.5 rounded-xl text-xs sm:text-sm font-bold bg-coral-500 text-white shadow-sm transition';
        btnInc.className = 'px-4 py-1.5 rounded-xl text-xs sm:text-sm font-bold text-slate-500 dark:text-sky-300 transition';
        if (grid) { grid.classList.remove('sm:grid-cols-3'); grid.classList.add('sm:grid-cols-1'); }
        if (costWrap) costWrap.classList.add('hidden');
        if (extraWrap) extraWrap.classList.add('hidden');
        if (custWrap) custWrap.classList.add('hidden');
        if (submitBtn) {
            submitBtn.className = 'px-4 py-1.5 rounded-xl bg-coral-500 hover:bg-coral-400 text-white font-bold text-xs shadow-sm transition';
            submitBtn.textContent = '保存支出';
        }
    }

    document.getElementById('inlineTxCategory').value = '';
    renderInlineQuickCats(type);
}

function renderInlineQuickCats(type) {
    const cats = getCatsByType(type);
    const cur = document.getElementById('inlineTxCategory').value;
    const isInc = type === 'income';
    document.getElementById('inlineQuickCats').innerHTML = cats.map(c => {
        const sel = cur === c.name;
        const cls = sel
            ? (isInc
                ? 'px-3.5 py-1.5 rounded-full bg-mint-500 text-white border border-mint-500 text-xs font-bold shadow-sm transition'
                : 'px-3.5 py-1.5 rounded-full bg-coral-500 text-white border border-coral-500 text-xs font-bold shadow-sm transition')
            : 'px-3.5 py-1.5 rounded-full bg-sky-50 dark:bg-slate-800 border border-sky-200 dark:border-sky-700 text-xs font-bold text-sky-700 dark:text-sky-200 hover:border-ocean-400 transition';
        return `<button type="button" data-cat="${escapeHTML(c.name)}" onclick="selectInlineCategory(this.dataset.cat)" class="${cls}">${escapeHTML(c.name)}</button>`;
    }).join('');
}

function selectInlineCategory(name) {
    document.getElementById('inlineTxCategory').value = name;
    renderInlineQuickCats(document.getElementById('inlineTxType').value);
}

function resetInlineEntryForm() {
    clearValidationBoxHints();
    document.getElementById('inlineTxAmount').value = '';
    document.getElementById('inlineTxCost').value = '';
    document.getElementById('inlineTxExtra').value = '';
    document.getElementById('inlineTxDate').value = nowForDatetimeLocal();
    document.getElementById('inlineTxRemark').value = '';
    document.getElementById('inlineTxCustomerName').value = '';
    document.getElementById('inlineTxCustomerPhone').value = '';
    document.getElementById('inlineTxCustomerAddress').value = '';
}

let isSubmittingInlineTx = false;
document.getElementById('inlineTxForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSubmittingInlineTx) return;
    const txType = document.getElementById('inlineTxType').value || 'income';
    const isInc = txType === 'income';
    const amtEl = document.getElementById('inlineTxAmount');
    const amountVal = parseFloat(amtEl.value);
    if (!amtEl.value.trim() || isNaN(amountVal) || amountVal <= 0) {
        candyWarn(amtEl, '请输入大于 0 的金额哦～');
        return;
    }
    const category = document.getElementById('inlineTxCategory').value.trim();
    if (!category) {
        toast('还没选择分类哦~ 🫧', 'warn');
        const catBox = document.getElementById('inlineQuickCats');
        if (catBox) {
            catBox.querySelectorAll('button').forEach(b => {
                b.classList.remove('cat-pill-missing-hint');
                void b.offsetWidth;
                b.classList.add('cat-pill-missing-hint');
            });
        }
        return;
    }
    const accEl = document.getElementById('inlineTxAccount');
    if (!accEl.value) {
        candyWarn(accEl, '请选择一个账户哦～');
        return;
    }
    const dateEl = document.getElementById('inlineTxDate');
    if (!dateEl.value.trim()) {
        candyWarn(dateEl, '请填写日期哦～');
        return;
    }
    const payload = {
        id: 0,
        type: txType,
        amount: amountVal,
        cost: isInc ? (parseFloat(document.getElementById('inlineTxCost').value) || 0) : 0,
        extra_amount: isInc ? (parseFloat(document.getElementById('inlineTxExtra').value) || 0) : 0,
        category,
        account_id: Number(document.getElementById('inlineTxAccount').value),
        tx_date: fromDatetimeLocal(document.getElementById('inlineTxDate').value),
        remark: document.getElementById('inlineTxRemark').value.trim(),
        customer_name: isInc ? document.getElementById('inlineTxCustomerName').value.trim() : '',
        customer_phone: isInc ? document.getElementById('inlineTxCustomerPhone').value.trim() : '',
        customer_address: isInc ? document.getElementById('inlineTxCustomerAddress').value.trim() : '',
    };
    const submitBtn = document.getElementById('inlineTxSubmitBtn');
    isSubmittingInlineTx = true;
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.classList.add('opacity-60', 'cursor-not-allowed');
    }
    try {
        const res = await fetch('/api/transactions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        const d = await res.json();
        if (d.ok) {
            if (document.activeElement && typeof document.activeElement.blur === 'function') {
                document.activeElement.blur();
            }
            toast(isInc ? '收入已保存 ~' : '支出已保存 ~');
            resetInlineEntryForm();
            await loadCategories();
            await loadAccounts();
            await loadOverview();
            exitInlineEntryView(isInc ? 'income' : 'expense');
            setTimeout(scrollToPageTop, 80);
            setTimeout(scrollToPageTop, 260);
        } else {
            toast(d.error || '保存失败');
        }
    } catch (err) {
        toast('网络异常，请稍后重试', 'error');
    } finally {
        isSubmittingInlineTx = false;
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.classList.remove('opacity-60', 'cursor-not-allowed');
        }
    }
});


function escapeLogHtml(v) {
    return String(v || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function getMainTopCards() {
    const mainEl = document.querySelector('#mainApp main');
    if (!mainEl) return [];
    const sec1 = mainEl.children[1];
    const topBar = sec1 ? sec1.children[0] : null;
    return [topBar].filter(Boolean);
}

function setMainTopCardsHidden(hidden) {
    getMainTopCards().forEach(el => {
        if (hidden) el.classList.add('hidden');
        else el.classList.remove('hidden');
    });
}

async function toggleLogsPanel(forceShow) {
    const logsView = document.getElementById('logsView');
    if (!logsView) return;
    const isOpen = !logsView.classList.contains('hidden');
    const show = typeof forceShow === 'boolean' ? forceShow : !isOpen;
    if (show) {
        resetTxQueryDateSilent();
        resetSummaryDatesToNow();
        setMainTopCardsHidden(true);
        const txListView = document.getElementById('txListView');
        const todaySummaryView = document.getElementById('todaySummaryView');
        const totalSummaryView = document.getElementById('totalSummaryView');
        const expenseSummaryView = document.getElementById('expenseSummaryView');
        const inlineEntryView = document.getElementById('inlineEntryView');
        if (txListView) txListView.classList.add('hidden');
        if (todaySummaryView) todaySummaryView.classList.add('hidden');
        if (totalSummaryView) totalSummaryView.classList.add('hidden');
        if (expenseSummaryView) expenseSummaryView.classList.add('hidden');
        if (inlineEntryView) inlineEntryView.classList.add('hidden');
        logsView.classList.remove('hidden');
        await loadOperationLogs();
    } else {
        exitLogsView();
    }
}

function exitLogsView() {
    const logsView = document.getElementById('logsView');
    if (logsView) logsView.classList.add('hidden');
    setMainTopCardsHidden(false);
    const fallbackType = (activeType === 'income' || activeType === 'expense' || activeType === '') ? activeType : 'income';
    const targetTab = document.querySelector(`.type-tab[data-type="${fallbackType}"]`) || document.querySelector('.type-tab');
    if (targetTab) {
        targetTab.click();
    } else {
        const txListView = document.getElementById('txListView');
        if (txListView) txListView.classList.remove('hidden');
        if (typeof loadTransactions === 'function') loadTransactions();
    }
}

function formatSimpleLogText(it) {
    const act = (it && it.action) || '';
    const sum = (it && it.summary) || '';
    if (act === '新增收入记账' || sum === '收入记了一笔') return '收入记了一笔';
    if (act === '新增支出记账' || sum === '支出记了一笔') return '支出记了一笔';
    if (act === '修改记账' || sum === '更改了账单一笔' || sum === '编辑了一笔') return '编辑了一笔';
    if (act === '删除记账' || sum === '删除了一笔') return '删除了一笔';
    if (sum) return sum;
    if (act) return act;
    return '操作记录';
}

async function loadOperationLogs() {
    const tbody = document.getElementById('logsTableBody');
    if (!tbody) return;
    const q = (document.getElementById('logSearchInput')?.value || '').trim();
    const params = new URLSearchParams({ limit: '200', _t: String(Date.now()) });
    if (q) params.set('q', q);
    try {
        const res = await fetch('/api/logs?' + params.toString(), { cache: 'no-store', headers: { 'Cache-Control': 'no-cache' } });
        if (res.status === 401) {
            if (typeof checkAuth === 'function') checkAuth();
            return;
        }
        const d = await res.json();
        if (!res.ok || d.error) {
            tbody.innerHTML = `<tr><td colspan="3" class="py-6 text-center text-rose-500">${escapeLogHtml(d.error || ('加载失败 (' + res.status + ')'))}</td></tr>`;
            return;
        }
        const items = Array.isArray(d.items) ? d.items : [];
        if (!items.length) {
            tbody.innerHTML = '<tr><td colspan="3" class="py-6 text-center text-slate-400">暂无操作日志</td></tr>';
            return;
        }
        tbody.innerHTML = items.map(it => `
            <tr class="hover:bg-sky-50/40 dark:hover:bg-slate-800/40">
                <td class="py-2 px-3 font-mono whitespace-nowrap font-bold text-sky-700 dark:text-sky-300">${escapeLogHtml(it.log_id || '')}</td>
                <td class="py-2 px-3 font-mono whitespace-nowrap text-slate-500 dark:text-sky-300">${escapeLogHtml(it.created_at || '')}</td>
                <td class="py-2 px-3 text-slate-700 dark:text-sky-100">${escapeLogHtml(formatSimpleLogText(it))}</td>
            </tr>
        `).join('');
    } catch (e) {
        tbody.innerHTML = '<tr><td colspan="3" class="py-6 text-center text-rose-500">加载日志失败，请确认已用最新源码重新运行</td></tr>';
    }
}

// ---------- 会话过期自动退出监控 ----------
let sessionExpireTimer = null;
let sessionExpireHandling = false;

function scheduleSessionAutoLogout(remainingSeconds) {
    if (sessionExpireTimer) {
        clearTimeout(sessionExpireTimer);
        sessionExpireTimer = null;
    }
    const ms = Math.max(1000, Number(remainingSeconds || 0) * 1000 + 500);
    sessionExpireTimer = setTimeout(() => {
        handleSessionExpiredForceLogout();
    }, ms);
}

async function handleSessionExpiredForceLogout() {
    if (sessionExpireHandling) return;
    const mainEl = document.getElementById('mainApp');
    if (!mainEl || mainEl.classList.contains('hidden')) return;
    sessionExpireHandling = true;
    try {
        ['sysSettingsModal', 'txModal', 'menuManagerModal', 'iconPickerModal'].forEach(id => {
            const m = document.getElementById(id);
            if (m) m.classList.add('hidden');
        });
        await checkAuth();
        toast('会话已过期，已自动退出登录', 'warn');
    } finally {
        sessionExpireHandling = false;
    }
}

(function installSession401Interceptor() {
    const origFetch = window.fetch.bind(window);
    window.fetch = async (...args) => {
        const res = await origFetch(...args);
        const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
        if (res.status === 401 && url.includes('/api/') && !url.includes('/api/auth/login') && !url.includes('/api/auth/status')) {
            handleSessionExpiredForceLogout();
        }
        return res;
    };
})();
