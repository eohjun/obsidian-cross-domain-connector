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
  const { ai } = migrateSettings({ ai: { provider: 'gemini', apiKeys: { gemini: 'fixture' }, model: 'retired' } });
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
      assert.equal(result.ai.model, ids.includes(model) ? model : config.defaultModel);
      assert.deepEqual(result.ai.apiKeys, saved.ai.apiKeys);
      assert.equal(saved.ai.model, model);
    }
  }
});

test('each provider validates without generation and sends its shared default', async () => {
  const calls = [];
  const api = load(`
    export * from './src/core/application/services/ai-service';
    export * from 'obsidian-llm-shared';
  `, { requestUrl: async req => {
    calls.push(req);
    return { json: {
      data: [], models: [], choices: [{ message: { content: 'ok' } }],
      content: [{ type: 'text', text: 'ok' }],
      candidates: [{ content: { parts: [{ text: 'ok' }] } }],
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
    assert.equal(calls[0].url.split('?')[0], endpoint + '/models');
    const request = calls[1];
    const payload = JSON.parse(request.body);
    if (id === 'gemini') {
      assert.equal(request.url, api.getGeminiGenerateUrl(defaultModel, 'fixture'));
      assert.equal(payload.systemInstruction.parts[0].text, 'system');
    } else {
      assert.equal(payload.model, defaultModel);
      assert.equal(request.url, endpoint + (id === 'claude' ? '/messages' : '/chat/completions'));
      assert.equal(request.headers[id === 'claude' ? 'x-api-key' : 'Authorization'],
        id === 'claude' ? 'fixture' : 'Bearer fixture');
      if (id === 'claude') assert.equal(payload.system, 'system');
      else assert.deepEqual(payload.messages, messages);
    }
  }
});
