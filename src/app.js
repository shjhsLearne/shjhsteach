const API_URL = "__GAS_API_URL_PLACEHOLDER__";
const RECAPTCHA_SITE_KEY = "__RECAPTCHA_SITE_KEY_PLACEHOLDER__";
const CACHE_KEY = "shjhs_bm_cache_v1";
const POLL_INTERVAL_MS = 5000; // 靜默自動更新間隔（毫秒），15000 = 15 秒
const DEFAULT_CATEGORY_COLOR = "#d0c3f1";
const CATEGORY_COLORS = [
  { name: "薰衣草紫", hex: "#d0c3f1" },
  { name: "晴空藍", hex: "#bae6fd" },
  { name: "薄荷綠", hex: "#bbf7d0" },
  { name: "奶油黃", hex: "#fef08a" },
  { name: "珊瑚粉", hex: "#fecdd3" },
  { name: "蜜桃橘", hex: "#fed7aa" },
  { name: "青草綠", hex: "#d9f99d" },
  { name: "湖水青", hex: "#99f6e4" },
  { name: "櫻花粉紫", hex: "#f5d0fe" },
  { name: "暖霧灰", hex: "#e4e4e7" }
];

const SEARCH_PARAMS = new URLSearchParams(window.location.search);
const FORCE_PUBLIC_VIEW = SEARCH_PARAMS.get('view') === 'public';
const IS_PLATFORM_ROUTE = /\/platform\/?$/i.test(window.location.pathname) || /\/platform\/?$/i.test(window.location.hash) || SEARCH_PARAMS.has('platform');
let siteSettings = {}, allBookmarks = [], allCategories = [];
let currentCategory = '全部', authUser = null, draggedBookmarkIndex = null;
let collapsedCategories = new Set(), unlockedCategories = new Set();
let errorToastTimer = null, isDataLoaded = false, isFetching = false, activeModalId = null, lastTriggerEl = null, platformPrompted = false, recaptchaWidgetId = null;
let lastDataSignature = '';

function normalizeColor(val) {
  const c = String(val || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(c) ? c.toLowerCase() : DEFAULT_CATEGORY_COLOR;
}

function renderColorPicker(containerId, inputId, selectedHex) {
  const container = document.getElementById(containerId);
  const input = document.getElementById(inputId);
  if (!container || !input) return;
  const activeHex = normalizeColor(selectedHex);
  input.value = activeHex;
  container.innerHTML = CATEGORY_COLORS.map(c => {
    const isSelected = c.hex.toLowerCase() === activeHex;
    return `
      <button type="button" role="radio" aria-checked="${String(isSelected)}" aria-label="${c.name} (${c.hex})" title="${c.name}"
        onclick="renderColorPicker('${containerId}', '${inputId}', '${c.hex}')"
        style="background-color:${c.hex};"
        class="w-9 h-9 rounded-full border-2 border-[#18181b] flex items-center justify-center transition cursor-pointer ${isSelected ? 'ring-2 ring-offset-2 ring-[#18181b] scale-110' : 'hover:scale-105'}">
        ${isSelected ? '<i class="fa-solid fa-check text-[#18181b] text-xs" aria-hidden="true"></i>' : ''}
      </button>`;
  }).join('');
}

function isDesktopPointer() {
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

function updateCategoryScrollButtons() {
  const bar = document.getElementById('categoryBar');
  const leftBtn = document.getElementById('catScrollLeftBtn');
  const rightBtn = document.getElementById('catScrollRightBtn');
  if (!bar || !leftBtn || !rightBtn) return;

  const isOverflowing = bar.scrollWidth > bar.clientWidth + 2;
  const showBtns = isDesktopPointer() && isOverflowing;

  leftBtn.classList.toggle('hidden', !showBtns);
  leftBtn.classList.toggle('inline-flex', showBtns);
  rightBtn.classList.toggle('hidden', !showBtns);
  rightBtn.classList.toggle('inline-flex', showBtns);

  if (showBtns) {
    bar.classList.remove('sm:justify-center');
    leftBtn.disabled = bar.scrollLeft <= 2;
    rightBtn.disabled = bar.scrollLeft + bar.clientWidth >= bar.scrollWidth - 2;
  } else {
    bar.classList.toggle('sm:justify-center', !isOverflowing);
  }
}

function scrollCategoryBar(dir) {
  const bar = document.getElementById('categoryBar');
  if (!bar) return;
  const step = Math.max(180, Math.floor(bar.clientWidth * 0.7));
  bar.scrollBy({ left: dir * step, behavior: 'smooth' });
}

window.addEventListener('resize', () => {
  updateCategoryScrollButtons();
});

function sanitizeRecaptchaFrames() {
  document.querySelectorAll('iframe[title*="reCAPTCHA"], iframe[src*="recaptcha"]').forEach((iframe) => {
    const r = iframe.getAttribute('role');
    if (r === 'presentation' || r === 'none') iframe.removeAttribute('role');
  });
}

const recaptchaObserver = new MutationObserver(() => sanitizeRecaptchaFrames());
recaptchaObserver.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['role'] });

window.onRecaptchaScriptLoad = function() {
  const mount = document.getElementById('recaptchaMount');
  if (mount && recaptchaWidgetId === null && typeof grecaptcha !== 'undefined') {
    recaptchaWidgetId = grecaptcha.render(mount, {
      sitekey: RECAPTCHA_SITE_KEY,
      callback: onRecaptchaSuccess,
      size: 'invisible'
    });
  }
  sanitizeRecaptchaFrames();
};

function ensureRecaptchaLoaded() {
  if (document.getElementById('google-recaptcha-sdk')) return;
  const script = document.createElement('script');
  script.id = 'google-recaptcha-sdk';
  script.src = 'https://www.google.com/recaptcha/api.js?onload=onRecaptchaScriptLoad&render=explicit';
  script.async = true;
  script.defer = true;
  document.head.appendChild(script);
}

function hideSkeleton() {
  const sk = document.getElementById('skeletonList');
  if (sk) sk.classList.add('hidden');
}

function clearLocalCache() {
  try {
    localStorage.removeItem(CACHE_KEY);
  } catch {}
  lastDataSignature = '';
}

function getDefaultCategoryName() {
  return allCategories[0]?.name || '';
}

function buildDataSignature(settings, categories, data) {
  return JSON.stringify({
    settings: settings || {},
    categories: categories || [],
    data: data || []
  });
}

function applyCachedPayload(cached) {
  if (!cached || !Array.isArray(cached.data)) return false;
  if (cached.settings && typeof cached.settings === 'object') {
    siteSettings = cached.settings;
    applySiteSettings();
  }
  allBookmarks = cached.data.map(b => Object.assign({}, b, { hidden: b.hidden === true }));
  const catMap = new Map();
  (cached.categories || []).forEach(c => {
    if (typeof c === 'string' && c.trim()) {
      const name = c.trim();
      catMap.set(name, { name, hidden: false, isProtected: false, password: '', color: DEFAULT_CATEGORY_COLOR });
    } else if (c && c.name) {
      catMap.set(c.name, { name: c.name, hidden: c.hidden === true, isProtected: c.isProtected === true, password: c.password || '', color: normalizeColor(c.color) });
    }
  });
  allBookmarks.forEach(b => {
    if (b.category && !catMap.has(b.category)) {
      catMap.set(b.category, { name: b.category, hidden: false, isProtected: false, password: '', color: DEFAULT_CATEGORY_COLOR });
    }
  });
  allCategories = Array.from(catMap.values());
  lastDataSignature = buildDataSignature(cached.settings, cached.categories, cached.data);
  isDataLoaded = true;
  hideSkeleton();
  populateCategorySelect();
  populateQuickCategorySelect();
  updateAuthUI();
  return true;
}

function loadFromLocalCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return false;
    return applyCachedPayload(JSON.parse(raw));
  } catch {
    return false;
  }
}

async function loadStaticFallbackData() {
  try {
    const res = await fetch('/shjhsteach/data.json', { cache: 'no-cache' });
    if (!res.ok) return false;
    const cached = await res.json();
    if (!cached || cached.status !== 'success') return false;
    return applyCachedPayload(cached);
  } catch {
    return false;
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  if (!FORCE_PUBLIC_VIEW) restoreAuthSession();
  const hasCache = loadFromLocalCache();
  if (!hasCache) {
    updateAuthUI();
    await loadStaticFallbackData();
  }
  fetchBookmarks(false, true);
  setInterval(checkAuthExpiration, 5000);

  // 智慧靜默輪詢：僅在公開頁面、分頁可見、無彈窗且無請求進行中時更新
  setInterval(() => {
    const isLoggedIn = !!(authUser && authUser.username && authUser.password);
    if (isLoggedIn) return;
    if (document.hidden) return;
    if (activeModalId) return;
    if (isFetching) return;
    fetchBookmarks(false, true);
  }, POLL_INTERVAL_MS);
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const errToast = document.getElementById('passwordErrorToast');
    if (errToast && !errToast.classList.contains('hidden')) { hidePasswordError(); return; }
    if (activeModalId) closeModalById(activeModalId);
  }
  if (e.key === 'Tab' && activeModalId) {
    const modal = document.getElementById(activeModalId);
    if (!modal) return;
    const focusables = modal.querySelectorAll('button:not([disabled]), input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
    if (focusables.length === 0) return;
    const first = focusables[0], last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
});

function getBasePageUrl() {
  const cleanPath = window.location.pathname.replace(/\/platform\/?$/i, '').replace(/\/+$/, '');
  return `${window.location.origin}${cleanPath}`;
}

function openModalWithFocus(modalId, triggerEl, focusInputId) {
  lastTriggerEl = triggerEl || document.activeElement;
  activeModalId = modalId;
  const modal = document.getElementById(modalId);
  if (modal) { modal.classList.remove('hidden'); modal.classList.add('flex'); }
  if (focusInputId) setTimeout(() => document.getElementById(focusInputId)?.focus(), 30);
}

function closeModalById(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) { modal.classList.add('hidden'); modal.classList.remove('flex'); }
  if (activeModalId === modalId) activeModalId = null;
  if (lastTriggerEl && typeof lastTriggerEl.focus === 'function') { lastTriggerEl.focus(); lastTriggerEl = null; }
}

function reloadCurrentPage(e) { if (e) e.preventDefault(); window.location.href = getBasePageUrl(); }
function openPublicInNewTab() { window.open(`${getBasePageUrl()}?view=public`, '_blank', 'noopener,noreferrer'); }

function probeProtocol(url, timeoutMs = 2200) {
  return new Promise((resolve) => {
    const controller = new AbortController();
    const timer = setTimeout(() => { controller.abort(); resolve(false); }, timeoutMs);
    fetch(url, { mode: 'no-cors', cache: 'no-store', signal: controller.signal })
      .then(() => { clearTimeout(timer); resolve(true); })
      .catch(() => { clearTimeout(timer); resolve(false); });
  });
}

async function smartResolveUrl(rawInput) {
  let cleaned = String(rawInput || '').trim();
  if (!cleaned) return '';
  if (/^https?:\/\//i.test(cleaned)) return cleaned;
  cleaned = cleaned.replace(/^\/+/, '');
  const hostPart = cleaned.split('/')[0].split(':')[0].toLowerCase();
  const isPrivate = hostPart === 'localhost' || hostPart.endsWith('.local') || /^127\.|^10\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\./.test(hostPart);
  const p1 = isPrivate ? 'http://' : 'https://', p2 = isPrivate ? 'https://' : 'http://';
  if (await probeProtocol(p1 + cleaned)) return p1 + cleaned;
  if (await probeProtocol(p2 + cleaned)) return p2 + cleaned;
  return p1 + cleaned;
}

function getAutoLogoutMs() { const m = parseInt(siteSettings.autoLogoutMinutes, 10); return (isNaN(m) || m < 1 ? 10 : m) * 60000; }
function getErrorSeconds() { const s = parseInt(siteSettings.errorSeconds, 10); return isNaN(s) || s < 1 ? 5 : s; }

function applyThemeMode(val) {
  const isDark = ['dark', '深色'].includes(String(val || 'light').trim().toLowerCase());
  document.body.classList.toggle('theme-dark', isDark);
  const bL = document.getElementById('themeBtnLight'), bD = document.getElementById('themeBtnDark');
  if (bL && bD) {
    bL.setAttribute('aria-pressed', String(!isDark));
    bD.setAttribute('aria-pressed', String(isDark));
    bD.className = isDark ? 'neo-btn neo-primary px-4 py-1.5 rounded-full text-xs font-extrabold cursor-pointer' : 'neo-btn bg-white text-[#18181b] px-4 py-1.5 rounded-full text-xs font-extrabold cursor-pointer';
    bL.className = !isDark ? 'neo-btn neo-primary px-4 py-1.5 rounded-full text-xs font-extrabold cursor-pointer' : 'neo-btn bg-white text-[#18181b] px-4 py-1.5 rounded-full text-xs font-extrabold cursor-pointer';
  }
}

function selectPageTheme(mode) { document.getElementById('setBgTheme').value = mode; siteSettings.bgTheme = mode; applyThemeMode(mode); }

function applySiteSettings() {
  const title = siteSettings.siteTitle || document.title || '';
  const badge = siteSettings.badgeText || '', bio = siteSettings.bioText || '', avatarUrl = siteSettings.avatarUrl || '';
  const initialChar = (title || badge || '').replace(/^@/, '').charAt(0).toUpperCase();
  if (title) document.title = title;
  applyThemeMode(siteSettings.bgTheme);
  document.getElementById('brandLogoText').textContent = title;
  document.getElementById('brandLogoDot').classList.toggle('hidden', !title);
  document.getElementById('publicSiteTitle').textContent = title;
  document.getElementById('publicHandleText').textContent = badge;
  document.getElementById('publicBioText').textContent = bio;

  const pubInit = document.getElementById('publicAvatarInitial'), pubImg = document.getElementById('publicAvatarImg');
  pubInit.textContent = initialChar;
  if (avatarUrl && /\.(png|jpe?g|gif|webp|svg)(\?.*)?$/i.test(avatarUrl)) {
    pubImg.src = avatarUrl; pubImg.alt = `${title || '網站'} 識別圖示`;
    pubImg.classList.remove('hidden'); pubInit.classList.add('hidden');
    pubImg.onerror = () => { pubImg.classList.add('hidden'); pubInit.classList.remove('hidden'); };
  } else { pubImg.classList.add('hidden'); pubInit.classList.remove('hidden'); }

  if (siteSettings.searchPlaceholder) document.getElementById('searchInput').placeholder = siteSettings.searchPlaceholder;
  document.getElementById('passwordErrorMsgText').textContent = siteSettings.passwordErrorText || '您所輸入的密碼錯誤，請再試一次!';
  document.getElementById('emptyStateTitle').textContent = siteSettings.emptyText || '目前還沒有書籤資料';

  document.getElementById('setSiteTitle').value = title;
  document.getElementById('setBadgeText').value = badge;
  document.getElementById('setAvatarUrl').value = avatarUrl;
  document.getElementById('setBioText').value = bio;
  const rawTheme = String(siteSettings.bgTheme || 'light').trim().toLowerCase();
  document.getElementById('setBgTheme').value = ['dark', '深色'].includes(rawTheme) ? 'dark' : 'light';
  document.getElementById('setErrorSeconds').value = siteSettings.errorSeconds || '5';
  document.getElementById('setAutoLogout').value = siteSettings.autoLogoutMinutes || '10';
  document.getElementById('setPasswordErrorText').value = siteSettings.passwordErrorText || '您所輸入的密碼錯誤，請再試一次!';
  syncLivePreview();
}

function syncLivePreviewFromForm() {
  siteSettings.siteTitle = document.getElementById('setSiteTitle').value;
  siteSettings.badgeText = document.getElementById('setBadgeText').value;
  siteSettings.avatarUrl = document.getElementById('setAvatarUrl').value;
  siteSettings.bioText = document.getElementById('setBioText').value;
  document.getElementById('brandLogoText').textContent = siteSettings.siteTitle || '';
  document.getElementById('brandLogoDot').classList.toggle('hidden', !siteSettings.siteTitle);
  syncLivePreview();
}

function syncLivePreview() {
  const title = siteSettings.siteTitle || document.title || '';
  const badge = siteSettings.badgeText || '', bio = siteSettings.bioText || '', avatarUrl = siteSettings.avatarUrl || '';
  const initialChar = (title || badge || '').replace(/^@/, '').charAt(0).toUpperCase();
  document.getElementById('previewSiteTitle').textContent = title;
  document.getElementById('previewHandleText').textContent = badge;
  document.getElementById('previewBioText').textContent = bio;

  const prevInit = document.getElementById('previewAvatarInitial'), prevImg = document.getElementById('previewAvatarImg');
  prevInit.textContent = initialChar;
  if (avatarUrl && /\.(png|jpe?g|gif|webp|svg)(\?.*)?$/i.test(avatarUrl)) {
    prevImg.src = avatarUrl; prevImg.classList.remove('hidden'); prevInit.classList.add('hidden');
  } else { prevImg.classList.add('hidden'); prevInit.classList.remove('hidden'); }

  const linksBox = document.getElementById('previewLinksContainer');
  const visibleCats = allCategories.filter(c => !c.hidden);
  const showHeaders = true;
  const blocks = [];

  visibleCats.forEach(catObj => {
    const items = allBookmarks.filter(b => b.category === catObj.name && !b.hidden);
    if (!catObj.isProtected && items.length === 0) return;
    const catColor = normalizeColor(catObj.color);
    const headerHtml = showHeaders ? `<div class="flex items-center justify-center mb-3"><span style="background-color:${catColor};" class="text-xs sm:text-sm font-black tracking-wider min-w-[140px] px-6 py-1.5 rounded-full border-2 border-[#18181b] shadow-[2px_2px_0_#18181b] text-[#18181b] inline-flex items-center justify-center gap-1.5">${catObj.isProtected ? '<i class="fa-solid fa-lock text-[#c93b26] text-[10px]" aria-hidden="true"></i><span class="sr-only">已加密分類：</span>' : ''}<span>${escapeHtml(catObj.name)}</span></span></div>` : '';
    const bodyHtml = items.length > 0
      ? items.map(item => `<div class="neo-pill-btn w-full py-2.5 px-4 text-center text-sm font-extrabold truncate">${item.isProtected ? '<i class="fa-solid fa-lock text-[#c93b26] text-xs mr-1.5" aria-hidden="true"></i><span class="sr-only">需密碼：</span>' : ''}${escapeHtml(item.title)}</div>`).join('')
      : `<div class="text-center text-xs font-bold text-[#52525b] py-2.5">此分類尚無公開連結</div>`;
    blocks.push(`<div class="neo-category-block p-3.5 space-y-2.5">${headerHtml}<div class="space-y-2.5">${bodyHtml}</div></div>`);
  });

  linksBox.innerHTML = blocks.length > 0 ? blocks.join('') : `<div class="text-center text-xs font-bold text-[#52525b] py-6">尚無公開連結</div>`;
}

async function handleSaveProfileSettings(e) {
  e.preventDefault();
  if (!authUser) return;
  const nextSettings = Object.assign({}, siteSettings, {
    siteTitle: document.getElementById('setSiteTitle').value.trim(),
    badgeText: document.getElementById('setBadgeText').value.trim(),
    avatarUrl: document.getElementById('setAvatarUrl').value.trim(),
    bioText: document.getElementById('setBioText').value.trim(),
    bgTheme: document.getElementById('setBgTheme').value,
    errorSeconds: String(Math.max(1, parseInt(document.getElementById('setErrorSeconds').value, 10) || 5)),
    autoLogoutMinutes: String(Math.max(1, parseInt(document.getElementById('setAutoLogout').value, 10) || 10)),
    passwordErrorText: document.getElementById('setPasswordErrorText').value.trim()
  });
  const btn = document.getElementById('saveProfileBtn'), orig = btn.textContent;
  btn.disabled = true; btn.textContent = '儲存中...';
  try {
    const res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'saveSettings', settings: nextSettings, username: authUser.username, password: authUser.password }) });
    const result = await res.json();
    if (result.status === 'success') {
      clearLocalCache();
      siteSettings = Object.assign({}, nextSettings, result.settings || {});
      authUser.expiresAt = Date.now() + getAutoLogoutMs();
      localStorage.setItem('shjhs_bm_auth', JSON.stringify(authUser));
      applySiteSettings(); btn.textContent = '已儲存 ✓'; setTimeout(() => { btn.textContent = orig; }, 1500);
    } else { alert(result.message); btn.textContent = orig; }
  } catch { alert('儲存設定失敗，請檢查網路狀態。'); btn.textContent = orig; } finally { btn.disabled = false; }
}

function showPasswordError(inputEl = null) {
  const toast = document.getElementById('passwordErrorToast'), card = document.getElementById('passwordErrorCard'), circle = document.getElementById('errorCountdownCircle');
  const sec = getErrorSeconds();
  if (errorToastTimer) clearTimeout(errorToastTimer);
  circle.classList.remove('animate-countdown-ring'); card.classList.remove('animate-error-pop');
  circle.style.animationDuration = `${sec}s`; void circle.offsetWidth;
  circle.classList.add('animate-countdown-ring'); card.classList.add('animate-error-pop');
  toast.classList.remove('hidden'); toast.classList.add('flex');
  if (inputEl) inputEl.select();
  errorToastTimer = setTimeout(hidePasswordError, sec * 1000);
}

function hidePasswordError() {
  const toast = document.getElementById('passwordErrorToast');
  if (toast) { toast.classList.add('hidden'); toast.classList.remove('flex'); }
  if (errorToastTimer) { clearTimeout(errorToastTimer); errorToastTimer = null; }
}

function restoreAuthSession() {
  try {
    const parsed = JSON.parse(localStorage.getItem('shjhs_bm_auth') || 'null');
    if (parsed && parsed.expiresAt && Date.now() < parsed.expiresAt) authUser = parsed;
    else { localStorage.removeItem('shjhs_bm_auth'); authUser = null; }
  } catch { localStorage.removeItem('shjhs_bm_auth'); authUser = null; }
}

function checkAuthExpiration() {
  if (authUser && (!authUser.expiresAt || Date.now() >= authUser.expiresAt)) {
    const mins = siteSettings.autoLogoutMinutes || '10';
    authUser = null;
    localStorage.removeItem('shjhs_bm_auth');
    unlockedCategories.clear();
    alert(`登入已超過 ${mins} 分鐘，系統已自動登出。`);
    window.location.href = getBasePageUrl();
  }
}

function updateAuthUI() {
  const isLoggedIn = !!(authUser && authUser.username && authUser.password);
  const showLoginBtn = !isLoggedIn && IS_PLATFORM_ROUTE && !FORCE_PUBLIC_VIEW;
  const loginBtn = document.getElementById('loginBtn');
  loginBtn.classList.toggle('hidden', !showLoginBtn);
  loginBtn.classList.toggle('inline-flex', showLoginBtn);

  document.getElementById('logoutBtn').classList.toggle('hidden', !isLoggedIn);
  document.getElementById('userBadge').classList.toggle('hidden', !isLoggedIn);
  document.getElementById('userBadge').classList.toggle('inline-flex', isLoggedIn);
  document.getElementById('openPublicTabBtn').classList.toggle('hidden', !isLoggedIn);
  document.getElementById('openPublicTabBtn').classList.toggle('inline-flex', isLoggedIn);
  if (isLoggedIn) document.getElementById('userDisplayName').textContent = '@' + (authUser.username || authUser.name);

  document.getElementById('adminDashboardContainer').classList.toggle('hidden', !isLoggedIn);
  document.getElementById('publicViewContainer').classList.toggle('hidden', isLoggedIn);

  if (isLoggedIn) {
    renderAdminWorkspace();
    syncLivePreview();
  } else {
    if (isDataLoaded) {
      renderPublicCategories();
      renderPublicBookmarks();
    }
    if (IS_PLATFORM_ROUTE && !FORCE_PUBLIC_VIEW && !platformPrompted) {
      platformPrompted = true;
      openLoginModal();
    }
  }
}

function openLoginModal(triggerEl = null) {
  ensureRecaptchaLoaded();
  openModalWithFocus('loginModal', triggerEl, 'loginUsername');
}

function triggerInvisibleLogin() {
  if (!document.getElementById('loginUsername').value.trim() || !document.getElementById('loginPassword').value.trim()) { alert('請先輸入帳號與密碼！'); return; }
  if (typeof grecaptcha !== 'undefined' && recaptchaWidgetId !== null) {
    grecaptcha.execute(recaptchaWidgetId);
  } else {
    ensureRecaptchaLoaded();
    alert('安全驗證元件載入中，請稍候 1 秒再按確認登入。');
  }
}

async function onRecaptchaSuccess(recaptchaToken) {
  const username = document.getElementById('loginUsername').value.trim(), password = document.getElementById('loginPassword').value.trim();
  const btn = document.getElementById('loginSubmitBtn'), orig = btn.innerHTML;
  btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> 驗證中...';
  try {
    const res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'login', username, password, recaptchaToken }) });
    const result = await res.json();
    if (result.status === 'success') {
      authUser = { username: result.user.username, password, name: result.user.name, expiresAt: Date.now() + getAutoLogoutMs() };
      localStorage.setItem('shjhs_bm_auth', JSON.stringify(authUser));
      document.getElementById('loginPassword').value = '';
      if (typeof grecaptcha !== 'undefined' && recaptchaWidgetId !== null) grecaptcha.reset(recaptchaWidgetId);
      if (FORCE_PUBLIC_VIEW) window.history.replaceState({}, '', getBasePageUrl());
      closeModalById('loginModal'); updateAuthUI(); await fetchBookmarks();
    } else { if (typeof grecaptcha !== 'undefined' && recaptchaWidgetId !== null) grecaptcha.reset(recaptchaWidgetId); alert(result.message); }
  } catch { alert('登入連線失敗，請檢查網路狀態。'); } finally { btn.disabled = false; btn.innerHTML = orig; }
}

function logout() {
  if (confirm('確定要登出管理模式嗎？')) {
    authUser = null;
    localStorage.removeItem('shjhs_bm_auth');
    unlockedCategories.clear();
    window.location.href = getBasePageUrl();
  }
}

function openShareModal(triggerEl = null) {
  const url = getBasePageUrl();
  document.getElementById('shareUrlInput').value = url;
  document.getElementById('shareQrImage').src = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(url)}`;
  openModalWithFocus('shareModal', triggerEl, 'shareUrlInput');
}

function copyShareUrlFromModal() {
  const url = document.getElementById('shareUrlInput').value;
  navigator.clipboard?.writeText(url).then(() => alert('已複製公開網址！')).catch(() => { document.getElementById('shareUrlInput').select(); document.execCommand('copy'); alert('已複製公開網址！'); });
}

async function fetchBookmarks(isManual = false, isSilentBackground = false) {
  if (isFetching) return;
  if (!API_URL || API_URL.includes('PLACEHOLDER')) {
    hideSkeleton();
    isDataLoaded = true;
    renderPublicBookmarks();
    return;
  }

  isFetching = true;
  const icon = document.getElementById('refreshIcon'), refreshBtn = document.getElementById('refreshBtn');
  const isLoggedIn = !!(authUser && authUser.username && authUser.password);
  if (icon && (isManual || !isDataLoaded)) icon.classList.add('fa-spin');
  if (refreshBtn && isManual) refreshBtn.disabled = true;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 12000);

  try {
    const publicFetchUrl = API_URL + (API_URL.includes('?') ? '&' : '?') + 't=' + Date.now();
    const res = isLoggedIn
      ? await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'getAdminData', username: authUser.username, password: authUser.password }), signal: controller.signal })
      : await fetch(publicFetchUrl, { cache: 'no-store', signal: controller.signal });
    clearTimeout(timeoutId);
    const result = await res.json();
    if (result.status === 'success') {
      const nextSignature = buildDataSignature(result.settings, result.categories, result.data);
      if (isSilentBackground && isDataLoaded && nextSignature === lastDataSignature) {
        return; // 資料無變動，不重繪 DOM，避免畫面閃爍
      }
      lastDataSignature = nextSignature;

      isDataLoaded = true;
      hideSkeleton();
      if (result.settings && typeof result.settings === 'object') { siteSettings = result.settings; applySiteSettings(); }
      allBookmarks = (result.data || []).map(b => Object.assign({}, b, { hidden: b.hidden === true }));
      if (!isLoggedIn) {
        unlockedCategories.clear();
        try {
          localStorage.setItem(CACHE_KEY, JSON.stringify({
            settings: result.settings || {},
            categories: result.categories || [],
            data: result.data || []
          }));
        } catch {}
      }

      const catMap = new Map();
      (result.categories || []).forEach(c => {
        if (typeof c === 'string' && c.trim()) {
          const name = c.trim();
          catMap.set(name, { name, hidden: false, isProtected: false, password: '', color: DEFAULT_CATEGORY_COLOR });
        } else if (c && c.name) {
          catMap.set(c.name, { name: c.name, hidden: c.hidden === true, isProtected: c.isProtected === true, password: c.password || '', color: normalizeColor(c.color) });
        }
      });
      allBookmarks.forEach(b => {
        if (b.category && !catMap.has(b.category)) {
          catMap.set(b.category, { name: b.category, hidden: false, isProtected: false, password: '', color: DEFAULT_CATEGORY_COLOR });
        }
      });

      allCategories = Array.from(catMap.values());
      if (currentCategory !== '全部' && !catMap.has(currentCategory)) currentCategory = '全部';
      populateCategorySelect(); populateQuickCategorySelect(); updateAuthUI();
      if (isManual && icon) { icon.className = 'fa-solid fa-check text-emerald-700'; setTimeout(() => { icon.className = 'fa-solid fa-rotate-right'; }, 900); }
    } else {
      hideSkeleton();
      if (!isSilentBackground) alert('讀取失敗：' + result.message);
    }
  } catch {
    clearTimeout(timeoutId);
    hideSkeleton();
    if (!isDataLoaded) {
      isDataLoaded = true;
      renderPublicBookmarks();
    }
    if (!isSilentBackground) alert('無法連線至雲端資料庫，請檢查網路狀態。');
  } finally {
    isFetching = false;
    if (icon) icon.classList.remove('fa-spin');
    if (refreshBtn) refreshBtn.disabled = false;
  }
}

function populateQuickCategorySelect() {
  const sel = document.getElementById('quickAddCategorySelect'), wrap = document.getElementById('quickAddCustomCatWrap');
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML = allCategories.map(c => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`).join('') + `<option value="__CUSTOM__">+ 自訂新分類...</option>`;
  sel.value = (prev && prev !== '__CUSTOM__' && allCategories.some(c => c.name === prev)) ? prev : (getDefaultCategoryName() || '__CUSTOM__');
  if (sel.value === '__CUSTOM__' && allCategories.length === 0) {
    sel.classList.add('hidden');
    wrap?.classList.remove('hidden');
  } else {
    sel.classList.remove('hidden');
    wrap?.classList.add('hidden');
  }
}

function handleQuickCategoryChange() {
  const sel = document.getElementById('quickAddCategorySelect');
  if (sel.value === '__CUSTOM__') { sel.classList.add('hidden'); document.getElementById('quickAddCustomCatWrap').classList.remove('hidden'); const inp = document.getElementById('quickAddCustomCatInput'); inp.value = ''; inp.focus(); }
}
function cancelQuickCustomCategory() { populateQuickCategorySelect(); }

async function handleQuickAddSubmit(e) {
  e.preventDefault();
  if (!authUser) return;
  const titleInput = document.getElementById('quickAddTitle'), urlInput = document.getElementById('quickAddUrl'), catSel = document.getElementById('quickAddCategorySelect'), customCatInput = document.getElementById('quickAddCustomCatInput');
  const title = titleInput.value.trim(), rawUrl = urlInput.value.trim();
  if (!title || !rawUrl) return;
  const chosenCat = (catSel.value === '__CUSTOM__' ? customCatInput.value.trim() : catSel.value.trim()) || getDefaultCategoryName();
  if (!chosenCat) { alert('請先輸入或建立分類名稱！'); return; }
  const btn = document.getElementById('quickAddBtn'), orig = btn.innerHTML;
  btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i><span class="sr-only">新增中</span>';

  try {
    const resolvedUrl = await smartResolveUrl(rawUrl);
    urlInput.value = resolvedUrl;
    const res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'add', url: resolvedUrl, title, category: chosenCat, description: '', author: authUser.name || authUser.username, bookmarkPassword: '', username: authUser.username, password: authUser.password }) });
    const result = await res.json();
    if (result.status === 'success') {
      clearLocalCache();
      titleInput.value = ''; urlInput.value = '';
      if (catSel.value === '__CUSTOM__') { customCatInput.value = ''; catSel.value = chosenCat; }
      await fetchBookmarks();
      const updatedSel = document.getElementById('quickAddCategorySelect');
      if (updatedSel && allCategories.some(c => c.name === chosenCat)) updatedSel.value = chosenCat;
    } else alert(result.message);
  } catch { alert('新增失敗，請檢查網路狀態。'); } finally { btn.disabled = false; btn.innerHTML = orig; }
}

function renderAdminWorkspace() {
  const container = document.getElementById('adminCategoryGroups');
  if (!container) return;
  if (allCategories.length === 0) {
    container.innerHTML = `<div class="neo-category-block p-6 text-center text-xs font-bold text-[#52525b]">尚未建立任何分類，請點擊右上角「新增分類」開始建立。</div>`;
    return;
  }
  container.innerHTML = allCategories.map((catObj, catIndex) => {
    const itemsInCat = allBookmarks.map((item, idx) => ({ item, idx })).filter(({ item }) => item.category === catObj.name);
    const dropAttr = `ondragover="handleCategoryDragOver(event)" ondragleave="handleCategoryDragLeave(event)" ondrop="handleDropToCategory(event, '${escapeHtml(catObj.name)}')"`;
    const safeCat = escapeHtml(catObj.name);
    const catColor = normalizeColor(catObj.color);

    const itemsHtml = itemsInCat.length > 0 ? itemsInCat.map(({ item, idx }) => {
      const safeTitle = escapeHtml(item.title);
      const badgeClass = item.hidden ? 'bg-zinc-200 text-[#18181b] border-[#18181b] hover:bg-zinc-300' : 'bg-emerald-100 text-[#18181b] border-[#18181b] hover:bg-emerald-200';
      return `
        <div id="row-idx-${idx}" class="bookmark-row rounded-2xl border-[2px] border-[#18181b] bg-white p-3.5 transition ${item.hidden ? 'opacity-75' : ''}" ondragover="handleDragOver(event)" ondragleave="handleDragLeave(event)" ondrop="handleDrop(event, ${idx})">
          <div class="flex items-center gap-2.5">
            <div class="flex flex-col items-center gap-1 shrink-0">
              <button type="button" onclick="moveBookmarkStep(${idx}, -1)" aria-label="將「${safeTitle}」向上移動" class="w-7 h-7 rounded-full border-[1.5px] border-[#18181b] bg-white text-[#18181b] hover:bg-[#c93b26] hover:text-white text-xs flex items-center justify-center transition cursor-pointer"><i class="fa-solid fa-arrow-up" aria-hidden="true"></i></button>
              <button type="button" onclick="moveBookmarkStep(${idx}, 1)" aria-label="將「${safeTitle}」向下移動" class="w-7 h-7 rounded-full border-[1.5px] border-[#18181b] bg-white text-[#18181b] hover:bg-[#c93b26] hover:text-white text-xs flex items-center justify-center transition cursor-pointer"><i class="fa-solid fa-arrow-down" aria-hidden="true"></i></button>
            </div>
            <div class="flex-1 min-w-0 space-y-2">
              <div class="flex items-center gap-1.5">
                <span draggable="true" ondragstart="handleDragStart(event, ${idx})" ondragend="handleDragEnd()" aria-hidden="true" class="cursor-grab active:cursor-grabbing text-zinc-600 hover:text-[#18181b] px-1"><i class="fa-solid fa-grip-vertical"></i></span>
                <div class="neo-input w-full px-3.5 py-1.5 text-sm font-extrabold truncate">${safeTitle}</div>
              </div>
              <div class="flex items-center gap-1.5 pl-5">
                <div class="neo-input w-full px-3.5 py-1.5 text-xs font-medium text-[#52525b] truncate">${item.isProtected ? '已設定存取密碼' : escapeHtml(item.url)}</div>
              </div>
            </div>
            <div class="flex flex-col items-end gap-2 shrink-0 pl-1">
              <div class="flex items-center gap-1">
                <button type="button" onclick="openBookmarkModal('edit', allBookmarks[${idx}], this)" aria-label="編輯「${safeTitle}」" class="w-7 h-7 rounded-full bg-white border border-[#18181b] text-[#18181b] hover:bg-sky-100 text-xs flex items-center justify-center cursor-pointer"><i class="fa-solid fa-pen" aria-hidden="true"></i></button>
                <button type="button" onclick="duplicateBookmarkByIdx(${idx})" aria-label="複製「${safeTitle}」" class="w-7 h-7 rounded-full bg-white border border-[#18181b] text-[#18181b] hover:bg-emerald-100 text-xs flex items-center justify-center cursor-pointer"><i class="fa-regular fa-clone" aria-hidden="true"></i></button>
                <button type="button" onclick="deleteBookmarkByIdx(${idx})" aria-label="刪除「${safeTitle}」" class="w-7 h-7 rounded-full bg-white border border-[#18181b] text-[#c93b26] hover:bg-red-100 text-xs flex items-center justify-center cursor-pointer"><i class="fa-regular fa-trash-can" aria-hidden="true"></i></button>
              </div>
              <div class="flex items-center gap-1">
                ${item.isProtected ? '<span class="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-amber-100 border border-[#18181b] text-[#18181b]">需密碼</span>' : ''}
                <button type="button" role="switch" aria-checked="${String(!item.hidden)}" onclick="toggleBookmarkVisibility(${idx})" aria-label="切換「${safeTitle}」的公開狀態，目前為${item.hidden ? '已隱藏' : '公開'}" class="text-[10px] font-extrabold px-2.5 py-0.5 rounded-full border transition cursor-pointer ${badgeClass}">${item.hidden ? '已隱藏' : '公開'}</button>
              </div>
            </div>
          </div>
        </div>`;
    }).join('') : `<div ${dropAttr} class="category-drop-zone text-center text-xs font-bold text-[#52525b] py-5 rounded-2xl border-2 border-dashed border-[#18181b]/30 bg-white/60">此分類尚無連結，可直接拖曳連結至此</div>`;

    return `
      <div ${dropAttr} role="region" aria-label="分類區塊：${safeCat}" class="category-drop-zone neo-category-block p-4 sm:p-5 space-y-3.5 transition ${catObj.hidden ? 'opacity-80' : ''}">
        <div class="flex items-center justify-between gap-2 pb-2.5 border-b-2 border-[#18181b]/15">
          <div class="flex items-center gap-2 min-w-0">
            <h3 style="background-color:${catColor};" class="min-w-[120px] px-5 py-1.5 rounded-full border-2 border-[#18181b] shadow-[2px_2px_0_#18181b] text-sm sm:text-base font-black text-[#18181b] inline-flex items-center justify-center gap-1.5 truncate">
              ${catObj.isProtected ? '<i class="fa-solid fa-lock text-[#c93b26] text-xs shrink-0" aria-hidden="true"></i><span class="sr-only">已加密分類：</span>' : ''}<span class="truncate">${safeCat}</span>
            </h3>
            <span class="text-[11px] font-bold text-[#52525b] dark:text-zinc-300 shrink-0">${itemsInCat.length} 筆</span>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button type="button" onclick="moveCategoryOrder(${catIndex}, -1)" ${catIndex === 0 ? 'disabled' : ''} aria-label="將分類「${safeCat}」向上移動" class="w-7 h-7 rounded-full border border-[#18181b] bg-white text-[#18181b] disabled:opacity-35 text-xs flex items-center justify-center cursor-pointer"><i class="fa-solid fa-arrow-up" aria-hidden="true"></i></button>
            <button type="button" onclick="moveCategoryOrder(${catIndex}, 1)" ${catIndex === allCategories.length - 1 ? 'disabled' : ''} aria-label="將分類「${safeCat}」向下移動" class="w-7 h-7 rounded-full border border-[#18181b] bg-white text-[#18181b] disabled:opacity-35 text-xs flex items-center justify-center cursor-pointer"><i class="fa-solid fa-arrow-down" aria-hidden="true"></i></button>
            <button type="button" onclick="openEditCategoryModal(${catIndex}, this)" aria-label="編輯分類「${safeCat}」的名稱、顏色與密碼" class="w-7 h-7 rounded-full border border-[#18181b] bg-white text-[#18181b] hover:bg-sky-100 text-xs flex items-center justify-center cursor-pointer"><i class="fa-solid fa-pen" aria-hidden="true"></i></button>
            <button type="button" role="switch" aria-checked="${String(!catObj.hidden)}" onclick="toggleCategoryVisibility(${catIndex})" aria-label="切換分類「${safeCat}」的公開狀態，目前為${catObj.hidden ? '已隱藏' : '公開中'}" class="w-11 h-6 rounded-full border-[1.5px] border-[#18181b] p-0.5 transition cursor-pointer flex items-center ${catObj.hidden ? 'bg-zinc-300 justify-start' : 'bg-[#c93b26] justify-end'}"><span class="w-4 h-4 rounded-full bg-white border border-[#18181b] block" aria-hidden="true"></span></button>
          </div>
        </div>
        <div class="space-y-3">${itemsHtml}</div>
      </div>`;
  }).join('');
}

async function toggleBookmarkVisibility(idx) {
  if (!authUser || !allBookmarks[idx]) return;
  const item = allBookmarks[idx], nextHidden = !item.hidden;
  item.hidden = nextHidden; renderAdminWorkspace(); syncLivePreview();
  try {
    const res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'toggleBookmarkHidden', id: item.id, hidden: nextHidden, username: authUser.username, password: authUser.password }) });
    const result = await res.json();
    if (result.status === 'success') clearLocalCache();
    else { item.hidden = !nextHidden; renderAdminWorkspace(); syncLivePreview(); alert(result.message); }
  } catch { item.hidden = !nextHidden; renderAdminWorkspace(); syncLivePreview(); alert('更新書籤顯示狀態失敗。'); }
}

async function moveBookmarkStep(idx, dir) {
  if (!authUser) return;
  const targetIdx = idx + dir;
  if (targetIdx < 0 || targetIdx >= allBookmarks.length) return;
  const moved = allBookmarks[idx], target = allBookmarks[targetIdx];
  const newCat = target.category || getDefaultCategoryName(), changed = moved.category !== newCat;
  moved.category = newCat; allBookmarks[idx] = target; allBookmarks[targetIdx] = moved;
  renderAdminWorkspace(); syncLivePreview();
  await syncBookmarkOrderToServer(moved.id, changed ? newCat : '');
}

async function duplicateBookmarkByIdx(idx) {
  if (!authUser || !allBookmarks[idx]) return;
  try {
    const res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'duplicate', id: allBookmarks[idx].id, username: authUser.username, password: authUser.password }) });
    const result = await res.json();
    if (result.status === 'success') { clearLocalCache(); await fetchBookmarks(); } else alert(result.message);
  } catch { alert('複製失敗。'); }
}

async function deleteBookmarkByIdx(idx) {
  if (!authUser || !allBookmarks[idx]) return;
  const item = allBookmarks[idx];
  if (!confirm(`確定要刪除「${item.title}」嗎？`)) return;
  try {
    const res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'delete', id: item.id, username: authUser.username, password: authUser.password }) });
    const result = await res.json();
    if (result.status === 'success') { clearLocalCache(); await fetchBookmarks(); } else alert(result.message);
  } catch { alert('刪除失敗。'); }
}

function populateCategorySelect(selected = '') {
  const sel = document.getElementById('categorySelect'), wrap = document.getElementById('customCategoryWrap'), inp = document.getElementById('inputCategory');
  if (!sel) return;
  const target = selected || getDefaultCategoryName();
  sel.innerHTML = allCategories.map(c => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`).join('') + `<option value="__CUSTOM__">+ 自訂新分類...</option>`;
  if (target && allCategories.some(c => c.name === target)) {
    sel.value = target; sel.classList.remove('hidden'); wrap.classList.add('hidden'); inp.value = target;
  } else {
    sel.value = '__CUSTOM__'; sel.classList.add('hidden'); wrap.classList.remove('hidden'); inp.value = target;
  }
}

function handleCategorySelectChange() {
  const sel = document.getElementById('categorySelect');
  if (sel.value === '__CUSTOM__') { sel.classList.add('hidden'); document.getElementById('customCategoryWrap').classList.remove('hidden'); const inp = document.getElementById('inputCategory'); inp.value = ''; inp.focus(); }
  else document.getElementById('inputCategory').value = sel.value;
}
function cancelCustomCategory() { populateCategorySelect(getDefaultCategoryName()); }

function renderPublicCategories() {
  const container = document.getElementById('categoryBar');
  if (!isDataLoaded || !container) return;
  const used = new Set(allBookmarks.filter(b => !b.hidden).map(b => (b.category || '').trim()).filter(Boolean));
  const visible = allCategories.filter(c => !c.hidden && (used.has(c.name) || c.isProtected));
  if (visible.length === 0) {
    currentCategory = '全部';
    container.innerHTML = '';
    requestAnimationFrame(updateCategoryScrollButtons);
    return;
  }
  if (currentCategory !== '全部' && !visible.some(c => c.name === currentCategory)) currentCategory = '全部';

  let html = `<button type="button" onclick="selectCategory('全部')" aria-pressed="${String(currentCategory === '全部')}" class="min-w-[84px] px-5 py-2 rounded-full text-sm sm:text-base font-black border-2 shadow-[2px_2px_0_#18181b] whitespace-nowrap transition cursor-pointer ${currentCategory === '全部' ? 'neo-primary border-[#18181b]' : 'bg-white text-[#18181b] border-[#18181b] hover:opacity-85'}">全部</button>`;
  html += visible.map(c => {
    const active = c.name === currentCategory;
    const bgStyle = active ? '' : `style="background-color:${normalizeColor(c.color)};"`;
    return `<button type="button" ${bgStyle} onclick="selectCategory('${escapeHtml(c.name)}')" aria-pressed="${String(active)}" class="min-w-[96px] px-5 py-2 rounded-full text-sm sm:text-base font-black border-2 border-[#18181b] shadow-[2px_2px_0_#18181b] whitespace-nowrap transition cursor-pointer inline-flex items-center justify-center gap-1.5 ${active ? 'neo-primary' : 'text-[#18181b] hover:opacity-85'}">${c.isProtected ? '<i class="fa-solid fa-lock text-xs" aria-hidden="true"></i><span class="sr-only">已加密分類：</span>' : ''}<span>${escapeHtml(c.name)}</span></button>`;
  }).join('');
  container.innerHTML = html;
  requestAnimationFrame(updateCategoryScrollButtons);
}

function selectCategory(cat) { currentCategory = cat; if (cat !== '全部') collapsedCategories.delete(cat); renderPublicCategories(); renderPublicBookmarks(); }
function toggleCategoryCollapse(cat) { collapsedCategories.has(cat) ? collapsedCategories.delete(cat) : collapsedCategories.add(cat); renderPublicBookmarks(); }

function renderPublicBookmarks() {
  const list = document.getElementById('bookmarkList'), emptyState = document.getElementById('emptyState');
  if (!isDataLoaded || !list) return;
  const kw = document.getElementById('searchInput').value.toLowerCase().trim();
  const filtered = allBookmarks.map((item, idx) => ({ item, idx })).filter(({ item }) => {
    if (item.hidden) return false;
    const matchCat = currentCategory === '全部' || item.category === currentCategory;
    const matchKw = !kw || item.title.toLowerCase().includes(kw) || (item.url && item.url.toLowerCase().includes(kw)) || item.description.toLowerCase().includes(kw);
    return matchCat && matchKw;
  });
  const targetCats = currentCategory === '全部' ? allCategories : allCategories.filter(c => c.name === currentCategory);
  const sections = [];

  targetCats.forEach(catObj => {
    if (catObj.hidden) return;
    const isLocked = catObj.isProtected && !unlockedCategories.has(catObj.name);
    const items = filtered.filter(({ item }) => item.category === catObj.name);
    if (!isLocked && items.length === 0) return;
    if (isLocked && kw && !catObj.name.toLowerCase().includes(kw)) return;

    const isCollapsed = !kw && collapsedCategories.has(catObj.name);
    const safeCat = escapeHtml(catObj.name);
    const catColor = normalizeColor(catObj.color);
    let bodyHtml = '';

    if (isLocked) {
      bodyHtml = `<button type="button" onclick="openUnlockCategoryModal('${safeCat}', this)" aria-label="解鎖「${safeCat}」分類，需輸入瀏覽密碼" class="neo-pill-btn w-full py-3.5 px-5 flex items-center justify-center gap-2 text-sm font-extrabold cursor-pointer"><i class="fa-solid fa-lock text-[#c93b26]" aria-hidden="true"></i><span>點擊輸入密碼解鎖此分類</span></button>`;
    } else {
      bodyHtml = items.map(({ item, idx }) => {
        const safeTitle = escapeHtml(item.title);
        const descHtml = item.description ? `<div class="text-xs text-[#52525b] dark:text-zinc-300 truncate mt-0.5">${escapeHtml(item.description)}</div>` : '';
        if (item.isProtected) {
          return `<button type="button" onclick="openUnlockModal(${idx}, this)" aria-label="開啟受密碼保護的書籤：${safeTitle}" class="neo-pill-btn w-full py-3.5 px-5 text-center cursor-pointer block"><div class="text-sm sm:text-[15px] font-extrabold flex items-center justify-center gap-1.5"><i class="fa-solid fa-lock text-[#c93b26] text-xs" aria-hidden="true"></i><span>${safeTitle}</span></div>${descHtml}</button>`;
        }
        return `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" aria-label="${safeTitle}（另開新視窗）" class="neo-pill-btn w-full py-3.5 px-5 text-center block"><div class="text-sm sm:text-[15px] font-extrabold">${safeTitle}</div>${descHtml}</a>`;
      }).join('');
    }

    const showHeader = true;
    const headerHtml = showHeader
      ? `<h2 class="flex items-center justify-center"><button type="button" onclick="toggleCategoryCollapse('${safeCat}')" aria-expanded="${String(!isCollapsed)}" style="background-color:${catColor};" class="text-sm sm:text-base font-black tracking-wider min-w-[160px] px-7 py-2 rounded-full border-2 border-[#18181b] shadow-[2px_2px_0_#18181b] text-[#18181b] inline-flex items-center justify-center gap-2 transition cursor-pointer hover:opacity-90"><i class="fa-solid ${isCollapsed ? 'fa-chevron-right' : 'fa-chevron-down'} text-xs" aria-hidden="true"></i>${catObj.isProtected ? '<i class="fa-solid fa-lock text-[#c93b26] text-xs" aria-hidden="true"></i><span class="sr-only">已加密分類：</span>' : ''}<span>${safeCat}</span></button></h2>`
      : `<h2 class="sr-only">${safeCat}</h2>`;

    sections.push(`<section aria-label="${safeCat}" class="neo-category-block p-4 space-y-3.5">${headerHtml}<div class="space-y-3.5 ${isCollapsed ? 'hidden' : ''}">${bodyHtml}</div></section>`);
  });

  if (sections.length === 0) { list.innerHTML = ''; emptyState.classList.remove('hidden'); return; }
  emptyState.classList.add('hidden'); list.innerHTML = sections.join('');
}

async function moveCategoryOrder(idx, dir) {
  if (!authUser) return;
  const target = idx + dir;
  if (target < 0 || target >= allCategories.length) return;
  [allCategories[idx], allCategories[target]] = [allCategories[target], allCategories[idx]];
  populateCategorySelect(); populateQuickCategorySelect(); renderAdminWorkspace(); syncLivePreview();
  try {
    const res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'reorderCategories', orderedCategories: allCategories.map(c => c.name), username: authUser.username, password: authUser.password }) });
    const result = await res.json();
    if (result.status === 'success') clearLocalCache();
    else { alert(result.message); await fetchBookmarks(); }
  } catch { alert('分類順序同步失敗。'); await fetchBookmarks(); }
}

function openCategoryModal(triggerEl = null) {
  if (!authUser) { openLoginModal(triggerEl); return; }
  document.getElementById('newCategoryInput').value = '';
  document.getElementById('newCategoryPasswordInput').value = '';
  renderColorPicker('newCategoryColorPicker', 'newCategoryColorInput', DEFAULT_CATEGORY_COLOR);
  openModalWithFocus('categoryModal', triggerEl, 'newCategoryInput');
}

async function handleAddCategorySubmit(e) {
  e.preventDefault();
  if (!authUser) return;
  const newCat = document.getElementById('newCategoryInput').value.trim();
  const newCatPass = document.getElementById('newCategoryPasswordInput').value.trim();
  const newCatColor = normalizeColor(document.getElementById('newCategoryColorInput').value);
  if (!newCat) return;
  const btn = document.getElementById('addCatSubmitBtn'); btn.disabled = true; btn.textContent = '建立中...';
  try {
    const res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'addCategory', category: newCat, categoryPassword: newCatPass, color: newCatColor, username: authUser.username, password: authUser.password }) });
    const result = await res.json();
    if (result.status === 'success') {
      clearLocalCache();
      if (!allCategories.some(c => c.name === newCat)) allCategories.push({ name: newCat, hidden: false, isProtected: newCatPass.length > 0, password: newCatPass, color: newCatColor });
      populateCategorySelect(); populateQuickCategorySelect(); renderAdminWorkspace(); syncLivePreview(); closeModalById('categoryModal');
    } else alert(result.message);
  } catch { alert('新增分類失敗。'); } finally { btn.disabled = false; btn.textContent = '建立分類'; }
}

function openEditCategoryModal(idx, triggerEl = null) {
  if (!authUser || !allCategories[idx]) return;
  document.getElementById('editCatIndex').value = idx;
  document.getElementById('editCatNameInput').value = allCategories[idx].name;
  document.getElementById('editCatPasswordInput').value = allCategories[idx].password || '';
  renderColorPicker('editCategoryColorPicker', 'editCatColorInput', allCategories[idx].color || DEFAULT_CATEGORY_COLOR);
  openModalWithFocus('editCategoryModal', triggerEl, 'editCatNameInput');
}

async function handleEditCategorySubmit(e) {
  e.preventDefault();
  if (!authUser) return;
  const idx = parseInt(document.getElementById('editCatIndex').value, 10), catObj = allCategories[idx];
  if (!catObj) return;
  const oldName = catObj.name;
  const nextName = document.getElementById('editCatNameInput').value.trim();
  const nextPass = document.getElementById('editCatPasswordInput').value.trim();
  const nextColor = normalizeColor(document.getElementById('editCatColorInput').value);
  if (!nextName) return;
  const btn = document.getElementById('saveEditCatBtn'); btn.disabled = true; btn.textContent = '儲存中...';
  try {
    const res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'editCategory', oldCategory: oldName, newCategory: nextName, hidden: catObj.hidden, categoryPassword: nextPass, color: nextColor, username: authUser.username, password: authUser.password }) });
    const result = await res.json();
    if (result.status === 'success') {
      clearLocalCache();
      catObj.name = nextName; catObj.password = nextPass; catObj.isProtected = nextPass.length > 0; catObj.color = nextColor;
      if (oldName !== nextName) allBookmarks.forEach(b => { if (b.category === oldName) b.category = nextName; });
      populateCategorySelect(); populateQuickCategorySelect(); renderAdminWorkspace(); syncLivePreview(); closeModalById('editCategoryModal');
    } else alert(result.message);
  } catch { alert('更新分類失敗。'); } finally { btn.disabled = false; btn.textContent = '儲存設定'; }
}

async function toggleCategoryVisibility(idx) {
  if (!authUser || !allCategories[idx]) return;
  const catObj = allCategories[idx], nextHidden = !catObj.hidden;
  catObj.hidden = nextHidden; renderAdminWorkspace(); syncLivePreview();
  try {
    const res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'updateCategorySettings', category: catObj.name, hidden: nextHidden, categoryPassword: catObj.password || '', color: catObj.color || DEFAULT_CATEGORY_COLOR, username: authUser.username, password: authUser.password }) });
    const result = await res.json();
    if (result.status === 'success') clearLocalCache();
    else { catObj.hidden = !nextHidden; renderAdminWorkspace(); syncLivePreview(); alert(result.message); }
  } catch { catObj.hidden = !nextHidden; renderAdminWorkspace(); syncLivePreview(); alert('更新分類顯示狀態失敗。'); }
}

function openUnlockCategoryModal(catName, triggerEl = null) {
  document.getElementById('unlockCategoryName').value = catName; document.getElementById('unlockCategoryTitle').textContent = catName; document.getElementById('unlockCategoryPasswordInput').value = '';
  openModalWithFocus('unlockCategoryModal', triggerEl, 'unlockCategoryPasswordInput');
}

async function handleUnlockCategorySubmit(e) {
  e.preventDefault();
  const catName = document.getElementById('unlockCategoryName').value, inputEl = document.getElementById('unlockCategoryPasswordInput'), btn = document.getElementById('unlockCatSubmitBtn'), orig = btn.innerHTML;
  btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> 驗證中...';
  try {
    const res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'unlockCategory', category: catName, password: inputEl.value.trim() }) });
    const result = await res.json();
    if (result.status === 'success') { allBookmarks = allBookmarks.filter(b => b.category !== catName).concat(result.data || []); unlockedCategories.add(catName); collapsedCategories.delete(catName); closeModalById('unlockCategoryModal'); renderPublicBookmarks(); }
    else showPasswordError(inputEl);
  } catch { alert('驗證連線失敗。'); } finally { btn.disabled = false; btn.innerHTML = orig; }
}

function handleDragStart(e, idx) { draggedBookmarkIndex = idx; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(idx)); document.getElementById(`row-idx-${idx}`)?.classList.add('dragging-card'); }
function handleDragOver(e) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; const r = e.currentTarget.getBoundingClientRect(); e.currentTarget.classList.remove('drag-over-top', 'drag-over-bottom'); e.currentTarget.classList.add(e.clientY < r.top + r.height / 2 ? 'drag-over-top' : 'drag-over-bottom'); }
function handleDragLeave(e) { e.currentTarget.classList.remove('drag-over-top', 'drag-over-bottom'); }
function handleCategoryDragOver(e) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; e.currentTarget.classList.add('drag-over-category'); }
function handleCategoryDragLeave(e) { e.currentTarget.classList.remove('drag-over-category'); }
function handleDragEnd() { document.querySelectorAll('.bookmark-row').forEach(el => el.classList.remove('dragging-card', 'drag-over-top', 'drag-over-bottom')); document.querySelectorAll('.category-drop-zone').forEach(el => el.classList.remove('drag-over-category')); }

async function syncBookmarkOrderToServer(movedId, newCategory) {
  if (!authUser) return;
  try {
    const res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'reorder', orderedIds: allBookmarks.map(b => b.id), movedId, newCategory, username: authUser.username, password: authUser.password }) });
    const result = await res.json();
    if (result.status === 'success') clearLocalCache();
    else { alert('排序儲存失敗：' + result.message); await fetchBookmarks(); }
  } catch { alert('排序同步連線失敗。'); await fetchBookmarks(); }
}

async function handleDrop(e, targetIdx) {
  e.preventDefault(); e.stopPropagation();
  const r = e.currentTarget.getBoundingClientRect(), after = e.clientY >= r.top + r.height / 2; handleDragEnd();
  if (draggedBookmarkIndex === null || draggedBookmarkIndex === targetIdx) return;
  const targetCat = allBookmarks[targetIdx]?.category || getDefaultCategoryName(), [moved] = allBookmarks.splice(draggedBookmarkIndex, 1), changed = moved.category !== targetCat;
  moved.category = targetCat;
  let adj = targetIdx > draggedBookmarkIndex ? targetIdx - 1 : targetIdx; if (after) adj += 1;
  allBookmarks.splice(adj, 0, moved); draggedBookmarkIndex = null;
  renderAdminWorkspace(); syncLivePreview(); await syncBookmarkOrderToServer(moved.id, changed ? targetCat : '');
}

async function handleDropToCategory(e, targetCat) {
  e.preventDefault(); e.stopPropagation(); handleDragEnd();
  if (draggedBookmarkIndex === null) return;
  const [moved] = allBookmarks.splice(draggedBookmarkIndex, 1), changed = moved.category !== targetCat;
  moved.category = targetCat; allBookmarks.push(moved); draggedBookmarkIndex = null;
  renderAdminWorkspace(); syncLivePreview(); await syncBookmarkOrderToServer(moved.id, changed ? targetCat : '');
}

function openUnlockModal(idx, triggerEl = null) {
  const item = allBookmarks[idx]; if (!item) return;
  document.getElementById('unlockBookmarkId').value = item.id; document.getElementById('unlockTargetTitle').textContent = item.title; document.getElementById('unlockPasswordInput').value = '';
  openModalWithFocus('unlockModal', triggerEl, 'unlockPasswordInput');
}

async function handleUnlockSubmit(e) {
  e.preventDefault();
  const id = document.getElementById('unlockBookmarkId').value, inputEl = document.getElementById('unlockPasswordInput'), btn = document.getElementById('unlockSubmitBtn'), orig = btn.innerHTML;
  btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> 驗證中...';
  try {
    const res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'unlock', id, password: inputEl.value.trim() }) });
    const result = await res.json();
    if (result.status === 'success' && result.url) { closeModalById('unlockModal'); const a = document.createElement('a'); a.href = result.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; document.body.appendChild(a); a.click(); document.body.removeChild(a); }
    else showPasswordError(inputEl);
  } catch { alert('驗證連線失敗。'); } finally { btn.disabled = false; btn.innerHTML = orig; }
}

async function openBookmarkModal(mode, item = null, triggerEl = null) {
  if (!authUser) { openLoginModal(triggerEl); return; }
  document.getElementById('formAction').value = mode;
  if (mode === 'edit' && item) {
    document.getElementById('modalTitle').textContent = '編輯書籤'; document.getElementById('bookmarkId').value = item.id;
    document.getElementById('inputUrl').value = item.url || ''; document.getElementById('inputTitle').value = item.title;
    populateCategorySelect(item.category || getDefaultCategoryName()); document.getElementById('inputDesc').value = item.description; document.getElementById('inputAuthor').value = item.author; document.getElementById('inputBookmarkPassword').value = '';
    openModalWithFocus('bookmarkModal', triggerEl, 'inputTitle');
    if (item.isProtected) {
      try {
        const res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'getSecretDetail', id: item.id, username: authUser.username, password: authUser.password }) });
        const secret = await res.json();
        if (secret.status === 'success') { document.getElementById('inputUrl').value = secret.url; document.getElementById('inputBookmarkPassword').value = secret.password; }
      } catch {}
    }
  }
}

async function handleBookmarkSubmit(e) {
  e.preventDefault();
  if (!authUser) return;
  const btn = document.getElementById('submitBtn'), orig = btn.innerHTML;
  btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> 偵測與儲存中...';
  const sel = document.getElementById('categorySelect');
  const catVal = (sel.value === '__CUSTOM__' ? document.getElementById('inputCategory').value.trim() : sel.value.trim()) || getDefaultCategoryName();
  if (!catVal) { alert('請先輸入或選擇分類！'); btn.disabled = false; btn.innerHTML = orig; return; }
  try {
    const resolvedUrl = await smartResolveUrl(document.getElementById('inputUrl').value.trim());
    document.getElementById('inputUrl').value = resolvedUrl;
    const payload = { action: document.getElementById('formAction').value, id: document.getElementById('bookmarkId').value, url: resolvedUrl, title: document.getElementById('inputTitle').value.trim(), category: catVal, description: document.getElementById('inputDesc').value.trim(), author: document.getElementById('inputAuthor').value.trim() || authUser.name, bookmarkPassword: document.getElementById('inputBookmarkPassword').value.trim(), username: authUser.username, password: authUser.password };
    const res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload) });
    const result = await res.json();
    if (result.status === 'success') { clearLocalCache(); closeModalById('bookmarkModal'); await fetchBookmarks(); }
    else { alert(result.message); if (result.message.includes('重新登入')) { authUser = null; localStorage.removeItem('shjhs_bm_auth'); window.location.href = getBasePageUrl(); } }
  } catch { alert('儲存發生錯誤。'); } finally { btn.disabled = false; btn.innerHTML = orig; }
}

function escapeHtml(str) { return !str ? '' : String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;'); }
