/* Bean Diary - フロントエンド本体(Vanilla JS、ビルドステップなし)
   データはすべて端末内IndexedDB(DB名 beandiary)。サーバーは /api/identify・/api/recommend の中継のみ。 */

/* ══════════════════════════════════════════════
 * APIベースURL(ネイティブアプリ/Capacitor対応)
 * ネイティブアプリはCapacitorのwebDir設定で静的アセットをアプリバンドル内に
 * ローカル同梱している(server.urlを指定していないため)。そのためWebViewの
 * originは実サーバー(coffee.willoa.net)ではなくcapacitor://localhost相当の
 * ローカルオリジンになり、fetch('/api/...')のような相対パスは実サーバーでは
 * なくこのローカルオリジンに対して発行されてしまい、必ず失敗する
 * (sg-bus-navi/public/js/app.jsの_isCapacitorApp/API_BASEと同じ、2026-09-16
 * 実機で発見済みの既知バグパターン)。ネイティブアプリ内では本番オリジンを
 * 明示的に絶対URLとして先頭に付与する。
 * ══════════════════════════════════════════════ */
const _isCapacitorApp = Boolean(
  window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()
);
const API_BASE = _isCapacitorApp ? 'https://coffee.willoa.net' : '';

/* ══════════════════════════════════════════════
 * キーボード表示時のフォーカス要素スクロール対応
 * Capacitor.Keyboard設定はresize:'none'固定(ios-app/capacitor.config.jsのコメント参照、
 * 'native'がsg-weekend-appで実機テキスト入力不可の重大回帰を起こした実績があるため)。
 * resize:'none'はWebView自体のサイズが変わらずキーボードが上に覆いかぶさるだけなので、
 * フォーカス中の入力欄がキーボードの下に隠れないよう自前でスクロールさせる必要がある
 * (sg-weekend-app/public/app.jsの_scrollFocusedIntoViewOnKbと同じ方針)。
 * Bean Diaryの画面は内部スクロールコンテナを持たず、.screenがそのままdocument/bodyの
 * 通常スクロールに乗る構成のため、祖先のoverflow-y:autoを探すのではなく
 * window.scrollByで直接スクロールし、.screen.visibleのpadding-bottomを一時的に
 * 広げてスクロールの伸びしろを確保する。 */
function _scrollFocusedIntoViewOnKb(kbHeight) {
  setTimeout(() => {
    const focused = document.activeElement;
    if (!focused || (focused.tagName !== 'INPUT' && focused.tagName !== 'TEXTAREA')) return;
    const rect = focused.getBoundingClientRect();
    const visibleBottom = window.innerHeight - kbHeight - 80; // キーボード上に見た目の余白80pxを確保
    const overflow = rect.bottom - visibleBottom;
    if (overflow <= 0) return;
    const screenEl = document.querySelector('.screen.visible');
    if (screenEl) {
      if (!screenEl.dataset.kbOrigPaddingBottom) {
        screenEl.dataset.kbOrigPaddingBottom = getComputedStyle(screenEl).paddingBottom;
      }
      screenEl.style.paddingBottom = (kbHeight + 80) + 'px';
    }
    window.scrollBy({ top: overflow, behavior: 'auto' });
  }, 80);
}
function _resetScrollPaddingAfterKb() {
  document.querySelectorAll('[data-kb-orig-padding-bottom]').forEach((el) => {
    el.style.paddingBottom = el.dataset.kbOrigPaddingBottom;
    delete el.dataset.kbOrigPaddingBottom;
  });
}
if (_isCapacitorApp) {
  // Capacitor 6: Plugins.KeyboardではなくregisterPlugin()経由でないとaddListenerが
  // 動かない場合があるため優先し、失敗時はフォールバックする(sg-weekend-appと同じ対応)。
  let _capKeyboard = null;
  try {
    if (window.Capacitor?.registerPlugin) _capKeyboard = window.Capacitor.registerPlugin('Keyboard');
  } catch (_) { /* フォールバックへ */ }
  if (!_capKeyboard) _capKeyboard = window.Capacitor?.Plugins?.Keyboard;
  if (_capKeyboard?.addListener) {
    _capKeyboard.addListener('keyboardWillShow', (info) => _scrollFocusedIntoViewOnKb(info.keyboardHeight));
    _capKeyboard.addListener('keyboardWillHide', _resetScrollPaddingAfterKb);
  } else {
    // フォールバック: Keyboardプラグイン未検出時はfocusin/focusoutで近似
    document.addEventListener('focusin', (e) => {
      if (e.target.tagName !== 'INPUT' && e.target.tagName !== 'TEXTAREA') return;
      setTimeout(() => {
        const kbHeight = window.innerHeight - (window.visualViewport ? window.visualViewport.height : window.innerHeight);
        if (kbHeight > 50) _scrollFocusedIntoViewOnKb(kbHeight);
      }, 350);
    }, true);
    document.addEventListener('focusout', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') setTimeout(_resetScrollPaddingAfterKb, 100);
    }, true);
  }
}

/* ══════════════════════════════════════════════
 * Face IDロック(設定「起動時に顔認証を求める」がONの場合のみ、2026-12-04追加)
 * 日記アプリとして「人に見られたくない」という要望のため、起動時だけでなく、
 * 他のアプリに切り替えてから戻ってきたとき(バックグラウンド復帰)にも再度
 * 認証を求める。バックグラウンドに回った瞬間にロック画面を表示することで、
 * マルチタスク切り替え画面のプレビューにも日記の中身を見せないようにする。
 * capacitor-native-biometric(ios-app/package.jsonで導入)をCameraプラグインと
 * 同じくグローバルのCapacitor.Pluginsから取得する。Web版には相当の仕組みが
 * 無いため対象外(ユーザー確認済み、設定画面でもネイティブアプリ限定で表示)。 */
let _appLocked = false;
function showAppLockOverlay() {
  _appLocked = true;
  document.getElementById('app-lock-overlay').classList.add('visible');
}
function hideAppLockOverlay() {
  _appLocked = false;
  document.getElementById('app-lock-overlay').classList.remove('visible');
}
// Capacitorのネイティブブリッジは、起動直後の最初のinit()呼び出し時点では
// プラグインの非同期ロード(このプラグインはios/android実装をimport()で遅延ロードする
// 作りのため)が終わっていないことがある。即座にBiometric未取得と判定して諦めず、
// 短い間隔で数回だけ再試行する(ボタン連打ではなく自動リトライ)。
async function attemptAppUnlock(retriesLeft = 10) {
  // registerPlugin('BiometricAuthNative', ...)で登録されているため、グローバル経由では
  // この名前で取得する(パッケージのBiometricAuthエクスポートはこのproxyそのもの)。
  const Biometric = window.Capacitor?.Plugins?.BiometricAuthNative;
  if (!Biometric) {
    if (retriesLeft > 0) {
      setTimeout(() => attemptAppUnlock(retriesLeft - 1), 200);
    } else {
      showToast('Face ID機能を初期化できませんでした。もう一度お試しください');
    }
    return;
  }
  try {
    const { isAvailable } = await Biometric.checkBiometry();
    if (!isAvailable) { hideAppLockOverlay(); return; } // Face ID/Touch ID未設定の端末では閉じ込めない
    // authenticate()はnpmパッケージのJSラッパーのみが持つ便利メソッドで、Capacitorのネイティブ
    // ブリッジが自動登録するのは実際に@objcで公開されたinternalAuthenticateのみ(bundlerを使わず
    // グローバル経由でプラグインを呼ぶこのプロジェクトの構成では、そのJSラッパーは読み込まれない)。
    // そのためauthenticate()はundefinedで、呼び出すとTypeErrorになり.codeを持たないため
    // 下のcatchで無言握りつぶしになっていた。ネイティブメソッドを直接呼ぶのが正解。
    await Biometric.internalAuthenticate({
      reason: 'Bean Diaryのロックを解除します',
      allowDeviceCredential: true,
    });
    hideAppLockOverlay();
  } catch (err) {
    // キャンセル(userCancel)は無言でよいが、それ以外の失敗は原因が分かるようトーストで伝える
    if (err && err.code && err.code !== 'userCancel') {
      showToast('認証に失敗しました: ' + err.code);
    }
  }
}
if (_isCapacitorApp) {
  window.Capacitor?.Plugins?.App?.addListener('appStateChange', ({ isActive }) => {
    if (!settings.faceIdLockEnabled) return;
    if (!isActive) {
      showAppLockOverlay();
    } else if (_appLocked) {
      attemptAppUnlock();
    }
  });
}

/* ══════════════════════════════════════════════
 * ネイティブアプリ内の外部サイトリンク
 * ネイティブアプリのWebViewを外部サイトへそのまま遷移させると、ブラウザの
 * タブ・戻るボタンに相当するUIが一切ないため元のアプリに戻れなくなる
 * (sg-bus-navi/sg-weekend-appで既出の既知バグパターン)。対象リンクは
 * @capacitor/browser で in-appブラウザ(システム標準の「完了」ボタンで
 * 確実にアプリへ戻れる)として開くことで解決する。 */
if (_isCapacitorApp) {
  document.addEventListener('click', (event) => {
    const anchor = event.target.closest('#settings-website-link, #settings-sister-app-link');
    if (!anchor) return;
    const href = anchor.getAttribute('href') || '';
    if (!href) return;
    event.preventDefault();
    if (window.Capacitor.Plugins && window.Capacitor.Plugins.Browser) {
      window.Capacitor.Plugins.Browser.open({ url: href });
    }
  });
}

/* ══════════════════════ タッチ対応ガード ══════════════════════
 * iOS WKWebView上でのタップ不具合(姉妹アプリで過去に発生)に備えたフック。
 * 現時点ではtouchend委譲は未実装のため常にfalse(=clickを常に許可)を返すだけの
 * プレースホルダー。Capacitor実機確認(ステップ6以降)で問題が再現した場合に、
 * ここへtouchend委譲ロジックを追加する。onclick側の呼び出し形は変更不要。 */
function _touchGuard() { return false; }

/* ══════════════════════ IndexedDB ══════════════════════ */
const DB_NAME = 'beandiary';
const DB_VERSION = 1;
let _db = null;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('beans')) {
        db.createObjectStore('beans', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('entries')) {
        const store = db.createObjectStore('entries', { keyPath: 'id' });
        store.createIndex('beanId', 'beanId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dbGetAll(storeName) {
  return new Promise((resolve, reject) => {
    const tx = _db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dbPut(storeName, obj) {
  return new Promise((resolve, reject) => {
    const tx = _db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(obj);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function dbDelete(storeName, id) {
  return new Promise((resolve, reject) => {
    const tx = _db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function dbClear(storeName) {
  return new Promise((resolve, reject) => {
    const tx = _db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function uuid() {
  return 'id_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
}

/* ══════════════════════ アプリ状態 ══════════════════════ */
let beansCache = [];
let entriesCache = [];
let roastFilter = 'all';
let _lastMainTab = 'beans';
let _editingBeanId = null;
let _pendingPhotoDataUrl = null;
let _identifyApplied = false;
let _photoPickTarget = null;
let _daysQuickPhotos = [];
let _daysSelectedBeanId = null;

// 日々タブ: 月カレンダー+選択日の年またぎ比較(3年/5年日記対応、2026-11-28)
let _daysCalYear = new Date().getFullYear();
let _daysCalMonth = new Date().getMonth(); // 0始まり
let _daysSelected = { year: _daysCalYear, month: _daysCalMonth, day: new Date().getDate() };

const ROAST_VALUES = ['浅煎り', '中浅煎り', '中煎り', '中深煎り', '深煎り'];
const PROCESS_VALUES = ['ウォッシュド', 'ナチュラル', 'ハニー', 'その他'];
const TASTE_KEYS = ['酸味', '苦味', '甘味', 'コク', '香り'];

// 5項目の味の評価をレーダーチャート(五角形)のSVGとして描画する。
// 1件も評価が入っていない場合は空文字を返す(呼び出し側で「情報なし」扱いにする)。
function tasteRadarSvg(taste, size) {
  const hasAny = TASTE_KEYS.some((k) => taste && taste[k] > 0);
  if (!hasAny) return '';
  const cx = size / 2;
  const cy = size / 2;
  const maxR = size * 0.32;
  const labelR = maxR + size * 0.14;
  const pt = (i, r) => {
    const angle = -Math.PI / 2 + i * (2 * Math.PI / 5);
    return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
  };
  const grid = [1, 2, 3, 4, 5].map((g) => {
    const points = TASTE_KEYS.map((_, i) => pt(i, (maxR * g) / 5).join(',')).join(' ');
    return `<polygon points="${points}" fill="none" stroke="var(--sand)" stroke-width="1"/>`;
  }).join('');
  const axes = TASTE_KEYS.map((_, i) => {
    const [x, y] = pt(i, maxR);
    return `<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" stroke="var(--sand)" stroke-width="1"/>`;
  }).join('');
  const dataPoints = TASTE_KEYS.map((k, i) => pt(i, (maxR * (taste[k] || 0)) / 5));
  const dataPoly = `<polygon points="${dataPoints.map((p) => p.join(',')).join(' ')}" fill="rgba(164,82,31,0.3)" stroke="var(--caramel)" stroke-width="2"/>`;
  const dots = dataPoints.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3" fill="var(--caramel)"/>`).join('');
  const labels = TASTE_KEYS.map((k, i) => {
    const [x, y] = pt(i, labelR);
    return `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="middle" font-size="${Math.max(10, size * 0.08)}" fill="var(--text-muted)" font-weight="700">${k}</text>`;
  }).join('');
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${grid}${axes}${dataPoly}${dots}${labels}</svg>`;
}
const GRADIENTS = [
  ['#C98B5A', '#6B3B1F'], ['#8A5A3C', '#3B2418'], ['#D9A66E', '#9A5B2E'],
  ['#B9784A', '#5E331B'], ['#D9A66E', '#8A5230'],
];

function gradientFor(id) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return GRADIENTS[h % GRADIENTS.length];
}

function beanThumbStyle(bean) {
  if (bean.photo) return `background-image:url(${bean.photo})`;
  const [a, b] = gradientFor(bean.id || 'x');
  return `background-image:linear-gradient(145deg,${a},${b})`;
}

function beanIconSvg(size) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" aria-hidden="true"><ellipse cx="24" cy="24" rx="12" ry="18" transform="rotate(35 24 24)" fill="#F6F0E8" fill-opacity="0.92"/><path d="M19 11c9 6-7 14 2 25" transform="rotate(35 24 24)" stroke="#8A5230" stroke-width="2.6" fill="none" stroke-linecap="round"/></svg>`;
}

/* ══════════════════════ 設定(localStorage) ══════════════════════ */
const SETTINGS_KEY = 'beandiary_settings';
const DEFAULT_SETTINGS = {
  autoFillEnabled: true,
  autoFillTaste: true,
  theme: 'auto',
  startupScreen: 'beans',
  lastUsedBeanId: null,
  preferenceAnalysis: null,
  faceIdLockEnabled: false,
};
let settings = { ...DEFAULT_SETTINGS };

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) settings = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch (_) { /* 読み込み失敗時は既定値のまま */ }
}
function saveSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

function applyTheme() {
  const html = document.documentElement;
  let effective = settings.theme;
  if (effective === 'auto') {
    effective = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  html.setAttribute('data-theme', effective);
}
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (settings.theme === 'auto') applyTheme();
});

// SG在住Navi(sg-weekend-app)のdoShare()と同じ方針: Web Share API優先、
// 無ければクリップボードコピーにフォールバック。Bean DiaryはApp Store/X等が
// まだ無いため、紹介ページ(/about)へのリンクのみのシンプルな構成にする。
const SHARE_URL = 'https://coffee.willoa.net/about';

// QRコード付きの共有シート(sg-weekend-appのopenQrShareSheet()と同じ方針、qrcode-generator.js流用)
function openShareSheet() {
  const canvas = document.getElementById('share-qr-canvas');
  if (canvas && !canvas.hasChildNodes()) {
    const qr = qrcode(0, 'M');
    qr.addData(SHARE_URL);
    qr.make();
    canvas.innerHTML = qr.createSvgTag(5, 4);
  }
  document.getElementById('share-overlay').classList.add('visible');
}
function closeShareSheet() {
  document.getElementById('share-overlay').classList.remove('visible');
}

async function shareApp() {
  const data = {
    title: 'Bean Diary',
    text: '豆と過ごす、毎日のコーヒー記録。Bean Diaryを使ってみませんか?',
    url: SHARE_URL,
  };
  if (navigator.share) {
    try { await navigator.share(data); } catch (_) { /* ユーザーがキャンセルした場合も含む */ }
  } else {
    await navigator.clipboard.writeText(`${data.text}\n${data.url}`);
    showToast('リンクをコピーしました');
  }
}

// 設定画面のフィードバックフォーム → /api/feedback → LINE通知(サーバー側で中継のみ、保存しない)
async function sendFeedback() {
  const textEl = document.getElementById('feedback-text');
  const text = textEl.value.trim();
  if (!text) { showToast('内容を入力してください'); return; }
  const btn = document.getElementById('feedback-send-btn');
  btn.disabled = true;
  try {
    const res = await fetch(API_BASE + '/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text }),
    });
    if (res.ok) {
      textEl.value = '';
      showToast('送信しました。ありがとうございます');
    } else {
      showToast('送信に失敗しました');
    }
  } catch (_) {
    showToast('送信に失敗しました。通信環境を確認してください');
  } finally {
    btn.disabled = false;
  }
}

function toggleSetting(key) {
  settings[key] = !settings[key];
  saveSettings();
  renderSettingsScreen();
}
function cycleThemeSetting() {
  const order = ['auto', 'light', 'dark'];
  settings.theme = order[(order.indexOf(settings.theme) + 1) % order.length];
  saveSettings();
  applyTheme();
  renderSettingsScreen();
}
function cycleStartupScreen() {
  settings.startupScreen = settings.startupScreen === 'beans' ? 'days' : 'beans';
  saveSettings();
  renderSettingsScreen();
}

function renderSettingsScreen() {
  document.getElementById('toggle-autofill').classList.toggle('on', settings.autoFillEnabled);
  document.getElementById('toggle-autofill-taste').classList.toggle('on', settings.autoFillTaste);
  const themeLabel = { auto: '自動(端末に合わせる)', light: 'ライト', dark: 'ダーク' }[settings.theme];
  document.getElementById('settings-theme-value').textContent = themeLabel;
  document.getElementById('settings-startup-value').textContent = settings.startupScreen === 'beans' ? '豆' : '日々';
  // Face IDロックはネイティブアプリ限定(Web版には相当の仕組みが無いため、ユーザー確認済み)
  document.getElementById('settings-security-section').style.display = _isCapacitorApp ? 'flex' : 'none';
  document.getElementById('toggle-face-id-lock').classList.toggle('on', settings.faceIdLockEnabled);
}

/* ══════════════════════ 画面遷移 ══════════════════════ */
const ALL_SCREENS = ['beans', 'days', 'wiki', 'preference', 'add', 'settings', 'quick-entry', 'entry-edit'];

// メインFABはどの主要タブ(豆/日々/豆知識)からでも共通。タップすると「豆を追加」
// 「ひとことを追加」を選べる小さなメニューがFABの真上に開く。
let _fabMenuOpen = false;
function toggleFabMenu() {
  if (_fabMenuOpen) closeFabMenu(); else openFabMenu();
}
function openFabMenu() {
  _fabMenuOpen = true;
  document.getElementById('fab-menu').classList.add('open');
  document.getElementById('main-fab').classList.add('menu-open');
  document.getElementById('fab-menu-backdrop').style.display = 'block';
}
function closeFabMenu() {
  _fabMenuOpen = false;
  document.getElementById('fab-menu').classList.remove('open');
  document.getElementById('main-fab').classList.remove('menu-open');
  document.getElementById('fab-menu-backdrop').style.display = 'none';
}
function fabAddBean() {
  closeFabMenu();
  openAddForm();
}
function fabAddEntry() {
  closeFabMenu();
  openQuickEntrySheetFromFab();
}

function showScreen(name) {
  closeFabMenu();
  ALL_SCREENS.forEach((s) => {
    document.getElementById('screen-' + s).classList.toggle('visible', s === name);
  });
  document.getElementById('bottom-nav').style.display = (name === 'settings' || name === 'quick-entry' || name === 'entry-edit') ? 'none' : 'flex';
  const showFab = name === 'beans' || name === 'days' || name === 'wiki';
  document.getElementById('quick-entry-fab-layer').style.display = showFab ? 'block' : 'none';
  adjustScreenPadding(name);
}

// ヘッダーはposition:fixedで画面上部に固定しているため通常フローから外れる。
// その分だけ.screenのpadding-topを実測値で補う(ヘッダーの高さは画面ごと・
// 端末のノッチ有無で変わるため固定値では合わない)。
function adjustScreenPadding(name) {
  const screenEl = document.getElementById('screen-' + name);
  const headerEl = screenEl.querySelector('.screen-header');
  if (!headerEl) return;
  screenEl.style.paddingTop = headerEl.offsetHeight + 'px';
}

function updateNavActiveState(highlight) {
  document.getElementById('nav-beans').classList.toggle('active', highlight === 'beans');
  document.getElementById('nav-days').classList.toggle('active', highlight === 'days');
  document.getElementById('nav-wiki').classList.toggle('active', highlight === 'wiki');
  document.getElementById('nav-preference').classList.toggle('active', highlight === 'preference');
}

function switchNav(screen) {
  if (screen === 'beans' || screen === 'days' || screen === 'wiki' || screen === 'preference') {
    _lastMainTab = screen;
    showScreen(screen);
    window.scrollTo(0, 0);
    updateNavActiveState(screen);
    if (screen === 'beans') renderBeansList();
    if (screen === 'days') renderDaysList();
    if (screen === 'wiki') renderWikiAccordion();
    if (screen === 'preference') renderPreferenceScreen();
  } else {
    showScreen(screen);
  }
}

/* ══════════════════════ 豆知識(ウィキ、1ページ・2段アコーディオン) ══════════════════════ */
let _expandedWikiCategoryIds = new Set();
let _expandedWikiIds = new Set();

const WIKI_CATEGORY_ICONS = {
  origin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
  variety: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 14c0-5 4-10 11-10 1 7-3 11-8 11-2 0-3-.3-3-1z"/><path d="M6 14c3-1 6-3 8-6"/></svg>',
  process: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.5s6 6.2 6 11a6 6 0 0 1-12 0c0-4.8 6-11 6-11z"/></svg>',
  roast: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 17c1.4 0 2-1.5 1.3-2.7-.5-.9-.2-1.8.4-2.3 1 1 1.3 2.5 1.3 2.5 1.5-1.5 2-4-.5-6 .3 1.5-.5 2-1 1.5-.4-2-2-3-2-3 .2 1.5-.8 3.2-1.6 4.2-.8 1-1.4 2-1.4 3.3z"/></svg>',
  taste: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16v11H10l-4 4v-4H4z"/></svg>',
  brew: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9h14v5a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5zM17 10h1.5a2.5 2.5 0 0 1 0 5H17M7 2v2M10 2v2M13 2v2"/></svg>',
  menu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8h14l-1.2 11a2 2 0 0 1-2 1.8H8.2a2 2 0 0 1-2-1.8L5 8z"/><path d="M8 8V5.5a4 4 0 0 1 8 0V8"/></svg>',
  equipment: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16l-6.5 8.5V19l-3 1.5v-8z"/></svg>',
  brand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
  glossary: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4.5A2.5 2.5 0 0 1 6.5 2H20v17H6.5A2.5 2.5 0 0 0 4 21.5v-17z"/><path d="M4 17h16"/></svg>',
};

function renderWikiAccordion() {
  const container = document.getElementById('wiki-grid');
  container.innerHTML = WIKI_CATEGORIES.map((cat) => {
    const open = _expandedWikiCategoryIds.has(cat.id);
    return `
      <div class="wiki-cat-card">
        <button class="wiki-cat-head" onclick="toggleWikiCategoryExpand('${cat.id}')">
          <span class="icon">${WIKI_CATEGORY_ICONS[cat.id] || ''}</span>
          <span class="label">${cat.label}</span>
          <span class="count">${cat.items.length}件</span>
          <svg class="chevron${open ? ' open' : ''}" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>
        </button>
        ${open ? `<div class="wiki-item-list">${wikiItemRowsHtml(cat.items)}</div>` : ''}
      </div>
    `;
  }).join('');
}

function wikiItemRowsHtml(items) {
  return items.map((item) => {
    const open = _expandedWikiIds.has(item.id);
    return `
      <div class="wiki-item-row">
        <div class="wiki-item-top" onclick="toggleWikiItemExpand('${item.id}')">
          <span class="wiki-item-title">${item.title}</span>
          <svg class="chevron${open ? ' open' : ''}" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>
        </div>
        ${open ? `<div class="wiki-item-body">${item.body}</div>` : ''}
      </div>
    `;
  }).join('');
}

function toggleWikiCategoryExpand(categoryId) {
  if (_expandedWikiCategoryIds.has(categoryId)) _expandedWikiCategoryIds.delete(categoryId);
  else _expandedWikiCategoryIds.add(categoryId);
  renderWikiAccordion();
}

function toggleWikiItemExpand(itemId) {
  if (_expandedWikiIds.has(itemId)) _expandedWikiIds.delete(itemId);
  else _expandedWikiIds.add(itemId);
  renderWikiAccordion();
}

/* ══════════════════════ 好み(記録サマリー + AI傾向分析) ══════════════════════
 * 記録サマリーはAI不要・端末内IndexedDBの集計のみ(即時表示)。
 * AI傾向分析は★評価付きの記録が5件以上の場合のみ有効化し、ユーザーが明示的に
 * 「分析する」ボタンを押したときだけ /api/recommend を呼ぶ(自動実行しない、設計書1参照)。
 * 分析結果は settings.preferenceAnalysis に保存し、次回タブを開いたときに再表示する。 */
const PREFERENCE_MIN_RATED_ENTRIES = 5;
// web_search込みで実測1分程度かかることがあるため、進捗バーは実時間に対する見込み進捗を表示する(サーバーは単発レスポンスで本当の進捗は返さない)。
const PREFERENCE_ANALYZE_ESTIMATED_MS = 60000;
let _preferenceAnalyzing = false;
let _preferenceAnalyzeStartedAt = 0;
let _preferenceAnalyzeTimer = null;

function preferenceAnalyzingStatusText() {
  const elapsed = Date.now() - _preferenceAnalyzeStartedAt;
  if (elapsed < 15000) return 'あなたの記録の傾向を調べています…';
  if (elapsed < 35000) return '似た豆をWeb検索しています…';
  return 'もう少しで完了します…(1分程度かかることがあります)';
}

function preferenceAnalyzingProgressPercent() {
  const elapsed = Date.now() - _preferenceAnalyzeStartedAt;
  return Math.min(95, (elapsed / PREFERENCE_ANALYZE_ESTIMATED_MS) * 100);
}

// 1秒ごとにDOMを直接書き換え、再描画せずに進捗バー/テキストだけ更新する。
// 好み画面は他タブへ切り替えてもDOMごと破棄されない(showScreenはdisplay切替のみ)ため、
// ユーザーが豆/日々/豆知識タブを見ている間も分析(fetch)はバックグラウンドで継続する。
function tickPreferenceAnalyzingProgress() {
  const bar = document.getElementById('preference-analysis-progress-bar');
  const text = document.getElementById('preference-analysis-loading-text');
  if (bar && text) {
    bar.style.width = preferenceAnalyzingProgressPercent() + '%';
    text.textContent = preferenceAnalyzingStatusText();
  }
}

// 好みタブ以外を見ている間も分析中であることが分かるよう、ボトムナビのアイコンに
// 点滅バッジを出す(分析自体はこの表示と無関係に継続している)。
function updateNavAnalyzingBadge() {
  document.getElementById('nav-preference').classList.toggle('analyzing', _preferenceAnalyzing);
}

// 成功時、95%止まりのバーを100%まで一気に進めて「完了しました」を一瞬見せてから
// 結果表示に切り替える(進捗が尻切れにならないようにする演出)。
function snapPreferenceAnalyzingProgressToComplete() {
  const bar = document.getElementById('preference-analysis-progress-bar');
  const text = document.getElementById('preference-analysis-loading-text');
  if (!bar || !text) return Promise.resolve();
  bar.style.transition = 'width 0.4s ease';
  bar.style.width = '100%';
  text.textContent = '完了しました';
  return new Promise((resolve) => setTimeout(resolve, 400));
}

// 記録した豆の種類数・日々の記録総数・★評価付き件数・記録開始からの日数を集計する。
function computePreferenceSummary() {
  const ratedCount = entriesCache.filter((e) => e.rating > 0).length;
  const createdDates = [
    ...beansCache.map((b) => b.createdAt),
    ...entriesCache.map((e) => e.createdAt),
  ].filter(Boolean).map((d) => new Date(d).getTime()).filter((t) => !isNaN(t));
  let days = 0;
  if (createdDates.length > 0) {
    const earliest = Math.min(...createdDates);
    days = Math.max(0, Math.floor((Date.now() - earliest) / (24 * 60 * 60 * 1000)));
  }
  return {
    beanCount: beansCache.length,
    entryCount: entriesCache.length,
    ratedCount,
    days,
  };
}

// ★評価付きのentriesのみを取り、紐づくbeanのorigin/roast/processと結合した軽量配列を返す。
// text/photo/name/shopは送らない(プライバシー方針、設計書1参照)。
function ratedEntriesForRecommend() {
  return entriesCache
    .filter((e) => e.rating > 0)
    .map((e) => {
      const bean = beansCache.find((b) => b.id === e.beanId);
      return {
        origin: (bean && bean.origin) || '',
        roast: (bean && bean.roast) || '',
        process: (bean && bean.process) || '',
        brew: e.brew || '',
        rating: e.rating,
      };
    });
}

function preferenceSummaryHtml() {
  const s = computePreferenceSummary();
  return `
    <div class="preference-summary-section">
      <div class="preference-section-title">記録サマリー</div>
      <div class="preference-summary-grid">
        <div class="preference-summary-card">
          <div class="value">${s.beanCount}</div>
          <div class="label">種類の豆</div>
        </div>
        <div class="preference-summary-card">
          <div class="value">${s.entryCount}</div>
          <div class="label">日々の記録</div>
        </div>
        <div class="preference-summary-card">
          <div class="value">${s.ratedCount}</div>
          <div class="label">★評価付きの記録</div>
        </div>
        <div class="preference-summary-card">
          <div class="value">${s.days}</div>
          <div class="label">日、記録を継続中</div>
        </div>
      </div>
    </div>
  `;
}

/* ──────────────── フレーバーマップ(散布図、設計書3) ────────────────
 * X軸=酸味・Y軸=コク(各0-5)。AI不要、既存beansCache/entriesCacheの集計のみ。
 * tasteRadarSvg()と同じ「テンプレート文字列でSVGを手書き組み立て」方式を踏襲する。 */
const FLAVOR_MAP_FAVORITE_THRESHOLD = 4;

// taste入力済み(酸味>0 または コク>0)の豆だけを散布図用データに変換する。
function computeFlavorMapPoints() {
  return beansCache
    .filter((b) => b.taste && (b.taste['酸味'] > 0 || b.taste['コク'] > 0))
    .map((b) => {
      const avgRating = computeBeanRating(b.id);
      return {
        beanId: b.id,
        name: b.name || '',
        x: b.taste['酸味'] || 0,
        y: b.taste['コク'] || 0,
        avgRating,
        isFavorite: avgRating >= FLAVOR_MAP_FAVORITE_THRESHOLD,
      };
    });
}

// 酸味(X)・コク(Y)の散布図をSVGで組み立てる。Y軸はSVG座標が上0のため、
// 「コクが高いほど上」になるよう反転させる(size - マッピング結果)。
function flavorMapSvg(points, size) {
  const pad = size * 0.14;
  const plotSize = size - pad * 2;
  const scale = (v) => pad + (v / 5) * plotSize;
  const mapX = (x) => scale(x);
  const mapY = (y) => size - scale(y); // 反転

  const midX = pad + plotSize / 2;
  const midY = pad + plotSize / 2;

  // 中央を通る十字線のみ(5×5の目盛りグリッドは象限ラベル・データ点と重なり視認性を下げるため削除)
  const axisCross = `<line x1="${midX}" y1="${pad}" x2="${midX}" y2="${size - pad}" stroke="var(--sand)" stroke-width="1.5"/>` +
    `<line x1="${pad}" y1="${midY}" x2="${size - pad}" y2="${midY}" stroke="var(--sand)" stroke-width="1.5"/>`;

  // 象限ラベル(各象限の外側の角付近に小さく・低コントラストで配置し、データ点と重なりにくくする)
  const quadLabelFontSize = Math.max(11, size * 0.03);
  const quadLabels = `
    <text x="${pad + plotSize * 0.03}" y="${size - pad * 0.45}" text-anchor="start" font-size="${quadLabelFontSize}" fill="var(--text-muted)" opacity="0.35">穏やか・軽やか</text>
    <text x="${size - pad * 0.45}" y="${size - pad * 0.45}" text-anchor="end" font-size="${quadLabelFontSize}" fill="var(--text-muted)" opacity="0.35">さっぱり・華やか</text>
    <text x="${pad + plotSize * 0.03}" y="${pad * 0.9}" text-anchor="start" font-size="${quadLabelFontSize}" fill="var(--text-muted)" opacity="0.35">コク深い・まろやか</text>
    <text x="${size - pad * 0.45}" y="${pad * 0.9}" text-anchor="end" font-size="${quadLabelFontSize}" fill="var(--text-muted)" opacity="0.35">パワフル・鮮烈</text>
  `;

  // 軸ラベル
  const axisLabelFontSize = Math.max(11, size * 0.036);
  const axisLabels = `
    <text x="${size - pad}" y="${size - pad * 0.35}" text-anchor="end" font-size="${axisLabelFontSize}" fill="var(--text-muted)" font-weight="700">酸味 →</text>
    <text x="${pad * 0.5}" y="${pad * 0.9}" text-anchor="start" font-size="${axisLabelFontSize}" fill="var(--text-muted)" font-weight="700">コク ↑</text>
  `;

  // データ点(評価なしでも最小サイズで通常描画。avgRating===0 ≠ 低評価)
  const dots = points.map((p) => {
    const cx = mapX(p.x);
    const cy = mapY(p.y);
    const r = p.isFavorite
      ? 7 + Math.min(3, p.avgRating - FLAVOR_MAP_FAVORITE_THRESHOLD) * 1.5
      : 5 + p.avgRating * 0.6;
    const fill = p.isFavorite ? 'var(--caramel)' : 'var(--sand)';
    const stroke = p.isFavorite ? 'var(--espresso-light)' : 'var(--text-muted)';
    const glow = p.isFavorite ? `<circle cx="${cx}" cy="${cy}" r="${r + 5}" fill="var(--caramel)" opacity="0.22"/>` : '';
    return `${glow}<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="1.5" opacity="${p.isFavorite ? 0.95 : 0.75}"><title>${escapeHtml(p.name)}</title></circle>`;
  }).join('');

  return `<svg width="100%" viewBox="0 0 ${size} ${size}" class="flavor-map-svg">${axisCross}${quadLabels}${dots}${axisLabels}</svg>`;
}

function flavorMapSectionHtml() {
  const points = computeFlavorMapPoints();
  let bodyHtml;
  if (points.length === 0) {
    bodyHtml = `
      <div class="empty-state">
        <div class="empty-title">まだ味の記録がありません</div>
        <div class="empty-desc">豆の追加・編集画面で酸味・コクを入力すると<br>フレーバーマップに表示されます</div>
      </div>
    `;
  } else {
    bodyHtml = `
      <div class="flavor-map-card">
        ${flavorMapSvg(points, 280)}
        <div class="flavor-map-legend">
          <span class="flavor-map-legend-item"><span class="flavor-map-legend-dot favorite"></span>お気に入り(★4以上)</span>
          <span class="flavor-map-legend-item"><span class="flavor-map-legend-dot"></span>その他の豆</span>
        </div>
      </div>
    `;
  }
  return `
    <div class="preference-section-title">フレーバーマップ</div>
    ${bodyHtml}
  `;
}

/* ──────────────── 産地×焙煎度マトリクス(ヒートマップ、設計書3) ────────────────
 * origin自由入力テキストをキーワード部分一致でグルーピングする。大文字小文字・
 * 全角半角を問わない簡易正規化(NFKC+小文字化)で十分とする。 */
const ORIGIN_GROUPS = [
  { id: 'africa', label: 'アフリカ', keywords: ['アフリカ', 'エチオピア', 'ethiopia', 'ケニア', 'kenya', 'ルワンダ', 'rwanda', 'タンザニア', 'tanzania', 'ウガンダ', 'uganda', 'ブルンジ', 'burundi', 'イエメン', 'yemen'] },
  { id: 'latin', label: '中南米', keywords: ['中南米', '南米', '中米', 'ブラジル', 'brazil', 'コロンビア', 'colombia', 'グアテマラ', 'guatemala', 'コスタリカ', 'costa rica', 'パナマ', 'panama', 'ホンジュラス', 'honduras', 'ペルー', 'peru', 'エルサルバドル', 'el salvador', 'ニカラグア', 'nicaragua', 'メキシコ', 'mexico', 'ボリビア', 'bolivia', 'エクアドル', 'ecuador'] },
  { id: 'asia_pacific', label: 'アジア', keywords: ['アジア', '太平洋', 'インドネシア', 'indonesia', 'ベトナム', 'vietnam', 'インド', 'india', '中国', 'china', 'パプアニューギニア', 'papua', 'ハワイ', 'hawaii', 'タイ', 'thailand', 'ラオス', 'laos', '台湾', 'taiwan', 'フィリピン', 'philippines', '東ティモール', 'timor'] },
];

// 全角半角・大文字小文字を問わない簡易正規化(NFKC+小文字化)。
function _normalizeOriginText(s) {
  return (s || '').normalize('NFKC').toLowerCase();
}

// originの自由入力テキストをキーワード部分一致でORIGIN_GROUPSのいずれかに分類する。
// 空文字は「未設定」、いずれにも一致しなければ「その他/不明」として集計に含める(除外しない)。
function groupOrigin(originString) {
  const norm = _normalizeOriginText(originString);
  if (!norm) return '未設定';
  for (const group of ORIGIN_GROUPS) {
    if (group.keywords.some((kw) => norm.includes(_normalizeOriginText(kw)))) return group.label;
  }
  return 'その他/不明';
}

const ORIGIN_GROUP_ROW_LABELS = [...ORIGIN_GROUPS.map((g) => g.label), 'その他/不明', '未設定'];

// 産地グループ×焙煎度のセルごとに、rating>0のentriesを集めて平均★評価・件数(豆の種類数)を算出する。
// roast未設定の豆は列に入れられないため集計から除外する(呼び出し側で件数を注記する)。
function computeOriginRoastMatrix() {
  const cells = {}; // key: `${rowLabel}__${roast}` -> { sum, count, beanIds:Set }
  let unroastedCount = 0;
  const usedRowLabels = new Set();

  beansCache.forEach((bean) => {
    if (!bean.roast || !ROAST_VALUES.includes(bean.roast)) {
      unroastedCount++;
      return;
    }
    const rowLabel = groupOrigin(bean.origin);
    usedRowLabels.add(rowLabel);
    const key = rowLabel + '__' + bean.roast;
    if (!cells[key]) cells[key] = { sum: 0, ratedCount: 0, beanIds: new Set() };
    const beanRatedEntries = entriesCache.filter((e) => e.beanId === bean.id && e.rating > 0);
    if (beanRatedEntries.length > 0) {
      cells[key].beanIds.add(bean.id);
      beanRatedEntries.forEach((e) => {
        cells[key].sum += e.rating;
        cells[key].ratedCount += 1;
      });
    }
  });

  const rows = ORIGIN_GROUP_ROW_LABELS.filter((label) => usedRowLabels.has(label)).map((rowLabel) => {
    const cellsForRow = ROAST_VALUES.map((roast) => {
      const key = rowLabel + '__' + roast;
      const c = cells[key];
      if (!c || c.beanIds.size === 0) return { avgRating: 0, beanCount: 0, hasData: false };
      return { avgRating: c.sum / c.ratedCount, beanCount: c.beanIds.size, hasData: true };
    });
    return { rowLabel, cells: cellsForRow };
  });

  // 色の濃淡はmin-max正規化のため、実際にデータが存在するセルの平均★評価の範囲を求める。
  const ratedAvgs = rows.flatMap((row) => row.cells.filter((c) => c.hasData).map((c) => c.avgRating));
  const minRating = ratedAvgs.length > 0 ? Math.min(...ratedAvgs) : 0;
  const maxRating = ratedAvgs.length > 0 ? Math.max(...ratedAvgs) : 0;

  return { rows, unroastedCount, minRating, maxRating };
}

// セルの平均★評価に応じたopacity(0〜1)を返す。var(--caramel)ベースのtint表現に使う。
// 固定の0-5スケールではなく、実データのmin〜maxの範囲内で相対的に正規化する(狭いレンジでも濃淡の差が出るように)。
// min===max(該当セルが1つしかない等)の場合はゼロ除算を避け、中間程度の濃さで表示する。
function _originRoastCellOpacity(avgRating, minRating, maxRating) {
  if (avgRating <= 0) return 0;
  if (maxRating <= minRating) return 0.5;
  const t = (avgRating - minRating) / (maxRating - minRating);
  return 0.18 + t * 0.7;
}

function originRoastMatrixSectionHtml() {
  const { rows, unroastedCount, minRating, maxRating } = computeOriginRoastMatrix();
  let bodyHtml;
  if (rows.length === 0) {
    bodyHtml = `
      <div class="empty-state">
        <div class="empty-title">まだ産地×焙煎度のデータがありません</div>
        <div class="empty-desc">豆の産地・焙煎度を記録して<br>★評価付きのひとことを書くと表示されます</div>
      </div>
    `;
  } else {
    const headerRow = `
      <div class="origin-roast-row origin-roast-header">
        <div class="origin-roast-row-label"></div>
        ${ROAST_VALUES.map((r) => `<div class="origin-roast-col-label">${escapeHtml(r)}</div>`).join('')}
      </div>
    `;
    const dataRows = rows.map((row) => `
      <div class="origin-roast-row">
        <div class="origin-roast-row-label">${escapeHtml(row.rowLabel)}</div>
        ${row.cells.map((cell) => {
          if (!cell.hasData) {
            return `<div class="origin-roast-cell empty-zone"><div class="origin-roast-cell-value">-</div></div>`;
          }
          const opacity = _originRoastCellOpacity(cell.avgRating, minRating, maxRating);
          return `<div class="origin-roast-cell" style="--cell-opacity:${opacity}"><div class="origin-roast-cell-value">${cell.avgRating.toFixed(1)}</div><div class="origin-roast-cell-count">${cell.beanCount}種</div></div>`;
        }).join('')}
      </div>
    `).join('');
    bodyHtml = `
      <div class="origin-roast-matrix-card">
        <div class="origin-roast-grid">${headerRow}${dataRows}</div>
        <div class="origin-roast-legend">
          <span class="origin-roast-legend-swatch" style="--cell-opacity:0.2"></span>低い
          <span class="origin-roast-legend-swatch" style="--cell-opacity:0.5"></span>普通
          <span class="origin-roast-legend-swatch" style="--cell-opacity:0.88"></span>高い
        </div>
        <div class="origin-roast-note">- = この組み合わせはまだ記録がありません</div>
        ${unroastedCount > 0 ? `<div class="origin-roast-note">焙煎度未設定の豆が${unroastedCount}件あります</div>` : ''}
      </div>
    `;
  }
  return `
    <div class="preference-section-title">産地×焙煎度マップ</div>
    ${bodyHtml}
  `;
}

function preferenceRecommendationCardHtml(rec) {
  return `
    <div class="preference-reco-card">
      <div class="preference-reco-title">${escapeHtml(rec.name || '')}</div>
      ${rec.shop ? `<div class="preference-reco-shop">${escapeHtml(rec.shop)}</div>` : ''}
      <div class="preference-reco-tags">
        ${rec.origin ? `<span class="chip">${escapeHtml(rec.origin)}</span>` : ''}
        ${rec.roast ? `<span class="chip">${escapeHtml(rec.roast)}</span>` : ''}
        ${rec.process ? `<span class="chip">${escapeHtml(rec.process)}</span>` : ''}
      </div>
      <div class="preference-reco-reason">${escapeHtml(rec.reason || '')}</div>
      ${rec.source_url ? `<a href="${escapeHtml(rec.source_url)}" target="_blank" rel="noopener" class="preference-reco-link">販売ページを見る</a>` : ''}
    </div>
  `;
}

function renderPreferenceScreen() {
  const container = document.getElementById('preference-content');
  const rated = ratedEntriesForRecommend();
  const ratedCount = rated.length;
  const analysis = settings.preferenceAnalysis;

  let analysisSectionHtml = '';
  if (ratedCount < PREFERENCE_MIN_RATED_ENTRIES) {
    const remaining = PREFERENCE_MIN_RATED_ENTRIES - ratedCount;
    analysisSectionHtml = `
      <div class="preference-section-title">AI傾向分析・おすすめ</div>
      <div class="empty-state">
        <div class="empty-title">もう少し記録をためましょう</div>
        <div class="empty-desc">あと${remaining}件、★付きの記録をためると<br>AIによる傾向分析が使えます</div>
      </div>
    `;
  } else {
    const hasNew = analysis && ratedCount > analysis.basedOnCount;
    const analyzeLabel = !analysis ? '分析する' : (hasNew ? '更新する' : '再分析する');
    const analyzingHtml = _preferenceAnalyzing
      ? `
        <div class="preference-analysis-loading">
          <div class="preference-analysis-progress-track"><div class="preference-analysis-progress-bar" id="preference-analysis-progress-bar" style="width:${preferenceAnalyzingProgressPercent()}%"></div></div>
          <div id="preference-analysis-loading-text">${preferenceAnalyzingStatusText()}</div>
        </div>
      `
      : '';
    analysisSectionHtml = `
      <div class="preference-section-title">AI傾向分析・おすすめ</div>
      <div class="preference-privacy-note">分析のため、記録の傾向(産地・焙煎度など)を外部のAIサービスに送信します。</div>
      ${analysis ? `
        ${hasNew ? `<div class="preference-update-badge">${ratedCount - analysis.basedOnCount}件の新しい記録があります</div>` : ''}
        <div class="preference-analysis-card">
          <div class="preference-analysis-summary">${escapeHtml(analysis.summary || '')}</div>
        </div>
        <div class="preference-reco-list">
          ${(analysis.recommendations || []).map(preferenceRecommendationCardHtml).join('')}
        </div>
      ` : ''}
      ${analyzingHtml}
      <button class="preference-analyze-btn${hasNew ? ' highlight' : ''}" ${_preferenceAnalyzing ? 'disabled' : ''} onclick="if(!_touchGuard()) runPreferenceAnalysis()">${analyzeLabel}</button>
    `;
  }

  container.innerHTML = preferenceSummaryHtml() +
    `<div class="flavor-map-section">${flavorMapSectionHtml()}</div>` +
    `<div class="origin-roast-section">${originRoastMatrixSectionHtml()}</div>` +
    `<div class="preference-analysis-section">${analysisSectionHtml}</div>`;
}

async function runPreferenceAnalysis() {
  if (_preferenceAnalyzing) return;
  const rated = ratedEntriesForRecommend();
  if (rated.length < PREFERENCE_MIN_RATED_ENTRIES) return;

  _preferenceAnalyzing = true;
  _preferenceAnalyzeStartedAt = Date.now();
  renderPreferenceScreen();
  updateNavAnalyzingBadge();
  _preferenceAnalyzeTimer = setInterval(tickPreferenceAnalyzingProgress, 1000);

  try {
    const res = await fetch(API_BASE + '/api/recommend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entries: rated }),
    });
    if (!res.ok) throw new Error('recommend failed');
    const data = await res.json();
    settings.preferenceAnalysis = {
      summary: data.summary || '',
      recommendations: data.recommendations || [],
      analyzedAt: new Date().toISOString(),
      basedOnCount: rated.length,
    };
    saveSettings();
    clearInterval(_preferenceAnalyzeTimer);
    _preferenceAnalyzeTimer = null;
    await snapPreferenceAnalyzingProgressToComplete();
    showToast('AI傾向分析が完了しました');
  } catch (_) {
    showToast('分析に失敗しました。しばらくしてからお試しください');
  } finally {
    clearInterval(_preferenceAnalyzeTimer);
    _preferenceAnalyzeTimer = null;
    _preferenceAnalyzing = false;
    updateNavAnalyzingBadge();
    renderPreferenceScreen();
  }
}

function openSettings() {
  showScreen('settings');
  renderSettingsScreen();
  document.getElementById('settings-version').textContent = '読み込み中…';
  fetch(API_BASE + '/api/version').then((r) => r.json()).then((d) => {
    document.getElementById('settings-version').textContent = d.version || '-';
  }).catch(() => {
    document.getElementById('settings-version').textContent = '-';
  });
}

/* ══════════════════════ トースト・確認ダイアログ ══════════════════════ */
function showToast(message) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.classList.add('visible');
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.remove('visible'), 2200);
}

function showConfirm(message, { danger = false, okLabel = 'OK' } = {}) {
  return new Promise((resolve) => {
    const overlay = document.getElementById('confirm-overlay');
    const okBtn = document.getElementById('confirm-ok-btn');
    const cancelBtn = document.getElementById('confirm-cancel-btn');
    document.getElementById('confirm-message').textContent = message;
    okBtn.textContent = okLabel;
    okBtn.classList.toggle('danger', danger);
    overlay.classList.add('visible');

    function cleanup(result) {
      overlay.classList.remove('visible');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      resolve(result);
    }
    function onOk() { cleanup(true); }
    function onCancel() { cleanup(false); }
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
  });
}

/* ══════════════════════ 画像縮小(Canvas、長辺900px・JPEG0.8) ══════════════════════ */
function resizeImageElement(img) {
  const maxEdge = 900;
  let { width, height } = img;
  if (width > maxEdge || height > maxEdge) {
    if (width >= height) {
      height = Math.round((height * maxEdge) / width);
      width = maxEdge;
    } else {
      width = Math.round((width * maxEdge) / height);
      height = maxEdge;
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(img, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', 0.8);
}

function resizeDataUrl(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onerror = () => reject(new Error('image load failed'));
    img.onload = () => resolve(resizeImageElement(img));
    img.src = dataUrl;
  });
}

function resizeImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resizeDataUrl(reader.result).then(resolve, reject);
    reader.readAsDataURL(file);
  });
}

function applyPickedPhoto(target, dataUrl) {
  if (target !== 'add') return;
  _pendingPhotoDataUrl = dataUrl;
  _identifyApplied = false;
  const preview = document.getElementById('add-photo-preview');
  preview.style.backgroundImage = `url(${dataUrl})`;
  preview.querySelector('svg').style.display = 'none';
  preview.querySelector('.cam-fab').style.display = 'grid';
  if (settings.autoFillEnabled) {
    document.getElementById('identify-trigger').style.display = 'block';
  }
}

const MAX_QUICK_ENTRY_PHOTOS = 3;

// 日々のひとことの写真は複数枚(最大MAX_QUICK_ENTRY_PHOTOS)まとめて追加できる。
// 既存の添付数+今回選んだ枚数が上限を超える分は切り捨て、その旨をトーストで伝える。
function addQuickEntryPhotos(dataUrls) {
  const remaining = MAX_QUICK_ENTRY_PHOTOS - _daysQuickPhotos.length;
  if (remaining <= 0 || !dataUrls.length) {
    showToast(`写真は${MAX_QUICK_ENTRY_PHOTOS}枚まで添付できます`);
    return;
  }
  const toAdd = dataUrls.slice(0, remaining);
  _daysQuickPhotos.push(...toAdd);
  renderQuickEntryPhotos();
  showToast(dataUrls.length > toAdd.length ? `写真は${MAX_QUICK_ENTRY_PHOTOS}枚までです` : '写真を添付しました');
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  });
}

// 常にMAX_QUICK_ENTRY_PHOTOS枚分のスロットを表示し、埋まっていない分は「＋写真」のまま
// 残す(参考UIに合わせて、何枚まで追加できるか一目で分かるようにする、2026-11-30)。
function renderQuickEntryPhotos() {
  const wrap = document.getElementById('quick-entry-photos');
  const slots = [];
  for (let i = 0; i < MAX_QUICK_ENTRY_PHOTOS; i++) {
    const url = _daysQuickPhotos[i];
    if (url) {
      slots.push(`
        <div class="photo-thumb-multi" style="background-image:url(${url})" onclick="openPhotoLightbox(_daysQuickPhotos, ${i}, event)">
          <button class="photo-thumb-remove" aria-label="写真を削除" onclick="removeQuickEntryPhoto(${i}, event)">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M5 5l14 14M19 5L5 19"/></svg>
          </button>
        </div>`);
    } else {
      slots.push(`
        <button class="photo-add-slot" aria-label="写真を追加" onclick="if(!_touchGuard()) pickPhoto('days')">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
        </button>`);
    }
  }
  wrap.innerHTML = slots.join('');
}

function removeQuickEntryPhoto(index, event) {
  event.stopPropagation();
  _daysQuickPhotos.splice(index, 1);
  renderQuickEntryPhotos();
}

// ひとことの入力欄(今日の一言シート・編集シート共用)は内容に合わせて自然に伸びる
function autoGrowTextarea(el) {
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';
}

/* ══════════════════════ 写真ライトボックス(タップで拡大表示) ══════════════════════
 * アルバム画面のような一覧機能は作らず、小さいサムネイル(entry-photo-frame・
 * photo-thumb-multi)をタップしたときに単純に大きく見られるだけの軽量な拡大表示。
 * 複数枚ある場合は前へ/次へで同じ写真群内を移動できる。 */
let _lightboxPhotos = [];
let _lightboxIndex = 0;

function openPhotoLightbox(photos, index, event) {
  if (event) event.stopPropagation();
  if (!photos || !photos.length) return;
  _lightboxPhotos = photos;
  _lightboxIndex = ((index % photos.length) + photos.length) % photos.length;
  renderPhotoLightbox();
  document.getElementById('photo-lightbox-overlay').classList.add('visible');
}

function renderPhotoLightbox() {
  document.getElementById('photo-lightbox-img').src = _lightboxPhotos[_lightboxIndex] || '';
  const multi = _lightboxPhotos.length > 1;
  document.getElementById('photo-lightbox-prev').style.display = multi ? 'grid' : 'none';
  document.getElementById('photo-lightbox-next').style.display = multi ? 'grid' : 'none';
}

function stepPhotoLightbox(delta, event) {
  if (event) event.stopPropagation();
  if (!_lightboxPhotos.length) return;
  _lightboxIndex = (_lightboxIndex + delta + _lightboxPhotos.length) % _lightboxPhotos.length;
  renderPhotoLightbox();
}

function closePhotoLightbox() {
  document.getElementById('photo-lightbox-overlay').classList.remove('visible');
}

/* ══════════════════════ 音声入力 ══════════════════════
 * ネイティブアプリ(Capacitor)ではWeb Speech APIが使えない(SafariのWKWebView共通の
 * 制限)ため@capacitor-community/speech-recognition(ios-app/package.jsonで導入済み)を
 * 使う。Cameraプラグインと同じく、バンドラーを使わない構成のためグローバルの
 * Capacitor.Pluginsから取得する。Web版(Capacitor非搭載)は従来通りWeb Speech APIを使う。 */
let _voiceRecognition = null;
let _voiceListening = false;

// ☕豆へのひとこと・📝日常のひとことそれぞれに個別のマイクボタンがあるため(設計書2)、
// どちらのtextarea/ボタンを対象にするかを引数で受け取る。
function toggleVoiceInput(targetInputId, targetBtnId) {
  const NativeSpeech = window.Capacitor?.isNativePlatform?.() && window.Capacitor.Plugins?.SpeechRecognition;
  if (NativeSpeech) return toggleNativeVoiceInput(NativeSpeech, targetInputId, targetBtnId);
  toggleWebVoiceInput(targetInputId, targetBtnId);
}

async function toggleNativeVoiceInput(NativeSpeech, targetInputId, targetBtnId) {
  const btn = document.getElementById(targetBtnId);
  if (_voiceListening) {
    await NativeSpeech.stop();
    return;
  }
  try {
    const { available } = await NativeSpeech.available();
    if (!available) { showToast('この端末は音声入力に対応していません'); return; }
    const perm = await NativeSpeech.requestPermissions();
    if (perm.speechRecognition !== 'granted') {
      showToast('音声入力にはマイク・音声認識の権限が必要です');
      return;
    }
    _voiceListening = true;
    btn.classList.add('recording');
    const result = await NativeSpeech.start({ language: 'ja-JP', partialResults: false, popup: false });
    const transcript = (result && result.matches && result.matches[0]) ? result.matches[0].trim() : '';
    if (transcript) {
      const input = document.getElementById(targetInputId);
      input.value = input.value ? `${input.value} ${transcript}` : transcript;
      autoGrowTextarea(input);
    }
  } catch (err) {
    showToast('音声入力を認識できませんでした');
  } finally {
    _voiceListening = false;
    btn.classList.remove('recording');
  }
}

function toggleWebVoiceInput(targetInputId, targetBtnId) {
  const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognitionCtor) {
    showToast('この端末・ブラウザは音声入力に対応していません');
    return;
  }
  if (_voiceListening) {
    _voiceRecognition && _voiceRecognition.stop();
    return;
  }
  const btn = document.getElementById(targetBtnId);
  const recognition = new SpeechRecognitionCtor();
  recognition.lang = 'ja-JP';
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;
  recognition.onstart = () => {
    _voiceListening = true;
    btn.classList.add('recording');
  };
  recognition.onresult = (e) => {
    const transcript = e.results[0][0].transcript.trim();
    if (!transcript) return;
    const input = document.getElementById(targetInputId);
    input.value = input.value ? `${input.value} ${transcript}` : transcript;
    autoGrowTextarea(input);
  };
  recognition.onerror = () => {
    showToast('音声入力を認識できませんでした');
  };
  recognition.onend = () => {
    _voiceListening = false;
    btn.classList.remove('recording');
    _voiceRecognition = null;
  };
  _voiceRecognition = recognition;
  recognition.start();
}

// ネイティブアプリ(Capacitor)では@capacitor/camera(ios-app/package.jsonで導入済み)を使う。
// バンドラーを使わない構成のため、ESモジュールimportではなくグローバルのCapacitor.Pluginsから
// 取得する(姉妹アプリ共通の規約)。CameraSource.Promptは「カメラで撮る/フォトライブラリから選ぶ」の
// 2択のみを表示し(Web版のinput要素で出る「ファイルを選択」に相当する項目は出ない)。
// Web版(Capacitor非搭載)では従来通りinput要素のクリックにフォールバックする。
async function pickPhoto(target) {
  _photoPickTarget = target;
  const Camera = window.Capacitor?.isNativePlatform?.() && window.Capacitor.Plugins?.Camera;
  if (!Camera) {
    // ネイティブアプリなのにCameraプラグインが取得できない異常系を切り分けるための
    // 診断トースト(「タップしても起動しない」report, 2026-11-24)。Web版では常にこの
    // 分岐を通る(正常)ため_isCapacitorAppの時だけ表示する。
    if (_isCapacitorApp) showToast('カメラ機能を初期化できませんでした');
    document.getElementById(target === 'days' ? 'photo-input-multi' : 'photo-input').click();
    return;
  }

  // 日々のひとことの写真は複数選択(最大MAX_QUICK_ENTRY_PHOTOS枚)に対応するため、
  // 単発選択のgetPhotoではなくpickImages(フォトライブラリの複数選択)を使う。
  // pickImagesはカメラ撮影のプロンプトを持たない(ライブラリ専用)ため、豆本体の
  // 写真(target==='add')は従来通りgetPhoto({source:'PROMPT'})のままにする。
  if (target === 'days') {
    const remaining = MAX_QUICK_ENTRY_PHOTOS - _daysQuickPhotos.length;
    if (remaining <= 0) { showToast(`写真は${MAX_QUICK_ENTRY_PHOTOS}枚まで添付できます`); return; }
    try {
      const { photos } = await Camera.pickImages({ quality: 90, limit: remaining });
      if (!photos || !photos.length) return;
      const dataUrls = [];
      for (const p of photos) {
        const blob = await (await fetch(p.webPath)).blob();
        const dataUrl = await blobToDataUrl(blob);
        dataUrls.push(await resizeDataUrl(dataUrl));
      }
      addQuickEntryPhotos(dataUrls);
    } catch (err) {
      if (err && err.message && !/cancel/i.test(err.message)) {
        showToast('写真を選択できませんでした: ' + err.message);
      }
    }
    return;
  }

  try {
    const photo = await Camera.getPhoto({
      source: 'PROMPT',
      resultType: 'dataUrl',
      quality: 90,
      correctOrientation: true,
    });
    const resized = await resizeDataUrl(photo.dataUrl);
    applyPickedPhoto(target, resized);
  } catch (err) {
    // ユーザーがキャンセルした場合もここに来るため、キャンセル以外のみ表示する。
    // 「タップしても起動しない」report (2026-11-24) の原因切り分け用。
    if (err && err.message && !/cancel/i.test(err.message)) {
      showToast('カメラを起動できませんでした: ' + err.message);
    }
  }
}

document.getElementById('photo-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  let dataUrl;
  try {
    dataUrl = await resizeImageFile(file);
  } catch (_) {
    showToast('写真の読み込みに失敗しました');
    return;
  }
  applyPickedPhoto(_photoPickTarget, dataUrl);
});

// Web版(Capacitor非搭載)でのdays向け複数選択フォールバック。<input multiple>で
// 複数ファイルを受け取り、上限はaddQuickEntryPhotosに任せる。
document.getElementById('photo-input-multi').addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = '';
  if (!files.length) return;
  try {
    const dataUrls = await Promise.all(files.map((f) => resizeImageFile(f)));
    addQuickEntryPhotos(dataUrls);
  } catch (_) {
    showToast('写真の読み込みに失敗しました');
  }
});

/* ══════════════════════ 豆一覧 ══════════════════════ */
function renderRoastFilterChips() {
  const row = document.getElementById('roast-filter-row');
  const options = [['all', 'すべて'], ...ROAST_VALUES.map((r) => [r, r])];
  row.innerHTML = options.map(([value, label]) =>
    `<button class="chip${roastFilter === value ? ' active' : ''}" data-roast="${value}">${label}</button>`
  ).join('');
  row.querySelectorAll('.chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      roastFilter = btn.dataset.roast;
      renderRoastFilterChips();
      renderBeansList();
    });
  });
}

// 評価は0.5刻み(実質10点満点)。1つの★に対し、空/半分/満の3段階を
// クリップパスで重ね描画して表現する(starsHtml・renderStarInput共通)。
const STAR_PATH = 'M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2 6.3 20.3l1.2-6.4L2.8 9.5l6.4-.8z';
function starIconHtml(pct, size) {
  return `<span class="star-icon" style="width:${size}px;height:${size}px">
    <svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#A4521F" stroke-width="1.8" aria-hidden="true"><path d="${STAR_PATH}"/></svg>
    ${pct > 0 ? `<svg class="star-fill" width="${size}" height="${size}" viewBox="0 0 24 24" fill="#A4521F" style="clip-path:inset(0 ${100 - pct}% 0 0)" aria-hidden="true"><path d="${STAR_PATH}"/></svg>` : ''}
  </span>`;
}
function starFillPct(rating, i) {
  const v = rating || 0;
  if (v >= i) return 100;
  if (v >= i - 0.5) return 50;
  return 0;
}
function starsHtml(rating, size = 15) {
  let html = '';
  for (let i = 1; i <= 5; i++) html += starIconHtml(starFillPct(rating, i), size);
  return html;
}

// 豆の★は手入力せず、ひとことごとの★評価(任意)の単純平均から出す
function computeBeanRating(beanId) {
  const rated = entriesCache.filter((e) => e.beanId === beanId && e.rating > 0);
  if (!rated.length) return 0;
  return rated.reduce((sum, e) => sum + e.rating, 0) / rated.length;
}

let _expandedBeanIds = new Set();

function toggleBeanCardExpand(beanId, event) {
  event.stopPropagation();
  if (_expandedBeanIds.has(beanId)) {
    _expandedBeanIds.delete(beanId);
    _expandedTimelineIds.delete(beanId);
  } else {
    _expandedBeanIds.add(beanId);
  }
  renderBeansList();
}

async function toggleBeanInUse(beanId, event) {
  event.stopPropagation();
  const bean = beansCache.find((b) => b.id === beanId);
  if (!bean) return;
  bean.inUse = bean.inUse === false;
  await dbPut('beans', bean);
  renderBeansList();
}

// この豆のひとこと記録をAIが読んで傾向・印象を一言コメントする機能。
// 好みタブと同じく明示的なボタン操作のみ(自動実行しない)。最低件数は
// 好みタブの5件より緩め(この豆単体の記録なので件数が少なくなりがちなため)。
const MIN_BEAN_INSIGHT_ENTRIES = 3;
let _beanInsightLoading = new Set();

function beanInsightBoxHtml(bean, beanEntries) {
  if (beanEntries.length < MIN_BEAN_INSIGHT_ENTRIES) return '';
  const loading = _beanInsightLoading.has(bean.id);
  const insight = bean.aiInsight;
  const stale = insight && insight.basedOnCount !== beanEntries.length;
  return `
    <div class="bean-insight-box">
      ${insight ? `
        <div class="bean-insight-comment">${escapeHtml(insight.comment)}</div>
        ${stale ? '<div class="bean-insight-stale">新しい記録があります</div>' : ''}
        <button class="bean-insight-btn" onclick="runBeanInsight('${bean.id}', event)"${loading ? ' disabled' : ''}>${loading ? '分析中…' : '再分析する'}</button>
      ` : `
        <button class="bean-insight-btn primary" onclick="runBeanInsight('${bean.id}', event)"${loading ? ' disabled' : ''}>${loading ? '分析中…' : '✨ AIにこの豆の傾向を聞く'}</button>
      `}
    </div>`;
}

async function runBeanInsight(beanId, event) {
  event.stopPropagation();
  if (_beanInsightLoading.has(beanId)) return;
  const bean = beansCache.find((b) => b.id === beanId);
  if (!bean) return;
  // 日常の出来事(kind==='daily')は豆の味と無関係なテキストのため、AI豆インサイトには
  // 送らない(豆へのひとこと=taste のみが対象、設計書2)。
  const beanEntries = entriesCache.filter((e) => e.beanId === beanId && (e.kind || 'taste') === 'taste');
  if (beanEntries.length < MIN_BEAN_INSIGHT_ENTRIES) return;
  _beanInsightLoading.add(beanId);
  renderBeansList();
  try {
    const res = await fetch(API_BASE + '/api/bean-insight', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entries: beanEntries.map((e) => ({ text: e.text || '', rating: e.rating || 0, brew: e.brew || '' })),
      }),
    });
    if (!res.ok) throw new Error('bean-insight failed');
    const data = await res.json();
    bean.aiInsight = { comment: data.comment, analyzedAt: new Date().toISOString(), basedOnCount: beanEntries.length };
    await dbPut('beans', bean);
  } catch (_) {
    showToast('分析に失敗しました');
  } finally {
    _beanInsightLoading.delete(beanId);
    renderBeansList();
  }
}

function beanCardHtml(bean) {
  const meta = [bean.origin, bean.roast, bean.process].filter(Boolean).join(' ・ ');
  const expanded = _expandedBeanIds.has(bean.id);
  const tasteRadar = tasteRadarSvg(bean.taste, 170);
  const factRows = [];
  if (bean.origin) factRows.push(['産地', bean.origin]);
  if (bean.roast) factRows.push(['焙煎度', bean.roast]);
  if (bean.process) factRows.push(['精製方法', bean.process]);
  if (bean.purchaseDate) factRows.push(['購入日', bean.purchaseDate.slice(5).replace('-', '/')]);
  if (bean.brew) factRows.push(['淹れ方', bean.brew]);
  const beanEntries = entriesCache.filter((e) => e.beanId === bean.id);
  const tasteEntries = beanEntries.filter((e) => (e.kind || 'taste') === 'taste');
  const latestEntry = beanEntries.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const avgRating = computeBeanRating(bean.id);

  return `
    <div class="bean-card" role="button" data-bean-id="${bean.id}" onclick="handleBeanCardTap('${bean.id}', event)">
      <div class="bean-card-row">
        <div class="bean-thumb" style="${beanThumbStyle(bean)}">${bean.photo ? '' : beanIconSvg(36)}</div>
        <div class="bean-card-body">
          <div class="bean-card-top-row">
            <div class="bean-card-name">${escapeHtml(bean.name)}</div>
            <button class="bean-card-toggle" aria-label="詳細を開閉" onclick="toggleBeanCardExpand('${bean.id}', event)">
              <svg class="chevron${expanded ? ' open' : ''}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#7A6455" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>
            </button>
          </div>
          <div class="bean-card-meta">${escapeHtml(meta)}</div>
          <div class="bean-card-shop">${escapeHtml(bean.shop || '')}</div>
          <div class="star-row">${starsHtml(avgRating)}${avgRating > 0 ? `<span class="rating-value">${avgRating.toFixed(1)}</span>` : ''}</div>
          ${(!expanded && latestEntry) ? `<div class="bean-card-latest-entry">${escapeHtml(latestEntry.text ? `"${latestEntry.text}"` : '(写真)')}</div>` : ''}
        </div>
      </div>
      ${expanded ? `
      <div class="bean-card-expand" onclick="event.stopPropagation()">
        <div class="bean-card-expand-toggle">
          <span class="label">今日のひとことで選べる</span>
          <button class="toggle-switch${bean.inUse !== false ? ' on' : ''}" onclick="toggleBeanInUse('${bean.id}', event)"><span class="knob"></span></button>
        </div>
        ${bean.flavorNotes ? `<div class="bean-card-expand-notes">${escapeHtml(bean.flavorNotes)}</div>` : ''}
        ${(tasteRadar || factRows.length) ? `
        <div class="taste-radar-row">
          ${factRows.length ? `<div class="taste-fact-list">${factRows.map(([k, v]) => `<div class="fact-row"><span class="fact-k">${k}</span><span class="fact-v">${escapeHtml(v)}</span></div>`).join('')}</div>` : ''}
          ${tasteRadar ? `<div class="taste-radar-wrap">${tasteRadar}</div>` : ''}
        </div>` : ''}
        ${(!tasteRadar && !factRows.length && !bean.flavorNotes) ? '<div class="bean-card-expand-row" style="color:var(--text-muted)">詳細情報はまだありません</div>' : ''}
        ${beanInsightBoxHtml(bean, tasteEntries)}
        <button class="quick-entry-from-bean-btn" onclick="openQuickEntryForBean('${bean.id}', event)">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          この豆にひとことを追加
        </button>
        ${beanTimelineHtml(bean.id)}
      </div>` : ''}
    </div>`;
}

// 既存データ(orderフィールド無し)の一括移行。1件でも無ければ、従来の並び(新しい順)を
// そのままorder値として確定させる(移行後は見た目が変わらないようにするため)。
async function ensureBeanOrder() {
  if (beansCache.length && beansCache.every((b) => typeof b.order === 'number')) return;
  const sorted = beansCache.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  await Promise.all(sorted.map((bean, i) => {
    bean.order = i;
    return dbPut('beans', bean);
  }));
}

function renderBeansList() {
  // 「今日のひとことで選べる」がONの豆を先に、OFFの豆を後に。各グループ内は従来通りorder順
  // (ユーザー要望、2026-12-02)。
  let list = beansCache.slice().sort((a, b) => {
    const activeDiff = (a.inUse === false ? 1 : 0) - (b.inUse === false ? 1 : 0);
    if (activeDiff !== 0) return activeDiff;
    return (a.order ?? 0) - (b.order ?? 0);
  });
  if (roastFilter !== 'all') list = list.filter((b) => b.roast === roastFilter);
  document.getElementById('beans-count').textContent = `${beansCache.length} 種類の豆`;
  document.getElementById('beans-empty').style.display = beansCache.length === 0 ? 'block' : 'none';

  const container = document.getElementById('beans-list');
  container.innerHTML = list.map(beanCardHtml).join('');
  wireBeanReorder(container);
  wireLongPress(container.querySelectorAll('.timeline-row'), (el) => openEntryActions(el.dataset.entryId));
}

/* 豆カードの長押しは、押し続けて550ms経過した時点で既存どおり操作シート(編集/削除)を
   開く(wireLongPressと同じタイミング)。これはtouchend後に開くと、同じタッチから
   合成されるclickイベントがその瞬間に表示されたオーバーレイの背景(バックドロップ)に
   命中して即座に閉じてしまう不具合があったため(実機確認前にこのテストで発見)。
   そのシートが開いた状態のまま指を動かした場合のみシートを閉じて並び替えに切り替える。
   絞り込みチップ使用中(roastFilter!=='all')は表示順と保存順が一致しないため
   並び替えを無効化し、長押しは操作シートのみ有効にする。 */
function wireBeanReorder(container) {
  const getCards = () => Array.from(container.querySelectorAll('.bean-card'));

  getCards().forEach((el) => {
    let timer = null;
    let sheetOpen = false;
    let dragging = false;
    let startX = 0, startY = 0;

    const clearTimer = () => { clearTimeout(timer); timer = null; };

    const onDocMove = (e) => {
      if (!sheetOpen && !dragging) return;
      const t = e.touches ? e.touches[0] : e;
      if (roastFilter !== 'all') return;
      if (!dragging) {
        if (Math.abs(t.clientY - startY) < 10) return;
        dragging = true;
        sheetOpen = false;
        closeBeanActions();
        el.classList.remove('drag-ready');
        el.classList.add('dragging');
      }
      if (e.cancelable) e.preventDefault();
      for (const sib of getCards()) {
        if (sib === el) continue;
        const rect = sib.getBoundingClientRect();
        if (t.clientY > rect.top && t.clientY < rect.bottom) {
          if (t.clientY < rect.top + rect.height / 2) sib.parentNode.insertBefore(el, sib);
          else sib.parentNode.insertBefore(el, sib.nextSibling);
          break;
        }
      }
    };

    const onDocEnd = () => {
      clearTimer();
      document.removeEventListener('touchmove', onDocMove);
      document.removeEventListener('touchend', onDocEnd);
      document.removeEventListener('touchcancel', onDocEnd);
      document.removeEventListener('mousemove', onDocMove);
      document.removeEventListener('mouseup', onDocEnd);
      if (dragging) {
        dragging = false;
        el.classList.remove('dragging');
        el.dataset.longpressFired = '1';
        commitBeanOrder(container);
      }
      sheetOpen = false;
    };

    const begin = (x, y) => {
      startX = x; startY = y;
      timer = setTimeout(() => {
        sheetOpen = true;
        el.classList.add('drag-ready');
        el.dataset.longpressFired = '1';
        openBeanActions(el.dataset.beanId);
      }, 550);
    };

    el.addEventListener('touchstart', (e) => {
      e.stopPropagation();
      const t = e.touches[0];
      begin(t.clientX, t.clientY);
      document.addEventListener('touchmove', onDocMove, { passive: false });
      document.addEventListener('touchend', onDocEnd);
      document.addEventListener('touchcancel', onDocEnd);
    }, { passive: true });

    el.addEventListener('touchmove', (e) => {
      if (sheetOpen || dragging) return;
      const t = e.touches[0];
      if (Math.abs(t.clientY - startY) > 10 || Math.abs(t.clientX - startX) > 10) clearTimer();
    }, { passive: true });

    // デスクトップ確認用(マウス)。実機はタッチのみ使用。
    el.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      begin(e.clientX, e.clientY);
      document.addEventListener('mousemove', onDocMove);
      document.addEventListener('mouseup', onDocEnd);
    });
  });
}

function commitBeanOrder(container) {
  const ids = Array.from(container.querySelectorAll('.bean-card')).map((el) => el.dataset.beanId);
  const changed = [];
  ids.forEach((id, i) => {
    const bean = beansCache.find((b) => b.id === id);
    if (bean && bean.order !== i) { bean.order = i; changed.push(bean); }
  });
  Promise.all(changed.map((bean) => dbPut('beans', bean)));
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function handleBeanCardTap(beanId, event) {
  const el = event.currentTarget;
  if (el.dataset.longpressFired) { delete el.dataset.longpressFired; return; }
  toggleBeanCardExpand(beanId, event);
}

let _actionBeanId = null;

function openBeanActions(beanId) {
  _actionBeanId = beanId;
  document.getElementById('bean-actions-overlay').classList.add('visible');
}
function closeBeanActions() {
  document.getElementById('bean-actions-overlay').classList.remove('visible');
}
function editBeanFromSheet() {
  const beanId = _actionBeanId;
  closeBeanActions();
  openAddForm(beanId);
}

function formatTime(d) {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function isSameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}
function formatDayLabel(d) {
  const now = new Date();
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  if (isSameDay(d, now)) return '今日';
  if (isSameDay(d, yesterday)) return '昨日';
  const weekday = ['日', '月', '火', '水', '木', '金', '土'][d.getDay()];
  return `${d.getMonth() + 1}/${d.getDate()}(${weekday})`;
}

// 旧データはentry.photo(単数)のみ持つ場合があるため、表示側で両対応する
function entryPhotos(entry) {
  if (entry.photos && entry.photos.length) return entry.photos;
  if (entry.photo) return [entry.photo];
  return [];
}

const TIMELINE_PAGE_SIZE = 3;
let _expandedTimelineIds = new Set();

function beanTimelineHtml(beanId) {
  const entries = entriesCache.filter((e) => e.beanId === beanId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const showAll = _expandedTimelineIds.has(beanId);
  const visibleEntries = showAll ? entries : entries.slice(0, TIMELINE_PAGE_SIZE);
  const rows = visibleEntries.map((entry, i) => {
    const d = new Date(entry.createdAt);
    const timeLabel = `${formatDayLabel(d)} ${formatTime(d)}`;
    const kindIcon = (entry.kind || 'taste') === 'daily' ? '📝' : '☕';
    const photos = entryPhotos(entry);
    return `
      <div class="timeline-row" data-entry-id="${entry.id}">
        <div class="timeline-dot${i === 0 ? ' latest' : ''}"></div>
        <div class="timeline-body">
          <div class="timeline-text">
            <div class="timeline-time">${kindIcon} ${timeLabel}</div>
            ${entry.rating ? `<div class="timeline-rating">${starsHtml(entry.rating, 12)}</div>` : ''}
            <div class="timeline-entry-text">${escapeHtml(entry.text || '')}</div>
            ${entry.brew ? `<div class="timeline-brew">${escapeHtml(entry.brew)}</div>` : ''}
            ${photos.length ? `<div class="timeline-photos">${photos.map((p) => `<div class="timeline-thumb" style="background-image:url(${p})"></div>`).join('')}</div>` : ''}
          </div>
        </div>
      </div>`;
  }).join('');
  const remaining = entries.length - visibleEntries.length;
  const moreBtn = remaining > 0
    ? `<button class="timeline-more-btn" onclick="toggleTimelineExpand('${beanId}', event)">すべて見る(残り${remaining}件)</button>`
    : '';
  return `
    <div class="bean-card-expand-divider"></div>
    <div class="detail-entries-heading">
      <h2>この豆の日々</h2>
      <span class="header-sub">${entries.length} 件</span>
    </div>
    <div class="timeline">
      ${rows || '<div class="bean-card-expand-row" style="color:var(--text-muted)">まだ記録がありません</div>'}
    </div>
    ${moreBtn}`;
}

function toggleTimelineExpand(beanId, event) {
  event.stopPropagation();
  _expandedTimelineIds.add(beanId);
  renderBeansList();
}

/* ══════════════════════ 日々タブ ══════════════════════ */
// 「使用中」の豆のみ(日々の入力欄・豆選択シートで選べる対象)。新しい順。
function activeBeans() {
  return beansCache.filter((b) => b.inUse !== false).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function updateQuickEntryBeanLabel() {
  const bean = beansCache.find((b) => b.id === _daysSelectedBeanId);
  const thumb = document.getElementById('quick-entry-bean-thumb');
  document.getElementById('quick-entry-bean-label').textContent =
    _daysSelectedBeanId === null ? '豆を選ばない' : (bean ? bean.name : '豆を選ぶ');
  thumb.style.cssText = bean ? beanThumbStyle(bean) : '';
  thumb.innerHTML = bean && bean.photo ? '' : beanIconSvg(24);
}

// 写真フレームのタップはライトボックス(大きく表示)を開く。長押しで「ひとこと操作」
// シートが開いた直後にも合成クリックが発火するため、その場合はスキップする。
function openPhotoLightboxForEntry(entryId, index, event) {
  event.stopPropagation();
  const card = event.currentTarget.closest('.entry-card');
  if (card && card.dataset.longpressFired) { delete card.dataset.longpressFired; return; }
  const entry = entriesCache.find((e) => e.id === entryId);
  if (!entry) return;
  openPhotoLightbox(entryPhotos(entry), index, event);
}

// ひとことの種別(☕豆の記録/📝日々の出来事、設計書2)。未設定の既存entriesは'taste'扱い。
let _daysKindFilter = 'all';
function entryMatchesKindFilter(entry) {
  if (_daysKindFilter === 'all') return true;
  return (entry.kind || 'taste') === _daysKindFilter;
}
function renderDaysKindFilterChips() {
  const row = document.getElementById('days-kind-filter-row');
  const options = [['all', 'すべて'], ['taste', '☕ 豆の記録'], ['daily', '📝 日々の出来事']];
  row.innerHTML = options.map(([value, label]) =>
    `<button class="chip${_daysKindFilter === value ? ' active' : ''}" data-kind="${value}">${label}</button>`
  ).join('');
  row.querySelectorAll('.chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      _daysKindFilter = btn.dataset.kind;
      renderDaysKindFilterChips();
      renderDaysList();
    });
  });
}

// 豆に紐付けていない記録(beanId===null)と、紐付け先の豆が削除された記録を区別して表示する
// (ユーザー要望、2026-12-04: 豆に紐付けなくてもひとことを残せるように)。
function entryBeanMetaHtml(entry, bean) {
  if (!entry.beanId) return '豆なし';
  return `${beanIconSvg(12)}${escapeHtml(bean ? bean.name : '削除済みの豆')}`;
}

function entryCardHtml(entry) {
  const bean = beansCache.find((b) => b.id === entry.beanId);
  const d = new Date(entry.createdAt);
  const photos = entryPhotos(entry);
  const kindIcon = (entry.kind || 'taste') === 'daily' ? '📝' : '☕';
  return `
    <button class="entry-card" data-entry-id="${entry.id}">
      <div class="entry-card-body">
        <div class="entry-card-meta">${kindIcon} ${entryBeanMetaHtml(entry, bean)} ・ ${formatTime(d)}</div>
        ${entry.rating ? `<div class="entry-card-rating">${starsHtml(entry.rating, 12)}</div>` : ''}
        <div class="entry-card-text">${escapeHtml(entry.text || '')}</div>
        ${entry.brew ? `<div class="entry-card-brew">${escapeHtml(entry.brew)}</div>` : ''}
      </div>
      ${photos.length ? `
        <div class="entry-photo-carousel">
          <div class="entry-photo-frame" style="background-image:url(${photos[0]})" onclick="openPhotoLightboxForEntry('${entry.id}', 0, event)"></div>
          ${photos.length > 1 ? `<div class="entry-photo-dots">${photos.map((_, i) => `<span class="entry-photo-dot${i === 0 ? ' active' : ''}"></span>`).join('')}</div>` : ''}
        </div>` : ''}
    </button>`;
}

// ☕豆へのひとこと・📝日常のひとことを1画面で両方書いて同時送信した場合、データ上は
//別entry(kind違い)のまま、日々タブの表示だけ1枚のカードにまとめる(設計書2追記、
// 2026-12-01)。同じ豆・同じcreatedAt(submitQuickEntryが1回のnowを共用するため完全一致する)
// かつkindが違う2件をペアとみなす。
function groupEntriesForDisplay(entries) {
  const used = new Set();
  const items = [];
  for (const entry of entries) {
    if (used.has(entry.id)) continue;
    const partner = entries.find((e) =>
      e.id !== entry.id && !used.has(e.id) &&
      e.beanId === entry.beanId && e.createdAt === entry.createdAt &&
      (e.kind || 'taste') !== (entry.kind || 'taste')
    );
    if (partner) {
      used.add(entry.id); used.add(partner.id);
      const taste = (entry.kind || 'taste') === 'taste' ? entry : partner;
      const daily = taste === entry ? partner : entry;
      items.push({ type: 'merged', taste, daily });
    } else {
      used.add(entry.id);
      items.push({ type: 'single', entry });
    }
  }
  return items;
}

function mergedEntryCardHtml(taste, daily) {
  const bean = beansCache.find((b) => b.id === taste.beanId);
  const d = new Date(taste.createdAt);
  const photos = entryPhotos(daily);
  return `
    <button class="entry-card" data-entry-id="${taste.id}">
      <div class="entry-card-body">
        <div class="entry-card-meta">${entryBeanMetaHtml(taste, bean)} ・ ${formatTime(d)}</div>
        <div class="entry-kind-merge-row">
          <span class="entry-kind-merge-icon">☕</span>
          <div class="entry-kind-merge-body">
            ${taste.rating ? `<div class="entry-card-rating">${starsHtml(taste.rating, 12)}</div>` : ''}
            <div class="entry-card-text">${escapeHtml(taste.text || '')}</div>
            ${taste.brew ? `<div class="entry-card-brew">${escapeHtml(taste.brew)}</div>` : ''}
          </div>
        </div>
        <div class="entry-kind-merge-divider"></div>
        <div class="entry-kind-merge-row">
          <span class="entry-kind-merge-icon">📝</span>
          <div class="entry-card-text">${escapeHtml(daily.text || '')}</div>
        </div>
      </div>
      ${photos.length ? `
        <div class="entry-photo-carousel">
          <div class="entry-photo-frame" style="background-image:url(${photos[0]})" onclick="openPhotoLightboxForEntry('${daily.id}', 0, event)"></div>
          ${photos.length > 1 ? `<div class="entry-photo-dots">${photos.map((_, i) => `<span class="entry-photo-dot${i === 0 ? ' active' : ''}"></span>`).join('')}</div>` : ''}
        </div>` : ''}
    </button>`;
}

function entryDisplayItemHtml(item) {
  return item.type === 'merged' ? mergedEntryCardHtml(item.taste, item.daily) : entryCardHtml(item.entry);
}

function _dateKey(y, m, d) { return `${y}-${m}-${d}`; }
function isRealToday(y, m, d) {
  const t = new Date();
  return t.getFullYear() === y && t.getMonth() === m && t.getDate() === d;
}

function navDaysCalendar(delta) {
  _daysCalMonth += delta;
  if (_daysCalMonth < 0) { _daysCalMonth = 11; _daysCalYear--; }
  if (_daysCalMonth > 11) { _daysCalMonth = 0; _daysCalYear++; }
  const daysInNewMonth = new Date(_daysCalYear, _daysCalMonth + 1, 0).getDate();
  _daysSelected = { year: _daysCalYear, month: _daysCalMonth, day: Math.min(_daysSelected.day, daysInNewMonth) };
  renderDaysList();
}

function selectDaysDate(year, month, day) {
  _daysSelected = { year, month, day };
  renderDaysList();
}

function daysCalendarHtml() {
  const year = _daysCalYear, month = _daysCalMonth;
  const startDow = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const daysInPrevMonth = new Date(year, month, 0).getDate();

  const dateKeys = new Set();
  entriesCache.forEach((e) => {
    if (!entryMatchesKindFilter(e)) return;
    const d = new Date(e.createdAt);
    dateKeys.add(_dateKey(d.getFullYear(), d.getMonth(), d.getDate()));
  });

  const cells = [];
  for (let i = startDow - 1; i >= 0; i--) cells.push({ day: daysInPrevMonth - i, muted: true });
  for (let d = 1; d <= daysInMonth; d++) cells.push({ day: d, muted: false });
  let trail = 1;
  while (cells.length % 7 !== 0) cells.push({ day: trail++, muted: true });

  const cellsHtml = cells.map((c) => {
    if (c.muted) return `<div class="cal-cell muted">${c.day}</div>`;
    const hasEntry = dateKeys.has(_dateKey(year, month, c.day));
    const today = isRealToday(year, month, c.day);
    const selected = !today && _daysSelected.year === year && _daysSelected.month === month && _daysSelected.day === c.day;
    return `<button type="button" class="cal-cell${today ? ' today' : ''}${selected ? ' selected' : ''}" onclick="selectDaysDate(${year}, ${month}, ${c.day})">${c.day}${hasEntry ? '<span class="dot"></span>' : ''}</button>`;
  }).join('');

  return `
    <div class="cal-header">
      <button type="button" class="cal-nav-btn" aria-label="前の月" onclick="navDaysCalendar(-1)">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>
      </button>
      <div class="cal-month-label">${year}年${month + 1}月</div>
      <button type="button" class="cal-nav-btn" aria-label="次の月" onclick="navDaysCalendar(1)">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>
      </button>
    </div>
    <div class="cal-grid">
      ${['日', '月', '火', '水', '木', '金', '土'].map((d) => `<div class="cal-dow">${d}</div>`).join('')}
      ${cellsHtml}
    </div>`;
}

// 選択中の日付(月日)を、記録のある最古の年まで遡って年ごとに比較する
// (3年日記・5年日記のように、使い続けた年数だけ自然に行が増える)。
function daysDetailHtml() {
  const { year, month, day } = _daysSelected;
  if (!entriesCache.length) return '';
  const earliestYear = entriesCache.reduce((min, e) => Math.min(min, new Date(e.createdAt).getFullYear()), year);

  const rows = [];
  for (let y = year; y >= earliestYear; y--) {
    const yearEntries = entriesCache
      .filter((e) => {
        if (!entryMatchesKindFilter(e)) return false;
        const d = new Date(e.createdAt);
        return d.getFullYear() === y && d.getMonth() === month && d.getDate() === day;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const yearsAgo = year - y;
    const yearLabel = yearsAgo === 0 ? (isRealToday(year, month, day) ? '今年(今日)' : '今年') : `${yearsAgo}年前`;
    rows.push(`
      <div class="year-row">
        <div class="year-tag${yearEntries.length ? '' : ' muted-tag'}"><span class="dot"></span>${yearLabel}</div>
        ${yearEntries.length ? `<div class="day-group">${groupEntriesForDisplay(yearEntries).map(entryDisplayItemHtml).join('')}</div>` : '<div class="empty-year">この日の記録はありません</div>'}
      </div>`);
  }

  return `
    <div class="days-detail-label">${month + 1}月${day}日の記録</div>
    ${rows.join('')}`;
}

function renderDaysList() {
  document.getElementById('days-empty').style.display = entriesCache.length === 0 ? 'block' : 'none';

  const active = activeBeans();
  if (_daysSelectedBeanId && !active.some((b) => b.id === _daysSelectedBeanId)) _daysSelectedBeanId = null;
  // ユーザーが明示的に「豆を選ばない」を選んだ場合は、ここでの自動選択で上書きしない
  // (ユーザー要望、2026-12-04: 豆に紐付けなくてもひとことを残せるように)
  if (!_daysNoBeanSelected) {
    if (!_daysSelectedBeanId && settings.lastUsedBeanId && active.some((b) => b.id === settings.lastUsedBeanId)) {
      _daysSelectedBeanId = settings.lastUsedBeanId;
    }
    if (!_daysSelectedBeanId && active.length) _daysSelectedBeanId = active[0].id;
  }
  updateQuickEntryBeanLabel();

  const container = document.getElementById('days-list');
  container.innerHTML = entriesCache.length === 0 ? '' : daysCalendarHtml() + daysDetailHtml();
  wireLongPress(document.querySelectorAll('#days-list .entry-card'), (el) => openEntryActions(el.dataset.entryId));
}

// 豆選択シートは「日々」タブのクイック入力・ひとこと編集の両方から共用する。
// targetで呼び出し元を覚えておき、選択結果の反映先をselectDaysBeanで出し分ける。
let _beanPickerTarget = 'quick-entry';
// 豆に紐付けなくてもひとことを残せるように(ユーザー要望、2026-12-04)。
// nullを選べるよう常に「豆を選ばない」を先頭に出す。
let _daysNoBeanSelected = false;
function openBeanPicker(target) {
  _beanPickerTarget = target || 'quick-entry';
  const overlay = document.getElementById('bean-picker-overlay');
  const list = document.getElementById('bean-picker-list');
  const active = activeBeans();
  const noneOption = `
    <button class="bean-card" style="padding:10px" onclick="selectDaysBean(null)">
      <div class="bean-card-row">
        <div class="bean-thumb" style="width:48px;height:48px;background:var(--cream);color:var(--text-muted);display:grid;place-items:center">${beanIconSvg(22)}</div>
        <div class="bean-card-body"><div class="bean-card-name" style="font-size:14px">豆を選ばない</div></div>
      </div>
    </button>`;
  const beansHtml = active.map((bean) => `
    <button class="bean-card" style="padding:10px" onclick="selectDaysBean('${bean.id}')">
      <div class="bean-card-row">
        <div class="bean-thumb" style="width:48px;height:48px;${beanThumbStyle(bean)}">${bean.photo ? '' : beanIconSvg(22)}</div>
        <div class="bean-card-body"><div class="bean-card-name" style="font-size:14px">${escapeHtml(bean.name)}</div></div>
      </div>
    </button>
  `).join('');
  list.innerHTML = noneOption + (beansHtml || '<div style="color:var(--text-muted);font-size:14px;text-align:center;padding:12px">使用中の豆がありません。豆の編集画面で「今日のひとことで選べるようにする」をONにしてください。</div>');
  overlay.classList.add('visible');
}
function closeBeanPicker() {
  document.getElementById('bean-picker-overlay').classList.remove('visible');
}
function selectDaysBean(beanId) {
  if (_beanPickerTarget === 'entry-edit' && _entryEditSetBean) {
    _entryEditSetBean(beanId);
  } else {
    _daysSelectedBeanId = beanId;
    _daysNoBeanSelected = beanId === null;
    updateQuickEntryBeanLabel();
  }
  closeBeanPicker();
}

/* ══════════════════════ 「今日の一言」入力シート(FAB、日々タブのみ) ══════════════════════ */
let _quickEntryRating = 0;
function renderQuickEntryRating() {
  renderStarInput('quick-entry-rating', _quickEntryRating, (v) => { _quickEntryRating = v; renderQuickEntryRating(); });
}

// 豆カード(展開時)の「この豆にひとことを追加」から呼ばれる。その豆を選択済みの
// 状態でシートを開く(豆選択シートを経由させない、FABからの導線と共用)。
function openQuickEntryForBean(beanId, event) {
  event.stopPropagation();
  _daysSelectedBeanId = beanId;
  _daysNoBeanSelected = false;
  openQuickEntrySheetFromFab();
}

// モーダルだとキーボード表示時に下部が隠れる・中央寄せが崩れる問題があったため、
// 豆の追加/編集画面(screen-add)と同じ通常スクリーン方式にした(2026-11-30、実機報告)。
function openQuickEntrySheetFromFab() {
  const textInput = document.getElementById('quick-entry-text');
  const dailyInput = document.getElementById('quick-entry-daily-text');
  textInput.value = '';
  textInput.style.height = 'auto';
  dailyInput.value = '';
  dailyInput.style.height = 'auto';
  document.getElementById('quick-entry-brew').value = '';
  _daysQuickPhotos = [];
  _quickEntryRating = 0;
  renderQuickEntryRating();
  renderQuickEntryPhotos();
  updateQuickEntryBeanLabel();
  showScreen('quick-entry');
}
function closeQuickEntrySheet() {
  switchNav(_lastMainTab);
}

/* ══════════════════════ ひとこと(Entry)の追加・編集・削除 ══════════════════════
 * 新規入力シートは☕豆へのひとこと・📝日常のひとことを常時両方表示し(設計書2)、
 * どちらか書いた方(両方でもよい)だけをそれぞれ別のentry(kind違い)として保存する。 */
async function submitQuickEntry() {
  // 豆に紐付けなくてもひとことを残せるように(ユーザー要望、2026-12-04)。
  // beanIdはnullのまま保存してよい。
  const beanId = _daysSelectedBeanId;

  const tasteTextInput = document.getElementById('quick-entry-text');
  const dailyTextInput = document.getElementById('quick-entry-daily-text');
  const tasteText = tasteTextInput.value.trim();
  const dailyText = dailyTextInput.value.trim();
  const photos = _daysQuickPhotos;
  const brew = document.getElementById('quick-entry-brew').value.trim();
  const rating = _quickEntryRating || 0;

  // 写真の添付欄は📝日常のひとこと側に移した(設計書2追記、2026-11-30)ため、
  // 写真だけ添付して本文が空でも日常のひとことが作られる。☕側には写真を付けない。
  const hasDaily = Boolean(dailyText || photos.length);
  const hasTaste = Boolean(tasteText || rating || brew);

  if (!hasTaste && !hasDaily) {
    showToast('ひとこと、または写真を入れてください');
    return;
  }

  const now = new Date().toISOString();
  const newEntries = [];
  if (hasTaste) {
    newEntries.push({ id: uuid(), beanId, kind: 'taste', text: tasteText, photos: [], rating, brew, createdAt: now });
  }
  if (hasDaily) {
    newEntries.push({ id: uuid(), beanId, kind: 'daily', text: dailyText, photos: [...photos], rating: 0, brew: '', createdAt: now });
  }

  for (const entry of newEntries) {
    await dbPut('entries', entry);
    entriesCache.push(entry);
  }

  tasteTextInput.value = ''; tasteTextInput.style.height = 'auto';
  dailyTextInput.value = ''; dailyTextInput.style.height = 'auto';
  document.getElementById('quick-entry-brew').value = '';
  _daysQuickPhotos = [];
  _quickEntryRating = 0;
  renderQuickEntryRating();
  renderQuickEntryPhotos();
  // 「豆を選ばない」を選んだ場合は、次回開いたときの既定の豆(最後に使った豆)を
  // nullで上書きしない(あくまで今回だけ豆なしにしたい、というケースを想定)
  if (beanId) {
    settings.lastUsedBeanId = beanId;
    saveSettings();
  }

  closeQuickEntrySheet();
  renderDaysList();
  renderBeansList();
  showToast('記録しました');
}

let _actionEntryId = null;
let _entryEditSetBean = null;

function openEntryActions(entryId) {
  _actionEntryId = entryId;
  document.getElementById('entry-actions-overlay').classList.add('visible');
}
function closeEntryActions() {
  document.getElementById('entry-actions-overlay').classList.remove('visible');
}

function startEditEntry() {
  const entryId = _actionEntryId;
  closeEntryActions();
  const entry = entriesCache.find((e) => e.id === entryId);
  if (!entry) return;

  const kind = entry.kind || 'taste';
  const input = document.getElementById('entry-edit-text');
  const brewInput = document.getElementById('entry-edit-brew');
  const saveBtn = document.getElementById('entry-edit-save-btn');
  const cancelBtn = document.getElementById('entry-edit-cancel-btn');
  const beanThumb = document.getElementById('entry-edit-bean-thumb');
  const beanLabel = document.getElementById('entry-edit-bean-label');
  const kindBlock = document.getElementById('entry-edit-kind-block');
  const kindLabel = document.getElementById('entry-edit-kind-label');
  const tasteFields = document.getElementById('entry-edit-taste-fields');

  // 編集対象は既にkindが確定した1件のため、新規シートと違い該当側のフォームだけを出す(設計書2)。
  // 見た目は新規シートのentry-kind-blockカードと揃える(2026-12-06実機報告)
  kindBlock.className = 'entry-kind-block ' + (kind === 'daily' ? 'daily' : 'taste');
  kindLabel.textContent = kind === 'daily' ? '📝 日常のひとこと' : '☕ 豆へのひとこと';
  tasteFields.style.display = kind === 'daily' ? 'none' : 'flex';
  input.placeholder = kind === 'daily' ? '今日あったことをひとこと…' : '味や香りの気づきをひとこと…';
  input.rows = kind === 'daily' ? 4 : 2;

  input.value = entry.text || '';
  brewInput.value = entry.brew || '';
  let editRating = entry.rating || 0;
  let editBeanId = entry.beanId;
  function renderEditRating() {
    renderStarInput('entry-edit-rating', editRating, (v) => { editRating = v; renderEditRating(); });
  }
  function renderEditBean() {
    const bean = beansCache.find((b) => b.id === editBeanId);
    beanLabel.textContent = editBeanId === null ? '豆を選ばない' : (bean ? bean.name : '豆を選ぶ');
    beanThumb.style.cssText = bean ? beanThumbStyle(bean) : '';
    beanThumb.innerHTML = bean && bean.photo ? '' : beanIconSvg(24);
  }
  renderEditRating();
  renderEditBean();
  _entryEditSetBean = (beanId) => { editBeanId = beanId; renderEditBean(); };
  showScreen('entry-edit');
  autoGrowTextarea(input);

  function cleanup() {
    saveBtn.removeEventListener('click', onSave);
    cancelBtn.removeEventListener('click', onCancel);
    _entryEditSetBean = null;
  }
  async function onSave() {
    const newText = input.value.trim();
    if (!newText && !entryPhotos(entry).length) {
      showToast('ひとこと、または写真が必要です');
      return;
    }
    entry.text = newText;
    entry.beanId = editBeanId;
    if (kind !== 'daily') {
      entry.rating = editRating || 0;
      entry.brew = brewInput.value.trim();
    }
    await dbPut('entries', entry);
    cleanup();
    switchNav(_lastMainTab);
    renderBeansList();
    renderDaysList();
    showToast('更新しました');
  }
  function onCancel() { cleanup(); switchNav(_lastMainTab); }
  saveBtn.addEventListener('click', onSave);
  cancelBtn.addEventListener('click', onCancel);
}

function confirmDeleteEntryFromSheet() {
  const entryId = _actionEntryId;
  closeEntryActions();
  showConfirm('このひとことを削除しますか?', { danger: true, okLabel: '削除' }).then((ok) => {
    if (ok) deleteEntry(entryId);
  });
}

async function deleteEntry(entryId) {
  await dbDelete('entries', entryId);
  entriesCache = entriesCache.filter((e) => e.id !== entryId);
  renderBeansList();
  renderDaysList();
  showToast('削除しました');
}

function wireLongPress(nodeList, callback, ms = 550) {
  nodeList.forEach((el) => {
    let timer = null;
    const start = (e) => { e.stopPropagation(); timer = setTimeout(() => { el.dataset.longpressFired = '1'; callback(el); }, ms); };
    const cancel = () => clearTimeout(timer);
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchend', cancel);
    el.addEventListener('touchmove', cancel);
    el.addEventListener('mousedown', start);
    el.addEventListener('mouseup', cancel);
    el.addEventListener('mouseleave', cancel);
  });
}

/* ══════════════════════ 豆の追加・編集フォーム ══════════════════════ */
function renderPillRow(containerId, options, selected, onSelect) {
  const row = document.getElementById(containerId);
  row.innerHTML = options.map((opt) =>
    `<button type="button" class="pill${opt === selected ? ' active' : ''}" data-value="${opt}">${escapeHtml(opt)}</button>`
  ).join('');
  row.querySelectorAll('.pill').forEach((btn) => {
    btn.addEventListener('click', () => onSelect(btn.dataset.value === selected ? null : btn.dataset.value));
  });
}

let _addRoast = null;
let _addProcess = null;
let _addTaste = { 酸味: 0, 苦味: 0, 甘味: 0, コク: 0, 香り: 0 };
let _addFlavorNotes = '';
let _addSourceUrl = '';
let _addInUse = true; // 新規作成時はtrue、編集時は既存値を保持(UIはbeanCardHtmlのトグルに統合済み)

function renderAddRoastRow() {
  renderPillRow('add-roast-row', ROAST_VALUES, _addRoast, (v) => { _addRoast = v; renderAddRoastRow(); });
}
function renderAddProcessRow() {
  renderPillRow('add-process-row', PROCESS_VALUES, _addProcess, (v) => { _addProcess = v; renderAddProcessRow(); });
}
function renderAddTasteSliders() {
  const wrap = document.getElementById('add-taste-sliders');
  wrap.innerHTML = TASTE_KEYS.map((k) => `
    <div class="taste-slider-row">
      <span class="name">${k}</span>
      <input type="range" min="0" max="5" step="1" value="${_addTaste[k]}" data-key="${k}">
    </div>
  `).join('');
  wrap.querySelectorAll('input[type="range"]').forEach((input) => {
    input.addEventListener('input', () => { _addTaste[input.dataset.key] = Number(input.value); });
  });
}

// ★入力(今日の一言・ひとこと編集で共用)。総合評価は豆側では手入力せず、
// ひとことごとの★の平均から算出する(computeBeanRating参照)。
// 星の左半分タップで-0.5、右半分タップで満点(0.5刻み、実質10点満点)。
function renderStarInput(containerId, value, onChange) {
  const wrap = document.getElementById(containerId);
  wrap.innerHTML = [1, 2, 3, 4, 5].map((i) =>
    `<button type="button" class="star-input-btn" data-i="${i}">${starIconHtml(starFillPct(value, i), 26)}</button>`
  ).join('');
  wrap.querySelectorAll('.star-input-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const rect = btn.getBoundingClientRect();
      const frac = (e.clientX - rect.left) / rect.width;
      const i = Number(btn.dataset.i);
      const picked = frac < 0.5 ? i - 0.5 : i;
      onChange(picked === value ? 0 : picked);
    });
  });
}

function openAddForm(beanId) {
  _editingBeanId = beanId || null;
  _pendingPhotoDataUrl = null;
  _identifyApplied = false;
  _addRoast = null; _addProcess = null;
  _addTaste = { 酸味: 0, 苦味: 0, 甘味: 0, コク: 0, 香り: 0 };
  _addFlavorNotes = ''; _addSourceUrl = '';
  _addInUse = true;

  const bean = beanId ? beansCache.find((b) => b.id === beanId) : null;
  document.getElementById('add-title').textContent = bean ? '豆を編集' : '豆を追加';
  document.getElementById('add-name').value = bean ? bean.name : '';
  document.getElementById('add-shop').value = bean ? bean.shop || '' : '';
  document.getElementById('add-origin').value = bean ? bean.origin || '' : '';
  document.getElementById('add-purchase-date').value = bean ? bean.purchaseDate || '' : '';
  document.getElementById('add-brew').value = bean ? bean.brew || '' : '';
  if (bean) {
    _addRoast = bean.roast || null;
    _addProcess = bean.process || null;
    _addTaste = { ...( _addTaste), ...(bean.taste || {}) };
    _addFlavorNotes = bean.flavorNotes || '';
    _addSourceUrl = bean.sourceUrl || '';
    _pendingPhotoDataUrl = bean.photo || null;
    _addInUse = bean.inUse !== false;
  }

  const preview = document.getElementById('add-photo-preview');
  preview.querySelector('svg').style.display = _pendingPhotoDataUrl ? 'none' : 'block';
  preview.querySelector('.cam-fab').style.display = _pendingPhotoDataUrl ? 'grid' : 'none';
  preview.style.backgroundImage = _pendingPhotoDataUrl ? `url(${_pendingPhotoDataUrl})` : '';

  document.getElementById('identify-banner').style.display = 'none';
  document.getElementById('identify-trigger').style.display = (_pendingPhotoDataUrl && settings.autoFillEnabled && !bean) ? 'block' : 'none';
  renderAiMetaBox();

  renderAddRoastRow();
  renderAddProcessRow();
  renderAddTasteSliders();

  showScreen('add');
  updateNavActiveState('add');
}

function renderAiMetaBox() {
  const box = document.getElementById('add-ai-meta');
  if (!_addFlavorNotes && !_addSourceUrl) { box.style.display = 'none'; return; }
  box.style.display = 'block';
  box.innerHTML = [
    _addFlavorNotes ? escapeHtml(_addFlavorNotes) : '',
    _addSourceUrl ? `<a href="${escapeHtml(_addSourceUrl)}" target="_blank" rel="noopener">参照元を見る</a>` : '',
  ].filter(Boolean).join('<br>');
}

function closeAddForm() {
  switchNav('beans');
}

async function runIdentify() {
  if (!_pendingPhotoDataUrl) return;
  const banner = document.getElementById('identify-banner');
  document.getElementById('identify-trigger').style.display = 'none';
  banner.style.display = 'flex';
  banner.className = 'identify-banner loading';
  banner.innerHTML = `<div class="title-row">特定しています…</div><div class="desc">写真から豆の情報を読み取っています(20〜60秒程度)</div>`;

  try {
    const res = await fetch(API_BASE + '/api/identify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: _pendingPhotoDataUrl }),
    });
    if (!res.ok) throw new Error('identify failed');
    const data = await res.json();
    applyIdentifyResult(data);
  } catch (_) {
    banner.className = 'identify-banner error';
    banner.innerHTML = `<div class="title-row">特定できませんでした</div><div class="desc">手入力で続けてください</div>`;
  }
}

function applyIdentifyResult(data) {
  _identifyApplied = true;
  if (!document.getElementById('add-name').value && data.name) document.getElementById('add-name').value = data.name;
  if (!document.getElementById('add-shop').value && data.shop) document.getElementById('add-shop').value = data.shop;
  if (!document.getElementById('add-origin').value && data.origin) document.getElementById('add-origin').value = data.origin;
  if (!_addRoast && data.roast && ROAST_VALUES.includes(data.roast)) { _addRoast = data.roast; renderAddRoastRow(); }
  if (!_addProcess && data.process && PROCESS_VALUES.includes(data.process)) { _addProcess = data.process; renderAddProcessRow(); }
  if (settings.autoFillTaste && data.taste) {
    TASTE_KEYS.forEach((k) => {
      if (!_addTaste[k] && data.taste[k]) _addTaste[k] = data.taste[k];
    });
    renderAddTasteSliders();
  }
  if (data.flavor_notes) _addFlavorNotes = data.flavor_notes;
  if (data.source_url) _addSourceUrl = data.source_url;
  renderAiMetaBox();

  const confLabel = { high: '高', medium: '中', low: '低' }[data.confidence] || '不明';
  const banner = document.getElementById('identify-banner');
  banner.className = 'identify-banner';
  banner.innerHTML = `
    <div class="title-row">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z"/></svg>
      自動入力しました
    </div>
    <div class="desc">内容を確認して保存してください。空欄の項目のみ埋めています。</div>
    <div class="confidence">確度: ${confLabel}</div>`;
}

async function saveBean() {
  const name = document.getElementById('add-name').value.trim();
  if (!name) { showToast('豆の名前を入力してください'); return; }

  const existing = _editingBeanId ? beansCache.find((b) => b.id === _editingBeanId) : null;
  const bean = {
    id: _editingBeanId || uuid(),
    photo: _pendingPhotoDataUrl || null,
    name,
    shop: document.getElementById('add-shop').value.trim(),
    origin: document.getElementById('add-origin').value.trim(),
    roast: _addRoast,
    process: _addProcess,
    purchaseDate: document.getElementById('add-purchase-date').value || null,
    taste: { ..._addTaste },
    brew: document.getElementById('add-brew').value.trim(),
    flavorNotes: _addFlavorNotes,
    sourceUrl: _addSourceUrl,
    inUse: _addInUse,
    createdAt: existing ? existing.createdAt : new Date().toISOString(),
    // 新規作成時は既存の最小orderより小さい値にして一覧の先頭に出す(従来の「新しい順」の
    // デフォルト挙動を踏襲)。編集時は既存のorderをそのまま引き継ぐ。
    order: existing ? existing.order : Math.min(0, ...beansCache.map((b) => b.order ?? 0)) - 1,
  };

  await dbPut('beans', bean);
  const idx = beansCache.findIndex((b) => b.id === bean.id);
  if (idx >= 0) beansCache[idx] = bean; else beansCache.push(bean);

  showToast('保存しました');
  _expandedBeanIds.add(bean.id);
  switchNav('beans');
}

async function confirmDeleteBeanFromSheet() {
  const beanId = _actionBeanId;
  closeBeanActions();
  await confirmDeleteBean(beanId);
}

// 豆を削除しても、紐づく「ひとこと」の記録は残す(ユーザー方針)。
// 記録側は豆が見つからない場合「削除済みの豆」と表示する(renderDaysList/beanTimelineHtml参照)。
async function confirmDeleteBean(beanId) {
  const ok = await showConfirm('この豆を削除しますか?紐づく日々の記録は削除されません。', { danger: true, okLabel: '削除' });
  if (!ok) return;
  await dbDelete('beans', beanId);
  beansCache = beansCache.filter((b) => b.id !== beanId);
  renderBeansList();
  renderDaysList();
  showToast('削除しました');
}

/* ══════════════════════ バックアップ ══════════════════════ */
function exportBackup() {
  const payload = { exportedAt: new Date().toISOString(), beans: beansCache, entries: entriesCache };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `bean-diary-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast('書き出しました');
}

async function importBackup(event) {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  const ok = await showConfirm('バックアップを復元しますか?現在のデータは上書きされます。', { danger: true, okLabel: '復元' });
  if (!ok) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    await dbClear('beans');
    await dbClear('entries');
    for (const bean of data.beans || []) await dbPut('beans', bean);
    for (const entry of data.entries || []) await dbPut('entries', entry);
    beansCache = data.beans || [];
    entriesCache = data.entries || [];
    switchNav('beans');
    showToast('復元しました');
  } catch (_) {
    showToast('復元に失敗しました(ファイル形式を確認してください)');
  }
}

async function confirmDeleteAll() {
  const ok = await showConfirm('すべてのデータを削除しますか?この操作は取り消せません。', { danger: true, okLabel: 'すべて削除' });
  if (!ok) return;
  await dbClear('beans');
  await dbClear('entries');
  beansCache = [];
  entriesCache = [];
  switchNav('beans');
  showToast('削除しました');
}

/* ══════════════════════ Service Worker登録・更新検知 ══════════════════════
 * ホーム画面に追加したPWA(standaloneモード)はリロードボタンが無く、特に
 * 変更が反映されにくい。新しいSWが見つかったら初回のcontrollerchangeで
 * 1回だけ自動リロードし、タブ/アプリ復帰時にも更新確認する(姉妹アプリと同じ方式)。 */
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });
  navigator.serviceWorker.register('/sw.js').then((reg) => {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reg.update();
    });
  }).catch(() => { /* SW登録に失敗してもアプリ自体は動く */ });
}

/* ══════════════════════ 初期化 ══════════════════════ */
async function init() {
  loadSettings();
  if (_isCapacitorApp && settings.faceIdLockEnabled) {
    showAppLockOverlay();
    attemptAppUnlock();
  }
  applyTheme();
  registerServiceWorker();
  _db = await openDB();
  [beansCache, entriesCache] = await Promise.all([dbGetAll('beans'), dbGetAll('entries')]);
  await ensureBeanOrder();
  renderRoastFilterChips();
  renderDaysKindFilterChips();
  switchNav(settings.startupScreen === 'days' ? 'days' : 'beans');
  const readjustCurrentScreen = () => {
    const current = ALL_SCREENS.find((s) => document.getElementById('screen-' + s).classList.contains('visible'));
    if (current) adjustScreenPadding(current);
  };
  window.addEventListener('resize', readjustCurrentScreen);
  // 初回起動時、Zen Maru Gothic(Google Fonts)の読み込みがheaderEl.offsetHeight計測より
  // 遅れると、フォールバックフォントの低いheader高さでpadding-topが固定されてしまい、
  // フォント切り替わり後にposition:fixedのヘッダーがチップ行等を覆い隠して消えて見える
  // (ボトムナビ切り替えで再計測されるまで直らない)。フォント確定後に再計測して直す。
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(readjustCurrentScreen);
  }
}

init();
