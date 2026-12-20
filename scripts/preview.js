// 仅用于开发时预览独立书柜页面：系统临时目录里的假书与假推荐，不读写真实书柜数据。
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openBookcase, startBookcaseUi } from '../lib/index.js';

const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-bookcase-preview-'));
const libraryDir = path.join(root, 'library');
const dataDir = path.join(root, 'data');
await mkdir(libraryDir, { recursive: true });
const paragraph = '窗外风声渐低，灯下的人把书往前翻了一页。墨字一行行铺开，夜也跟着静了下来。\n';
const long = paragraph.repeat(720);
for (const name of ['长夜行 上.txt', '长夜行 下.txt', '潮汐笔记.txt', '北境手札.txt']) {
  await writeFile(path.join(libraryDir, name), name.includes('下') ? long.repeat(2) : long, 'utf8');
}
let serial = 0;
const app = await openBookcase({ libraryDir, dataDir, makeId: () => String(++serial) });
await app.reader.readNext({ book: '长夜行 上' });
await app.reader.readNext();
const interested = await app.reader.recordRecommendation({
  title: 'GitHub 上一本讲江湖的旧书', url: 'https://github.com/example/library/blob/main/novel.txt',
  note: '你前些天说想看慢一点的江湖故事，这本也许合你的口味。',
});
await app.reader.respondRecommendation(interested.id, true);
const approved = await app.reader.recordRecommendation({
  title: '潮汐笔记', book: '潮汐笔记',
  note: '睡前读一篇刚好，不急着看。',
});
await app.reader.respondRecommendation(approved.id, true);
await app.owner.approveRecommendation(approved.id);
const later = await app.reader.recordRecommendation({ title: '她暂时不想看的一本' });
await app.reader.respondRecommendation(later.id, false);

const ui = await startBookcaseUi(app);
console.log(`BOOKCASE_PREVIEW_URL=${ui.url}/bookcase/`);
const stop = async () => {
  await ui.close().catch(() => {});
  await rm(root, { recursive: true, force: true }).catch(() => {});
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
