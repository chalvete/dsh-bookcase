import test from 'node:test';
import assert from 'node:assert/strict';
import { toRegistryTool } from '../lib/registry-tool.js';
import { createReaderToolSpec } from '../lib/reader-tool.js';

test('注册工具转换：作者侧属性表变成 JSON Schema，不受 title 等键名影响', () => {
  const raw = createReaderToolSpec({ reader: {} });
  assert.equal(raw.parameters.type, undefined, '原始规格是属性表，不是根为 object 的 schema');
  assert.equal(typeof raw.parameters.title, 'object');
  const tool = toRegistryTool(raw);
  assert.equal(tool.name, 'bookcase');
  assert.equal(tool.description, raw.description);
  assert.deepEqual(Object.keys(tool.parameters), ['type', 'properties']);
  assert.equal(tool.parameters.type, 'object');
  assert.deepEqual(Object.keys(tool.parameters.properties), ['action', 'book', 'title', 'url', 'reason', 'note', 'text', 'quote', 'id', 'interested']);
  assert.equal(tool.parameters.properties.text.type, 'string');
  assert.equal(tool.parameters.properties.quote.type, 'string');
  assert.deepEqual(tool.parameters.properties.title, { type: 'string', description: 'recommend时可填主人推荐的书的标题；wish或wish_edit时填你自己写的书名。' });
  assert.equal(tool.parameters.properties.reason.type, 'string');
  assert.equal(tool.parameters.properties.interested.type, 'boolean');
  assert.deepEqual(tool.parameters.properties.action.enum, ['shelf', 'read', 'reread_last', 'resume', 'recommend', 'recommendations', 'interest', 'wish', 'wishes', 'wish_edit', 'wish_withdraw', 'reflect', 'annotate', 'notes', 'note_edit', 'note_delete']);
  assert.equal(tool.output.schema.type, 'string');
  assert.notEqual(tool.parameters, raw.parameters);
  assert.equal(raw.parameters.type, undefined, '转换不得篡改原规格');
});

test('注册工具转换：输出渲染透传，合法参数执行；错类型和未知动作被挡住', async () => {
  let calls = [];
  const raw = createReaderToolSpec({ reader: { notUsed: true } });
  const original = raw.execute;
  raw.execute = async (args) => { calls.push(args); return 'ok'; };
  const tool = toRegistryTool(raw);
  assert.deepEqual(tool.output.render({ action: 'shelf' }, '回执'), [{ type: 'text', text: '回执' }]);
  assert.equal(await tool.execute({ action: 'shelf' }), 'ok');
  assert.deepEqual(calls[0], { action: 'shelf' });
  assert.equal(original !== raw.execute, true);

  for (const [args, pattern] of [
    [{ action: 7 }, /expected string at \/action/],
    [{ action: 'read', book: true }, /expected string at \/book/],
    [{ action: 'interest', interested: 'true' }, /expected boolean at \/interested/],
    [{ action: 'approve' }, /expected one of .* at \/action/],
  ]) {
    await assert.rejects(tool.execute(args), error => error.name === 'ToolArgsError' && error.code === 'INVALID_ARGS' && pattern.test(error.message));
  }
  assert.equal(calls.length, 1, '被挡住的参数不能进入书柜动作');
  await assert.rejects(tool.execute(null), error => error.code === 'INVALID_ARGS');
});

test('注册工具转换：畸形作者规格明确报错，不产出一半可注册对象', () => {
  const raw = createReaderToolSpec({ reader: {} });
  assert.throws(() => toRegistryTool({ ...raw, parameters: { ...raw.parameters, bad: { type: 'object' } } }), /不支持的类型/);
  assert.throws(() => toRegistryTool({ ...raw, parameters: { ...raw.parameters, action: { type: 'string', enum: [] } } }), /非空字符串数组/);
  assert.throws(() => toRegistryTool({ ...raw, parameters: { type: 'object', properties: {} } }), /收到的是已经成形/);
  assert.throws(() => toRegistryTool({ ...raw, output: { schema: { type: 'number' }, render: raw.output.render } }), /output 需要 string schema/);
});
