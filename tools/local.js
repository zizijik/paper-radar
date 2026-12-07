// 배포 전 로컬 시험 도구. 같은 .gs 코드를 실제 학술 DB에 대해 실행한다.
//   node tools/local.js run     (Claude 호출은 API 대신 설치된 claude CLI를 사용)
//   node tools/local.js weekly  (Claude Code로 이번 주 추천을 만들어 output/에 저장)
//   node tools/local.js seed <내보낸.json>  (이미 추천받은 DOI 등록)
//   node tools/local.js serve   (http://localhost:8765 에서 화면 확인)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { load, plain } = require('../test/load');
const { makeGoogle } = require('../test/fakes');
const { buildRunFile } = require('./runfile');

const OUT = path.join(__dirname, '..', 'local-data');
const DATA = path.join(OUT, 'sheets.json');

function curl(url) {
  const args = ['-sSL', '--max-time', '40', '-A', 'cooling-radar/1.0', '-w', '\n%{http_code}', url];
  try {
    const buf = execFileSync('curl', args, { maxBuffer: 64 * 1024 * 1024 });
    const text = buf.toString('utf8');
    const cut = text.lastIndexOf('\n');
    return [Number(text.slice(cut + 1)), text.slice(0, cut)];
  } catch (e) {
    return [599, String(e.message)];
  }
}

function claudeCli(body) {
  const prompt = body.messages[0].content;
  const args = ['-p', '--output-format', 'json', '--model', 'sonnet', '--safe-mode', '--strict-mcp-config',
    '--no-session-persistence'];
  if (body.system) args.push('--system-prompt', body.system);
  if (body.tools) args.push('--tools', 'WebSearch,WebFetch', '--allowedTools', 'WebSearch,WebFetch');
  else args.push('--tools', '');
  if (body.output_config.format) args.push('--json-schema', JSON.stringify(body.output_config.format.schema));
  // API 키 환경변수가 있으면 구독 대신 종량 과금이 되므로 빼고 실행한다.
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  const out = JSON.parse(execFileSync('claude', args,
    { input: prompt, cwd: os.tmpdir(), env, timeout: 15 * 60e3, maxBuffer: 32 * 1024 * 1024 }));
  if (out.is_error) return [500, { error: out.result }];
  const text = out.structured_output ? JSON.stringify(out.structured_output) : out.result;
  return [200, { stop_reason: 'end_turn', content: [{ type: 'text', text }] }];
}

function makeApp() {
  const g = makeGoogle((url, options) => (url.startsWith('https://api.anthropic.com/')
    ? claudeCli(JSON.parse(options.payload)) : curl(url)), { ANTHROPIC_API_KEY: 'local-cli' });
  if (fs.existsSync(DATA)) {
    for (const [name, rows] of Object.entries(JSON.parse(fs.readFileSync(DATA, 'utf8')))) {
      const sheet = g.ss.insertSheet(name);
      if (rows.length > 1000) sheet.insertRowsAfter(1000, rows.length - 1000);
      if (rows.length && rows[0].length > 26) sheet.insertColumnsAfter(26, rows[0].length - 26);
      if (rows.length) sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
    }
  }
  const app = load(['Core.gs', 'Services.gs', 'App.gs'], g.globals);
  const save = () => {
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(DATA, JSON.stringify(Object.fromEntries([...g.ss.sheets].map(([n, s]) => [n, s.rows]))));
  };
  return { app, g, save };
}

if (process.argv[2] === 'seed') {
  // 이미 추천받은 DOI를 PC 저장소에 넣어 다시 뽑히지 않게 한다: seed <내보낸 .json>
  const { app, save } = makeApp();
  const old = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
  const have = new Set(plain(app.historyDois_()));
  const rows = Object.values(old.papers).filter((p) => !have.has(p.doi))
    .map((p) => ({ ...p, doi_slug: plain(app.doiSlug(p.doi)) }));
  app.writeTable_('papers', plain(app.readTable_('papers')).concat(rows));
  const last = old.meta_status.last_success_week;
  app.writeMap_('status', { lastSuccessWeek: last, last_run_status: 'success' });
  save();
  console.log(`이력 ${rows.length}편 추가, 마지막 추천 주 ${last}`);
} else if (process.argv[2] === 'run' || process.argv[2] === 'weekly') {
  const { app, g, save } = makeApp();
  const step = () => {
    const s = plain(app.loadJob_());
    if (s) console.log(`[${new Date().toTimeString().slice(0, 8)}] ${s.step} level=${s.level} cursor=${s.cursor} selected=${s.selected.length}`);
  };
  const save_ = app.saveJob_;
  app.saveJob_ = (job) => { save_(job); step(); save(); };
  if (!app.loadJob_()) app.apiRunNow();
  for (let i = 0; i < 40 && app.loadJob_(); i++) app.continueJob();
  save();
  const status = plain(app.readMap_('status'));
  console.log(JSON.stringify(status, null, 1));
  console.log('requests:', g.requests.length);
  if (status.last_run_status !== 'success') process.exitCode = 1;
  else if (process.argv[2] === 'weekly') {
    // 이번 주 결과를 웹앱에 올릴 파일로 저장한다. 이미 만든 주라면 다시 저장만 한다.
    const state = plain(app.apiGetState());
    if (state.weeks.some((w) => w.id === status.lastSuccessWeek)) {
      const dir = path.join(__dirname, '..', 'output');
      const file = path.join(dir, `추천_${status.lastSuccessWeek}.json`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(buildRunFile(state, status.lastSuccessWeek), null, 1));
      console.log('올릴 파일: ' + file);
    } else console.log('이번 주 추천은 이미 웹앱에 있습니다.');
  }
} else if (process.argv[2] === 'serve') {
  const shim = `<script>window.google={script:{get run(){var ok,no,r={withSuccessHandler:function(f){ok=f;return p},withFailureHandler:function(f){no=f;return p}};
var p=new Proxy(r,{get:function(t,k){return t[k]||function(){fetch('/rpc',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:k,args:[].slice.call(arguments)})}).then(function(x){return x.json()}).then(function(x){x.error?no({message:x.error}):ok(x.result)})}}});return p}}};</script>`;
  const ALLOWED = ['apiGetState', 'apiSaveArchive', 'apiSaveSettings'];
  http.createServer((req, res) => {
    if (!/^(localhost|127\.0\.0\.1):8765$/.test(req.headers.host || '')) { res.writeHead(403); return res.end(); }
    if (req.method === 'POST' && req.url === '/rpc' && req.headers['content-type'] === 'application/json') {
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        let reply;
        try {
          const { name, args } = JSON.parse(body);
          const { app, save } = makeApp();
          if (name === 'apiRunNow') reply = { result: '로컬 시험에서는 node tools/local.js run 으로 갱신합니다' };
          else if (ALLOWED.includes(name)) { reply = { result: app[name](...args) ?? null }; save(); }
          else throw new Error('unknown');
        } catch (e) { reply = { error: e.message }; }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(reply));
      });
      return;
    }
    const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'Index.html'), 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html.replace('<script>', shim + '<script>'));
  }).listen(8765, '127.0.0.1', () => console.log('http://localhost:8765'));
} else {
  console.log('사용법: node tools/local.js weekly | seed <파일> | run | serve');
}
