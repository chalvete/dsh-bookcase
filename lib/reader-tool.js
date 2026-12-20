import { BookcaseError } from './errors.js';

export const READER_TOOL_NAME = 'bookcase';
export const READER_TOOL_ACTIONS = Object.freeze(['shelf', 'read', 'reread_last', 'resume', 'recommend', 'recommendations', 'interest', 'wish', 'wishes', 'wish_edit', 'wish_withdraw', 'reflect', 'annotate', 'notes', 'note_edit', 'note_delete']);

const NOTE_LABELS = Object.freeze({ reflection: '段末感想', annotation: '句级批注' });

function formatStoredReflections(reflections) {
  if (!reflections?.length) return [];
  return ['〔你给这一段写过的感想 · 全是你自己当时写下的话，不是书柜总结，也不是原书〕', ...reflections.map(item => `- [${item.id}] ${item.body}`)];
}

function formatStoredAnnotations(annotations) {
  if (!annotations?.length) return [];
  const lines = ['〔你给这里面的原句写过的批注 · 钉在原句旁的旧话，不是原书或后台理解〕'];
  for (const item of annotations) {
    lines.push(`原句：「${item.sentenceText}」`);
    if (item.quoteText !== item.sentenceText) lines.push(`你当时摘的原话：「${item.quoteText}」`);
    lines.push(`你的批注 [${item.id}]：${item.body}`);
  }
  return lines;
}

function formatNote(note) {
  const lines = [`[${note.id}]《${note.bookTitle}》｜${NOTE_LABELS[note.kind] ?? note.kind}${note.bookAvailable === false ? '｜原书已不在书架，小记仍永久保存' : ''}`];
  if (note.kind === 'reflection') lines.push(`读到这里的原文尾巴：“${note.context}”`);
  else {
    lines.push(`钉住的原句：「${note.sentenceText}」`);
    if (note.quoteText !== note.sentenceText) lines.push(`你当时摘的原话：「${note.quoteText}」`);
  }
  lines.push(`你写的话：${note.body}`);
  return lines.join('\n');
}

const WISH_LABELS = Object.freeze({
  awaiting_owner: '等主人看看',
  accepted: '主人先收下了，还记着这件事',
  deferred: '主人说这次先不找',
  fulfilled: '已实现，书已经加入书架',
  withdrawn: '你已经撤回，灰卡只读',
});

const STATUS_LABELS = Object.freeze({
  awaiting_response: '等你表态',
  interested: '你感兴趣，等主人点头',
  not_interested: '你暂时不想看',
  approved: '主人已同意',
  declined: '主人没有同意',
  revoked: '主人已撤回同意',
});

const textOutput = Object.freeze({
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: String(value) }],
});

function percent(progress) {
  if (!progress.totalChars) return '0%';
  return `${Math.min(100, Math.floor(progress.charsRead * 100 / progress.totalChars))}%`;
}

function formatShelf(snapshot) {
  const lines = [`读书现在：${snapshot.enabled ? '开着' : '关着，暂时不能读'}。`];
  if (!snapshot.books.length) {
    lines.push('书柜里现在没有能读的本地 TXT。');
    return lines.join('\n');
  }
  for (const book of snapshot.books) {
    const here = book.id === snapshot.currentBookId ? '｜当前在读' : '';
    const read = book.progress.totalChars === null
      ? `已读 ${book.progress.charsRead} 字`
      : `已读 ${book.progress.charsRead}/${book.progress.totalChars} 字（${percent(book.progress)}）`;
    lines.push(`- ${book.title}｜${read}｜${book.status}${here}`);
  }
  lines.push('接着看用 action=read；换书就在 book 里写书名，同名书或分册要分清，只给含糊简称我不会替你猜。');
  return lines.join('\n');
}

function ledgerLines(ledger) {
  if (!ledger) return [];
  const lines = [`主线：${ledger.thread}`];
  if (ledger.open?.length) lines.push(`还没弄清：${ledger.open.join('；')}`);
  if (ledger.people?.length) lines.push(`相关人物：${ledger.people.map(person => `${person.name}（${person.note}）`).join('；')}`);
  return lines;
}

/** 接力提示只在隔了一阵再读或主动取回时出现；清楚标成书柜后台的辅助账，不冒充原文或她的感想。 */
function formatContinuity(continuity) {
  const lines = [];
  const tail = continuity.rawTail || '';
  const ledger = continuity.ledger;
  if (continuity.status === 'ready' && ledger) {
    lines.push('〔继续读的接力提示｜以下是书柜后台云端整理的理解账，不是你的原话，也不是原书。它只帮助接回前因，可能不全或理解偏；和原文冲突时以原文为准。〕');
    lines.push(...ledgerLines(ledger));
    if (tail) lines.push('〔上次停点前的原文尾巴〕', tail);
    return lines.join('\n');
  }
  if (continuity.status === 'pending' || continuity.status === 'failed') {
    const why = continuity.status === 'pending' ? '最近一段的阅读账还在后台补记' : '最近一段的阅读账这次没补成';
    lines.push(`〔接力提醒｜${why}${continuity.status === 'failed' && continuity.lastError ? `：${continuity.lastError}` : ''}。不要把它当成完整前情；现有内容可能落后，原文优先。〕`);
    if (ledger) lines.push('〔下面是之前已经整理出的旧账，可能不含刚读的最近内容〕', ...ledgerLines(ledger));
    if (tail) lines.push('〔上次停点前的原文尾巴〕', tail);
    return lines.join('\n');
  }
  if (continuity.status === 'missing') {
    lines.push('〔接力提醒｜后台还没有这本书的可用阅读账，这次不拿猜测当前情。原文优先。〕');
    if (tail) lines.push('〔上次停点前的原文尾巴〕', tail);
    return lines.join('\n');
  }
  lines.push('〔接力提醒｜辅助阅读账暂时不可用；下面的原文尾巴仍然是真的。原文优先。〕');
  if (tail) lines.push('〔上次停点前的原文尾巴〕', tail);
  return lines.join('\n');
}

function formatRecommendation(record) {
  const source = record.reference.kind === 'external-url' ? `链接 ${record.reference.url}`
    : record.reference.kind === 'local-book' ? '本地书架上已有的书'
      : '只有书名';
  return `[${record.id}] ${record.title}｜${STATUS_LABELS[record.status] ?? record.status}｜来源：${source}`
    + (record.note ? `｜主人说：${record.note}` : '');
}

function formatWish(wish) {
  const lines = [
    `[${wish.id}]《${wish.title}》｜${WISH_LABELS[wish.status] ?? wish.status}`,
    `来源：${wish.url}`,
    `你写下的想读理由：${wish.reason}`,
  ];
  if (wish.ownerReply) lines.push(`主人的回复：${wish.ownerReply}`);
  if (wish.attached) {
    const where = wish.bookAvailable === false ? '现在不在书架上，可能被主人移走了' : '已经在你的书柜里，想看时用 action=read，book 写书名';
    lines.push(`附上的可读版本：《${wish.attached.bookTitle}》｜${where}`);
  }
  if (wish.status === 'withdrawn') lines.push('〔已经撤回了。这张灰卡只读；又想要的话可以重新写一张新卡。〕');
  return lines.join('\n');
}

/**
 * 返回一份可交给 DSH defineTool 包装的普通工具规格。
 * 这里不 import DSH、不调用 ctx.tools.register；真正暴露给模型要等安装阶段单独批准。
 * 工具没有审批动作：reader 对象本身也没有 owner 的批准方法。
 */
export function createReaderToolSpec(bookcase) {
  if (!bookcase?.reader) throw new TypeError('需要由 openBookcase 返回的 reader');
  const { reader } = bookcase;

  return {
    name: READER_TOOL_NAME,
    description: [
      '你自己的书柜。读原文、续读、重读用这里，不要用 bash、cat、grep 去翻书柜 TXT；会接着书签取正文并记进度。后台增量阅读账只是辅助，不是你的感想，冲突以原文为准。',
      '想读但书柜没有的书，用 action=wish 亲手写书名、来源和自己的理由；普通网页只能留心愿，不会自动变成可读全文。只有主人能回应或附TXT。action=wishes 查看，action=wish_edit / action=wish_withdraw 在实现前修改或撤回。',
      '本人小记是可选的真话，不代写、不入后台账、不推给别处：读完新段可自愿用 action=reflect 写感想（≤120字）；给已读原句写批注用 action=annotate，quote 须摘原文、text 写你的话（≤60字）。action=notes 翻看；action=note_edit / action=note_delete 管理自己的小记。主人只读。',
    ].join(''),
    parameters: {
      action: {
        type: 'string', enum: [...READER_TOOL_ACTIONS],
        description: 'shelf=看书架和进度；read=接着读一段（可给book换书）；reread_last=不推书签重看上一段原文；resume=不翻页，取当前书的辅助阅读账和上次停点前的原文尾巴接回前因；recommend=登记主人在聊天里的推荐；recommendations=看推荐收件箱和编号；interest=告诉主人你感不感兴趣；reflect=给刚读完或刚重读的一段留一条你自己的短感想；annotate=给已读的一句原话留一条你自己的短批注；notes=翻看你自己写的所有感想和批注；note_edit=改你自己的正文（批注也能改钉住的原句）；note_delete=真删你自己的一条小记。',
      },
      book: { type: 'string', description: 'read/reread或resume时可选：书名关键词或开头几个字；不填就接着当前这本。recommend时可选：推荐本地书架上已有的一本。annotate可选指定一本已读过的书核对原句；reflect只能写刚读完或刚重读的那一段。' },
      title: { type: 'string', description: 'recommend时可填主人推荐的书的标题；wish或wish_edit时填你自己写的书名。' },
      url: { type: 'string', description: 'recommend时可选主人分享的GitHub或读书网址，只登记、不联网；wish或wish_edit时填你看到这本书的来源链接，必须是你自己看到的，不能编。' },
      reason: { type: 'string', description: 'wish必填：你自己想读这本书的理由，要写真话，不是书柜或主人代写；wish_edit想改理由时也填。' },
      note: { type: 'string', description: 'recommend时可选：主人当时说的推荐理由或寄语，尽量照原意，别编。' },
      text: { type: 'string', description: 'reflect或annotate时必填：你自己此刻想写的话，不是书柜代写或总结。感想每条最多120字，批注每条最多60字，标点也算。note_edit想改正文时也填。' },
      quote: { type: 'string', description: 'annotate时必填：从原书你已经读到的一句里一字不差摘出的原话（最多240字）；会定位到该完整原句，摘前后半句也算同一句。note_edit想给批注换钉住的原句时也填。' },
      id: { type: 'string', description: 'interest时必填推荐编号，如 rec-1；wish_edit或wish_withdraw时必填你自己的心愿编号，如 wish-…；note_edit或note_delete时必填你自己的小记编号，如 note-…。' },
      interested: { type: 'boolean', description: 'interest时必填：true=你感兴趣，false=你暂时不想看。这是你的意愿，不是批准。' },
    },
    output: textOutput,
    async execute(args = {}) {
      const action = args?.action ?? 'read';
      try {
        if (!READER_TOOL_ACTIONS.includes(action)) return `没有“${String(action)}”这个动作。可以用：${READER_TOOL_ACTIONS.join('、')}。`;
        if (action === 'shelf') return formatShelf(await reader.shelf());
        if (action === 'read') {
          const result = await reader.readNext({ book: args.book });
          if (result.alreadyFinished) return `《${result.book.title}》已经读到结尾了，这次没有新正文，书签没有动。可以换一本，或者 action=reread_last 重看上一段。`;
          const closing = result.finished ? '已读到这本的结尾。' : '这一段读完了，书签停在下一段的开头。';
          return [
            ...(result.continuity ? [formatContinuity(result.continuity)] : []),
            `《${result.book.title}》`,
            result.text,
            ...formatStoredReflections(result.reflections),
            ...formatStoredAnnotations(result.annotations),
            `〔本次读到 ${result.readChars} 字；${closing}累计已读 ${result.progress.charsRead}/${result.progress.totalChars} 字。要接着看再调用 action=read。〕`,
            '〔这一段读完了。若心里真有自己的小念头，可以自愿用 action=reflect 留一条感想（text，最多120字）；不想写就跳过，不用为了写而写。〕',
            ...(result.continuityWarning ? [`〔书柜提示：${result.continuityWarning}〕`] : []),
          ].join('\n\n');
        }
        if (action === 'resume') {
          const result = await reader.resumeReading({ book: args.book });
          if (!result.hasRead) return `《${result.book.title}》还没有读过，书签在开头；要开始用 action=read。`;
          const continuity = result.continuity ?? { status: 'unavailable', ledger: null, rawTail: result.previousTail || '', lastError: result.continuityWarning };
          return [
            `《${result.book.title}》· 接回上次阅读（只是查看，书签没有动）`,
            formatContinuity(continuity),
            `〔累计已读 ${result.progress.charsRead}/${result.progress.totalChars} 字。接着读用 action=read；若这里的辅助账和原文有出入，以原文为准。〕`,
          ].join('\n\n');
        }
        if (action === 'reread_last') {
          const result = await reader.rereadLast();
          return [
            `《${result.book.title}》· 重看上一段（书签没有动）`,
            result.text,
            ...formatStoredReflections(result.reflections),
            ...formatStoredAnnotations(result.annotations),
            `〔上一次读到 ${result.readChars} 字；累计已读仍是 ${result.progress.charsRead}/${result.progress.totalChars} 字。〕`,
            '〔重读时若又有了新的小念头，可以自愿再用 action=reflect 添一条；以前写过的仍在上面。此刻不想写就跳过。〕',
            '〔想给已经读过的某一句原话写自己的批注，可用 action=annotate，quote 摘原话、text 写话；没感觉就跳过。〕',
          ].join('\n\n');
        }
        if (action === 'recommend') {
          const record = await reader.recordRecommendation({ title: args.title, url: args.url, note: args.note, book: args.book });
          return `记下了主人的推荐 [${record.id}]《${record.title}》。现在只是登记：你还没表态，也没有获准读新分享的内容。想表达兴趣用 action=interest，id="${record.id}"，interested=true 或 false。`;
        }
        if (action === 'recommendations') {
          const records = (await reader.recommendations()).slice(-20);
          return records.length ? records.map(formatRecommendation).join('\n') : '推荐收件箱是空的。';
        }
        if (action === 'interest') {
          const record = await reader.respondRecommendation(args.id, args.interested);
          return record.status === 'interested'
            ? `记下了：你对《${record.title}》感兴趣。这还不是主人的同意；等主人点头后状态才会变成可读。`
            : `记下了：你现在不想看《${record.title}》。主人会看到你的表态。`;
        }
        if (action === 'wish') {
          const wish = await reader.writeWish({ title: args.title, url: args.url, reason: args.reason });
          return `记下了你的心愿 [${wish.id}]《${wish.title}》。现在只是留了一张卡，不代表能读到；普通网页不会自动抓全文，等主人看过、回应或找到可读版本。`;
        }
        if (action === 'wishes') {
          const wishes = await reader.wishes();
          return wishes.length ? wishes.slice().reverse().map(formatWish).join('\n\n') : '你还没有写下心愿。看到想读但书柜没有的书，可以用 action=wish 亲手留一张卡。';
        }
        if (action === 'wish_edit') {
          const wish = await reader.editWish(args.id, { title: args.title, url: args.url, reason: args.reason });
          return `已改好你的心愿 [${wish.id}]《${wish.title}》。还没实现，状态重新是等主人看看；如果之前有回复，旧回复已经收进历史，主人会重新看这张新内容。`;
        }
        if (action === 'wish_withdraw') {
          const wish = await reader.withdrawWish(args.id);
          return `已撤回你的心愿 [${wish.id}]《${wish.title}》。它不再是待办，灰卡只读；又想要的话可以重新写一张新卡。`;
        }
        if (action === 'reflect') {
          const note = await reader.reflect({ text: args.text, book: args.book });
          return `记下了你自己写给这一段的小感想 [${note.id}]，共 ${[...note.body].length} 字。只留本机书柜，不进后台摘要，也不会上云；同一段最多两条，想改或删可以用 note_edit / note_delete。`;
        }
        if (action === 'annotate') {
          const note = await reader.annotate({ quote: args.quote, text: args.text, book: args.book });
          return `记下了你给这句原话的小批注 [${note.id}]。\n原句：「${note.sentenceText}」\n你自己写的批注：${note.body}\n只留本机书柜，不进后台摘要，也不会上云；同一句最多两条。`;
        }
        if (action === 'notes') {
          const notes = await reader.notes();
          return notes.length ? notes.slice().reverse().map(formatNote).join('\n\n') : '你还没有写下感想或批注。读完一段后若真有想留给自己的小念头，可以用 action=reflect；想给已读的原句写批注，用 action=annotate。不想写也不用写。';
        }
        if (action === 'note_edit') {
          const input = {};
          if (args.text !== undefined) input.text = args.text;
          if (args.quote !== undefined) input.quote = args.quote;
          const note = await reader.editNote(args.id, input);
          return `已改好你的${NOTE_LABELS[note.kind] ?? '小记'} [${note.id}]，现在只保留你改后的版本，旧字没有留档。${note.kind === 'annotation' ? `\n钉住的原句：「${note.sentenceText}」` : ''}\n你现在写的是：${note.body}`;
        }
        if (action === 'note_delete') {
          const removed = await reader.deleteNote(args.id);
          return `已经删掉你的${NOTE_LABELS[removed.kind] ?? '小记'} [${removed.id}]，正文没有留副本，也不能恢复。`;
        }
        return '这个动作没有处理。';
      } catch (error) {
        if (error instanceof BookcaseError) return `书柜这次没办成：${error.message}`;
        throw error;
      }
    },
  };
}
