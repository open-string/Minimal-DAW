import test from 'node:test';
import assert from 'node:assert/strict';
let visit = 0;
async function page({ stored = null, query = '', browser = 'zh-CN', unavailable = false } = {}) {
  globalThis.localStorage = { getItem() { if (unavailable) throw new Error('Storage blocked'); return stored; } };
  globalThis.location = { search: query };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: browser } });
  return import(`../web/js/i18n.js?visit=${++visit}`);
}
test('new and invalid settings default to English, regardless of browser language', async () => {
  for (const stored of [null, '{}', 'null', 'invalid JSON', '{"language":"xx"}']) {
    const p = await page({ stored });
    assert.equal(p.lang(), 'en');
    assert.equal(p.locale(), 'en-US');
    assert.equal(p.t('新建项目'), 'New project');
  }
  assert.equal((await page({ unavailable: true })).lang(), 'en');
});
test('saved preferences, opt-in browser detection, and one-visit overrides', async () => {
  assert.equal((await page({ stored: '{"language":"zh"}', browser: 'en-US' })).lang(), 'zh');
  assert.equal((await page({ stored: '{"language":"auto"}' })).lang(), 'zh');
  assert.equal((await page({ stored: '{"language":"auto"}', browser: 'de-DE' })).lang(), 'en');
  assert.equal((await page({ stored: '{"language":"zh"}', query: '?lang=en' })).lang(), 'en');
  assert.equal((await page({ query: '?lang=zh' })).lang(), 'zh');
  assert.equal((await page({ query: '?lang=unsupported' })).lang(), 'en');
});
test('English interpolates messages without translating user-owned names', async () => {
  const p = await page();
  const name = '我的音乐';
  assert.equal(p.t('正在录音到“{name}”', {name}), `Recording to “${name}”`);
  assert.equal(p.serverText('项目已保存'), 'Project saved');
  assert.equal(p.t(name), name);
});
