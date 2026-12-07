const test = require('node:test');
const assert = require('node:assert/strict');
const { load, plain } = require('./load');
const { makeGoogle } = require('./fakes');

const kst = (s) => Date.parse(s + '+09:00');

/** 가짜 학술 DB와 Claude. 후보 DOI는 검색어마다 달라진다. */
function world({ perQuery = 4, license = true, failClaude = false, title } = {}) {
  const state = { failClaude, now: kst('2026-12-07T10:00:00'), perCallMs: 0 };
  const hash = (s) => [...s].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const route = (url, options) => {
    state.now += state.perCallMs;
    if (url.startsWith('https://api.anthropic.com/')) {
      if (state.failClaude) return [500, { error: { message: 'overloaded' } }];
      const body = JSON.parse(options.payload);
      let out;
      if (body.tools) out = { impact_factor: null, sjr: null };
      else if (body.output_config.format.schema.properties.scores) {
        const n = (body.messages[0].content.match(/^\[\d+\]/gm) || []).length;
        out = { scores: Array.from({ length: n }, (_, i) => ({ index: i, relevance: 90 - (i % 3) })) };
      } else {
        out = { title_ko: '한국어 제목', tags: ['태그'], abstract_ko: '온도가 12.5 K 낮아졌다. 효율은 99% 였다.',
          summary_ko: '요약.', materials_conditions: '재료.', key_results: '결과.', applicability: ['점 1'],
          reason: '이유.', visual_type: 'generic_heat', visual_labels: { material: 'PCM', mechanism: '잠열', result: '12.5 K' } };
      }
      return [200, { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(out) }] }];
    }
    if (url.startsWith('https://www.ebi.ac.uk/europepmc/webservices/rest/search')) {
      const q = hash(decodeURIComponent(url).replace(/FIRST_PDATE:\[[^\]]*\]/, ''));
      return [200, { resultList: { result: Array.from({ length: perQuery }, (_, i) => ({
        doi: `10.1016/j.t.${q}.${i}`, title: title || 'A study', pubYear: '2026',
        abstractText: 'The temperature decreased by 12.5 K. '.repeat(8),
        journalInfo: { journal: { title: 'Applied Thermal Engineering' } } })) } }];
    }
    if (url.startsWith('https://api.crossref.org/works/')) {
      const doi = decodeURIComponent(url.split('/works/')[1]);
      return [200, { message: { DOI: doi, type: 'journal-article', title: [title || 'A study'],
        'container-title': ['Applied Thermal Engineering'], publisher: 'Elsevier BV',
        author: [{ given: 'A', family: 'Kim' }], issued: { 'date-parts': [[2026, 1]] },
        license: license ? [{ 'content-version': 'vor', URL: 'http://creativecommons.org/licenses/by/4.0/' }] : [] } }];
    }
    if (url.startsWith('https://api.crossref.org/works?')) return [200, { message: { items: [] } }];
    if (url.startsWith('https://doaj.org/')) return [200, { results: [] }];
    return [404, ''];
  };
  const g = makeGoogle(route, { ANTHROPIC_API_KEY: 'test-key' });
  const app = load(['Core.gs', 'Services.gs', 'App.gs'], g.globals);
  app.nowMs_ = () => state.now;
  const run = () => {
    app.tick();
    // 이어하기 트리거가 남아 있으면 끝날 때까지 실행한다.
    for (let i = 0; i < 50 && g.triggers.some((t) => t.getHandlerFunction() === 'continueJob'); i++) app.continueJob();
  };
  return { app, g, state, run, get: () => plain(app.apiGetState()) };
}

test('setup은 시트와 15분 트리거를 만들고, 첫 실행에서 7편이 저장된다', () => {
  const w = world();
  w.app.setup();
  w.app.continueJob();
  const s = w.get();
  assert.equal(s.weeks.length, 1);
  assert.equal(s.weeks[0].id, '2026-12-07');
  assert.equal(s.weeks[0].papers.length, 7);
  assert.equal(s.status.last_run_status, 'success');
  assert.ok(w.g.triggers.some((t) => t.getHandlerFunction() === 'tick'));
  for (const slug of s.weeks[0].papers) assert.equal(s.papers[slug].access_type, '무료 원문');
});

test('저장된 요약에서는 원문에 없는 수치 문장이 빠진다', () => {
  const w = world();
  w.app.setup();
  w.run();
  const p = Object.values(w.get().papers)[0];
  assert.equal(p.abstract_ko, '온도가 12.5 K 낮아졌다.');
  assert.equal(p.if_value, null);
  assert.match(p.if_source, /확인 불가/);
});

test('같은 주에는 다시 실행하지 않고, 다음 주에는 새 DOI만 추천한다', () => {
  const w = world({ perQuery: 12 });
  w.app.setup();
  w.run();
  const calls = w.g.requests.length;
  w.run();
  assert.equal(w.g.requests.length, calls);
  w.state.now = kst('2026-12-14T09:05:00');
  w.run();
  const s = w.get();
  assert.equal(s.weeks.length, 2);
  const all = s.weeks.flatMap((x) => x.papers);
  assert.equal(all.length, 14);
  assert.equal(new Set(all).size, 14);
});

test('갱신이 실패하면 기존 추천을 유지하고 실패 상태를 남긴다', () => {
  const w = world({ perQuery: 12 });
  w.app.setup();
  w.run();
  const before = w.get();
  w.state.now = kst('2026-12-14T09:05:00');
  w.state.failClaude = true;
  w.run();
  const s = w.get();
  assert.equal(s.status.last_run_status, 'failed');
  assert.match(s.status.last_error, /500/);
  assert.deepEqual(s.weeks, before.weeks);
  assert.deepEqual(s.papers, before.papers);
});

test('원문 접근이 확인되지 않으면 추천에 넣지 않고 실패로 남긴다', () => {
  const w = world({ license: false });
  w.app.setup();
  w.run();
  const s = w.get();
  assert.equal(s.weeks.length, 0);
  assert.equal(s.status.last_run_status, 'failed');
});

test('7편에 못 미치면 검증된 것만 담고 부족 사유를 적는다', () => {
  const w = world({ perQuery: 0 });
  const orig = w.app.searchEpmc_;
  let given = false;
  w.app.searchEpmc_ = (...a) => {
    if (given) return [];
    given = true;
    return [{ doi: '10.1016/j.one.1', title: 'One', abstract: 'x'.repeat(300), journal: 'J', year: 2026 }];
  };
  assert.ok(orig);
  w.app.setup();
  w.run();
  const week = w.get().weeks[0];
  assert.equal(week.papers.length, 1);
  assert.match(week.note, /7편 중 1편/);
});

test('실행 시간이 길어지면 나눠서 이어 실행해 완료한다', () => {
  const w = world();
  w.state.perCallMs = 20e3;
  w.app.setup();
  let rounds = 0;
  while (w.g.triggers.some((t) => t.getHandlerFunction() === 'continueJob') && rounds < 50) {
    w.app.continueJob();
    rounds++;
  }
  assert.ok(rounds > 1, `rounds=${rounds}`);
  assert.equal(w.get().weeks[0].papers.length, 7);
});

test('아카이브를 해제해도 추천 이력은 남고, 메모와 태그가 저장된다', () => {
  const w = world();
  w.app.setup();
  w.run();
  const slug = w.get().weeks[0].papers[0];
  w.app.apiSaveArchive(slug, { saved: true });
  w.app.apiSaveArchive(slug, { note: '=메모', tags: ['실험'] });
  let s = w.get();
  assert.equal(s.archive[slug].note, '=메모');
  assert.deepEqual(s.archive[slug].tags, ['실험']);
  w.app.apiSaveArchive(slug, { saved: false });
  s = w.get();
  assert.equal(s.archive[slug], undefined);
  assert.ok(s.weeks[0].papers.includes(slug));
  assert.ok(s.papers[slug]);
});

test('설정은 검증 후 저장된다', () => {
  const w = world();
  w.app.setup();
  w.app.apiSaveSettings({ topics: ['tim', 'battery'], search_window_years: 3, weekday: 3, hour: 14, school_name: '○○대학교' });
  const s = w.get().settings;
  assert.deepEqual(s.topics, ['battery', 'tim']);
  assert.equal(s.weekday, 3);
  assert.equal(s.hour, 14);
  assert.throws(() => w.app.apiSaveSettings({ topics: [], search_window_years: 2, weekday: 1, hour: 9, school_name: 'x' }));
  assert.throws(() => w.app.apiSaveSettings({ topics: ['battery'], search_window_years: 2, weekday: 9, hour: 9, school_name: 'x' }));
});

test('수식처럼 생긴 문자열은 셀에 수식으로 들어가지 않는다', () => {
  const w = world({ title: '=IMPORTXML("http://x","//a")' });
  w.app.setup();
  w.run();
  for (const sheet of w.g.ss.sheets.values()) {
    for (const row of sheet.rows) for (const cell of row) assert.ok(!/^[=+]/.test(String(cell)), String(cell));
  }
  assert.match(Object.values(w.get().papers)[0].title_en, /^=IMPORTXML/);
});

test('API 키가 없으면 setup 후에도 실패를 남기지 않고 아무것도 호출하지 않는다', () => {
  const w = world();
  delete w.g.store.ANTHROPIC_API_KEY;
  w.app.setup();
  w.run();
  assert.equal(w.get().status.last_run_status, undefined);
  assert.equal(w.g.requests.length, 0);
});
