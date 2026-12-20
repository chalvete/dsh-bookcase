const API = '/api/bookcase';
const POLL_MS = 2500;

const els = {
  shelf: document.getElementById('shelf'),
  shelfEmpty: document.getElementById('shelfEmpty'),
  shelfMeta: document.getElementById('shelfMeta'),
  refresh: document.getElementById('refresh'),
  toggle: document.getElementById('readingToggle'),
  readingCard: document.querySelector('.reading-card'),
  readingHint: document.getElementById('readingHint'),
  recommendations: document.getElementById('recommendations'),
  recEmpty: document.getElementById('recEmpty'),
  notice: document.getElementById('notice'),
  lastUpdated: document.getElementById('lastUpdated'),
};

const state = {
  shelf: null,
  records: [],
  busy: new Set(),
  notice: null,
  lastSuccess: null,
  loading: null,
};

let noticeTimer = null;
let pollTimer = null;

const BOOK_STATUS = {
  unread: '还没翻开',
  reading: '正在读',
  finished: '读完了',
  changed: '原书变过',
  unreadable: '暂时打不开',
  unavailable: '暂时打不开',
};

const REC_PRIORITY = {
  interested: 0,
  awaiting_response: 1,
  approved: 2,
  not_interested: 3,
  revoked: 4,
  declined: 5,
};

const REC_STATUS = {
  awaiting_response: '等她表态',
  interested: '她说感兴趣',
  not_interested: '她暂时不想看',
  approved: '你已同意',
  declined: '你没有同意',
  revoked: '你撤回了同意',
};

function node(tag, className, text) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text !== undefined && text !== null) item.textContent = String(text);
  return item;
}

function formatTime(value, withPrefix = false) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  const clock = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (sameDay) return withPrefix ? `今天 ${clock}` : clock;
  const day = `${date.getMonth() + 1}月${date.getDate()}日 ${clock}`;
  return withPrefix ? day : day;
}

function formatClock(date) {
  return date ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '';
}

function clearNotice() {
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = null;
  state.notice = null;
  els.notice.hidden = true;
  els.notice.textContent = '';
}

function showNotice(type, text, { sticky = false } = {}) {
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = null;
  state.notice = { type, text };
  els.notice.className = `notice is-${type}`;
  els.notice.textContent = text;
  els.notice.hidden = false;
  if (!sticky) {
    noticeTimer = setTimeout(() => {
      state.notice = null;
      els.notice.hidden = true;
    }, type === 'error' ? 7000 : 4800);
  }
}

async function apiGet(path) {
  let response;
  try {
    response = await fetch(`${API}/${path}`, { headers: { Accept: 'application/json' }, cache: 'no-store' });
  } catch {
    throw new Error('连不上本机书柜服务。请确认它还在运行。');
  }
  let payload;
  try { payload = await response.json(); } catch { throw new Error('书柜返回了看不懂的响应。'); }
  if (!response.ok || payload?.ok === false) throw new Error(payload?.error?.message || `书柜请求失败（${response.status}）。`);
  return payload.data;
}

async function apiPost(path, body = {}) {
  let response;
  try {
    response = await fetch(`${API}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
  } catch {
    throw new Error('连不上本机书柜服务，这次操作没有完成。');
  }
  let payload;
  try { payload = await response.json(); } catch { throw new Error('书柜返回了看不懂的响应，这次操作是否完成不确定；请刷新后再看。'); }
  if (!response.ok || payload?.ok === false) throw new Error(payload?.error?.message || `书柜请求失败（${response.status}）。`);
  return payload.data;
}

function renderNotice() {
  if (!state.notice) { els.notice.hidden = true; return; }
  els.notice.className = `notice is-${state.notice.type}`;
  els.notice.textContent = state.notice.text;
  els.notice.hidden = false;
}

function renderReadingControl() {
  const shelf = state.shelf;
  const enabled = shelf ? shelf.enabled : true;
  els.toggle.setAttribute('aria-checked', String(enabled));
  els.toggle.disabled = !shelf || state.busy.has('reading-toggle');
  els.readingCard.classList.toggle('is-off', Boolean(shelf) && !enabled);
  if (!shelf) {
    els.readingHint.textContent = '正在读取书柜状态…';
  } else if (enabled) {
    els.readingHint.textContent = '书柜开着，她可以接着上次读。';
  } else {
    els.readingHint.textContent = '读书暂时关着：她能看书架，但拿不到正文，书签也不动。';
  }
}

function splitTitle(title) {
  const match = /^(.*?)（([^（）]*)）\s*(.*)$/.exec(title);
  if (!match) return { main: title, note: '' };
  return { main: `${match[1]}${match[3]}`.trim(), note: match[2].trim() };
}

function statusSentence(book) {
  const isCurrent = state.shelf?.currentBookId === book.id;
  switch (book.status) {
    case 'unread': return book.progress.totalChars === null ? '这本现在打不开。' : '她还没翻开这本。';
    case 'reading': return isCurrent ? '书签停在她上次看的地方。' : '这本书的书签还留着，想读时能接着往下。';
    case 'finished': return '这本已经读到最后一页。';
    case 'changed': return '原书内容变过，旧书签还留着；她不会将错就读。';
    case 'unreadable':
    case 'unavailable': return '现在打不开这本，进度不会被乱改。';
    default: return '';
  }
}

function buildBookCard(book, index) {
  const card = node('article', 'book-card');
  card.dataset.tone = String(index % 4);
  card.dataset.status = book.status;
  if (state.shelf.currentBookId === book.id) card.classList.add('is-current');

  const top = node('div', 'book-top');
  top.append(node('span', 'book-number', `NO. ${String(index + 1).padStart(2, '0')}`));
  const chip = node('span', 'status-chip', BOOK_STATUS[book.status] || book.status);
  chip.dataset.status = book.status;
  top.append(chip);
  card.append(top);

  const parsed = splitTitle(book.title);
  const heading = node('h3', 'book-title', parsed.main);
  heading.title = book.title;
  card.append(heading);
  card.append(node('p', 'book-subtitle', parsed.note || '\u00a0'));
  if (state.shelf.currentBookId === book.id) card.append(node('span', 'current-flag', '当前在读'));

  const area = node('div', 'book-progress-area');
  const progress = book.progress;
  const percent = Number.isFinite(book.percent) ? Math.max(0, Math.min(100, book.percent)) : 0;
  const copy = node('div', 'progress-copy');
  copy.append(node('span', '', '书签进度'));
  const numbers = progress.totalChars === null
    ? `已读 ${progress.charsRead.toLocaleString('zh-CN')} 字`
    : `${progress.charsRead.toLocaleString('zh-CN')} / ${progress.totalChars.toLocaleString('zh-CN')} 字 · ${percent}%`;
  copy.append(node('strong', '', numbers));
  area.append(copy);
  const bar = document.createElement('progress');
  bar.className = 'book-progress';
  bar.max = 100;
  bar.value = percent;
  bar.setAttribute('aria-label', `${parsed.main} 阅读进度 ${percent}%`);
  area.append(bar);
  card.append(area);
  card.append(node('p', 'book-foot', statusSentence(book)));
  return card;
}

function renderShelf() {
  const shelf = state.shelf;
  if (!shelf) return;
  els.shelf.replaceChildren();
  els.shelfEmpty.hidden = shelf.books.length > 0;
  const opened = shelf.books.filter(book => book.progress.charsRead > 0).length;
  els.shelfMeta.textContent = shelf.books.length
    ? `${shelf.books.length} 本藏书 · ${opened} 本已翻开`
    : '书架上还没有书';
  shelf.books.forEach((book, index) => els.shelf.append(buildBookCard(book, index)));
}

function recHint(record) {
  const kind = record.reference.kind;
  if (record.status === 'awaiting_response') return '她还没说想不想看。只有她表示感兴趣之后，你才能点同意。';
  if (record.status === 'interested') {
    if (kind === 'external-url') {
      if (record.transfer?.supported !== true) return '这个来源现在还不能加入书柜；第一版只收 GitHub 上单个公开 TXT 文件。';
      if (record.delivery?.state === 'failed') return `上次入柜没成功：${record.delivery.error || '下载没有完成'}。可以再点同意重试。`;
      if (record.delivery?.state === 'downloading') return '正在从 GitHub 下载并校验，完成后才会入柜。';
      return '她感兴趣了。点一次「同意并加入书柜」，书柜这时才从 GitHub 下载、检查并存进本地书架。';
    }
    return kind === 'local-book'
      ? '她说愿意看看这本。点头只是表达你的赞成；这本原本就在书架上，她本来就能自由读。'
      : '她在等你点头。同意只是记下允许，不代表她马上就会翻开。';
  }
  if (record.status === 'not_interested') return '先放着。她以后改主意时，这里会更新。';
  if (record.status === 'approved') {
    if (kind === 'external-url' && record.delivery?.state === 'installed') return `已经从 GitHub 下载、校验并加入书架，共 ${Number(record.delivery.chars || 0).toLocaleString('zh-CN')} 字。她可以自己决定什么时候翻开。`;
    if (kind === 'external-url') return '这是旧版本留下的同意，当时还没有下载正文。要入柜需要重新推荐 GitHub TXT 链接。';
    if (kind === 'title-only') return '已记下你的同意。这条推荐只有书名，还没有可读来源。';
    return '已记下你的赞成。这本原本就在她书架上，她可以随时读。';
  }
  if (record.status === 'declined') return '这条推荐你已回绝，她不会因为这条推荐获得新的阅读许可。';
  if (record.status === 'revoked') return '你收回了同意。她之后不能再接着读这本；之前的书签仍保留。';
  return '';
}

function addActionButton(container, record, action, label, className, busy) {
  const button = node('button', `btn ${className}`, label);
  button.type = 'button';
  button.disabled = busy;
  button.addEventListener('click', () => performRecommendationAction(record, action, button));
  container.append(button);
  return button;
}

function buildRecCard(record) {
  const card = node('article', `rec-card${state.busy.has(record.id) ? ' is-busy' : ''}`);
  card.dataset.status = record.status;
  card.dataset.id = record.id;
  const main = node('div', 'rec-main');
  const top = node('div', 'rec-top');
  top.append(node('span', 'rec-badge', REC_STATUS[record.status] || record.status));
  top.append(node('span', 'rec-time', `你推荐于 ${formatTime(record.recommendedAt, true)}`));
  main.append(top);
  main.append(node('h3', 'rec-title', record.title));

  const source = node('p', 'rec-source');
  source.append(node('span', 'source-label', '来源'));
  if (record.reference.kind === 'external-url') {
    const link = node('a', 'source-url', record.reference.url);
    link.href = record.reference.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.title = '在新窗口打开这个链接；只有你同意后书柜才从 GitHub 下载';
    source.append(link);
  } else if (record.reference.kind === 'local-book') {
    source.append(node('span', '', '本地书架上已有的书'));
  } else {
    source.append(node('span', '', '只有书名 · 还没有可读来源'));
  }
  main.append(source);
  if (record.note) main.append(node('blockquote', 'rec-note', record.note));
  main.append(node('p', 'rec-hint', recHint(record)));
  card.append(main);

  const actions = node('div', 'rec-actions');
  const downloading = record.delivery?.state === 'downloading';
  const installed = record.delivery?.state === 'installed';
  const busy = state.busy.has(record.id) || downloading;
  if (record.status === 'interested') {
    if (record.reference.kind !== 'external-url') addActionButton(actions, record, 'approve', '同意她读', 'btn-primary', busy);
    else if (record.transfer?.supported === true) addActionButton(actions, record, 'approve', busy ? '正在下载并校验…' : '同意并加入书柜', 'btn-primary', busy);
    addActionButton(actions, record, 'decline', '先不答应', 'btn-ghost', busy);
  } else if (record.status === 'approved' && !installed) {
    addActionButton(actions, record, 'revoke', '撤回同意', 'btn-outline', busy);
  } else if (record.status === 'awaiting_response') {
    addActionButton(actions, record, 'decline', '撤回推荐', 'btn-quiet', busy);
  }
  if (actions.childElementCount) card.append(actions);
  return card;
}

function sortedRecords() {
  return [...state.records].sort((a, b) => {
    const priority = (REC_PRIORITY[a.status] ?? 99) - (REC_PRIORITY[b.status] ?? 99);
    if (priority !== 0) return priority;
    return (Date.parse(b.recommendedAt) || 0) - (Date.parse(a.recommendedAt) || 0);
  });
}

function renderRecommendations() {
  els.recommendations.replaceChildren();
  const records = sortedRecords();
  els.recEmpty.hidden = records.length > 0;
  records.forEach(record => els.recommendations.append(buildRecCard(record)));
}

function renderAll() {
  renderReadingControl();
  renderShelf();
  renderRecommendations();
  els.lastUpdated.textContent = state.lastSuccess ? `最近刷新 ${formatClock(state.lastSuccess)}` : '';
}

function schedulePoll() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  if (document.hidden) return;
  pollTimer = setTimeout(() => refresh({ quiet: true }), POLL_MS);
}

function refresh({ quiet = false } = {}) {
  if (state.loading) return state.loading;
  if (!quiet) els.refresh.classList.add('is-spinning');
  els.refresh.disabled = true;
  state.loading = (async () => {
    try {
      const [shelf, records] = await Promise.all([apiGet('shelf'), apiGet('recommendations')]);
      state.shelf = shelf;
      state.records = records;
      state.lastSuccess = new Date();
      if (state.notice?.type === 'error') clearNotice();
      renderAll();
    } catch (error) {
      if (!quiet || !state.shelf) showNotice('error', error.message || '书柜没有读出来。', { sticky: true });
    } finally {
      state.loading = null;
      els.refresh.disabled = false;
      els.refresh.classList.remove('is-spinning');
      schedulePoll();
    }
  })();
  return state.loading;
}

async function toggleReading() {
  if (!state.shelf || state.busy.has('reading-toggle')) return;
  const desired = !state.shelf.enabled;
  state.busy.add('reading-toggle');
  renderReadingControl();
  try {
    const result = await apiPost('reading-enabled', { enabled: desired });
    state.shelf.enabled = result.enabled;
    showNotice(result.enabled ? 'success' : 'info', result.enabled
      ? '读书已打开。她下次想看书时，可以接着书签往下读。'
      : '读书已关。她能看书架，但拿不到正文；书签和推荐都不会丢。');
  } catch (error) {
    showNotice('error', error.message || '开关没有改成。', { sticky: true });
  } finally {
    state.busy.delete('reading-toggle');
    renderReadingControl();
  }
}

async function performRecommendationAction(record, action, button) {
  if (state.busy.has(record.id)) return;
  state.busy.add(record.id);
  const card = button.closest('.rec-card');
  card?.classList.add('is-busy');
  card?.querySelectorAll('button').forEach(item => { item.disabled = true; });
  try {
    const updated = await apiPost(`recommendations/${encodeURIComponent(record.id)}/${action}`, {});
    const index = state.records.findIndex(item => item.id === record.id);
    if (index >= 0) state.records[index] = updated;
    let message = '';
    if (action === 'approve') {
      message = updated.delivery?.state === 'installed'
        ? `已从 GitHub 下载并校验《${updated.title}》，加入书架，共 ${Number(updated.delivery.chars || 0).toLocaleString('zh-CN')} 字。她的书签没动。`
        : `已同意《${updated.title}》。她可以自己决定什么时候接着读。`;
    } else if (action === 'decline') {
      message = record.status === 'awaiting_response' ? `已撤回给她的推荐《${updated.title}》。` : `你已回绝《${updated.title}》的推荐。`;
    } else if (action === 'revoke') {
      message = `已撤回对《${updated.title}》的同意。她之后不能继续读这本，书签仍然保留。`;
    }
    showNotice('success', message);
  } catch (error) {
    showNotice('error', error.message || '这次操作没有完成。', { sticky: true });
  } finally {
    state.busy.delete(record.id);
    renderRecommendations();
  }
}

els.toggle.addEventListener('click', toggleReading);
els.refresh.addEventListener('click', () => refresh());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
  } else {
    refresh({ quiet: true });
  }
});

renderNotice();
renderAll();
refresh();
