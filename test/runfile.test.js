const test = require('node:test');
const assert = require('node:assert/strict');
const { load, plain } = require('./load');
const { makeGoogle } = require('./fakes');
const { buildRunFile } = require('../tools/runfile');

const NOW = Date.parse('2026-12-14T10:00:00+09:00');

function world(props = {}) {
  const g = makeGoogle(() => [404, ''], props);
  const app = load(['Core.gs', 'Services.gs', 'App.gs'], g.globals);
  app.nowMs_ = () => NOW;
  return { app, g, get: () => plain(app.apiGetState()) };
}

const paper = (doi, extra = {}) => ({ doi, title_en: 'T ' + doi, tags: ['a'], applicability: ['b'],
  fulltext_url: 'https://example.org/x', topic: 'battery', ...extra });

const file = (papers, week = {}) => JSON.stringify({ format: 'cooling-radar-run', papers,
  week: { id: '2026-12-14', period_start: '2026-12-14', period_end: '2026-12-20',
    generated_at: '2026-12-14T00:05:00Z', note: '', references: [], ...week } });

test('PC에서 만든 파일을 가져오면 이번 주 추천이 된다', () => {
  const w = world();
  w.app.writeMap_('status', { last_run_status: 'failed', last_error: 'x' });
  assert.match(w.app.apiImportRun(file([paper('10.1/a'), paper('10.1/b')])), /2편/);
  const s = w.get();
  assert.deepEqual(s.weeks[0].papers, ['10.1_a', '10.1_b']);
  assert.equal(s.papers['10.1_a'].title_en, 'T 10.1/a');
  assert.equal(s.status.lastSuccessWeek, '2026-12-14');
  assert.equal(s.status.last_run_status, 'success');
});

test('같은 파일을 다시 올려도 늘지 않고, 같은 주의 기존 추천은 남는다', () => {
  const w = world();
  w.app.apiImportRun(file([paper('10.1/a')]));
  w.app.apiImportRun(file([paper('10.1/b')]));
  w.app.apiImportRun(file([paper('10.1/b')]));
  const s = w.get();
  assert.equal(s.weeks.length, 1);
  assert.deepEqual(s.weeks[0].papers, ['10.1_a', '10.1_b']);
});

test('http가 아닌 링크는 DOI 링크로 바꾸고, 모르는 항목은 버린다', () => {
  const w = world();
  w.app.apiImportRun(file([paper('10.1/a', { fulltext_url: 'javascript:alert(1)', doi_url: 'file:///x', extra: 1 })]));
  const p = w.get().papers['10.1_a'];
  assert.equal(p.fulltext_url, 'https://doi.org/10.1/a');
  assert.equal(p.doi_url, 'https://doi.org/10.1/a');
  assert.equal(p.extra, undefined);
});

test('형식이 다른 파일은 거절하고 아무것도 쓰지 않는다', () => {
  const w = world();
  assert.throws(() => w.app.apiImportRun('{"papers":[]}'), /추천 파일/);
  assert.throws(() => w.app.apiImportRun('not json'), /추천 파일/);
  assert.throws(() => w.app.apiImportRun(file([paper('10.1/a'), { doi: 'nope' }])), /추천 파일/);
  assert.equal(Object.keys(w.get().papers).length, 0);
});

test('API 키가 없으면 예약 갱신을 하지 않고, 화면에 알려준다', () => {
  const w = world();
  w.app.tick();
  assert.match(w.app.apiRunNow(), /가져오/);
  const s = w.get();
  assert.equal(s.status.last_run_status, undefined);
  assert.equal(s.hasApiKey, false);
  assert.equal(world({ ANTHROPIC_API_KEY: 'k' }).get().hasApiKey, true);
});

test('PC 저장소의 한 주 결과로 만든 파일을 웹앱이 그대로 읽는다', () => {
  const pc = world();
  pc.app.apiImportRun(file([paper('10.1/a', { visual_labels: { material: 'm' } })], { note: '메모' }));
  const built = buildRunFile(pc.get(), '2026-12-14');
  const web = world();
  web.app.apiImportRun(JSON.stringify(built));
  assert.deepEqual(web.get().papers, pc.get().papers);
  assert.equal(web.get().weeks[0].note, '메모');
});
