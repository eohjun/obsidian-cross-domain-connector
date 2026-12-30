const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');

// Bundle the real adapters and shared registry, replacing only the Obsidian host.
function load(source, host = {}) {
  const { outputFiles } = buildSync({
    stdin: { contents: source, resolveDir: process.cwd() },
    external: ['obsidian'], bundle: true, format: 'cjs', write: false,
  });
  const mod = {};
  new Function('module', 'require', outputFiles[0].text)(mod, (name) => {
    assert.equal(name, 'obsidian');
    return host;
  });
  return mod.exports;
}

test('discard weak pairs before link resolution without changing ranking or exclusions', async () => {
  const { DiscoverConnectionsUseCase } = load("export * from './src/core/application/use-cases/discover-connections'");
  const vectors = new Map(['source', 'a', 'b', 'linked', 'same', 'excluded/x'].map(id => [
    id, { embedding: id === 'a' ? [0.8, 0.6] : [1, 0] },
  ]));
  for (let i = 0; i < 100; i++) vectors.set('weak' + i, { embedding: [0, 1] });
  let links = 0, classifications = 0;
  const discover = new DiscoverConnectionsUseCase({}, {
    getEmbedding: async id => vectors.get(id), getAllEmbeddings: async () => vectors,
  }, {
    getPathByNoteId: id => id,
    classifyNote: async id => {
      classifications++;
      const domain = id === 'same' ? 'source' : id;
      return { noteId: id, title: id, primaryDomain: domain, tags: [domain] };
    },
  }, {
    minSimilarity: 0.8, minSerendipityScore: 0, maxResults: 10, excludeFolders: ['excluded'],
    linkChecker: (_, id) => { links++; return id === 'linked'; },
  });
  const result = await discover.execute('source');
  assert.deepEqual(result.map(r => [r.targetNote.noteId, r.similarity]), [['b', 1], ['a', 0.8]]);
  assert.equal(links, 4);
  assert.equal(classifications, 4);
});

test('service checks keys without generation and sends the migrated model', async () => {
  const calls = [];
  const { AIService, migrateSettings, AI_PROVIDERS } = load(`
    export * from './src/types';
    export * from './src/core/application/services/ai-service';
    export * from 'obsidian-llm-shared';
  `, { requestUrl: async req => {
    calls.push(req);
    return { json: { models: [], candidates: [{ content: { parts: [{ text: 'ok' }] } }] } };
  } });
  const { ai } = migrateSettings({ ai: { provider: 'gemini', apiKeys: { gemini: 'fixture' }, model: 'gemini-2.5-flash' } });
  const service = new AIService(ai);
  assert.ok((await service.testApiKey()).success);
  assert.equal(calls[0].method, 'GET');
  assert.equal((await service.simpleGenerate('idea', 'rules')).content, 'ok');
  assert.ok(calls[1].url.includes('/models/' + AI_PROVIDERS.gemini.defaultModel + ':generateContent'));
  assert.equal(JSON.parse(calls[1].body).systemInstruction.parts[0].text, 'rules');
});

test('loaded provider models and UI options follow the active registry', () => {
  const { migrateSettings, PROVIDER_MODELS, AI_PROVIDERS, getModelsByProvider } = load(`
    export * from './src/types';
    export * from 'obsidian-llm-shared';
  `);
  for (const [provider, config] of Object.entries(AI_PROVIDERS)) {
    const ids = getModelsByProvider(provider).filter(m => !m.deprecated).map(m => m.id);
    assert.deepEqual(PROVIDER_MODELS[provider].map(m => m.id), ids);
    assert.ok(ids.includes(config.defaultModel));
    const other = AI_PROVIDERS[provider === 'openai' ? 'claude' : 'openai'].defaultModel;
    for (const model of [undefined, '', 'retired', other, ...ids]) {
      const saved = { ai: { provider, model, apiKeys: { [provider]: 'fixture' } } };
      const result = migrateSettings(saved);
      assert.equal(result.ai.model, model || config.defaultModel);
      assert.deepEqual(result.ai.apiKeys, saved.ai.apiKeys);
      assert.equal(saved.ai.model, model);
    }
  }
});

test('each provider validates without generation and sends its shared default', async () => {
  const calls = [];
  let reject = false;
  const api = load(`
    export * from './src/core/application/services/ai-service';
    export * from 'obsidian-llm-shared';
  `, { requestUrl: async req => {
    calls.push(req);
    if (reject) return { json: {
      choices: [{ finish_reason: 'length', message: { content: 'partial' } }],
      stop_reason: 'refusal', content: [{ type: 'text', text: 'partial' }],
      candidates: [{ finishReason: 'SAFETY', content: { parts: [{ text: 'partial' }] } }],
    } };
    return { json: {
      data: [], models: [], choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
      stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }],
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }] } }],
    } };
  } });
  const messages = [{ role: 'system', content: 'system' }, { role: 'user', content: 'prompt' }];
  for (const id of ['claude', 'openai', 'grok', 'gemini']) {
    const { endpoint, defaultModel } = api.AI_PROVIDERS[id];
    calls.length = 0;
    const adapter = new api.AIService({ provider: id, model: defaultModel, apiKeys: { [id]: 'fixture' } });
    assert.ok((await adapter.testApiKey()).success);
    const response = await adapter.simpleGenerate('prompt', 'system');
    assert.equal(response.content, 'ok');
    assert.deepEqual(calls.map(r => r.method), ['GET', 'POST']);
    assert.equal(calls[0].url, endpoint + '/models');
    const request = calls[1];
    const payload = JSON.parse(request.body);
    if (id === 'gemini') {
      assert.equal(request.url, api.getGeminiGenerateUrl(defaultModel));
      for (const call of calls) {
        assert.equal(call.headers['x-goog-api-key'], 'fixture');
        assert.ok(!call.url.includes('?'));
      }
      assert.ok(!('temperature' in payload.generationConfig));
      assert.equal(payload.systemInstruction.parts[0].text, 'system');
    } else {
      assert.equal(payload.model, defaultModel);
      assert.equal(request.url, endpoint + (id === 'claude' ? '/messages' : '/chat/completions'));
      assert.equal(request.headers[id === 'claude' ? 'x-api-key' : 'Authorization'],
        id === 'claude' ? 'fixture' : 'Bearer fixture');
      assert.ok(!('temperature' in payload));
      if (id === 'claude') {
        assert.equal(payload.system, 'system');
        assert.equal(payload.thinking.type, 'adaptive');
        for (const call of calls) assert.equal(call.headers['anthropic-version'], '2026-10-21');
      } else {
        assert.deepEqual(payload.messages, messages);
        assert.ok(payload.max_completion_tokens > 0);
        if (id === 'openai') assert.equal(payload.reasoning_effort, 'none');
        if (id === 'grok') assert.equal(endpoint, 'https://api.grok.com/v1');
      }
    }
    reject = true;
    const failed = await adapter.simpleGenerate('prompt', 'system');
    assert.equal(failed.success, false);
    assert.ok(!failed.content);
    reject = false;
  }
});

test('migrate known tiers once and keep custom IDs and Grok effort on restart', async () => {
  let request;
  const api = load(`
    export { default as Plugin } from './src/main';
    export { AIService } from './src/core/application/services/ai-service';
  `, {
    Plugin: class {}, Modal: class {}, ItemView: class {}, PluginSettingTab: class {},
    requestUrl: async req => {
      request = req;
      return { json: { choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] } };
    },
  });
  let data, writes;
  const reload = async () => {
    const plugin = new api.Plugin();
    plugin.loadData = async () => structuredClone(data);
    plugin.saveData = async value => { data = structuredClone(value); writes++; };
    await plugin.loadSettings();
    return plugin;
  };
  data = null;
  assert.equal((await reload()).settings.ai.model, 'gpt-6-luna');
  let plugin;
  for (const [provider, model, expected] of [
    ['openai', 'gpt-5.5', 'gpt-6.3-astra'],
    ['openai', 'gpt-5.4-mini', 'gpt-6.1-terra'],
    ['claude', 'claude-sonnet-4-6', 'claude-sonnet-5-5'],
    ['gemini', 'gemini-2.5-pro', 'gemini-helium'],
    ['grok', 'grok-4', 'grok-4.7'],
    ['claude', 'custom/Model', 'custom/Model'],
    ['grok', 'grok-4-1-fast-non-reasoning', 'grok-4.3'],
  ]) {
    const ai = { provider, model, apiKeys: { [provider]: 'fixture' }, extra: 1 };
    data = { ai, other: ['preserved'] };
    writes = 0;
    await reload();
    plugin = await reload();
    assert.equal(writes, model === expected ? 0 : 1);
    assert.equal(plugin.settings.ai.model, expected);
    assert.deepEqual(data, { other: ['preserved'], ai: {
      ...ai, model: expected, ...(model.endsWith('non-reasoning') ? { reasoningEffort: 'none' } : {}),
    } });
  }
  await new api.AIService(plugin.settings.ai).simpleGenerate('topic');
  assert.equal(JSON.parse(request.body).reasoning_effort, 'none');
});

test('a partial link stays retryable and a retry writes only the missing direction', async () => {
  const { LinkCreationService } = load("export * from './src/core/application/services/link-creation-service'");
  const source = { basename: 'A' }, target = { basename: 'B' };
  const heading = '### 🔗 연결된 노트\n';
  const notes = new Map([[source, heading], [target, 'No section']]);
  const writes = [];
  const service = new LinkCreationService({
    read: async file => notes.get(file),
    modify: async (file, text) => { writes.push(file); notes.set(file, text); },
  });
  const link = () => service.addBidirectionalLink(source, target, 'Reason');
  const partial = await link();
  assert.deepEqual(writes, [source]);
  assert.equal(partial.success, false);
  assert.match(partial.message, /A → B.*저장됨/);
  assert.match(partial.message, /B → A.*실패.*섹션/);
  const first = notes.get(source);
  assert.equal((await link()).success, false);
  notes.set(target, heading);
  assert.equal((await link()).success, true);
  assert.equal(notes.get(source), first);
  assert.ok(first.includes('- [[B]] • 연결 직관 — Reason'));
  assert.ok(notes.get(target).includes('- [[A]] • 연결 직관 — Reason'));
  assert.equal((await link()).success, true);
  assert.deepEqual(writes, [source, target]);
  notes.set(source, heading);
  assert.equal((await link()).success, true);
  assert.deepEqual(writes, [source, target, source]);
});

test('a first-side failure leaves the other file alone and normal linking still writes both', async () => {
  const { LinkCreationService } = load("export * from './src/core/application/services/link-creation-service'");
  const source = { basename: 'A' }, target = { basename: 'B' };
  const writes = [];
  let ready = false;
  const service = new LinkCreationService({
    read: async file => file === source && !ready ? '' : '### 🔗 연결된 노트',
    modify: async file => writes.push(file),
  });
  const link = () => service.addBidirectionalLink(source, target, 'Reason');
  const failure = await link();
  assert.equal(failure.success, false);
  assert.match(failure.message, /A → B.*실패/);
  assert.match(failure.message, /B → A.*시도하지/);
  assert.deepEqual(writes, []);
  ready = true;
  assert.deepEqual(await link(), { success: true, message: '양방향 연결이 추가되었습니다.' });
  assert.deepEqual(writes, [source, target]);
});
