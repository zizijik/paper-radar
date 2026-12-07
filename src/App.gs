/**
 * 저장소(스프레드시트), 주간 배치, 웹앱 API.
 * 이름이 _ 로 끝나는 함수는 화면(google.script.run)에서 부를 수 없다.
 */

var TOTAL_PAPERS = 7;
var MIN_RELEVANCE = 60;
var BUDGET_MS = 3.5 * 60e3; // Apps Script 6분 한도 안에서 나눠 실행

var TABLES = {
  settings: ['key', 'value'],
  status: ['key', 'value'],
  weeks: ['id', 'period_start', 'period_end', 'generated_at', 'papers', 'status', 'note', 'references'],
  papers: ['doi_slug', 'doi', 'doi_url', 'fulltext_url', 'title_en', 'title_ko', 'authors', 'journal', 'year',
    'if_value', 'if_year', 'if_quartile', 'if_source', 'sjr_value', 'sjr_year', 'sjr_quartile', 'sjr_source',
    'tags', 'abstract_ko', 'summary_ko', 'materials_conditions', 'key_results', 'applicability', 'reason',
    'access_type', 'access_version', 'visual_type', 'visual_labels', 'topic'],
  archive: ['doi_slug', 'added_at', 'note', 'tags'],
  metrics: ['journal', 'if_value', 'if_year', 'if_quartile', 'if_source', 'sjr_value', 'sjr_year', 'sjr_quartile',
    'sjr_source', 'checked_at'],
  job: ['chunk']
};

var DEFAULT_SETTINGS = {
  topics: ['battery', 'surface', 'droplet', 'tim', 'other'],
  search_window_years: 2, weekday: 1, hour: 9, school_name: ''
};

/* ---------- 저장소 ---------- */

function book_() {
  var id = prop_('SPREADSHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  var ss = SpreadsheetApp.create('냉각 논문 레이더 데이터');
  PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', ss.getId());
  return ss;
}

function sheet_(name) {
  var ss = book_();
  return ss.getSheetByName(name) || ss.insertSheet(name);
}

/** 문자열은 가능한 한 그대로, 수식·JSON으로 오해될 값은 JSON으로 감싼다. */
function encode_(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' && v !== '' && !/^[=+\-@'"\[{]/.test(v) && !isJson_(v)) return v;
  return JSON.stringify(v);
}

function isJson_(s) {
  try { JSON.parse(s); return true; } catch (e) { return false; }
}

function decode_(cell) {
  if (cell === '' || cell === null || cell === undefined) return null;
  if (typeof cell !== 'string') return cell;
  try { return JSON.parse(cell); } catch (e) { return cell; }
}

function readTable_(name) {
  var values = sheet_(name).getDataRange().getValues();
  var header = values[0];
  return values.slice(1).map(function (row) {
    var o = {};
    header.forEach(function (h, i) { o[h] = decode_(row[i]); });
    return o;
  });
}

/** 시트가 작으면 늘린 뒤 A1부터의 범위를 돌려준다. */
function gridRange_(sheet, rows, cols) {
  if (sheet.getMaxRows() < rows) sheet.insertRowsAfter(sheet.getMaxRows(), rows - sheet.getMaxRows());
  if (sheet.getMaxColumns() < cols) sheet.insertColumnsAfter(sheet.getMaxColumns(), cols - sheet.getMaxColumns());
  return sheet.getRange(1, 1, rows, cols);
}

/** 새 내용을 먼저 덮어쓴 뒤 남는 행을 지운다 (중간에 끊겨도 표가 비지 않게). */
function writeTable_(name, rows) {
  var header = TABLES[name];
  var sheet = sheet_(name);
  var values = [header].concat(rows.map(function (o) {
    return header.map(function (h) { return encode_(o[h]); });
  }));
  var range = gridRange_(sheet, values.length, header.length);
  range.setNumberFormat('@');
  range.setValues(values);
  var extra = sheet.getLastRow() - values.length;
  if (extra > 0) sheet.getRange(values.length + 1, 1, extra, header.length).clearContent();
}

function upsert_(name, key, row) {
  var rows = readTable_(name).filter(function (r) { return r[key] !== row[key]; });
  writeTable_(name, rows.concat([row]));
}

function readMap_(name) {
  var o = {};
  readTable_(name).forEach(function (r) { o[r.key] = r.value; });
  return o;
}

function writeMap_(name, patch) {
  var o = readMap_(name);
  Object.keys(patch).forEach(function (k) { o[k] = patch[k]; });
  writeTable_(name, Object.keys(o).map(function (k) { return { key: k, value: o[k] }; }));
}

function settings_() {
  var saved = readMap_('settings');
  var o = {};
  Object.keys(DEFAULT_SETTINGS).forEach(function (k) {
    o[k] = saved[k] === undefined || saved[k] === null ? DEFAULT_SETTINGS[k] : saved[k];
  });
  return o;
}

function loadJob_() {
  var text = sheet_('job').getDataRange().getValues().slice(1).map(function (r) { return r[0]; }).join('');
  return text ? JSON.parse(text.replace(/^~/gm, '')) : null;
}

function saveJob_(job) {
  var rows = [];
  var text = job ? JSON.stringify(job) : '';
  // 각 조각 앞에 '~'를 붙여 수식이나 숫자로 해석되지 않게 한다.
  for (var i = 0; i < text.length; i += 40000) rows.push(['~' + text.slice(i, i + 40000)]);
  var sheet = sheet_('job');
  var values = [TABLES.job].concat(rows);
  var range = gridRange_(sheet, values.length, 1);
  range.setNumberFormat('@');
  range.setValues(values);
  var extra = sheet.getLastRow() - values.length;
  if (extra > 0) sheet.getRange(values.length + 1, 1, extra, 1).clearContent();
}

/* ---------- 트리거 ---------- */

/** 설치 시 편집기에서 한 번 실행한다. */
function setup() {
  writeMap_('settings', settings_());
  deleteTriggers_('tick');
  ScriptApp.newTrigger('tick').timeBased().everyMinutes(15).create();
  Object.keys(TABLES).forEach(function (n) {
    if (!sheet_(n).getLastRow()) writeTable_(n, []);
  });
  apiRunNow();
  console.log('데이터 시트: ' + book_().getUrl());
}

function deleteTriggers_(handler) {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === handler) ScriptApp.deleteTrigger(t);
  });
}

function scheduleContinue_() {
  deleteTriggers_('continueJob');
  ScriptApp.newTrigger('continueJob').timeBased().after(60e3).create();
}

/** 15분마다: 남은 작업이 있으면 이어 하고, 예정 시각이 지났으면 새로 시작한다. */
function tick() {
  // API 키가 없으면 PC(Claude Code)에서 만든 파일을 가져와 쓰는 방식이다.
  if (!prop_('ANTHROPIC_API_KEY')) return;
  withLock_(function () {
    if (!loadJob_()) {
      if (!isDue(nowMs_(), settings_(), readMap_('status'))) return;
      startJob_();
    }
    runJob_();
  });
}

function continueJob() {
  deleteTriggers_('continueJob');
  withLock_(function () { if (loadJob_()) runJob_(); });
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try { fn(); } finally { lock.releaseLock(); }
}

/* ---------- 배치 ---------- */

function startJob_() {
  var now = nowMs_();
  var settings = settings_();
  var slot = latestSlot(now, settings.weekday, settings.hour);
  var status = readMap_('status');
  var attempts = status.attemptWeek === slot.weekId ? (status.attempts || 0) + 1 : 1;
  writeMap_('status', { attemptWeek: slot.weekId, attempts: attempts, lastAttemptAt: now,
    last_run_at: new Date(now).toISOString(), last_run_status: 'running', last_error: '' });
  var topics = TOPICS.filter(function (t) { return settings.topics.indexOf(t.id) >= 0; })
    .map(function (t) { return t.id; });
  saveJob_({ slot: slot, years: settings.search_window_years, topics: topics,
    quotas: topicQuotas(topics, TOTAL_PAPERS), level: 0, step: 'search', cursor: 0,
    pool: {}, leftover: [], selected: [], references: [], seen: [] });
}

function failJob_(message) {
  saveJob_(null);
  writeMap_('status', { last_run_status: 'failed', last_error: String(message).slice(0, 1000),
    last_run_at: new Date(nowMs_()).toISOString() });
}

function runJob_() {
  var start = nowMs_();
  try {
    var job = loadJob_();
    while (job) {
      if (nowMs_() - start > BUDGET_MS) { scheduleContinue_(); return; }
      var key = [job.step, job.level, job.cursor].join(':');
      job.tries = job.tryKey === key ? job.tries + 1 : 1;
      job.tryKey = key;
      if (job.tries > 3) throw new Error('같은 단계가 반복해서 중단됨: ' + key);
      saveJob_(job);
      job = STEPS_[job.step](job);
      saveJob_(job);
    }
  } catch (e) {
    console.error(e.stack || e.message);
    failJob_(e.message);
  }
}

function topicById_(id) {
  return TOPICS.filter(function (t) { return t.id === id; })[0];
}

function filled_(job, topicId) {
  return job.selected.filter(function (s) { return s.topic === topicId; }).length;
}

/** 아직 편수가 모자란 분야만 단계를 돈다. */
function perTopic_(job, next, fn) {
  var topicId = job.topics[job.cursor];
  if (filled_(job, topicId) < job.quotas[topicId] && job.selected.length < TOTAL_PAPERS) fn(topicById_(topicId));
  job.cursor++;
  if (job.cursor >= job.topics.length) { job.cursor = 0; job.step = next; }
  return job;
}

function levelYears_(job, level) {
  return Math.max(job.years, [job.years, 3, 5, 5][level]);
}

function historyDois_() {
  return readTable_('papers').map(function (p) { return p.doi; });
}

var STEPS_ = {
  search: function (job) {
    return perTopic_(job, 'score', function (topic) {
      var queries = job.level === 3 ? topic.broad : topic.queries;
      var from = kstDate(nowMs_() - levelYears_(job, job.level) * 365 * DAY_MS);
      var found = [];
      queries.forEach(function (q) { found = found.concat(searchAll_(q, from, kstDate(nowMs_()))); });
      var taken = historyDois_().concat(job.seen, job.selected.map(function (s) { return s.meta.doi; }));
      var list = mergeCandidates(found, taken).filter(function (c) { return c.abstract && c.abstract.length > 200; });
      // 인지도 높은 저널이 채점 대상에서 밀리지 않게 먼저 담는다.
      list.sort(function (a, b) {
        return prestigeTier(b.journal, b.publisher, b.doi) - prestigeTier(a.journal, a.publisher, a.doi);
      });
      job.pool[topic.id] = list.slice(0, 30);
      job.seen = job.seen.concat(job.pool[topic.id].map(function (c) { return c.doi; }));
    });
  },

  score: function (job) {
    return perTopic_(job, 'verify', function (topic) {
      var list = job.pool[topic.id] || [];
      if (!list.length) return;
      var q1 = {};
      readTable_('metrics').forEach(function (m) {
        if (/^Q1/.test(m.if_quartile || '')) q1[String(m.journal).toLowerCase()] = true;
      });
      var scored = [];
      scoreCandidates_(topic, list).forEach(function (s) {
        var c = list[s.index];
        if (!c || s.relevance < MIN_RELEVANCE) return;
        c.relevance = s.relevance;
        c.q1 = !!q1[String(c.journal).toLowerCase()];
        scored.push(c);
      });
      job.pool[topic.id] = rankCandidates(scored);
    });
  },

  verify: function (job) {
    var done = job.cursor === job.topics.length - 1;
    perTopic_(job, 'verify', function (topic) {
      var list = job.pool[topic.id] || [];
      while (list.length && filled_(job, topic.id) < job.quotas[topic.id] && job.selected.length < TOTAL_PAPERS) {
        take_(job, topic.id, list.shift());
      }
      job.leftover = job.leftover.concat(list.map(function (c) { c.topic = topic.id; return c; }));
      delete job.pool[topic.id];
    });
    if (!done) return job;
    var next = job.level + 1;
    while (next < 3 && levelYears_(job, next) === levelYears_(job, job.level)) next++;
    if (job.selected.length < TOTAL_PAPERS && next <= 3) { job.level = next; job.step = 'search'; }
    else job.step = 'fill';
    return job;
  },

  /** 특정 분야가 모자라면 다른 분야의 남은 후보로 채운다. */
  fill: function (job) {
    var rest = rankCandidates(job.leftover);
    while (rest.length && job.selected.length < TOTAL_PAPERS) {
      var c = rest.shift();
      take_(job, c.topic, c);
    }
    job.leftover = [];
    if (!job.selected.length) throw new Error('조건(관련성·원문 접근)에 맞는 논문을 찾지 못함');
    job.step = 'summarize';
    job.cursor = 0;
    return job;
  },

  summarize: function (job) {
    var s = job.selected[job.cursor];
    var source = [s.meta.title_en, s.abstract, s.fulltext].join(' ');
    var out = summarizePaper_(topicById_(s.topic), s.meta, s.abstract, s.fulltext);
    ['abstract_ko', 'summary_ko', 'materials_conditions', 'key_results', 'reason'].forEach(function (k) {
      out[k] = keepGroundedSentences(out[k], source);
    });
    out.applicability = out.applicability.filter(function (t) { return !ungroundedNumbers(t, source).length; });
    if (ungroundedNumbers(out.visual_labels.result, source).length) out.visual_labels.result = '원문 확인 필요';
    s.summary = out;
    delete s.fulltext;
    delete s.abstract;
    job.cursor++;
    if (job.cursor >= job.selected.length) { job.cursor = 0; job.step = 'metrics'; }
    return job;
  },

  metrics: function (job) {
    var journal = job.selected[job.cursor].meta.journal;
    var cached = readTable_('metrics').filter(function (m) { return m.journal === journal; })[0];
    var stale = !cached || (cached.if_value === null && cached.sjr_value === null &&
      nowMs_() - Date.parse(cached.checked_at) > 30 * DAY_MS);
    if (stale && journal) {
      try {
        var m = lookupMetrics_(journal);
        m.journal = journal;
        m.checked_at = new Date(nowMs_()).toISOString();
        upsert_('metrics', 'journal', m);
      } catch (e) {
        console.warn('지표 조회 실패 ' + journal + ': ' + e.message); // 지표는 없어도 추천은 유효하다.
      }
    }
    job.cursor++;
    if (job.cursor >= job.selected.length) { job.cursor = 0; job.step = 'commit'; }
    return job;
  },

  commit: function (job) {
    var metrics = {};
    readTable_('metrics').forEach(function (m) { metrics[m.journal] = m; });
    var rows = job.selected.map(function (s) {
      var p = { doi_slug: doiSlug(s.meta.doi), doi: s.meta.doi, doi_url: 'https://doi.org/' + s.meta.doi,
        fulltext_url: s.access.url, access_type: '무료 원문', access_version: s.access.version, topic: s.topic };
      [s.meta, s.summary].forEach(function (src) {
        Object.keys(src).forEach(function (k) { if (k !== 'doi') p[k] = src[k]; });
      });
      var m = metrics[s.meta.journal] || { if_source: '확인 불가: 지표 조회 실패', sjr_source: '확인 불가: 지표 조회 실패' };
      TABLES.metrics.slice(1, -1).forEach(function (k) { p[k] = m[k] === undefined ? null : m[k]; });
      return p;
    });
    var slugs = rows.map(function (p) { return p.doi_slug; });
    var old = readTable_('papers').filter(function (p) { return slugs.indexOf(p.doi_slug) < 0; });
    writeTable_('papers', old.concat(rows));
    upsert_('weeks', 'id', {
      id: job.slot.weekId, period_start: job.slot.periodStart, period_end: job.slot.periodEnd,
      generated_at: new Date(nowMs_()).toISOString(), papers: slugs, status: 'success',
      note: rows.length < TOTAL_PAPERS ? TOTAL_PAPERS + '편 중 ' + rows.length +
        '편만 선정: 검색 기간(최대 5년)과 주제를 넓혀도 관련성과 원문 접근을 함께 확인한 논문이 부족함' : '',
      references: job.references.slice(0, 10)
    });
    writeMap_('status', { last_run_status: 'success', last_error: '', lastSuccessWeek: job.slot.weekId, last_run_at: new Date(nowMs_()).toISOString() });
    return null;
  }
};

/** 후보 하나를 확인해 선정하거나, 접근 미확정이면 참고 목록에 남긴다. */
function take_(job, topicId, c) {
  var v = verifyCandidate_(c);
  if (!v) return;
  var key = normalizeDoi(v.meta.doi);
  if (job.selected.some(function (s) { return normalizeDoi(s.meta.doi) === key; })) return;
  if (!v.access) {
    job.references.push({ doi: v.meta.doi, title_en: v.meta.title_en, journal: v.meta.journal, year: v.meta.year,
      access_type: '학교 구독 여부 확인 필요' });
    return;
  }
  job.selected.push({ topic: topicId, meta: v.meta, access: v.access, abstract: c.abstract,
    fulltext: v.fulltext.slice(0, 60000) });
}

/* ---------- 웹앱 API ---------- */

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('냉각 논문 레이더')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function apiGetState() {
  var settings = settings_();
  var papers = {};
  readTable_('papers').forEach(function (p) { papers[p.doi_slug] = p; });
  var archive = {};
  readTable_('archive').forEach(function (a) { a.tags = a.tags || []; a.note = a.note || ''; archive[a.doi_slug] = a; });
  var weeks = readTable_('weeks').sort(function (a, b) { return String(b.id).localeCompare(String(a.id)); });
  return {
    settings: settings,
    topics: TOPICS.map(function (t) { return { id: t.id, name: t.name }; }),
    weeks: weeks,
    papers: papers,
    archive: archive,
    status: readMap_('status'),
    hasApiKey: !!prop_('ANTHROPIC_API_KEY'),
    nextRunAt: new Date(latestSlot(nowMs_(), settings.weekday, settings.hour).nextMs).toISOString()
  };
}

function apiSaveArchive(slug, patch) {
  if (!readTable_('papers').some(function (p) { return p.doi_slug === slug; })) throw new Error('알 수 없는 논문');
  // 아카이브는 화면에서만 쓰므로, 주간 배치와 잠금을 공유하지 않는다.
  var lock = LockService.getUserLock();
  if (!lock.tryLock(10000)) throw new Error('다른 저장이 진행 중입니다. 잠시 후 다시 시도하세요.');
  try {
    var row = readTable_('archive').filter(function (a) { return a.doi_slug === slug; })[0];
    if (patch.saved === false) {
      writeTable_('archive', readTable_('archive').filter(function (a) { return a.doi_slug !== slug; }));
      return;
    }
    if (!row && !patch.saved) throw new Error('아카이브에 없는 논문');
    row = row || { doi_slug: slug, added_at: new Date(nowMs_()).toISOString(), note: '', tags: [] };
    if (patch.note !== undefined) row.note = String(patch.note).slice(0, 5000);
    if (patch.tags !== undefined) {
      row.tags = patch.tags.map(function (t) { return String(t).trim().slice(0, 40); }).filter(Boolean).slice(0, 20);
    }
    upsert_('archive', 'doi_slug', row);
  } finally {
    lock.releaseLock();
  }
}

function apiSaveSettings(input) {
  var topics = TOPICS.map(function (t) { return t.id; })
    .filter(function (id) { return (input.topics || []).indexOf(id) >= 0; });
  var int = function (v, lo, hi, name) {
    var n = Number(v);
    if (!(n >= lo && n <= hi && n === Math.floor(n))) throw new Error(name + ' 값은 ' + lo + '~' + hi + ' 사이여야 합니다');
    return n;
  };
  if (!topics.length) throw new Error('관심 주제를 하나 이상 켜야 합니다');
  writeMap_('settings', {
    topics: topics,
    search_window_years: int(input.search_window_years, 1, 10, '검색 기간'),
    weekday: int(input.weekday, 1, 7, '요일'),
    hour: int(input.hour, 0, 23, '시각'),
    school_name: String(input.school_name || '').trim().slice(0, 60)
  });
}

/** 이번 주에 아직 성공한 추천이 없을 때 바로 실행을 예약한다. */
function apiRunNow() {
  if (!prop_('ANTHROPIC_API_KEY')) return 'API 키가 없습니다. PC에서 만든 추천 파일을 가져오세요';
  if (loadJob_()) { scheduleContinue_(); return '이미 갱신 중입니다'; }
  var settings = settings_();
  var week = latestSlot(nowMs_(), settings.weekday, settings.hour).weekId;
  var done = readMap_('status').lastSuccessWeek;
  if (done && done >= week) return '이번 주 추천은 이미 만들어졌습니다';
  startJob_();
  scheduleContinue_();
  return '갱신을 시작했습니다. 몇 분 뒤 새로고침하세요';
}

/** PC에서 Claude Code로 만든 한 주 추천 파일을 저장한다. */
function apiImportRun(text) {
  var bad = function () { throw new Error('추천 파일 형식이 아닙니다'); };
  var data;
  try { data = JSON.parse(text); } catch (e) { bad(); }
  var week = data && data.week;
  if (!week || data.format !== 'cooling-radar-run' || !/^\d{4}-\d{2}-\d{2}$/.test(week.id) ||
    !Array.isArray(data.papers) || !data.papers.length || data.papers.length > 20 ||
    !data.papers.every(function (p) { return p && /^10\.\S+\/\S+$/.test(p.doi); })) bad();
  var rows = data.papers.map(function (p) {
    var row = {};
    TABLES.papers.forEach(function (k) { row[k] = p[k] === undefined ? null : p[k]; });
    row.doi_slug = doiSlug(p.doi);
    row.doi_url = 'https://doi.org/' + p.doi;
    if (!/^https?:\/\//i.test(row.fulltext_url || '')) row.fulltext_url = row.doi_url;
    return row;
  });
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('다른 저장이 진행 중입니다. 잠시 후 다시 시도하세요.');
  try {
    var slugs = rows.map(function (p) { return p.doi_slug; });
    writeTable_('papers', readTable_('papers')
      .filter(function (p) { return slugs.indexOf(p.doi_slug) < 0; }).concat(rows));
    var old = readTable_('weeks').filter(function (w) { return w.id === week.id; })[0];
    var before = old ? old.papers : [];
    upsert_('weeks', 'id', {
      id: week.id, period_start: week.period_start, period_end: week.period_end, generated_at: week.generated_at,
      papers: before.concat(slugs.filter(function (s) { return before.indexOf(s) < 0; })),
      status: 'success', note: String(week.note || ''), references: (week.references || []).slice(0, 10)
    });
    var done = readMap_('status').lastSuccessWeek;
    writeMap_('status', { last_run_status: 'success', last_error: '', last_run_at: week.generated_at,
      lastSuccessWeek: done && done > week.id ? done : week.id });
    return week.id + ' 주 추천 ' + rows.length + '편을 가져왔습니다';
  } finally {
    lock.releaseLock();
  }
}
