import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  openBookcase, createReaderToolSpec, createOwnerApiHandler, READER_TOOL_ACTIONS,
  ValidationError, NoteError, NoteNotFoundError, NoteAnchorError,
  splitSentences, locateAnnotationAnchor, MAX_REFLECTION_CHARS, MAX_ANNOTATION_CHARS,
} from '../lib/index.js';

const code = error => error?.code;
const BOOK = [
  '风从窗缝钻进来。她把书翻到下一页。',
  '雨还在下。他问：“你真的不怕吗？”',
  '她轻轻笑了一声……然后说：“我怕，但我想试试看。”',
  '第三句开始，这话留在了心里。她也记住了这一天。',
  '后面还有很长的一段故事，不急着看完。故事里的灯还亮着，窗外又起了一阵风。',
  '最后大家各自回家，把这一天记在了心里。',
].join('\n') + '\n';

async function fixture(files = { '雨夜.txt': BOOK }, options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-bookcase-notes-'));
  const libraryDir = path.join(root, 'library');
  const dataDir = path.join(root, 'data');
  await mkdir(libraryDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(libraryDir, name), content, 'utf8');
  let serial = 0;
  let clock = Date.parse('2026-12-20T20:00:00.000Z');
  const app = await openBookcase({
    libraryDir, dataDir, now: () => new Date(clock += 1000),
    makeId: () => `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`,
    segment: { target: 30, min: 4, max: 60 }, logger: { warn() {} }, ...options,
  });
  return {
    root, libraryDir, dataDir, app, reader: app.reader, owner: app.owner,
    raw: async () => await readFile(path.join(dataDir, 'bookcase-state.json'), 'utf8'),
    state: async () => JSON.parse(await readFile(path.join(dataDir, 'bookcase-state.json'), 'utf8')),
    cleanup: async () => { await app.close().catch(() => {}); await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 30 }); },
  };
}
const reqOf = (handler, method, url, body) => new Promise((resolve, reject) => {
  const req = { method, url, headers: { host: '127.0.0.1:16303', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(JSON.stringify(body)); } };
  const res = { status: 200, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, writeHead(code, headers = {}) { this.status = code; Object.assign(this.headers, headers); }, end(text) { let data = text; try { data = JSON.parse(text); } catch {} resolve({ status: this.status, body: data }); } };
  Promise.resolve(handler(req, res)).catch(reject);
});

test('原句定位只按原书完整句：前后半句同一行，跨句/不同句重复/未读都不硬存，数字小数点不拆句', () => {
  const text = '价格是3.14元。她问：“你真的不怕吗？”他答：“不怕。”最后一句……\n下一段又有她问过的原话。';
  const sentences = splitSentences(text);
  assert.ok(sentences.some(s => s.text === '价格是3.14元。'));
  assert.ok(sentences.some(s => s.text.includes('她问：“你真的不怕吗？”')), '问句后的闭引号跟同一句走');
  const quoteA = '你真的不怕吗？', quoteB = '你真的不怕';
  const a = locateAnnotationAnchor(text, text.length, quoteA), b = locateAnnotationAnchor(text, text.length, quoteB);
  assert.deepEqual([a.sentenceStart, a.sentenceEnd], [b.sentenceStart, b.sentenceEnd]);
  assert.equal(a.sentenceText, b.sentenceText); assert.equal(b.quoteText, quoteB);
  for (const [quote, re] of [['她问', /不止一处/], ['价格是3.14元。她问', /跨了句子/], ['下一段又有', /没找到/], ['完全不在书里', /没找到/]]) assert.throws(() => locateAnnotationAnchor(text, quote === '下一段又有' ? text.indexOf('最后一句') : text.length, quote), e => e instanceof NoteAnchorError && re.test(e.message));
  const onlyRead = text.indexOf('他答');
  assert.throws(() => locateAnnotationAnchor(text, onlyRead, '“不怕。”'), NoteAnchorError);
  assert.equal(locateAnnotationAnchor(text, text.length, '“不怕。”').sentenceText, '他答：“不怕。”');
});

test('只有她本人能写、改、真删感想；主人只读；不调用模型，不改后台账文件', async () => {
  const fx = await fixture();
  try {
    for (const name of ['notes', 'reflect', 'annotate', 'editNote', 'deleteNote']) assert.equal(typeof fx.reader[name], 'function', name);
    for (const name of ['reflect', 'annotate', 'editNote', 'deleteNote', 'createReflection', 'createAnnotation']) assert.equal(name in fx.owner, false, name);
    assert.equal(typeof fx.owner.listNotes, 'function'); assert.equal('listNotes' in fx.reader, false);
    await assert.rejects(fx.reader.reflect({ text: '还没读呢。' }), error => error instanceof NoteError && /read/.test(error.message));
    const first = await fx.reader.readNext({ book: '雨夜' });
    assert.ok(first.text.includes('风从窗缝钻进来。她把书翻到下一页。')); assert.ok(first.text.includes('你真的不怕吗？'));
    assert.deepEqual(first.reflections, []); assert.deepEqual(first.annotations, []);
    const callsBefore = (await fx.app.budget.snapshot()).calls ?? 0;
    const filesBefore = await readdir(fx.dataDir);
    const one = await fx.reader.reflect({ text: '  风把她的书页吹动了。\n我也想这样不回头。  ' });
    assert.equal(one.kind, 'reflection'); assert.equal(one.body, '风把她的书页吹动了。\n我也想这样不回头。'); assert.equal(one.bookTitle, '雨夜'); assert.equal(one.bookAvailable, true);
    const passage = (await fx.state()).lastRead;
    assert.equal(one.startOffset, 0); assert.equal(one.endOffset, passage.endOffset); assert.equal(one.version, passage.version); assert.ok(one.context.includes('她把书翻到下一页。'));
    assert.equal(await fx.raw().then(raw => raw.includes('风把她的书页吹动了')), true);
    const two = await fx.reader.reflect({ text: '第二遍读，还是觉得这句很轻。' });
    await assert.rejects(fx.reader.reflect({ text: '第三条应该被上限挡住。' }), error => error instanceof NoteError && code(error) === 'NOTE_CONFLICT' && /满了/.test(error.message) && /不会自动挤掉/.test(error.message));
    assert.equal((await fx.reader.notes()).length, 2);
    const edited = await fx.reader.editNote(one.id, { text: '  改口：不是不回头，是还没想好。  ' });
    assert.equal(edited.body, '改口：不是不回头，是还没想好。'); assert.equal(edited.createdAt, one.createdAt); assert.ok(edited.updatedAt > one.updatedAt);
    assert.equal((await fx.raw()).includes('风把她的书页吹动了'), false, '被改掉的旧字不进历史、不留档');
    await assert.rejects(fx.reader.editNote(two.id, { text: '   ' }), ValidationError);
    await assert.rejects(fx.reader.editNote(two.id, { quote: '雨还在下。' }), error => error instanceof ValidationError && /没有钉原句/.test(error.message));
    await assert.rejects(fx.reader.editNote(two.id, {}), ValidationError);
    await assert.rejects(fx.reader.editNote('note-00000000-0000-4000-8000-999999999999', { text: '没有这条' }), NoteNotFoundError);
    assert.equal((await fx.owner.listNotes()).length, 2);
    const removed = await fx.reader.deleteNote(two.id);
    assert.deepEqual(removed, { deleted: true, id: two.id, kind: 'reflection' });
    assert.equal((await fx.raw()).includes('第二遍读，还是觉得这句很轻'), false, '真删后持久化文件里不留正文');
    assert.equal((await fx.reader.notes()).length, 1);
    await assert.rejects(fx.reader.deleteNote(two.id), NoteNotFoundError);
    await fx.reader.reflect({ text: '删掉一条后，腾出的名额可以再写新的。' });
    assert.equal((await fx.reader.notes()).length, 2);
    assert.equal((await fx.app.budget.snapshot()).calls ?? 0, callsBefore, '她只是写自己的小笔记，不增加模型调用');
    assert.deepEqual(await readdir(fx.dataDir), filesBefore, '私人笔记只写书柜状态，不创建阅读账/云端记录');
    assert.equal(JSON.stringify((await fx.owner.listNotes()).map(n => n.body)).includes('后台'), false, '不会把她的字塞进理解账');
  } finally { await fx.cleanup(); }
});

test('她的私房字不进云端：后台真正整理下一段时，模型只见原书与客观旧账，不见她的感想或批注；写改删也不触发调用', async () => {
  const calls = [];
  const analyst = {
    provider: 'fake-provider', model: 'fake-model',
    async analyze(input) {
      calls.push(structuredClone(input));
      const quote = input.passage.trim().split('\n')[0];
      return {
        update: { event: '这一段有人问了问题。', evidence: [quote], thread: '只根据原书整理的主线。', open: [], people: [] },
        meta: { provider: 'fake-provider', model: 'fake-model', inputTokens: 120, outputTokens: 30 },
      };
    },
  };
  const fx = await fixture(undefined, { analyst });
  try {
    const first = await fx.reader.readNext({ book: '雨夜' });
    await fx.app.continuity.waitForIdle();
    assert.equal(calls.length, 1);
    const privateThought = '私房感想：这是只留给自己的一句话，绝不能出现在云端请求里。';
    const privateNote = '私房批注：这句话也只给原句旁留着，不是客观阅读账。';
    const r = await fx.reader.reflect({ text: privateThought });
    const a = await fx.reader.annotate({ quote: '你真的不怕吗？', text: privateNote });
    await fx.app.continuity.waitForIdle();
    assert.equal(calls.length, 1, '写完感想批注不触发任何后台模型调用');
    const editedR = await fx.reader.editNote(r.id, { text: '改后的私房感想：新字也只在本机。' });
    const editedA = await fx.reader.editNote(a.id, { text: '改后的私房批注：旧字已经不要了。' });
    await fx.reader.rereadLast();
    await fx.reader.notes(); await fx.owner.listNotes();
    await fx.app.continuity.waitForIdle();
    assert.equal(calls.length, 1, '重读、翻小记、改字都不花云端钱');
    const second = await fx.reader.readNext({ book: '雨夜' });
    await fx.app.continuity.waitForIdle();
    assert.equal(calls.length, 2, '只有真的继续读新段，后台才照旧整理那一段原文');
    assert.equal(second.reflections.length, 0);
    const sent = JSON.stringify(calls);
    for (const secret of [privateThought, privateNote, editedR.body, editedA.body]) {
      assert.equal(sent.includes(secret), false, '她的本人小记从未进入云端分析输入');
      assert.equal((await fx.raw()).includes(secret), secret === privateThought || secret === privateNote ? false : true, '改掉/删掉的旧稿不在书柜状态，当前新字才在');
    }
    assert.ok(calls[1].ledger && calls[1].ledger.thread === '只根据原书整理的主线。', '前一段客观账照常接力，但只有后台自己的总结');
    const memoryRaw = await readFile(path.join(fx.dataDir, 'bookcase-reading-memory.json'), 'utf8');
    assert.equal(/私房|只留给自己|新字也只在本机/.test(memoryRaw), false, '后台客观账文件一个私房字也没有');
    assert.equal((await fx.state()).notes.length, 2);
    await fx.reader.deleteNote(editedA.id);
    assert.equal((await fx.raw()).includes('改后的私房批注'), false, '真删后连当前新字也消失');
  } finally { await fx.cleanup(); }
});

test('感想有120字小笔记上限，标点与emoji按字算；超过、空白、坏字符都拒绝且不留半条', async () => {
  const fx = await fixture();
  try {
    await fx.reader.readNext({ book: '雨夜' });
    const atLimit = '风'.repeat(119) + '。';
    const saved = await fx.reader.reflect({ text: atLimit });
    assert.equal([...saved.body].length, MAX_REFLECTION_CHARS);
    await assert.rejects(fx.reader.reflect({ text: atLimit + '多' }), error => error instanceof ValidationError && /最多 120 字/.test(error.message));
    assert.deepEqual(await fx.reader.editNote(saved.id, { text: saved.body }), saved, '原样不改就不产生新版本，也不动更新时间');
    const emoji = await fx.reader.editNote(saved.id, { text: '😀'.repeat(120) });
    assert.equal([...emoji.body].length, 120, '120个emoji按码点算120字，不是UTF-16的240'); assert.ok(emoji.updatedAt > saved.updatedAt);
    for (const bad of ['', '   \n\t ', 7, null, '坏\u0000字', '字'.repeat(121)]) await assert.rejects(fx.reader.reflect({ text: bad }), ValidationError);
    assert.equal((await fx.reader.notes()).length, 1);
  } finally { await fx.cleanup(); }
});

test('只钉已读原句，前后半句共用名额；最多两条不自动挤旧；改正文/改摘句重新核对且不留旧字；第三句/跨句/未读拒绝', async () => {
  const fx = await fixture();
  try {
    await assert.rejects(fx.reader.annotate({ quote: '风从窗缝钻进来。', text: '还没读。' }), error => error instanceof NoteError && /还没有正在读|还没有已读内容/.test(error.message));
    const first = await fx.reader.readNext({ book: '雨夜' });
    const one = await fx.reader.annotate({ quote: '你真的不怕吗？', text: '  问得轻，其实很在意回答。  ' });
    assert.equal(one.kind, 'annotation'); assert.equal(one.body, '问得轻，其实很在意回答。'); assert.equal(one.quoteText, '你真的不怕吗？'); assert.equal(one.sentenceText, '他问：“你真的不怕吗？”');
    const two = await fx.reader.annotate({ quote: '你真的不怕', text: '她也许等着这一问。' });
    assert.deepEqual([two.sentenceStart, two.sentenceEnd, two.sentenceText], [one.sentenceStart, one.sentenceEnd, one.sentenceText], '摘前半句与整句钉在同一句');
    await assert.rejects(fx.reader.annotate({ quote: '他问：“你真的不怕吗？”', text: '第三条要挡住。' }), error => error instanceof NoteError && /写满 2 条/.test(error.message) && /不会自动挤掉/.test(error.message));
    await assert.rejects(fx.reader.annotate({ quote: '她轻轻笑了一声', text: '下一句还没读到。' }), error => error instanceof NoteAnchorError && /没找到|没读过|已经读到/.test(error.message));
    await assert.rejects(fx.reader.annotate({ quote: '你把原文打错一个字', text: '不核对不行。' }), NoteAnchorError);
    await assert.rejects(fx.reader.annotate({ quote: '风从窗缝钻进来。她把书翻到下一页。', text: '跨句了。' }), error => error instanceof NoteAnchorError && /跨了句子/.test(error.message));
    const editedBody = await fx.reader.editNote(one.id, { text: '改口：她其实希望他说不怕。' });
    assert.equal(editedBody.quoteText, one.quoteText); assert.equal(editedBody.sentenceText, one.sentenceText); assert.ok(editedBody.updatedAt > one.updatedAt);
    assert.equal((await fx.raw()).includes('问得轻，其实很在意回答'), false, '改掉的原批注不留副本');
    const moved = await fx.reader.editNote(two.id, { quote: '她把书翻到下一页。', text: '换钉到另一句，还是只占这一条的位置。' });
    assert.notEqual(moved.sentenceText, two.sentenceText); assert.equal(moved.sentenceText, '她把书翻到下一页。'); assert.equal((await fx.reader.notes()).filter(n => n.kind === 'annotation').length, 2);
    const third = await fx.reader.annotate({ quote: '风从窗缝钻进来。', text: '这句还没人写过。' });
    assert.equal(third.sentenceText, '风从窗缝钻进来。');
    const fourth = await fx.reader.annotate({ quote: '风从窗缝钻进', text: '同一句再写一条，正好两条。' });
    assert.equal(fourth.sentenceText, third.sentenceText);
    await assert.rejects(fx.reader.editNote(editedBody.id, { quote: '风从窗缝钻进' }), error => error instanceof NoteError && /已经写满 2 条/.test(error.message), '换锚不能绕开另一句已满的上限');
    await fx.reader.readNext({ book: '雨夜' });
    const fresh = await fx.reader.annotate({ quote: '她轻轻笑了一声', text: '第二段也读到了，这句使她笑了。' });
    assert.ok(fresh.sentenceText.startsWith('她轻轻笑了一声')); assert.equal((await fx.reader.notes()).length, 5);
    const beforeDelete = await fx.reader.notes(); const target = beforeDelete.find(n => n.id === two.id);
    await fx.reader.deleteNote(target.id);
    assert.equal((await fx.raw()).includes('换钉到另一句，还是只占这一条的位置'), false, '真删不留旧稿');
    const again = await fx.reader.annotate({ quote: '她把书翻到下一页。', text: '删掉后腾出的位置可以再写。' });
    assert.equal(again.sentenceText, moved.sentenceText);
  } finally { await fx.cleanup(); }
});

test('批注最多60字，摘句最多240字；超限不保存，空白/类型/坏字符都拒绝', async () => {
  const fx = await fixture({ '雨夜.txt': BOOK + '这一句非常长，' + '风'.repeat(236) + '。\n' });
  try {
    const first = await fx.reader.readNext({ book: '雨夜' });
    const atLimit = '注'.repeat(59) + '。';
    const saved = await fx.reader.annotate({ quote: '风从窗缝钻进来', text: atLimit });
    assert.equal([...saved.body].length, MAX_ANNOTATION_CHARS);
    await assert.rejects(fx.reader.annotate({ quote: '她把书翻到下一页', text: atLimit + '多' }), error => error instanceof ValidationError && /最多 60 字/.test(error.message));
    await assert.rejects(fx.reader.annotate({ quote: '她把书翻到下一页', text: '😀'.repeat(61) }), ValidationError);
    for (const [quote, text] of [[undefined, '注'], ['', '注'], ['   ', '注'], ['她把书翻到下一页', ''], ['她把书翻到下一页', '   '], [7, '注'], ['她把书翻到下一页', 8], ['坏\u0000原句', '注']]) await assert.rejects(fx.reader.annotate({ quote, text }), ValidationError);
    await assert.rejects(fx.reader.annotate({ quote: '她把书翻到下一页', text: '好注。'.repeat(21) }), ValidationError);
    assert.equal((await fx.reader.notes()).length, 1, '拒绝的尝试一条也没落盘');
    await fx.reader.readNext({ book: '雨夜' });
    const longQuote = '风'.repeat(241);
    await assert.rejects(fx.reader.annotate({ quote: longQuote, text: '摘太长了。' }), error => error instanceof ValidationError && /240 字/.test(error.message));
  } finally { await fx.cleanup(); }
});

test('重读数回自己的旧话：感想按刚读的整段回显，批注按原句范围回显；新段不串旧段，返回原文保持原样', async () => {
  const fx = await fixture();
  try {
    const first = await fx.reader.readNext({ book: '雨夜' });
    const r1 = await fx.reader.reflect({ text: '第一段读完了，雨声很轻。' });
    const a1 = await fx.reader.annotate({ quote: '你真的不怕吗？', text: '她其实在等回答。' });
    let re = await fx.reader.rereadLast();
    assert.equal(re.text, first.text, '原文正文没有被批注或感想改掉');
    assert.deepEqual(re.reflections.map(n => [n.id, n.body]), [[r1.id, r1.body]]); assert.deepEqual(re.annotations.map(n => [n.id, n.body]), [[a1.id, a1.body]]);
    const second = await fx.reader.readNext({ book: '雨夜' });
    assert.notEqual((await fx.state()).lastRead.endOffset, r1.endOffset); assert.ok(second.text.includes('她轻轻笑了一声'));
    assert.deepEqual(second.reflections, []); assert.equal(second.annotations.some(n => n.id === a1.id), false, '新读的另一段不夹带上一段批注');
    const r2 = await fx.reader.reflect({ text: '第二段，她笑得比回答更真。' });
    const a2 = await fx.reader.annotate({ quote: '我怕，但我想试试看。', text: '这句像她把心摊开了一点。' });
    re = await fx.reader.rereadLast();
    assert.deepEqual(re.reflections.map(n => n.body), [r2.body], 'reread_last 只带这一段自己的感想');
    assert.deepEqual(re.annotations.map(n => n.body), [a2.body], '批注回显且不串段');
    assert.ok(re.annotations[0].sentenceText.includes('我怕，但我想试试看。'));
    const listed = await fx.reader.notes(); assert.deepEqual(listed.map(n => n.id), [r1.id, a1.id, r2.id, a2.id]);
    assert.equal((await fx.owner.listNotes()).length, 4);
  } finally { await fx.cleanup(); }
});

test('书暂移回收站：笔记不丢且仍可改删，但不能拿它新增或换锚；恢复原书批注感想接回原处', async () => {
  const fx = await fixture();
  try {
    const first = await fx.reader.readNext({ book: '雨夜' });
    const r = await fx.reader.reflect({ text: '书暂时离开，也带不走我自己的这句话。' });
    const a = await fx.reader.annotate({ quote: '你真的不怕吗？', text: '原句旁的一句旧想法。' });
    const trashed = await fx.owner.trashBook(first.book.id, { confirm: true });
    assert.equal((await fx.reader.notes()).length, 2); assert.equal((await fx.reader.notes())[0].bookAvailable, false); assert.equal((await fx.owner.listNotes())[0].bookAvailable, false);
    await assert.rejects(fx.reader.reflect({ text: '书都移走了，不能再添新感想。' }), NoteError);
    await assert.rejects(fx.reader.annotate({ book: '雨夜', quote: '风从窗缝钻进来。', text: '不在书架不能核对新增。' }), error => error?.code === 'BOOK_NOT_FOUND');
    const bodyEdited = await fx.reader.editNote(a.id, { text: '书不在时，批注文字仍然可以改。' });
    assert.equal(bodyEdited.body, '书不在时，批注文字仍然可以改。');
    await assert.rejects(fx.reader.editNote(a.id, { quote: '她把书翻到下一页。' }), error => error instanceof NoteError && /原书现在不在书柜/.test(error.message));
    assert.equal((await fx.reader.editNote(r.id, { text: '感想文字也能继续改。' })).body, '感想文字也能继续改。');
    const restored = await fx.owner.restoreTrash(trashed.record.id);
    assert.equal(restored.restored, true); assert.equal((await fx.reader.notes()).every(n => n.bookAvailable), true);
    const re = await fx.reader.rereadLast(); assert.deepEqual(re.reflections.map(n => n.body), ['感想文字也能继续改。']); assert.deepEqual(re.annotations.map(n => n.body), ['书不在时，批注文字仍然可以改。']);
    assert.equal((await fx.reader.annotate({ book: '雨夜', quote: '她把书翻到下一页。', text: '恢复后还能继续写。' })).quoteText, '她把书翻到下一页。');
    assert.equal((await fx.reader.editNote(a.id, { quote: '她把书翻到下一页。', text: '恢复后也能换锚。' })).sentenceText, '她把书翻到下一页。');
  } finally { await fx.cleanup(); }
});

test('永久删书只删书：她的感想批注永久留在小记，仍可改删；同名重导是新书，不自动贴回旧笔记', async () => {
  let fx = await fixture({ '暂名.txt': BOOK });
  try {
    const first = await fx.reader.readNext({ book: '暂名' });
    const r = await fx.reader.reflect({ text: '读完这段留下的小念头。' });
    const a = await fx.reader.annotate({ quote: '他真的不怕吗？', text: '不，这句原书是“你真的不怕吗？”。' }).catch(() => null);
    // 故意给一个错的摘句不会留下任何东西；重新写正确的原句批注。
    assert.equal(a, null); assert.equal((await fx.reader.notes()).filter(n => n.kind === 'annotation').length, 0);
    const real = await fx.reader.annotate({ quote: '你真的不怕吗？', text: '这句问得很轻。' });
    const trashed = await fx.owner.trashBook(first.book.id, { confirm: true });
    await fx.owner.purgeTrash(trashed.record.id, { confirm: true });
    assert.equal((await fx.reader.listBooks()).length, 0);
    const kept = await fx.owner.listNotes(); assert.deepEqual(kept.map(n => n.kind), ['reflection', 'annotation']); assert.equal(kept.every(n => n.bookAvailable === false), true);
    assert.deepEqual(kept.map(n => [n.bookTitle, n.context ?? n.sentenceText]), [['暂名', r.context], ['暂名', '他问：“你真的不怕吗？”']], '书删掉后仍留有原书标题和她写在哪段/哪句的原文锚点');
    assert.equal(JSON.stringify((await fx.state()).notes).includes('他真的不怕吗'), false, '记错的批注没留下半个');
    assert.equal(await fx.reader.editNote(real.id, { text: '书已经删了，旧批注文字还能改。' }).then(n => n.body), '书已经删了，旧批注文字还能改。');
    await assert.rejects(fx.reader.editNote(real.id, { quote: '雨还在下。' }), error => error instanceof NoteError && /原书现在不在书柜/.test(error.message));
    assert.deepEqual(await fx.reader.deleteNote(r.id), { deleted: true, id: r.id, kind: 'reflection' });
    assert.deepEqual((await fx.owner.listNotes()).map(n => n.id), [real.id], '删一条不影响另一条，主人只读仍看得到剩下那条');
    await fx.app.close();
    // 同名文件重新导入得到新书 ID；旧笔记永久留在小记，不假装锚到了新书。
    let reopenId = 0;
    fx.app = await openBookcase({ libraryDir: fx.libraryDir, dataDir: fx.dataDir, makeId: () => `note-reimport-${++reopenId}`, segment: { target: 30, min: 4, max: 60 }, logger: { warn() {} } });
    const imported = await fx.app.owner.importLocalTxt({ filename: '暂名副本.txt', bytes: Buffer.from(BOOK, 'utf8') });
    const reread = await fx.app.reader.readNext({ book: imported.book.title });
    assert.notEqual(imported.book.id, first.book.id); assert.deepEqual(reread.reflections, []); assert.deepEqual(reread.annotations, []);
    const all = await fx.app.reader.notes(); assert.equal(all.length, 1); assert.equal(all[0].bookAvailable, false, '旧批注不会因同名或同内容重导就冒充已锚定新书');
  } finally { await fx.app.close().catch(() => {}); await fx.cleanup(); }
});

test('她的工具真实往返：读完得到可选邀请，写/看/改/删感想与批注全是她自己的字；主人HTTP只能GET', async () => {
  const fx = await fixture();
  try {
    const tool = createReaderToolSpec(fx.app);
    assert.ok(READER_TOOL_ACTIONS.includes('reflect') && READER_TOOL_ACTIONS.includes('annotate'));
    assert.ok(tool.description.includes('action=reflect') && tool.description.includes('action=annotate'));
    assert.ok(tool.description.includes('不代写') && tool.description.includes('主人只读'));
    assert.ok(tool.description.length < 500);
    let msg = await tool.execute({ action: 'read', book: '雨夜' });
    assert.ok(msg.includes('风从窗缝钻进来。她把书翻到下一页。'));
    assert.ok(msg.includes('action=reflect') && msg.includes('不想写就跳过')); assert.equal(msg.includes('〔你给这一段写过的感想'), false);
    assert.match(await tool.execute({ action: 'reflect', text: '这句话轻轻的，却让我想再往后看。' }), /记下了你自己写给这一段的小感想 \[note-/);
    msg = await tool.execute({ action: 'reflect', text: '再读一遍，还是想记住这片雨声。' });
    assert.match(msg, /记下了你自己写给这一段的小感想/);
    assert.match(await tool.execute({ action: 'reflect', text: '第三条会被拒绝。' }), /没办成.*满了/);
    msg = await tool.execute({ action: 'annotate', quote: '你真的不怕吗？', text: '她是在问他，也像在问自己。' });
    assert.ok(msg.includes('原句：「他问：“你真的不怕吗？”」')); assert.ok(msg.includes('你自己写的批注：她是在问他，也像在问自己。'));
    assert.match(await tool.execute({ action: 'annotate', quote: '你真的不怕', text: '这一问很轻。' }), /记下了你给这句原话的小批注/);
    assert.match(await tool.execute({ action: 'annotate', quote: '你真的不怕', text: '第三条不行。' }), /没办成.*已经写满 2 条.*不会自动挤掉/);
    msg = await tool.execute({ action: 'reread_last' });
    assert.ok(msg.includes('〔你给这一段写过的感想') && msg.includes('这句话轻轻的，却让我想再往后看。') && msg.includes('再读一遍，还是想记住这片雨声。'));
    assert.ok(msg.includes('〔你给这里面的原句写过的批注') && msg.includes('她是在问他，也像在问自己。') && msg.includes('原句：「他问：“你真的不怕吗？”」'));
    assert.ok(msg.indexOf('风从窗缝钻进来。她把书翻到下一页。') < msg.indexOf('〔你给这一段写过的感想'), '原文仍完整先给出，感想是段后的另一层');
    const all = await fx.reader.notes();
    const reflect1 = all.find(n => n.kind === 'reflection'), anno1 = all.find(n => n.kind === 'annotation' && n.body === '她是在问他，也像在问自己。');
    msg = await tool.execute({ action: 'note_edit', id: reflect1.id, text: '改写后的感想，旧字不要了。' });
    assert.match(msg, /已改好你的段末感想.*只保留你改后的版本，旧字没有留档/); assert.equal((await fx.raw()).includes('这句话轻轻的'), false);
    msg = await tool.execute({ action: 'note_edit', id: anno1.id, quote: '她把书翻到下一页。', text: '把这条批注改钉到下一句，同时改了自己的想法。' });
    assert.ok(msg.includes('原句：「她把书翻到下一页。」') && msg.includes('把这条批注改钉到下一句'));
    msg = await tool.execute({ action: 'notes' });
    assert.ok(msg.includes('改写后的感想，旧字不要了。') && msg.includes('把这条批注改钉到下一句'));
    const deleted = await tool.execute({ action: 'note_delete', id: reflect1.id });
    assert.match(deleted, /已经删掉你的段末感想.*没有留副本/); assert.equal((await fx.raw()).includes('改写后的感想'), false);
    assert.equal((await tool.execute({ action: 'notes' })).includes('改写后的感想'), false);
    assert.match(await tool.execute({ action: 'note_delete', id: reflect1.id }), /找不到编号/);
    msg = await tool.execute({ action: 'note_edit', id: anno1.id, quote: '他问：“你真的不怕吗？”', text: '换回原来的那一句。' });
    assert.ok(msg.includes('原句：「他问：“你真的不怕吗？”」'));

    const handler = createOwnerApiHandler(fx.app);
    const got = await reqOf(handler, 'GET', '/api/bookcase/notes');
    assert.equal(got.status, 200); assert.equal(got.body.data.length, all.length - 1); assert.ok(got.body.data.some(n => n.body === '换回原来的那一句。'));
    for (const body of [{ action: 'reflect', text: '主人不能代写。' }, { id: all[0].id, text: '主人不能改口。' }]) {
      const denied = await reqOf(handler, 'POST', '/api/bookcase/notes', body);
      assert.equal(denied.status, 404); assert.equal(denied.body.ok, false);
    }
    assert.equal((await fx.owner.listNotes()).every(n => n.body !== '主人不能代写。'), true);
    const after = await fx.reader.notes(); assert.equal(after.length, all.length - 1);
  } finally { await fx.cleanup(); }
});
