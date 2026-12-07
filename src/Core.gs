/**
 * 냉각 논문 레이더 - 순수 로직 (Apps Script 서비스를 쓰지 않는다).
 */

var KST_MS = 9 * 3600e3;
var DAY_MS = 24 * 3600e3;

/** 관심 분야 (우선순위 순). queries는 기본 검색어, broad는 편수가 부족할 때만 쓴다. */
var TOPICS = [
  { id: 'battery', name: '배터리 열관리·냉각',
    desc: '배터리 열관리·냉각. 원통형 배터리, PCM 및 복합 PCM, 구리 메쉬·금속 다공성 구조를 활용한 냉각',
    queries: ['lithium-ion battery thermal management phase change material', 'cylindrical battery cooling metal foam copper mesh composite'],
    broad: ['battery immersion cooling', 'battery pack liquid cooling heat transfer'] },
  { id: 'surface', name: '표면 개질 열관리',
    desc: '표면 개질 기반 열관리. 친수성·소수성 표면, 젖음성 패터닝, 표면 코팅·미세구조를 이용한 열전달 향상',
    queries: ['wettability patterned surface heat transfer enhancement', 'hydrophilic hydrophobic microstructured surface heat transfer'],
    broad: ['surface coating condensation heat transfer', 'laser textured surface thermal performance'] },
  { id: 'droplet', name: '액적·증발·비등 냉각',
    desc: '액적 충돌·증발·비등을 활용한 냉각',
    queries: ['droplet impact evaporation cooling heated surface', 'pool boiling critical heat flux enhancement'],
    broad: ['spray cooling heat transfer', 'flow boiling microchannel cooling'] },
  { id: 'tim', name: 'TIM·액체금속·복합재료',
    desc: '열계면물질(TIM), 액체금속 및 고열전도 복합재료',
    queries: ['thermal interface material liquid metal composite', 'high thermal conductivity polymer composite boron nitride'],
    broad: ['graphene thermal conductive composite', 'electronics heat dissipation material'] },
  { id: 'other', name: '새로운 열관리 방법',
    desc: '위 연구(배터리·표면·상변화 냉각)에 적용할 수 있는 새로운 열관리 방법',
    queries: ['novel passive cooling method heat pipe vapor chamber', 'hydrogel evaporative cooling thermal management'],
    broad: ['thermoelectric cooling thermal management', 'radiative cooling thermal management device'] }
];

var VISUAL_TYPES = ['battery_pcm', 'surface_condensation', 'battery_pcm_foam', 'battery_pcm_nano', 'battery_pcm_graphene', 'battery_immersion',
  'battery_immersion_oil', 'battery_liquid_plate', 'tim_liquidmetal', 'tim_bn_liquidmetal', 'tim_composite',
  'boiling_wettability', 'boiling_downward', 'boiling_hierarchical_cu', 'droplet_impact', 'generic_heat'];

function normalizeDoi(doi) {
  return String(doi || '').trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

function doiSlug(doi) {
  return String(doi).replace(/[^A-Za-z0-9_\-.~:@+]/g, '_');
}

function kstDate(ms) {
  return new Date(ms + KST_MS).toISOString().slice(0, 10);
}

/** now 이전의 가장 최근 예정 시각. weekday: 1=월 … 7=일 (KST). */
function latestSlot(nowMs, weekday, hour) {
  var local = new Date(nowMs + KST_MS);
  var dow = local.getUTCDay() || 7;
  var slot = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), hour) -
    ((dow - weekday + 7) % 7) * DAY_MS - KST_MS;
  if (slot > nowMs) slot -= 7 * DAY_MS;
  var slotDow = new Date(slot + KST_MS).getUTCDay() || 7;
  return {
    slotMs: slot,
    nextMs: slot + 7 * DAY_MS,
    weekId: kstDate(slot - (slotDow - 1) * DAY_MS),
    periodStart: kstDate(slot),
    periodEnd: kstDate(slot + 6 * DAY_MS)
  };
}

function isDue(nowMs, settings, status) {
  var week = latestSlot(nowMs, settings.weekday, settings.hour).weekId;
  if (status.lastSuccessWeek && status.lastSuccessWeek >= week) return false;
  if (status.attemptWeek !== week) return true;
  return status.attempts < 3 && nowMs - status.lastAttemptAt >= 3 * 3600e3;
}

/** 우선순위 순 분야 목록에 total편을 배분한다. 앞의 두 분야부터 여분을 준다. */
function topicQuotas(enabled, total) {
  var q = {};
  var n = enabled.length;
  if (!n) return q;
  enabled.forEach(function (id) { q[id] = Math.floor(total / n); });
  for (var i = 0; i < total % n; i++) q[enabled[i]]++;
  return q;
}

var TOP_JOURNALS = /^(nature|joule|cell reports|matter$|science advances|advanced |small|acs |nano |applied thermal engineering|international journal of heat and mass transfer|international communications in heat and mass transfer|applied energy|energy$|energy conversion and management|energy storage materials|journal of power sources|journal of energy storage|experimental thermal and fluid science|international journal of thermal sciences|composites|carbon$|chemical engineering journal|applied surface science|langmuir)/i;

function prestigeTier(journal, publisher, doi) {
  if (/^10\.3390\//.test(normalizeDoi(doi)) || /mdpi|multidisciplinary digital publishing/i.test(publisher || '')) return 0;
  return TOP_JOURNALS.test(journal || '') ? 2 : 1;
}

/** 관련성 구간(10점) → 저널 인지도 → 관련성 점수 순. */
function rankCandidates(list) {
  return list.slice().sort(function (a, b) {
    return Math.floor(b.relevance / 10) - Math.floor(a.relevance / 10) ||
      prestigeTier(b.journal, b.publisher, b.doi) - prestigeTier(a.journal, a.publisher, a.doi) ||
      (b.q1 ? 1 : 0) - (a.q1 ? 1 : 0) ||
      b.relevance - a.relevance;
  });
}

/** Crossref license 배열에서 지금 유효한 CC 라이선스를 찾아 원고 버전을 돌려준다. */
function ccLicenseVersion(licenses, nowMs) {
  var found = {};
  (licenses || []).forEach(function (l) {
    if (!/creativecommons\.org\//i.test(l.URL || '')) return;
    var start = l.start && l.start['date-time'];
    if (start && Date.parse(start) > nowMs) return;
    found[l['content-version']] = true;
  });
  if (found.vor) return '출판사 최종본';
  if (found.am) return '저자 승인 원고';
  return null;
}

var NUMBER_WORDS = { one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8',
  nine: '9', ten: '10', twice: '2', twofold: '2', threefold: '3', fourfold: '4', fivefold: '5', double: '2',
  doubled: '2', triple: '3', tripled: '3', half: '50' };

function numbersIn(text) {
  var s = String(text || '').replace(/(\d),(?=\d{3}(\D|$))/g, '$1');
  return (s.match(/\d+(?:\.\d+)?/g) || []).map(function (n) { return String(Number(n)); });
}

function ungroundedNumbers(text, source) {
  var known = {};
  numbersIn(source).forEach(function (n) { known[n] = true; });
  (String(source || '').toLowerCase().match(/[a-z]+/g) || []).forEach(function (w) {
    if (NUMBER_WORDS.hasOwnProperty(w)) known[NUMBER_WORDS[w]] = true;
  });
  // m², cm³, 10⁵ 같은 단위의 위첨자는 일반 숫자가 아니므로 비교 대상에서 자연히 빠진다.
  return numbersIn(String(text || '').replace(/\b([a-zA-Z]{1,2})([23])\b/g, '$1'))
    .filter(function (n) { return !known[n]; });
}

/** 근거 없는 수치나 추정이 든 문장만 버린다. 줄 구분은 유지한다. */
function keepGroundedSentences(text, source) {
  var lines = String(text || '').split(/\n+/).map(function (line) {
    return line.split(/(?<=[.!?。])\s+/).filter(function (s) {
      return s.trim() && !/추정/.test(s) && ungroundedNumbers(s, source).length === 0;
    }).join(' ');
  }).filter(Boolean);
  return lines.length ? lines.join('\n') : '원문 확인 필요';
}

var OFFICIAL_HOSTS = ['sciencedirect.com', 'elsevier.com', 'springer.com', 'nature.com', 'wiley.com', 'acs.org',
  'mdpi.com', 'tandfonline.com', 'cell.com', 'science.org', 'rsc.org', 'iop.org', 'aip.org', 'asme.org',
  'ieee.org', 'frontiersin.org', 'sagepub.com', 'clarivate.com'];

function hostIs(url, domains) {
  var m = /^https?:\/\/([^\/?#:@]+)(?::\d+)?(?:[\/?#]|$)/i.exec(String(url || ''));
  if (!m) return false;
  var host = m[1].toLowerCase();
  return domains.some(function (d) { return host === d || host.slice(-d.length - 1) === '.' + d; });
}

/** 모델이 조회한 JIF를 검사한다. 통과하지 못하면 값은 null, 사유를 적는다. */
function validateIf(m) {
  var fail = function (why) { return { if_value: null, if_year: null, if_quartile: null, if_source: '확인 불가: ' + why }; };
  if (!m || typeof m.value !== 'number') return fail('공식 페이지에서 Impact Factor를 찾지 못함');
  if (!hostIs(m.url, OFFICIAL_HOSTS)) return fail('출처가 출판사·Clarivate 공식 페이지가 아님');
  var quote = String(m.quote || '');
  if (!/impact factor/i.test(quote)) return fail('인용문이 Impact Factor를 가리키지 않음');
  if (numbersIn(quote).indexOf(String(m.value)) < 0) return fail('인용문의 수치와 값이 다름');
  return { if_value: m.value, if_year: m.year || null, if_quartile: m.quartile || null, if_source: m.url };
}

function validateSjr(m) {
  var ok = m && typeof m.value === 'number' && hostIs(m.url, OFFICIAL_HOSTS.concat('scimagojr.com')) &&
    /SJR|scimago/i.test(m.quote || '') && numbersIn(m.quote).indexOf(String(m.value)) >= 0;
  if (!ok) return { sjr_value: null, sjr_year: null, sjr_quartile: null, sjr_source: '확인 불가: 공식 출처에서 SJR을 확인하지 못함' };
  return { sjr_value: m.value, sjr_year: m.year || null, sjr_quartile: m.quartile || null, sjr_source: m.url };
}

function invertedAbstract(idx) {
  var words = [];
  Object.keys(idx || {}).forEach(function (w) { idx[w].forEach(function (i) { words[i] = w; }); });
  return words.filter(function (w) { return w !== undefined; }).join(' ');
}

function stripTags(s) {
  return String(s || '').replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/&#x([0-9a-f]+);/gi, function (_, h) { return String.fromCodePoint(parseInt(h, 16)); })
    .replace(/&#(\d+);/g, function (_, d) { return String.fromCodePoint(Number(d)); })
    .replace(/\s+/g, ' ').trim();
}

/** DOI가 같은 후보를 합치고(빈 칸을 채움), 이미 추천한 DOI와 DOI 없는 것은 버린다. */
function mergeCandidates(list, excluded) {
  var skip = {};
  excluded.forEach(function (d) { skip[normalizeDoi(d)] = true; });
  var byDoi = {};
  var out = [];
  list.forEach(function (c) {
    var key = normalizeDoi(c.doi);
    if (!key || skip[key]) return;
    if (!byDoi[key]) { byDoi[key] = c; out.push(c); return; }
    Object.keys(c).forEach(function (k) { if (!byDoi[key][k]) byDoi[key][k] = c[k]; });
  });
  return out;
}
