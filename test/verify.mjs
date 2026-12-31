/* 本地端到端逻辑验证：jsdom 中加载真实 background.js + content.js，模拟 Netflix DOM */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { JSDOM } = require(path.resolve('../../.test-deps/node_modules/jsdom'));

const rootDir = path.resolve('..');
const backgroundSrc = fs.readFileSync(path.join(rootDir, 'background.js'), 'utf8');
const contentSrc = fs.readFileSync(path.join(rootDir, 'content.js'), 'utf8');
const contentCss = fs.readFileSync(path.join(rootDir, 'content.css'), 'utf8');

const html = `<!DOCTYPE html><html><head><style>${contentCss}</style></head><body>
<div id="stage">
  <div class="player-timedtext" id="subRoot">
    <div class="player-timedtext-text-container"><span>Hello, nice to meet you.</span></div>
  </div>
</div></body></html>`;

const dom = new JSDOM(html, { url: 'https://www.netflix.com/watch/12345', runScripts: 'outside-only' });
const { window } = dom;
const { document } = window;

Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });

const subRoot = document.getElementById('subRoot');
subRoot.getBoundingClientRect = () => ({
  left: 100, top: 600, right: 1100, bottom: 680, width: 1000, height: 80, x: 100, y: 600
});

// 模拟 Chrome 扩展 API
const store = new Map();
const messageListeners = [];
const storageChangeListeners = [];
let fetchCalls = [];

function fireStorageChanged(key, oldVal, newVal) {
  storageChangeListeners.forEach((fn) => fn({ [key]: { oldValue: oldVal, newValue: newVal } }, 'local'));
}

window.chrome = {
  storage: {
    local: {
      async get(keys) {
        if (typeof keys === 'string') return keys in store ? { [keys]: store.get(keys) } : {};
        if (!keys) return Object.fromEntries(store);
        const out = {};
        for (const k of Array.isArray(keys) ? keys : Object.keys(keys)) {
          if (store.has(k)) out[k] = store.get(k);
        }
        return out;
      },
      async set(obj) {
        for (const [k, v] of Object.entries(obj)) {
          const old = store.get(k);
          store.set(k, v);
          fireStorageChanged(k, old, v);
        }
      }
    },
    onChanged: { addListener(fn) { storageChangeListeners.push(fn); } }
  },
  runtime: {
    lastError: null,
    getURL(p) { return `chrome-extension://test/${p}`; },
    getContexts: async () => [],
    offscreen: undefined,
    onMessage: { addListener(fn) { messageListeners.push(fn); } },
    sendMessage(msg, callback) {
      let responded = false;
      let pending = 0;
      const results = [];
      for (const fn of messageListeners) {
        const ret = fn(msg, {}, (res) => {
          responded = true;
          results.push(res);
          pending -= 1;
          if (pending === 0 && callback) callback(results[results.length - 1]);
        });
        if (ret === true) pending += 1;
      }
      if (!responded && pending === 0) {
        const res = { ok: false, error: `no listener for ${msg.type}` };
        if (callback) callback(res);
        return Promise.resolve(res);
      }
      return new Promise((resolve) => {
        const check = setInterval(() => {
          if (pending === 0 && results.length) {
            clearInterval(check);
            const res = results[results.length - 1];
            if (callback) callback(res);
            resolve(res);
          }
        }, 5);
      });
    }
  },
  offscreen: {
    async createDocument() { throw new Error('offscreen not available in test'); }
  }
};

window.fetch = async (url, opts) => {
  fetchCalls.push({ url, body: JSON.parse(opts.body) });
  return {
    ok: true,
    status: 200,
    async json() {
      return { choices: [{ message: { content: '你好，很高兴认识你。' } }] };
    }
  };
};

window.eval(backgroundSrc);
window.eval(contentSrc);
if (document.readyState === 'loading') {
  document.dispatchEvent(new window.Event('DOMContentLoaded'));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error('断言失败：' + msg);
  console.log('  ✓', msg);
};

function send(msg) {
  return window.chrome.runtime.sendMessage(msg);
}

function setCue(text) {
  subRoot.innerHTML = '';
  if (!text) return;
  const div = document.createElement('div');
  div.className = 'player-timedtext-text-container';
  const span = document.createElement('span');
  span.textContent = text;
  div.appendChild(span);
  subRoot.appendChild(div);
}

async function run() {
  await sleep(80);
  const cn = document.getElementById('nflx-bilingual-cn');
  assert(cn, '中文叠加层已创建');
  assert(document.documentElement.classList.contains('nflx-bilingual-active'), '启用类已挂载');
  assert(document.documentElement.style.getPropertyValue('--nflx-bilingual-lift') === '56px', '英文上移默认 56px');

  console.log('\n[1] 演示模式：抓取英文字幕并渲染中文');
  await send({ type: 'save-settings', settings: { provider: 'demo' } });
  await sleep(400);
  assert(cn.textContent === '你好，很高兴认识你。', '第一句英文已翻译为中文');
  assert(cn.classList.contains('nflx-bilingual-visible'), '中文叠加层可见');
  assert(cn.style.bottom === '128px', '中文 bottom 位于英文下方（800 - 680 + 8 = 128px）');
  assert(cn.style.left === '600px', '中文水平中心与英文对齐');

  console.log('\n[2] 字幕切换与清空');
  setCue("Don't look back.");
  await sleep(420);
  assert(cn.textContent === '别回头。', '新字幕触发新译文（命中演示词典）');
  setCue('');
  await sleep(250);
  assert(!cn.classList.contains('nflx-bilingual-visible') && cn.textContent === '', '字幕结束即清空中文');

  console.log('\n[3] 音效标注过滤');
  await send({ type: 'save-settings', settings: { filterSoundTags: true, provider: 'demo' } });
  setCue('[door slams] ♪ soft music ♪\nWhat are you doing here?');
  await sleep(420);
  assert(cn.textContent === '你在这里做什么？', '已过滤 [音效] 与 ♪ 标注');

  console.log('\n[4] OpenAI 兼容接口与缓存');
  fetchCalls = [];
  await send({
    type: 'save-settings',
    settings: {
      provider: 'openai',
      apiBaseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-test',
      model: 'deepseek-chat',
      cacheEnabled: true,
      filterSoundTags: false
    }
  });
  setCue('Hello, nice to meet you.');
  await sleep(400);
  assert(cn.textContent === '你好，很高兴认识你。', 'OpenAI 接口译文已渲染');
  assert(fetchCalls.length === 1 && fetchCalls[0].url === 'https://api.deepseek.com/v1/chat/completions', '请求发往正确 endpoint');
  assert(fetchCalls[0].body.messages[1].content === 'Hello, nice to meet you.', '请求携带原英文字幕');
  setCue('');
  await sleep(200);
  setCue('Hello, nice to meet you.');
  await sleep(300);
  assert(fetchCalls.length === 1, '重复字幕命中缓存，未重复请求 API');

  console.log('\n[4b] MyMemory 免费接口');
  window.fetch = async (url) => {
    fetchCalls.push({ url });
    return { ok: true, status: 200, async json() { return { responseStatus: 200, responseData: { translatedText: '我们得谈谈。' } }; } };
  };
  await send({ type: 'save-settings', settings: { provider: 'mymemory', cacheEnabled: false } });
  fetchCalls = [];
  setCue('We need to talk.');
  await sleep(350);
  assert(cn.textContent === '我们得谈谈。', 'MyMemory 译文已渲染');
  assert(fetchCalls[0].url.includes('api.mymemory.translated.net/get'), '请求发往 MyMemory');

  console.log('\n[5] 排版设置与开关');
  await send({ type: 'save-settings', settings: { enabled: false } });
  await sleep(80);
  assert(!document.documentElement.classList.contains('nflx-bilingual-active'), '关闭后移除启用类');
  assert(!cn.classList.contains('nflx-bilingual-visible'), '关闭后清空中文');

  await send({ type: 'save-settings', settings: { enabled: true, provider: 'demo', lift: 100, fontSize: 34, gap: 12 } });
  await sleep(250);
  assert(document.documentElement.style.getPropertyValue('--nflx-bilingual-lift') === '100px', '上移距离实时生效');
  assert(document.documentElement.style.getPropertyValue('--nflx-bilingual-cn-size') === '34px', '字号实时生效');
  assert(cn.style.bottom === '132px', '间距参数实时影响定位（800 - 680 + 12 = 132px）');

  console.log('\n[6] 全屏挂载');
  Object.defineProperty(document, 'fullscreenElement', { value: document.getElementById('stage'), configurable: true });
  document.dispatchEvent(new window.Event('fullscreenchange'));
  assert(cn.parentElement === document.getElementById('stage'), '全屏时叠加层挂载到全屏元素内');

  console.log('\n全部验证通过 ✅');
  process.exit(0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
