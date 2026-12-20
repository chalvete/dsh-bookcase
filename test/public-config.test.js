import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createBookcaseRuntime, DEFAULT_PORT } from '../lib/runtime.js';

const KEYS = ['DSH_BOOKCASE_LIBRARY_DIR', 'DSH_BOOKCASE_HOME', 'DSH_BOOKCASE_PROVIDER', 'DSH_BOOKCASE_MODEL'];

function withEnv(values, run) {
  const before = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
  for (const key of KEYS) {
    if (Object.hasOwn(values, key)) process.env[key] = values[key];
    else delete process.env[key];
  }
  try { return run(); } finally {
    for (const key of KEYS) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  }
}

test('公开版默认使用通用目录名与固定端口，不写死个人书库', () => {
  withEnv({}, () => {
    const runtime = createBookcaseRuntime();
    assert.equal(runtime.libraryDir, path.join(os.homedir(), '.dsh', 'bookcase-books'));
    assert.equal(runtime.dataDir, path.join(os.homedir(), '.dsh', 'bookcase'));
    assert.equal(runtime.port, DEFAULT_PORT);
  });
});

test('书库、数据目录可由环境变量改到别的盘，显式程序参数优先于环境变量', () => {
  withEnv({ DSH_BOOKCASE_LIBRARY_DIR: 'X:/books', DSH_BOOKCASE_HOME: 'Y:/state' }, () => {
    const runtime = createBookcaseRuntime();
    assert.equal(runtime.libraryDir, 'X:/books');
    assert.equal(runtime.dataDir, 'Y:/state');
    const explicit = createBookcaseRuntime({ libraryDir: 'Z:/originals', dataDir: 'Z:/state' });
    assert.equal(explicit.libraryDir, 'Z:/originals');
    assert.equal(explicit.dataDir, 'Z:/state');
  });
});
