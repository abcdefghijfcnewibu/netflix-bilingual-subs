/* 离屏文档：Chrome 内置 Translator API 需要在顶层 window 上下文中运行 */

const translators = new Map();

function getOptions(targetLang) {
  return {
    sourceLanguage: 'en',
    targetLanguage: targetLang === 'zh-TW' ? 'zh-Hant' : 'zh'
  };
}

async function getTranslator(targetLang) {
  const options = getOptions(targetLang);
  if (translators.has(options.targetLanguage)) return translators.get(options.targetLanguage);

  if (!('Translator' in self)) {
    throw new Error('当前 Chrome 不支持内置翻译 API（需桌面版 Chrome 138+）');
  }
  const availability = await Translator.availability(options);
  if (availability === 'unavailable') {
    throw new Error('内置翻译模型不可用：语言包未下载、设备不支持或被企业策略禁用');
  }
  const translator = await Translator.create(options);
  translators.set(options.targetLanguage, translator);
  return translator;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'offscreen-translate') return false;

  (async () => {
    try {
      const translator = await getTranslator(msg.targetLang);
      const text = await translator.translate(msg.text);
      sendResponse({ ok: true, text: String(text || '').trim() });
    } catch (err) {
      let message = err?.message || String(err);
      if (err?.name === 'NotAllowedError') {
        message = '内置翻译模型首次下载需要用户激活：请在扩展弹窗点击「测试翻译」，或改用 API 模式';
      }
      sendResponse({ ok: false, error: message, name: err?.name });
    }
  })();

  return true;
});
