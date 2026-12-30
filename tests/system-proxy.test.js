'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SystemProxy, parseRegValue } = require('../src/core/system-proxy');

// Gerçek kayıt defterine dokunmayan, reg.exe gibi davranan sahte depo
function makeFakeReg(initial) {
  const values = { ...initial };
  const reg = (args) => {
    if (args[0] === 'query') {
      return 'HKEY_CURRENT_USER\\...\r\n' + Object.entries(values)
        .map(([k, v]) => `    ${k}    ${k === 'ProxyEnable' ? 'REG_DWORD' : 'REG_SZ'}    ${v}\r\n`)
        .join('');
    }
    const name = args[args.indexOf('/v') + 1];
    if (args[0] === 'delete') {
      if (!(name in values)) throw new Error('not found');
      delete values[name];
      return '';
    }
    const data = args[args.indexOf('/d') + 1];
    values[name] = name === 'ProxyEnable' ? `0x${data}` : data;
    return '';
  };
  return { reg, values };
}

function setup(initial) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'np-proxy-'));
  const fake = makeFakeReg(initial);
  const options = { backupPath: path.join(dir, 'backup.json'), reg: fake.reg, notify: () => {} };
  return { ...fake, options, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('parseRegValue reads values, empty strings and missing entries', () => {
  const out = '    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    127.0.0.1:1\r\n    ProxyOverride    REG_SZ    \r\n';
  assert.equal(parseRegValue(out, 'ProxyEnable'), '0x1');
  assert.equal(parseRegValue(out, 'ProxyServer'), '127.0.0.1:1');
  assert.equal(parseRegValue(out, 'ProxyOverride'), '');
  assert.equal(parseRegValue(out, 'AutoConfigURL'), null);
});

test('SystemProxy enables the proxy and restores a clean machine exactly', () => {
  const s = setup({ ProxyEnable: '0x0' });
  try {
    const sp = new SystemProxy(s.options);
    sp.apply(10808);
    assert.equal(s.values.ProxyEnable, '0x1');
    assert.equal(s.values.ProxyServer, '127.0.0.1:10808');
    assert.equal(sp.restore(), true);
    assert.deepEqual(s.values, { ProxyEnable: '0x0' });
    assert.equal(sp.restore(), false);
  } finally {
    s.cleanup();
  }
});

test('SystemProxy recovers the original setting after a crash and a port change', () => {
  const original = { ProxyEnable: '0x1', ProxyServer: 'corp:8080', ProxyOverride: '*.corp' };
  const s = setup(original);
  try {
    new SystemProxy(s.options).apply(10808); // çökme: restore çağrılmadı
    const next = new SystemProxy(s.options);
    next.apply(20202);
    assert.equal(s.values.ProxyServer, '127.0.0.1:20202');
    next.restore();
    assert.deepEqual(s.values, original);
  } finally {
    s.cleanup();
  }
});

test('SystemProxy leaves a setting changed by someone else alone', () => {
  const s = setup({ ProxyEnable: '0x0' });
  try {
    const sp = new SystemProxy(s.options);
    sp.apply(10808);
    s.values.ProxyServer = 'other:3128';
    assert.equal(sp.restore(), false);
    assert.equal(s.values.ProxyServer, 'other:3128');
  } finally {
    s.cleanup();
  }
});
