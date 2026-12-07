const test = require('node:test');
const assert = require('node:assert/strict');
const { load, plain } = require('./load');

const c = load(['Core.gs']);
const kst = (s) => Date.parse(s + '+09:00');
const SET = { weekday: 1, hour: 9 };

test('DOI 비교는 대소문자, URL 접두어, 후행 슬래시를 무시한다', () => {
  const forms = ['10.1016/J.CSITE.2024.104357', 'https://doi.org/10.1016/j.csite.2024.104357/', 'doi:10.1016/j.csite.2024.104357'];
  assert.deepEqual([...new Set(forms.map(c.normalizeDoi))], ['10.1016/j.csite.2024.104357']);
});

test('레코드 id는 스펙의 slug 규칙을 따른다', () => {
  assert.equal(c.doiSlug('10.1016/j.csite.2024.104357'), '10.1016_j.csite.2024.104357');
});

test('월요일 09:00 KST가 지나면 그 주가 현재 주차다', () => {
  const s = plain(c.latestSlot(kst('2026-12-07T09:00:00'), 1, 9));
  assert.equal(s.weekId, '2026-12-07');
  assert.equal(s.periodStart, '2026-12-07');
  assert.equal(s.periodEnd, '2026-12-13');
  assert.equal(s.nextMs, kst('2026-12-14T09:00:00'));
});

test('월요일 08:59 KST에는 아직 지난주 주차다', () => {
  assert.equal(c.latestSlot(kst('2026-12-07T08:59:00'), 1, 9).weekId, '2026-11-30');
});

test('요일을 수요일로 바꾸면 수요일 전까지는 이전 주차다', () => {
  assert.equal(c.latestSlot(kst('2026-12-08T12:00:00'), 3, 9).periodStart, '2026-12-02');
  assert.equal(c.latestSlot(kst('2026-12-09T10:00:00'), 3, 9).periodStart, '2026-12-09');
});

test('아직 한 번도 성공하지 않았으면 바로 실행 대상이다', () => {
  assert.equal(c.isDue(kst('2026-12-08T15:00:00'), SET, {}), true);
});

test('이번 주에 성공했으면 다시 실행하지 않는다', () => {
  assert.equal(c.isDue(kst('2026-12-08T15:00:00'), SET, { lastSuccessWeek: '2026-12-07' }), false);
});

test('실패 후에는 3시간 뒤에, 주당 3번까지만 재시도한다', () => {
  const now = kst('2026-12-07T15:00:00');
  const base = { lastSuccessWeek: '2026-11-30', attemptWeek: '2026-12-07' };
  assert.equal(c.isDue(now, SET, { ...base, attempts: 1, lastAttemptAt: now - 3600e3 }), false);
  assert.equal(c.isDue(now, SET, { ...base, attempts: 1, lastAttemptAt: now - 4 * 3600e3 }), true);
  assert.equal(c.isDue(now, SET, { ...base, attempts: 3, lastAttemptAt: now - 9 * 3600e3 }), false);
});

test('7편 배분은 1·2순위 분야에 더 준다', () => {
  assert.deepEqual(plain(c.topicQuotas(['battery', 'surface', 'droplet', 'tim', 'other'], 7)),
    { battery: 2, surface: 2, droplet: 1, tim: 1, other: 1 });
});

test('분야를 끄면 남은 분야에 7편을 우선순위대로 나눈다', () => {
  assert.deepEqual(plain(c.topicQuotas(['surface', 'tim'], 7)), { surface: 4, tim: 3 });
});

test('MDPI는 DOI 접두어나 출판사명으로 알아본다', () => {
  assert.equal(c.prestigeTier('Batteries', '', '10.3390/batteries1'), 0);
  assert.equal(c.prestigeTier('Energies', 'MDPI AG', '10.9999/x'), 0);
  assert.equal(c.prestigeTier('Applied Thermal Engineering', 'Elsevier BV', '10.1016/x'), 2);
  assert.equal(c.prestigeTier('Heat Transfer', 'Wiley', '10.1002/htj.1'), 1);
});

test('선정은 관련성 구간이 먼저이고, 같은 구간이면 인지도 높은 저널이 앞선다', () => {
  const list = [
    { doi: 'a', relevance: 88, journal: 'Energies', publisher: 'MDPI AG' },
    { doi: 'b', relevance: 81, journal: 'Applied Thermal Engineering', publisher: 'Elsevier BV' },
    { doi: 'c', relevance: 95, journal: 'Batteries', publisher: 'MDPI AG' },
  ];
  assert.deepEqual(plain(c.rankCandidates(list).map((x) => x.doi)), ['c', 'b', 'a']);
});

test('출판본에 CC 라이선스가 있으면 공개 원문으로 인정한다', () => {
  assert.equal(c.ccLicenseVersion([{ 'content-version': 'vor', URL: 'http://creativecommons.org/licenses/by/4.0/', start: { 'date-time': '2024-04-03T00:00:00Z' } }], kst('2026-01-01T00:00:00')), '출판사 최종본');
});

test('TDM 라이선스나 아직 시작되지 않은 라이선스는 인정하지 않는다', () => {
  const now = kst('2026-01-01T00:00:00');
  assert.equal(c.ccLicenseVersion([{ 'content-version': 'tdm', URL: 'https://www.elsevier.com/tdm/userlicense/1.0/' }], now), null);
  assert.equal(c.ccLicenseVersion([{ 'content-version': 'am', URL: 'http://creativecommons.org/licenses/by-nc-nd/4.0/', start: { 'date-time': '2027-01-01T00:00:00Z' } }], now), null);
});

test('원문에 없는 수치를 찾아낸다', () => {
  const src = 'Peak temperature fell by 12.5 °C at a 3C discharge; HTC rose twofold to 1,200 W/m2K.';
  assert.deepEqual(plain(c.ungroundedNumbers('3C 방전에서 12.5 °C 낮아지고 1200 W/m²K, 2배 향상', src)), []);
  assert.deepEqual(plain(c.ungroundedNumbers('최고온도가 15 °C 낮아졌다', src)), ['15']);
});

test('근거 없는 수치가 든 문장만 버린다', () => {
  const src = 'The temperature decreased by 12.5 K.';
  assert.equal(c.keepGroundedSentences('온도가 12.5 K 낮아졌다. 효율은 40% 올랐다.', src), '온도가 12.5 K 낮아졌다.');
  assert.equal(c.keepGroundedSentences('효율은 40% 올랐다.', src), '원문 확인 필요');
});

test('Impact Factor는 인용문에 이름과 값이 있고 공식 출처일 때만 채택한다', () => {
  const ok = c.validateIf({ value: 6.1, year: 2025, quote: 'Impact Factor: 6.1', url: 'https://www.sciencedirect.com/journal/x' });
  assert.equal(ok.if_value, 6.1);
  assert.equal(ok.if_year, 2025);
});

test('CiteScore, 비공식 사이트, 값이 다른 인용문은 null과 사유가 된다', () => {
  const bad = [
    { value: 11.1, quote: 'CiteScore 11.1', url: 'https://www.sciencedirect.com/journal/x' },
    { value: 6.1, quote: 'Impact Factor 6.1', url: 'https://some-if-aggregator.example.com/x' },
    { value: 6.1, quote: 'Impact Factor 5.0', url: 'https://link.springer.com/journal/1' },
    { value: 6.1, quote: 'Impact Factor 6.1', url: 'https://evil.example.com/www.sciencedirect.com' },
    null,
  ];
  for (const m of bad) {
    const r = c.validateIf(m);
    assert.equal(r.if_value, null);
    assert.ok(r.if_source.length > 0);
  }
});

test('OpenAlex의 역색인 초록을 문장으로 복원한다', () => {
  assert.equal(c.invertedAbstract({ cooling: [1], Battery: [0], matters: [2] }), 'Battery cooling matters');
});

test('후보 병합은 이미 추천한 DOI와 중복을 제거하고 빈 정보를 채운다', () => {
  const merged = plain(c.mergeCandidates([
    { doi: '10.1/A', abstract: '', pdfUrl: 'u' },
    { doi: '10.1/a', abstract: 'text' },
    { doi: '10.1/OLD', abstract: 'z' },
    { doi: '', abstract: 'z' },
  ], ['10.1/old']));
  assert.equal(merged.length, 1);
  assert.equal(merged[0].abstract, 'text');
  assert.equal(merged[0].pdfUrl, 'u');
});

test('SJR은 공식 출처의 인용문에 SJR과 값이 있을 때만 채택한다', () => {
  const ok = c.validateSjr({ value: 1.488, year: 2025, quartile: 'Q1 (Engineering)', quote: 'SJR 2025 1.488', url: 'https://www.scimagojr.com/journalsearch.php?q=1' });
  assert.equal(ok.sjr_value, 1.488);
  assert.equal(c.validateSjr({ value: 1.4, quote: 'SJR 1.4', url: 'https://example.com' }).sjr_value, null);
});

test('같은 관련성 구간·인지도라면 JCR Q1이 확인된 저널이 앞선다', () => {
  const j = { journal: 'Applied Energy', publisher: 'Elsevier', relevance: 85 };
  const order = c.rankCandidates([{ ...j, doi: 'x', relevance: 86 }, { ...j, doi: 'y', q1: true }]);
  assert.equal(order[0].doi, 'y');
});

test('목록의 줄바꿈은 유지하고, 모델이 추정한 문장은 버린다', () => {
  const src = 'Values 8 and 10 were measured. HTC rose 61.4%.';
  assert.equal(c.keepGroundedSentences('- HTC 61.4% 증가\n- 측정값 8, 10', src), '- HTC 61.4% 증가\n- 측정값 8, 10');
  assert.equal(c.keepGroundedSentences('- HTC 61.4% 증가\n- 전이는 약 8 min (8과 10 결과로 추정)', src), '- HTC 61.4% 증가');
});
