/* Netflix 双语字幕 - 设置弹窗 */

const PRESETS = {
  deepseek: { apiBaseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  openai: { apiBaseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  qwen: { apiBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  moonshot: { apiBaseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  ollama: { apiBaseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b' }
};

const DEFAULTS = {
  enabled: true,
  provider: 'chrome',
  targetLang: 'zh-CN',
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

const $ = (id) => document.getElementById(id);
const FIELDS = [
  'enabled', 'provider', 'targetLang', 'preset', 'apiBaseUrl', 'apiKey',
  'model', 'libreUrl', 'fontSize', 'lift', 'gap', 'showEnglish',
  'filterSoundTags', 'cacheEnabled'
];

let settings = { ...DEFAULTS };
let saveTimer = null;

function send(msg) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(msg, (response) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(response);
    });
  });
}

function updateProviderFields(provider) {
  $('openai-fields').classList.toggle('active', provider === 'openai');
  $('libre-fields').classList.toggle('active', provider === 'libretranslate');
  const footer = $('saveStatus');
  footer.textContent = provider === 'chrome'
    ? 'Chrome 内置翻译免费；首次使用请点「测试翻译」'
    : '设置自动保存于本机浏览器';
}

function render() {
  FIELDS.forEach((key) => {
    const el = $(key);
    if (!el) return;
    if (el.type === 'checkbox') el.checked = !!settings[key];
    else el.value = settings[key] ?? '';
  });

  $('fontSizeVal').textContent = `${settings.fontSize}px`;
  $('liftVal').textContent = `${settings.lift}px`;
  $('gapVal').textContent = `${settings.gap}px`;

  updateProviderFields(settings.provider);

  document.querySelectorAll('.chip').forEach((chip) => {
    chip.classList.toggle('selected', chip.dataset.preset === settings.preset);
  });
}

function collect() {
  FIELDS.forEach((key) => {
    const el = $(key);
    if (!el) return;
    if (el.type === 'checkbox') settings[key] = el.checked;
    else if (el.type === 'range') settings[key] = Number(el.value);
    else settings[key] = el.value;
  });
  return { ...settings };
}

function scheduleSave() {
  clearTimeout(saveTimer);
  $('saveStatus').textContent = '保存中…';
  saveTimer = setTimeout(async () => {
    try {
      const resp = await send({ type: 'save-settings', settings: collect() });
      if (resp?.ok) settings = resp.settings;
      $('saveStatus').textContent = '已保存';
    } catch (err) {
      $('saveStatus').textContent = `保存失败：${err.message}`;
    }
  }, 200);
}

function setTestStatus(text, kind = '') {
  const el = $('testStatus');
  el.textContent = text;
  el.className = `test-status ${kind}`;
}

async function testProvider() {
  const current = collect();
  const btn = $('testBtn');
  btn.disabled = true;
  setTestStatus('测试中…');

  // 在弹窗（顶层窗口 + 用户激活）中先创建翻译器，可触发内置语言包下载
  if (current.provider === 'chrome' && 'Translator' in self) {
    try {
      await Translator.create({
        sourceLanguage: 'en',
        targetLanguage: current.targetLang === 'zh-TW' ? 'zh-Hant' : 'zh'
      });
    } catch (err) {
      // 后续后台离屏文档会给出更完整的错误说明
      console.warn('[双语字幕] 弹窗预热内置翻译失败', err);
    }
  }

  try {
    const resp = await send({ type: 'test-provider', settings: current });
    if (resp?.ok) setTestStatus(`✓ ${resp.text}`, 'ok');
    else setTestStatus(`✗ ${resp?.error || '测试失败'}`, 'err');
  } catch (err) {
    setTestStatus(`✗ ${err.message}`, 'err');
  } finally {
    btn.disabled = false;
  }
}

async function init() {
  try {
    const resp = await send({ type: 'get-settings' });
    if (resp?.ok) settings = { ...DEFAULTS, ...resp.settings };
  } catch (err) {
    console.warn('[双语字幕] 无法读取设置', err);
  }
  render();

  FIELDS.forEach((key) => {
    const el = $(key);
    if (!el) return;
    const eventName = el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input';
    el.addEventListener(eventName, () => {
      if (key === 'fontSize') $('fontSizeVal').textContent = `${el.value}px`;
      if (key === 'lift') $('liftVal').textContent = `${el.value}px`;
      if (key === 'gap') $('gapVal').textContent = `${el.value}px`;
      if (key === 'provider') {
        collect();
        updateProviderFields(settings.provider);
      }
      scheduleSave();
    });
  });

  document.querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const preset = PRESETS[chip.dataset.preset];
      if (!preset) return;
      settings.preset = chip.dataset.preset;
      settings.apiBaseUrl = preset.apiBaseUrl;
      settings.model = preset.model;
      $('apiBaseUrl').value = settings.apiBaseUrl;
      $('model').value = settings.model;
      document.querySelectorAll('.chip').forEach((c) => c.classList.toggle('selected', c === chip));
      scheduleSave();
    });
  });

  $('toggleKey').addEventListener('click', () => {
    const input = $('apiKey');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    $('toggleKey').textContent = show ? '隐藏' : '显示';
  });

  $('testBtn').addEventListener('click', testProvider);

  $('clearCacheBtn').addEventListener('click', async () => {
    try {
      await send({ type: 'clear-cache' });
      $('saveStatus').textContent = '缓存已清空';
    } catch (err) {
      $('saveStatus').textContent = `清空失败：${err.message}`;
    }
  });

  $('diagBtn').addEventListener('click', async () => {
    const status = $('diagStatus');
    const out = $('diagOutput');
    status.textContent = '检查中…';
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab) throw new Error('找不到当前标签页');
      const resp = await new Promise((resolve) => {
        chrome.tabs.sendMessage(tab.id, { type: 'diagnostics' }, (r) => {
          if (chrome.runtime.lastError) resolve(null);
          else resolve(r);
        });
      });
      if (!resp) {
        out.textContent = '内容脚本未注入当前页面。\n请确认打开的是 Netflix 播放页，并在加载/更新扩展后按 F5 刷新该标签页；若访问 file:// 演示页，还需在扩展详情开启「允许访问文件网址」。';
        status.textContent = '未注入';
        return;
      }
      out.textContent = [
        `页面: ${resp.url}`,
        `启用: ${resp.enabled} | 服务: ${resp.provider} | 全屏: ${resp.fullscreen}`,
        `字幕容器: ${resp.rootFound ? resp.rootSelector : '未找到'}`,
        `英文字幕: ${resp.english || '(无)'}`,
        `中文字幕: ${resp.chinese || '(无)'} (可见: ${resp.chineseVisible})`,
        `叠加层宿主: ${resp.overlayHost || '(未挂载)'}`,
        `最近错误: ${resp.lastError || '(无)'}`,
        resp.candidates && resp.candidates.length ? `候选节点:\n${resp.candidates.join('\n')}` : ''
      ].filter(Boolean).join('\n');
      status.textContent = resp.rootFound ? '已找到字幕容器' : '未找到字幕容器';
    } catch (err) {
      status.textContent = '检查失败';
      out.textContent = err.message || String(err);
    }
  });
}

init();
