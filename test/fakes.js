// Google 서비스의 최소 대역. 외부 경계(시트, 트리거, HTTP)만 대신한다.
function makeSpreadsheet() {
  const sheets = new Map();
  const makeSheet = () => {
    let rows = [];
    // 실제 새 시트의 크기: 1000행 x 26열. 넘는 범위를 잡으면 오류가 난다.
    let maxRows = 1000;
    let maxCols = 26;
    return {
      getMaxRows: () => maxRows,
      getMaxColumns: () => maxCols,
      insertRowsAfter(_, n) { maxRows += n; },
      insertColumnsAfter(_, n) { maxCols += n; },
      get rows() { return rows; },
      getLastRow: () => rows.length,
      getLastColumn: () => rows.reduce((m, r) => Math.max(m, r.length), 0),
      getDataRange() { return { getValues: () => (rows.length ? rows.map((r) => r.slice()) : [['']]) }; },
      getRange(r, c, nr, nc) {
        if (r + nr - 1 > maxRows || c + nc - 1 > maxCols) throw new Error('범위가 시트 크기를 벗어남');
        return {
          setNumberFormat() { return this; },
          setValues(v) {
            v.forEach((line, i) => {
              rows[r - 1 + i] = rows[r - 1 + i] || [];
              line.forEach((x, j) => {
                if (typeof x === 'string' && x.length > 50000) throw new Error('cell too large');
                rows[r - 1 + i][c - 1 + j] = x;
              });
            });
            return this;
          },
          clearContent() { rows = rows.slice(0, r - 1); return this; }
        };
      }
    };
  };
  return {
    sheets,
    getId: () => 'SHEET1',
    getUrl: () => 'https://docs.google.com/spreadsheets/d/SHEET1',
    getSheetByName: (n) => sheets.get(n) || null,
    insertSheet(n) { const s = makeSheet(); sheets.set(n, s); return s; }
  };
}

function response(code, body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    getResponseCode: () => code,
    getContentText: () => text,
    getContent: () => Array.from(Buffer.from(text.slice(0, 16)))
  };
}

/** route(url, options) => [code, body] */
function makeGoogle(route, props = {}) {
  const ss = makeSpreadsheet();
  const triggers = [];
  const store = { ...props };
  const requests = [];
  const builder = (fn) => {
    const b = {
      timeBased: () => b, after: () => b, everyMinutes: () => b,
      create() { const t = { getHandlerFunction: () => fn }; triggers.push(t); return t; }
    };
    return b;
  };
  return {
    ss, triggers, store, requests,
    globals: {
      PropertiesService: { getScriptProperties: () => ({
        getProperty: (k) => (k in store ? store[k] : null),
        setProperty: (k, v) => { store[k] = String(v); }
      }) },
      SpreadsheetApp: { create: () => ss, openById: () => ss },
      ScriptApp: {
        newTrigger: builder,
        getProjectTriggers: () => triggers.slice(),
        deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1)
      },
      LockService: {
        getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }),
        getUserLock: () => ({ tryLock: () => true, releaseLock() {} })
      },
      Utilities: { sleep() {} },
      UrlFetchApp: { fetch(url, options = {}) {
        requests.push({ url, options });
        const [code, body] = route(url, options);
        return response(code, body);
      } }
    }
  };
}

module.exports = { makeGoogle };
