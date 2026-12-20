import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openBookcase, ReadingMemoryStore, validateLedgerUpdate, tailBefore, createReaderToolSpec } from '../lib/index.js';

const TEXT = [
  '第一段：阿澄在雨夜收到一封没有署名的信。\n',
  '第二段：老周说那枚印章属于沈家旧宅。\n',
  '第三段：阿澄带着信去旧宅找守门人。\n',
  '第四段：守门人认出印章后把门关上了。\n',
  '第五段：阿澄回到桥上，天已经亮了。\n',
].join('');
const SEGMENT = { min: 15, target: 25, max: 35 };
const GAP = 20 * 60 * 1000;

function answer(input, number, patch = {}) {
  const quote = input.passage.trim().split('\n')[0];
  return {
    update: {
      event: `新读的一段发生了第${number}件事。`,
      evidence: [quote],
      thread: `主线更新到第${number}步。`,
      open: [`还欠第${number}个答案。`],
      people: number === 1
        ? [{ name: '阿澄', note: '收到匿名信的当事人' }]
        : [{ name: '老周', note: '知道印章来历的人' }],
      ...patch,
    },
    meta: { provider: 'fake', model: 'fake-ledger', inputTokens: 100 + number, outputTokens: 40 + number },
  };
}

function scripted(handlers) {
  const calls = [];
  return {
    provider: 'fake', model: 'fake-ledger', calls,
    async analyze(input) {
      const index = calls.length;
      calls.push(structuredClone(input));
      const handler = typeof handlers === 'function' ? handlers : handlers[Math.min(index, handlers.length - 1)];
      if (handler instanceof Error) throw handler;
      return handler(input, index);
    },
  };
}

async function fixture(analyst, { gap = GAP, prepare } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-bookcase-ledger-'));
  const libraryDir = path.join(root, 'library');
  const dataDir = path.join(root, 'data');
  await mkdir(libraryDir, { recursive: true });
  await writeFile(path.join(libraryDir, '长故事.txt'), TEXT, 'utf8');
  if (prepare) await prepare(dataDir);
  let clock = Date.parse('2026-12-20T08:00:00.000Z');
  let serial = 0;
  const app = await openBookcase({
    libraryDir, dataDir, analyst, segment: SEGMENT, reentryGapMs: gap,
    now: () => new Date(clock), makeId: () => String(++serial), logger: { warn() {} },
  });
  return {
    root, libraryDir, dataDir, app, reader: app.reader, owner: app.owner,
    advance: ms => { clock += ms; },
    state: async () => JSON.parse(await readFile(path.join(dataDir, 'bookcase-state.json'), 'utf8')),
    memory: async () => JSON.parse(await readFile(path.join(dataDir, 'bookcase-reading-memory.json'), 'utf8')),
    cleanup: () => rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 }),
  };
}

test('幕后阅读账：读取不等云端，成功后增量落独立文件，旧账和上一段原文一起进下一次分析', async () => {
  const analyst = scripted((input, n) => answer(input, n + 1));
  const fx = await fixture(analyst);
  try {
    const first = await fx.reader.readNext({ book: '长故事' });
    assert.equal(first.progressed, true);
    assert.equal(first.continuity, undefined, '第一次读没有旧账，不硬塞接力提示');
    await fx.app.continuity.waitForIdle();
    assert.equal(analyst.calls.length, 1);
    assert.equal(analyst.calls[0].title, '长故事');
    assert.equal(analyst.calls[0].ledger, null);
    assert.equal(analyst.calls[0].previousTail, '');
    assert.equal(analyst.calls[0].passage, first.text);

    let disk = await fx.memory();
    let entry = disk.books[first.book.id];
    assert.equal(entry.pending.length, 0);
    assert.equal(entry.notes.length, 1);
    assert.equal(entry.ledger.thread, '主线更新到第1步。');
    assert.equal(entry.ledger.analyzedThrough, first.readChars);
    assert.equal(entry.notes[0].meta.model, 'fake-ledger');
    assert.deepEqual(entry.ledger.people.map(p => p.name), ['阿澄']);
    assert.equal('bookcase' in disk || 'lastRead' in disk, false);
    const progressState = await fx.state();
    assert.equal(progressState.lastRead.startOffset, 0);
    assert.equal('ledger' in progressState.books[first.book.id], false, '云端辅助账不混进她的书签进度结构');

    fx.advance(1000);
    const second = await fx.reader.readNext({ book: '长故事' });
    assert.equal(second.continuity, undefined, '紧接着读时前面原文已在上下文，不每段灌云端总结');
    await fx.app.continuity.waitForIdle();
    assert.equal(analyst.calls.length, 2);
    assert.match(analyst.calls[1].previousTail, /第一段：阿澄在雨夜/);
    assert.equal(analyst.calls[1].ledger.thread, '主线更新到第1步。');
    assert.equal(analyst.calls[1].ledger.people[0].name, '阿澄');
    assert.equal(analyst.calls[1].passage, second.text);

    disk = await fx.memory();
    entry = disk.books[first.book.id];
    assert.equal(entry.notes.length, 2);
    assert.equal(entry.ledger.thread, '主线更新到第2步。');
    assert.equal(entry.ledger.analyzedThrough, second.progress.charsRead);
    assert.deepEqual(entry.ledger.people.map(p => p.name), ['阿澄', '老周'], '本段没提到的人仍保留，新人物并进人物账');
    assert.equal(entry.ledger.people[0].firstSeenOffset, 0);
    assert.equal(entry.ledger.people[1].firstSeenOffset, first.readChars);

    const calls = analyst.calls.length;
    await fx.reader.rereadLast();
    await fx.app.continuity.waitForIdle();
    assert.equal(analyst.calls.length, calls, '重看不推书签，也不重复记新账');
    assert.equal((await fx.owner.shelf()).books[0].progress.charsRead, second.progress.charsRead);
  } finally { await fx.cleanup(); }
});

test('上线前已读的那一段：第一次再读先补记上次原文，再记新段，不用重看也不丢已有进度', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-bookcase-backfill-'));
  const libraryDir = path.join(root, 'library');
  const dataDir = path.join(root, 'data');
  await mkdir(libraryDir, { recursive: true });
  await writeFile(path.join(libraryDir, '长故事.txt'), TEXT, 'utf8');
  let clock = Date.parse('2026-12-20T08:00:00.000Z');
  const common = { libraryDir, dataDir, segment: SEGMENT, reentryGapMs: GAP, now: () => new Date(clock), logger: { warn() {} } };
  let secondApp = null;
  try {
    const oldApp = await openBookcase(common);
    const first = await oldApp.reader.readNext({ book: '长故事' });
    await oldApp.close();
    assert.equal(existsSync(path.join(dataDir, 'bookcase-reading-memory.json')), false, '旧版没有阅读账文件');
    clock += GAP + 1;
    const analyst = scripted((input, n) => answer(input, n + 1));
    secondApp = await openBookcase({ ...common, analyst });
    const second = await secondApp.reader.readNext({ book: '长故事' });
    assert.equal(second.continuity.status, 'ready', '隔久再读能接上上线前刚读过的那一段');
    assert.equal(second.continuity.ledger.thread, '主线更新到第1步。');
    assert.equal(second.continuity.ledger.analyzedThrough, first.readChars);
    assert.ok(second.continuity.rawTail.includes('第一段：阿澄在雨夜'));
    await secondApp.continuity.waitForIdle();
    assert.equal(analyst.calls.length, 2);
    assert.equal(analyst.calls[0].passage, first.text);
    assert.equal(analyst.calls[0].ledger, null);
    assert.equal(analyst.calls[1].passage, second.text);
    assert.equal(analyst.calls[1].ledger.thread, '主线更新到第1步。');
    const disk = await secondApp.owner.readingMemory();
    const entry = Object.values(disk.books)[0];
    assert.equal(entry.ledger.thread, '主线更新到第2步。');
    assert.deepEqual(entry.notes.map(n => n.event), ['新读的一段发生了第1件事。', '新读的一段发生了第2件事。']);
    assert.equal(entry.pending.length, 0);
    assert.equal((await secondApp.owner.shelf()).books[0].progress.charsRead, second.progress.charsRead);
  } finally {
    if (secondApp) await secondApp.close();
    await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
});

test('隔久重入：只拿新段之前的旧账和原文尾巴，不把还没给她的新段提前写进接力提示', async () => {
  const analyst = scripted((input, n) => answer(input, n + 1));
  const fx = await fixture(analyst);
  try {
    const first = await fx.reader.readNext({ book: '长故事' });
    await fx.app.continuity.waitForIdle();
    fx.advance(2000);
    const second = await fx.reader.readNext({ book: '长故事' });
    await fx.app.continuity.waitForIdle();
    fx.advance(GAP + 1);
    const third = await fx.reader.readNext({ book: '长故事' });

    assert.equal(third.progressed, true);
    assert.equal(third.continuity.status, 'ready');
    assert.equal(third.continuity.ledger.thread, '主线更新到第2步。');
    assert.equal(third.continuity.ledger.analyzedThrough, second.progress.charsRead);
    assert.ok(third.continuity.rawTail.includes('第二段：老周说那枚印章'));
    assert.equal(third.continuity.rawTail.includes('第三段：阿澄带着信'), false);
    await fx.app.continuity.waitForIdle();
    const thirdCall = analyst.calls.find(call => call.passage === third.text);
    assert.ok(thirdCall, '新段照常入后台队列；即使跑得快，也不能改变已经取好的接力提示');
    assert.equal(thirdCall.ledger.thread, '主线更新到第2步。');

    const tool = createReaderToolSpec(fx.app);
    await fx.app.continuity.waitForIdle();
    const resumed = await fx.reader.resumeReading();
    assert.equal(resumed.hasRead, true);
    assert.equal(resumed.continuity.status, 'ready');
    assert.equal(resumed.continuity.ledger.thread, '主线更新到第3步。');
    assert.ok(resumed.continuity.rawTail.includes('第三段：阿澄带着信'));
    assert.equal((await fx.owner.shelf()).books[0].progress.charsRead, third.progress.charsRead);
    assert.equal(analyst.calls.length, 3, 'resume 只取账和尾巴，不调用模型也不推进书签');
    const message = await tool.execute({ action: 'resume' });
    assert.match(message, /接力提示/);
    assert.match(message, /主线更新到第3步/);
    assert.match(message, /不是你的原话，也不是原书/);
    assert.match(message, /书签没有动/);
    assert.match(message, /第三段：阿澄带着信/);
  } finally { await fx.cleanup(); }
});

test('云端失败留待补记：原文照常读到并落书签，隔久重入先重试旧段，再记新段，不越过缺口', async () => {
  const responses = [
    new Error('模拟云端超时'),
    (input, n) => answer(input, 1),
    (input, n) => answer(input, 2),
  ];
  const analyst = scripted(responses);
  const fx = await fixture(analyst);
  try {
    const first = await fx.reader.readNext({ book: '长故事' });
    assert.ok(first.text.length > 0);
    await fx.app.continuity.waitForIdle();
    assert.equal(analyst.calls.length, 1);
    let snap = fx.app.continuity.snapshotFor(first.book.id);
    assert.equal(snap.status, 'failed');
    assert.equal(snap.pendingCount, 1);
    assert.equal(snap.ledger, null);
    assert.match(snap.lastError, /模拟云端超时/);
    assert.equal((await fx.owner.shelf()).books[0].progress.charsRead, first.readChars, '保存书签不依赖云端成功');
    assert.equal((await fx.memory()).books[first.book.id].pending[0].attempts, 1);

    fx.advance(GAP + 1);
    const second = await fx.reader.readNext({ book: '长故事' });
    assert.equal(second.continuity.status, 'ready', '重入时先补回上一段再给接力');
    assert.equal(second.continuity.ledger.thread, '主线更新到第1步。');
    assert.equal(second.continuity.ledger.analyzedThrough, first.readChars);
    await fx.app.continuity.waitForIdle();
    assert.equal(analyst.calls.length, 3);
    assert.equal(analyst.calls[1].passage, first.text);
    assert.equal(analyst.calls[2].passage, second.text);
    assert.equal(analyst.calls[2].ledger.thread, '主线更新到第1步。');
    snap = fx.app.continuity.snapshotFor(first.book.id);
    assert.equal(snap.status, 'ready');
    assert.equal(snap.pendingCount, 0);
    assert.equal(snap.ledger.analyzedThrough, second.progress.charsRead);
    const disk = await fx.memory();
    assert.deepEqual(disk.books[first.book.id].notes.map(n => n.event), ['新读的一段发生了第1件事。', '新读的一段发生了第2件事。']);
  } finally { await fx.cleanup(); }
});

test('假引文不落账：关键结论的原文依据必须确实在新段里，失败留待，resume 可补记', async () => {
  const analyst = scripted([
    input => answer(input, 1, { evidence: ['这句话根本不在刚读到的新段里。'] }),
    input => answer(input, 1),
  ]);
  const fx = await fixture(analyst);
  try {
    const first = await fx.reader.readNext({ book: '长故事' });
    await fx.app.continuity.waitForIdle();
    assert.equal(first.progressed, true);
    let snap = fx.app.continuity.snapshotFor(first.book.id);
    assert.equal(snap.status, 'failed');
    assert.equal(snap.ledger, null);
    assert.match(snap.lastError, /原文依据不在刚读到的新段里/);
    const badDisk = await fx.memory();
    assert.equal(badDisk.books[first.book.id].ledger, null);
    assert.equal(badDisk.books[first.book.id].notes.length, 0, '没有原文依据的结论不进阅读账');
    assert.equal(badDisk.books[first.book.id].pending.length, 1);

    fx.advance(1000);
    const resumed = await fx.reader.resumeReading({ book: '长故事' });
    assert.equal(resumed.continuity.status, 'ready');
    assert.equal(resumed.continuity.ledger.thread, '主线更新到第1步。');
    assert.equal(analyst.calls.length, 2);
    assert.equal((await fx.owner.shelf()).books[0].progress.charsRead, first.readChars, '补记阅读账不动书签');
    snap = fx.app.continuity.snapshotFor(first.book.id);
    assert.equal(snap.pendingCount, 0);
  } finally { await fx.cleanup(); }
});

test('阅读账文件坏了自己报错，不拖垮原文、书签和阅读开关', async () => {
  const analyst = scripted((input, n) => answer(input, n + 1));
  const fx = await fixture(analyst, { prepare: async dir => { await mkdir(dir, { recursive: true }); await writeFile(path.join(dir, 'bookcase-reading-memory.json'), '{坏文件', 'utf8'); } });
  try {
    const read = await fx.reader.readNext({ book: '长故事' });
    assert.ok(read.text.startsWith('第一段'));
    assert.match(read.continuityWarning, /辅助阅读账暂时打不开/);
    assert.equal(analyst.calls.length, 0);
    const memory = await fx.owner.readingMemory();
    assert.equal(memory.available, false);
    assert.match(memory.error, /辅助阅读账暂时打不开/);
    assert.equal(await readFile(path.join(fx.dataDir, 'bookcase-reading-memory.json'), 'utf8'), '{坏文件', '不偷偷覆盖损坏文件');
    assert.equal((await fx.owner.shelf()).books[0].progress.charsRead, read.readChars);
    await fx.owner.setReadingEnabled(false);
    assert.equal((await fx.owner.shelf()).enabled, false);
  } finally { await fx.cleanup(); }
});

test('阅读账校验：结构性坏状态拒绝加载，空引文、改字、夹带字段、超量人物都不收', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-bookcase-memory-'));
  try {
    const store = new ReadingMemoryStore(root);
    await assert.rejects(store.save({ schemaVersion: 1, books: { x: { version: 'v', ledger: null, notes: [], pending: 'bad' } } }), /阅读账文件读不了/);
    await writeFile(store.file, '{"schemaVersion":999,"books":{}}', 'utf8');
    await assert.rejects(store.load(), /阅读账文件读不了/);
    const passage = '阿澄说：“这封信不是给我的。”\n她把信放回桌上。';
    const good = { event: '阿澄否认信是给自己的。', evidence: ['这封信不是给我的。'], thread: '信还在桌上。', open: ['谁写的信？'], people: [{ name: '阿澄', note: '不认这封信' }] };
    assert.equal(validateLedgerUpdate(good, passage).event, good.event);
    assert.equal(validateLedgerUpdate({ ...good, evidence: ['　这封信不是给我的。\n'] }, passage).evidence[0], '这封信不是给我的。');
    for (const [bad, pattern] of [
      [{ ...good, evidence: ['这封信是写给我的。'] }, /原文依据不在/],
      [{ ...good, evidence: [] }, /1 到 3 句/],
      [{ ...good, evidence: '这封信不是给我的。' }, /1 到 3 句/],
      [{ ...good, event: '' }, /event 不能为空/],
      [{ ...good, extra: '夹带' }, /字段不完整或夹带/],
      [{ ...good, review: '像不像读后感' }, /字段不完整或夹带/],
      [{ ...good, open: '谁写的信？' }, /open 最多/],
      [{ ...good, people: [{ name: '阿澄' }] }, /只能有 name 和 note/],
      [{ ...good, people: [{ name: '阿澄', note: 'a' }, { name: '阿澄', note: 'b' }] }, /重复姓名/],
      [{ ...good, thread: '很长'.repeat(121) }, /thread 超过/],
    ]) assert.throws(() => validateLedgerUpdate(bad, passage), pattern);
    assert.equal(tailBefore('甲乙丙丁戊己', 4, 2), '……丙丁');
    assert.equal(tailBefore('甲乙丙', 0, 2), '');
  } finally { await rm(root, { recursive: true, force: true }); }
});
