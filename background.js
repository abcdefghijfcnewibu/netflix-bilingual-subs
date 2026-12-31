/* Netflix 双语字幕 - 后台服务进程
 * 职责：设置存储、翻译路由、翻译结果缓存、内置翻译离屏文档管理
 */

const DEFAULT_SETTINGS = {
  enabled: true,
  provider: 'chrome', // chrome | openai | libretranslate | demo
  targetLang: 'zh-CN', // zh-CN | zh-TW
  preset: 'deepseek',
  apiBaseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-chat',
  libreUrl: 'http://localhost:5000/translate',
  fontSize: 28,
  lift: 56,
  gap: 8,
  showEnglish: true,
  filterSoundTags: false,
  cacheEnabled: true,
  debounceMs: 120
};

const OFFSCREEN_PATH = 'offscreen.html';
const CACHE_KEY = 'translationCache';
const SETTINGS_KEY = 'settings';
const MAX_CACHE_ENTRIES = 1500;

let cache = null;
let cacheLoading = null;
let cacheWriteChain = Promise.resolve();
let creatingOffscreen = null;

async function getSettings() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(stored[SETTINGS_KEY] || {}) };
}

async function loadCache() {
  if (cache) return cache;
  if (!cacheLoading) {
    cacheLoading = chrome.storage.local.get(CACHE_KEY).then((data) => {
      cache = data[CACHE_KEY] || {};
      return cache;
    });
  }
  return cacheLoading;
}

function persistCache() {
  cacheWriteChain = cacheWriteChain.then(async () => {
    const entries = Object.entries(cache || {});
    if (entries.length > MAX_CACHE_ENTRIES) {
      entries.sort((a, b) => (a[1].ts || 0) - (b[1].ts || 0));
      const drop = entries.length - MAX_CACHE_ENTRIES;
      cache = Object.fromEntries(entries.slice(drop));
    }
    await chrome.storage.local.set({ [CACHE_KEY]: cache });
  }).catch((err) => console.warn('[双语字幕] 缓存写入失败', err));
  return cacheWriteChain;
}

function normalizeText(text) {
  return String(text || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200f\ufeff]/g, '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function cacheIdentity(settings) {
  // 不同翻译服务 / 模型的结果质量不同，缓存需隔离
  if (settings.provider === 'openai') return `openai:${settings.model}:${settings.apiBaseUrl}`;
  if (settings.provider === 'libretranslate') return `libre:${settings.libreUrl}`;
  return settings.provider || 'chrome';
}

function hashKey(text, targetLang, settings) {
  // 简单 FNV-1a 哈希 + 长度，避免长字幕撑爆 storage key
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${cacheIdentity(settings)}:${targetLang}:${(h >>> 0).toString(36)}:${text.length}`;
}

function stripWrapper(text) {
  let out = String(text || '').trim();
  // 去掉模型偶尔附加的引号、代码块或前缀
  out = out.replace(/^```(?:text|zh|json)?\s*/i, '').replace(/\s*```$/, '').trim();
  if (/^["“”'‘』「」]+|["“”'‘』「」]+$/g.test(out)) {
    out = out.replace(/^["“”'‘』「」]+|["“”'‘』「」]+$/g, '').trim();
  }
  out = out.replace(/^(?:翻译|译文|中文|Chinese|Translation)\s*[:：]\s*/i, '').trim();
  return out;
}

async function ensureOffscreen() {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH);
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [offscreenUrl]
  });
  if (contexts.length > 0) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ['DOM_PARSER'],
      justification: 'Chrome 内置 Translator API 只能在顶层窗口运行，需要离屏文档执行本地英译中翻译'
    }).catch((err) => {
      // 并发创建时可能报 "Only one offscreen document"，忽略
      if (!/only one offscreen document/i.test(err.message || '')) throw err;
    }).finally(() => { creatingOffscreen = null; });
  }
  await creatingOffscreen;
}

async function callChromeTranslator(text, targetLang) {
  await ensureOffscreen();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('内置翻译超时，请稍后重试或改用 API 模式')), 25000);
    chrome.runtime.sendMessage(
      { type: 'offscreen-translate', text, targetLang },
      (response) => {
        clearTimeout(timer);
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!response || !response.ok) {
          reject(new Error((response && response.error) || '内置翻译失败'));
          return;
        }
        resolve(response.text);
      }
    );
  });
}

async function callOpenAI(text, settings) {
  const base = String(settings.apiBaseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('请填写 API Base URL');
  if (!settings.apiKey) throw new Error('请填写 API Key');
  if (!settings.model) throw new Error('请填写模型名称');

  const endpoint = /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`;
  const isTraditional = settings.targetLang === 'zh-TW';
  const targetName = isTraditional ? '繁體中文' : '简体中文';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.apiKey}`
      },
      body: JSON.stringify({
        model: settings.model,
        temperature: 0.1,
        max_tokens: 400,
        stream: false,
        messages: [
          {
            role: 'system',
            content: `你是影视字幕翻译助手。把用户给出的英文字幕翻译成自然、口语化、简洁的${targetName}。要求：只输出译文，不要解释、不要加引号、不要保留英文原文；保留人名、地名和专有名词的通行译法；保留原文的语气与情绪；若原文是歌词或拟声词，用同样简短的中文表达。`
          },
          { role: 'user', content: text }
        ]
      })
    });
    if (!resp.ok) {
      let detail = '';
      try {
        const data = await resp.json();
        detail = data.error?.message || data.message || '';
      } catch (_) { /* ignore */ }
      throw new Error(`API ${resp.status}${detail ? '：' + detail : ''}`);
    }
    const data = await resp.json();
    const content = data.choices?.[0]?.message?.content;
    if (!content) throw new Error('API 返回内容为空');
    return stripWrapper(content);
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('翻译请求超时（20s）');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function callLibreTranslate(text, settings) {
  const endpoint = String(settings.libreUrl || '').trim();
  if (!endpoint) throw new Error('请填写 LibreTranslate 接口地址');
  const target = settings.targetLang === 'zh-TW' ? 'zh-TW' : 'zh';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: text, source: 'en', target, format: 'text' })
    });
    if (!resp.ok) throw new Error(`LibreTranslate ${resp.status}`);
    const data = await resp.json();
    if (!data.translatedText) throw new Error('LibreTranslate 返回内容为空');
    return stripWrapper(data.translatedText);
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('翻译请求超时（20s）');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const DEMO_DICT = {
  'hello, nice to meet you.': '你好，很高兴认识你。',
  'how are you?': '你好吗？',
  'i love this movie.': '我超爱这部电影。',
  'let\'s go.': '我们走吧。',
  'what are you doing here?': '你在这里做什么？',
  'we need to talk.': '我们得谈谈。',
  'don\'t look back.': '别回头。'
};

async function callMyMemory(text, settings) {
  const target = settings.targetLang === 'zh-TW' ? 'zh-TW' : 'zh-CN';
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=en|${target}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) throw new Error(`MyMemory ${resp.status}`);
    const data = await resp.json();
    if (data.responseStatus && data.responseStatus !== 200) {
      throw new Error(data.responseDetails || `MyMemory 状态 ${data.responseStatus}`);
    }
    const translated = data.responseData?.translatedText;
    if (!translated) throw new Error('MyMemory 返回内容为空');
    return stripWrapper(translated);
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('翻译请求超时（15s）');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function callDemo(text) {
  await new Promise((r) => setTimeout(r, 220));
  const key = text.toLowerCase().replace(/\s+/g, ' ').trim();
  return DEMO_DICT[key] || `[演示译文] ${text.replace(/\n/g, ' / ')}`;
}

async function translateText(text, settings) {
  const src = normalizeText(text);
  if (!src) return { ok: false, error: '空字幕' };

  const key = hashKey(src, settings.targetLang, settings);
  if (settings.cacheEnabled) {
    const store = await loadCache();
    const hit = store[key];
    if (hit && hit.src === src && hit.dst) {
      return { ok: true, text: hit.dst, cached: true };
    }
  }

  let dst;
  switch (settings.provider) {
    case 'openai':
      dst = await callOpenAI(src, settings);
      break;
    case 'libretranslate':
      dst = await callLibreTranslate(src, settings);
      break;
    case 'mymemory':
      dst = await callMyMemory(src, settings);
      break;
    case 'demo':
      dst = await callDemo(src);
      break;
    case 'chrome':
    default:
      dst = await callChromeTranslator(src, settings.targetLang);
      break;
  }
  dst = stripWrapper(dst);
  if (!dst) throw new Error('译文为空');

  if (settings.cacheEnabled) {
    const store = await loadCache();
    store[key] = { src, dst, ts: Date.now() };
    persistCache();
  }
  return { ok: true, text: dst, cached: false };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return false;

  (async () => {
    try {
      switch (msg.type) {
        case 'get-settings': {
          sendResponse({ ok: true, settings: await getSettings() });
          break;
        }
        case 'save-settings': {
          const next = { ...DEFAULT_SETTINGS, ...(msg.settings || {}) };
          await chrome.storage.local.set({ [SETTINGS_KEY]: next });
          sendResponse({ ok: true, settings: next });
          break;
        }
        case 'translate': {
          const settings = { ...DEFAULT_SETTINGS, ...(msg.settings || {}) };
          const result = await translateText(msg.text, settings);
          sendResponse(result);
          break;
        }
        case 'test-provider': {
          const settings = { ...DEFAULT_SETTINGS, ...(msg.settings || {}) };
          const result = await translateText('Hello, nice to meet you.', {
            ...settings,
            cacheEnabled: false
          });
          sendResponse({ ok: true, text: result.text });
          break;
        }
        case 'clear-cache': {
          cache = {};
          await chrome.storage.local.set({ [CACHE_KEY]: cache });
          sendResponse({ ok: true });
          break;
        }
        default:
          sendResponse({ ok: false, error: `未知消息：${msg.type}` });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();

  return true;
});
