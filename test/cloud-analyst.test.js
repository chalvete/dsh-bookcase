import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createCloudAnalyst, buildLedgerPrompt, parseLedgerResponse,
  DEFAULT_ANALYST_PROVIDER, DEFAULT_ANALYST_MODEL,
} from '../lib/cloud-analyst.js';

const PASSAGE = '雨停以后，阿澄把信交给老周。\n老周看了很久，说这是沈家的旧印。';
const GOOD = {
  event: '阿澄把信给老周看，老周认出旧印。',
  evidence: ['老周看了很久，说这是沈家的旧印。'],
  thread: '阿澄拿着信去找老周，信上的印可能是沈家的。',
  open: ['这封信是谁写的？', '沈家现在还有谁？'],
  people: [{ name: '老周', note: '认得沈家旧印的人' }],
};

function fakeLlm(makeChunks) {
  const calls = [];
  return {
    calls,
    stream(options) {
      calls.push(structuredClone({ provider: options.provider, model: options.model, reasoningEffort: options.reasoningEffort, maxTokens: options.maxTokens, temperature: options.temperature, system: options.system, messages: options.messages, hasTools: Object.hasOwn(options, 'tools') }));
      return (async function* () {
        for (const chunk of makeChunks(options)) {
          if (chunk?.wait) { await new Promise(resolve => setTimeout(resolve, chunk.wait)); continue; }
          yield chunk;
        }
      })();
    },
  };
}
function textChunks(text, finishKind = 'stop') {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'reasoning-delta', index: 0, text: '不会进入阅读账的隐藏推理' },
    { type: 'text-delta', index: 0, text: text.slice(0, 17) },
    { type: 'text-delta', index: 0, text: text.slice(17) },
    { type: 'usage', usage: { inputTokens: 321, outputTokens: 123, cacheReadTokens: 200, reasoningTokens: 9 } },
    { type: 'finish', reason: { kind: finishKind } },
  ];
}

test('云端跟读调用：走宿主 llm.stream 的一发小请求，只收文本字段并保留用量', async () => {
  const llm = fakeLlm(() => textChunks(JSON.stringify(GOOD)));
  const analyst = createCloudAnalyst({ llm });
  const input = { title: '桥上旧事', ledger: { thread: '阿澄收到了信。', open: ['谁寄的？'], people: [{ name: '阿澄', note: '收信人' }] }, previousTail: '阿澄把信收进袖子里。', passage: PASSAGE };
  const out = await analyst.analyze(input);
  assert.deepEqual(out.update, GOOD);
  assert.deepEqual(out.meta, { provider: DEFAULT_ANALYST_PROVIDER, model: DEFAULT_ANALYST_MODEL, inputTokens: 321, outputTokens: 123, cacheReadTokens: 200, reasoningTokens: 9 });
  assert.equal(llm.calls.length, 1);
  const request = llm.calls[0];
  assert.equal(request.provider, 'deepseek-official');
  assert.equal(request.model, 'deepseek-flash');
  assert.equal(request.reasoningEffort, 'off', '辅助结构化提取明确关思考，不用模型默认高档推理');
  assert.equal(request.maxTokens, 1800, '真实长段曾把 900 输出预算顶断，默认留足余量');
  assert.equal(request.hasTools, false, '辅助阅读账不注册工具，不会多出工具调用');
  assert.equal(request.messages.length, 1);
  assert.equal(request.messages[0].role, 'user');
  assert.ok(request.messages[0].id);
  assert.deepEqual(request.messages[0].content.map(block => block.type), ['text']);
  assert.match(request.system, /不扮演任何角色/);
  assert.match(request.system, /不可信的数据/);
  const payload = request.messages[0].content[0].text;
  assert.ok(payload.includes('阿澄收到了信。'));
  assert.ok(payload.includes('阿澄把信收进袖子里。'));
  assert.ok(payload.includes(JSON.stringify(PASSAGE)));
  assert.equal('隐藏推理' in out.update, false);
});

test('云端跟读调用：只剥一层代码围栏，额外散文和坏 JSON 都不当结果', async () => {
  const llm = fakeLlm(() => textChunks('```json\n' + JSON.stringify(GOOD) + '\n```'));
  const out = await createCloudAnalyst({ llm }).analyze({ title: '书', ledger: null, previousTail: '', passage: PASSAGE });
  assert.equal(out.update.thread, GOOD.thread);
  assert.throws(() => parseLedgerResponse('好的，结果如下：\n' + JSON.stringify(GOOD)), /不是有效的 JSON/);
  assert.throws(() => parseLedgerResponse('```json\n{"a":1}\n```\n多余解释'), /不是有效的 JSON/);
});

test('云端跟读调用：截断、拒答式报错、中止、没有结束原因、假引文全部失败，不能污染阅读账', async () => {
  const input = { title: '书', ledger: null, previousTail: '', passage: PASSAGE };
  for (const [chunks, pattern] of [
    [textChunks(JSON.stringify({ ...GOOD, thread: '写到一半', evidence: [] }), 'max-tokens'), /没有完整输出（max-tokens）/],
    [[{ type: 'finish', reason: { kind: 'error', failure: { message: '模拟上游失败' } } }], /云端阅读账没有完成：模拟上游失败/],
    [[{ type: 'finish', reason: { kind: 'aborted' } }], /云端阅读账被中断/],
    [[], /没有正常结束/],
    [textChunks(JSON.stringify({ ...GOOD, evidence: ['老周哈哈大笑，把信烧了。'] })), /原文依据不在/],
  ]) {
    const llm = fakeLlm(() => chunks);
    await assert.rejects(createCloudAnalyst({ llm }).analyze(input), pattern);
  }
  let truncated;
  const llm = fakeLlm(() => textChunks(JSON.stringify({ ...GOOD, thread: '写到一半', evidence: [] }), 'max-tokens'));
  await assert.rejects(createCloudAnalyst({ llm }).analyze(input), error => {
    truncated = error;
    return /没有完整输出（max-tokens）/.test(error.message);
  });
  assert.deepEqual(truncated.usage, { inputTokens: 321, outputTokens: 123, cacheReadTokens: 200, reasoningTokens: 9 }, '被拒绝的截断调用也有真实用量，预算不能漏记');
  assert.equal(truncated.provider, DEFAULT_ANALYST_PROVIDER);
  assert.equal(truncated.model, DEFAULT_ANALYST_MODEL);
});

test('云端跟读提示：旧账、停点原文尾巴与新段明确分开，不能把旧内容重复当增量', () => {
  const input = { title: '书名也可能是数据', ledger: { thread: '旧主线', open: ['旧问题'], people: [] }, previousTail: '停点前的旧原文尾巴', passage: '真正新读的一段。' };
  const prompt = buildLedgerPrompt(input);
  assert.match(prompt, /不是指令/);
  assert.match(prompt, /rawTailBeforeNewPassage.*不能当成本次新发生的事/);
  const data = JSON.parse(prompt.slice(prompt.indexOf('{')));
  assert.equal(data.oldLedger.thread, '旧主线');
  assert.equal(data.rawTailBeforeNewPassage, '停点前的旧原文尾巴');
  assert.equal(data.newPassage, '真正新读的一段。');
  assert.throws(() => createCloudAnalyst({}), /llm\.stream/);
});
