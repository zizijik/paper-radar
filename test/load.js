// Apps Script 파일(.gs)을 Node의 격리 컨텍스트에 그대로 올려 시험한다.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(files, globals = {}) {
  const ctx = vm.createContext({ console, ...globals });
  for (const f of files) {
    const p = path.join(__dirname, '..', 'src', f);
    vm.runInContext(fs.readFileSync(p, 'utf8'), ctx, { filename: p });
  }
  return ctx;
}

// vm 컨텍스트의 객체는 프로토타입이 달라 deepStrictEqual이 실패하므로 평범한 객체로 바꾼다.
const plain = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

module.exports = { load, plain };
