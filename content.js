/* Netflix 双语字幕 - 页面内容脚本
 * 1. 用 MutationObserver 监听 Netflix 原生英文字幕 DOM（.player-timedtext）
 * 2. 仅用 CSS 把英文原字幕整体上移，不改写 Netflix 的 DOM 文本
 * 3. 请求后台翻译，将中文叠加层渲染在英文下方（自动对齐英文位置，兼容全屏）
 */

(() => {
  if (window.__nflxBilingualLoaded) return;
  window.__nflxBilingualLoaded = true;

  const DEFAULT_SETTINGS = {
    enabled: true,
    provider: 'chrome',
    targetLang: 'zh-CN',
    fontSize: 28,
    lift: 56,
    gap: 8,
    showEnglish: true,
    filterSoundTags: false,
    cacheEnabled: true,
    debounceMs: 120
  };

  // Netflix DOM 知识集中在这里，若播放器改版优先改这些选择器
  const ROOT_SELECTORS = [
    '.player-timedtext',
    '.player-timedtext-wrapper',
    '[data-uia="timed-text"]'
  ];
  const LINE_SELECTORS = [
    '.player-timedtext-text-container',
    '.player-timedtext-text',
    '[data-uia="timed-text-line"]'
  ];

  let settings = { ...DEFAULT_SETTINGS };
  let observedRoot = null;
  let rootObserver = null;
  let syncTimer = null;
  let lastEnglish = '';
  let sequence = 0;
  let toastTimer = null;
  let lastErrorText = '';
  let lastErrorMessage = '';
  let lastRootSelector = '';
  let cnEl = null;
  let toastEl = null;
  let markedRoot = null;

  function createOverlay() {
    cnEl = document.createElement('div');
    cnEl.id = 'nflx-bilingual-cn';
    cnEl.setAttribute('data-nflx-bilingual', 'translation');

    toastEl = document.createElement('div');
    toastEl.id = 'nflx-bilingual-toast';
    toastEl.setAttribute('data-nflx-bilingual', 'toast');
    mountOverlay();
  }

  function mountOverlay() {
    const host = document.fullscreenElement || document.body;
    if (!host) return;
    if (cnEl && cnEl.parentElement !== host) host.appendChild(cnEl);
    if (toastEl && toastEl.parentElement !== host) host.appendChild(toastEl);
  }

  function normalizeText(raw) {
    return String(raw || '')
      .replace(/\u00a0/g, ' ')
      .replace(/[\u200b-\u200f\ufeff]/g, '')
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n');
  }

  function filterSoundDescriptions(text) {
    return normalizeText(
      String(text || '')
        .split(/\r?\n/)
        .filter((line) => {
          const s = line.trim();
          const isBracketTag = /^[\[(][^\])]*[\])]$/.test(s);
          const hasMusicNote = /[♪♫]/.test(s);
          return !isBracketTag && !hasMusicNote;
        })
        .join('\n')
    );
  }

  function markRoot(node, selector) {
    if (markedRoot && markedRoot !== node) markedRoot.removeAttribute('data-nflx-bilingual-root');
    if (node && node !== markedRoot) {
      node.setAttribute('data-nflx-bilingual-root', '1');
      markedRoot = node;
    }
    lastRootSelector = selector || '';
  }

  function findSubtitleRoot() {
    let visibleFallback = null;
    let fallbackSelector = '';
    for (const selector of ROOT_SELECTORS) {
      const nodes = document.querySelectorAll(selector);
      for (const node of nodes) {
        const rect = node.getBoundingClientRect();
        if (rect.height > 0 && rect.width > 0) {
          markRoot(node, selector);
          return node;
        }
        if (!visibleFallback) {
          visibleFallback = node;
          fallbackSelector = selector;
        }
      }
    }
    // 兜底：Netflix 改版后按语义 class/data-uia 模糊匹配，避免完全失效
    const generic = document.querySelectorAll(
      '[class*="timedtext"], [data-uia*="timedtext"], [class*="subtitle-text"], [data-uia*="subtitle-text"]'
    );
    for (const node of generic) {
      if (node.closest('button, [role="button"], [data-uia*="control-"]')) continue;
      const rect = node.getBoundingClientRect();
      const text = normalizeText(node.innerText || node.textContent || '');
      if (rect.height > 0 && rect.width > 0 && rect.top > window.innerHeight * 0.45 && text && text.length < 300) {
        markRoot(node, 'generic-fallback');
        return node;
      }
    }
    if (visibleFallback) markRoot(visibleFallback, fallbackSelector);
    return visibleFallback;
  }

  function readEnglishText(root) {
    if (!root) return '';
    let raw = '';
    const lineNodes = [];
    for (const selector of LINE_SELECTORS) {
      const found = root.querySelectorAll(selector);
      if (found.length) {
        found.forEach((node) => lineNodes.push(node));
        break;
      }
    }
    if (lineNodes.length) {
      raw = lineNodes
        .map((node) => (node.innerText || node.textContent || '').replace(/\r/g, ''))
        .join('\n');
    } else {
      raw = (root.innerText || root.textContent || '').replace(/\r/g, '');
    }
    const normalized = normalizeText(raw);
    return settings.filterSoundTags ? filterSoundDescriptions(normalized) : normalized;
  }

  function showToast(message) {
    if (!toastEl) return;
    if (message === lastErrorText && toastEl.classList.contains('nflx-bilingual-toast-visible')) return;
    lastErrorText = message;
    lastErrorMessage = message;
    toastEl.textContent = message;
    toastEl.classList.add('nflx-bilingual-toast-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.remove('nflx-bilingual-toast-visible');
      lastErrorText = '';
    }, 5000);
  }

  function clearChinese() {
    if (!cnEl) return;
    cnEl.classList.remove('nflx-bilingual-visible');
    cnEl.textContent = '';
  }

  function updatePosition() {
    if (!cnEl) return;
    const root = findSubtitleRoot();
    const rect = root ? root.getBoundingClientRect() : null;
    if (rect && rect.height > 0) {
      const bottom = Math.max(8, window.innerHeight - rect.bottom + (settings.gap || 8));
      const centerX = rect.left + rect.width / 2;
      cnEl.style.bottom = `${bottom}px`;
      cnEl.style.left = `${centerX}px`;
    } else {
      cnEl.style.bottom = '80px';
      cnEl.style.left = '50%';
    }
  }

  function showChinese(text) {
    if (!cnEl || !settings.enabled || !text) return;
    lastErrorMessage = '';
    cnEl.textContent = text;
    cnEl.classList.add('nflx-bilingual-visible');
    updatePosition();
  }

  function sendToBackground(payload) {
    return new Promise((resolve, reject) => {
      try {
        const maybePromise = chrome.runtime.sendMessage(payload, (response) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else {
            resolve(response);
          }
        });
        // MV3 Chrome 支持 Promise 形式，避免 callback 与 Promise 同时触发
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(resolve, reject);
        }
      } catch (err) {
        reject(err);
      }
    });
  }

  async function translate(text, mySeq) {
    const response = await sendToBackground({
      type: 'translate',
      text,
      settings
    });
    if (mySeq !== sequence) return; // 过期请求，直接丢弃
    if (!response || !response.ok) {
      const reason = response?.error || '未知错误';
      showToast(`中文字幕翻译失败：${reason}（点击扩展图标检查设置）`);
      return;
    }
    showChinese(response.text);
  }

  function handleCue() {
    if (!settings.enabled) return;
    const root = findSubtitleRoot();
    let text = readEnglishText(root);
    if (text === lastEnglish) {
      updatePosition();
      return;
    }
    lastEnglish = text;
    sequence += 1;
    const mySeq = sequence;
    clearChinese();

    if (!text) return;
    translate(text, mySeq).catch((err) => {
      if (mySeq !== sequence) return;
      showToast(`中文字幕翻译失败：${err?.message || err}（点击扩展图标检查设置）`);
    });
  }

  function scheduleSync() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(handleCue, Math.max(40, Number(settings.debounceMs) || 120));
  }

  function attachObserver() {
    const root = findSubtitleRoot();
    if (!root) {
      if (rootObserver) {
        rootObserver.disconnect();
        rootObserver = null;
        observedRoot = null;
      }
      return;
    }
    if (root === observedRoot && rootObserver) return;
    if (rootObserver) rootObserver.disconnect();
    observedRoot = root;
    rootObserver = new MutationObserver(() => scheduleSync());
    rootObserver.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['style', 'class']
    });
    scheduleSync();
  }

  function applySettings(next) {
    settings = { ...DEFAULT_SETTINGS, ...(next || {}) };
    const html = document.documentElement;
    html.style.setProperty('--nflx-bilingual-lift', `${Number(settings.lift) || 0}px`);
    html.style.setProperty('--nflx-bilingual-gap', `${Number(settings.gap) || 0}px`);
    html.style.setProperty('--nflx-bilingual-cn-size', `${Number(settings.fontSize) || 28}px`);
    html.classList.toggle('nflx-bilingual-active', !!settings.enabled);
    html.classList.toggle('nflx-bilingual-hide-en', !!settings.enabled && !settings.showEnglish);

    if (!settings.enabled) {
      clearChinese();
      lastEnglish = '';
      sequence += 1;
    } else {
      scheduleSync();
    }
    updatePosition();
  }

  async function init() {
    createOverlay();
    applySettings(settings);
    attachObserver();

    // 字幕根容器可能被 Netflix 重建，用轻量轮询重新挂载 Observer
    setInterval(attachObserver, 300);
    setInterval(() => {
      if (cnEl && cnEl.classList.contains('nflx-bilingual-visible')) updatePosition();
    }, 500);

    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    document.addEventListener('fullscreenchange', () => {
      mountOverlay();
      updatePosition();
    });

    // SPA 切集时重置字幕状态
    const resetForNavigation = () => {
      lastEnglish = '';
      sequence += 1;
      clearChinese();
      setTimeout(attachObserver, 200);
    };
    window.addEventListener('popstate', resetForNavigation);
    const originalPushState = history.pushState;
    history.pushState = function (...args) {
      const result = originalPushState.apply(this, args);
      resetForNavigation();
      return result;
    };

    try {
      const response = await sendToBackground({ type: 'get-settings' });
      if (response && response.ok) applySettings(response.settings);
    } catch (err) {
      console.warn('[双语字幕] 读取设置失败', err);
    }

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.settings?.newValue) {
        applySettings(changes.settings.newValue);
      }
    });

    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || msg.type !== 'diagnostics') return false;
      const root = findSubtitleRoot();
      const candidates = [];
      document.querySelectorAll('[class*="timedtext"], [class*="caption"], [data-uia*="subtitle"], [data-uia*="timedtext"]').forEach((el) => {
        if (candidates.length >= 6) return;
        const r = el.getBoundingClientRect();
        const t = normalizeText(el.innerText || el.textContent || '').slice(0, 80);
        if (t) candidates.push(`${el.tagName}.${String(el.className).slice(0, 60)} [top=${Math.round(r.top)},h=${Math.round(r.height)}] "${t}"`);
      });
      sendResponse({
        ok: true,
        candidates,
        url: location.href,
        enabled: settings.enabled,
        provider: settings.provider,
        rootSelector: lastRootSelector,
        rootFound: !!root,
        english: lastEnglish,
        chinese: cnEl ? cnEl.textContent : '',
        chineseVisible: !!(cnEl && cnEl.classList.contains('nflx-bilingual-visible')),
        overlayHost: cnEl && cnEl.parentElement ? cnEl.parentElement.tagName : '',
        lastError: lastErrorMessage,
        fullscreen: !!document.fullscreenElement
      });
      return false;
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
