// 官方新闻稿（RSS）：给自动收录补上一手来源。只取标题、摘要和链接；取不到不影响其他来源。
import crypto from 'node:crypto';
import { noteFeed, UA } from './feeds.ts';

const FEEDS: { hint: string; pub: string; url: string }[] = [
  { hint: 'nvda', pub: 'Nvidia Newsroom', url: 'https://nvidianews.nvidia.com/releases.xml' },
  { hint: 'openai', pub: 'OpenAI', url: 'https://openai.com/news/rss.xml' },
  { hint: 'fed', pub: 'Federal Reserve', url: 'https://www.federalreserve.gov/feeds/press_all.xml' },
  { hint: 'msft', pub: 'Microsoft', url: 'https://blogs.microsoft.com/feed/' },
  { hint: 'meta', pub: 'Meta', url: 'https://about.fb.com/news/feed/' },
];
const EVERY = 3600_000;
const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const text = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n))).replace(/&(\w+);/g, (m, n: string) => ENT[n] ?? m)
  .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const tag = (item: string, name: string) => new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(item)?.[1] ?? '';

export type Release = { hint: string; item: Record<string, unknown> };
let cache: { at: number; list: Release[] } | null = null;
export async function newsroom(since: number): Promise<Release[]> {
  if (cache && Date.now() - cache.at < EVERY) return cache.list.filter((x) => (x.item.publish_time as number) >= since);
  const failed: string[] = [];
  const list = (await Promise.all(FEEDS.map(async (f) => {
    try {
      const res = await fetch(f.url, { headers: UA, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(String(res.status));
      return ((await res.text()).match(/<item[\s>][\s\S]*?<\/item>/g) ?? []).slice(0, 5).flatMap((x): Release[] => {
        const url = text(tag(x, 'link'));
        const at = Date.parse(text(tag(x, 'pubDate')));
        const content = text(tag(x, 'content:encoded') || tag(x, 'description'));
        // 链接必须在发布方自己的域名下；没有摘要的无从核对，不送
        if (!url.startsWith('https://') || new URL(url).hostname.split('.').slice(-2).join('.') !== new URL(f.url).hostname.split('.').slice(-2).join('.') || !Number.isFinite(at) || content.length < 40) return [];
        return [{ hint: f.hint, item: { title: text(tag(x, 'title')), publish_time: at, url, source: f.pub, content, news_id: `pr-${crypto.createHash('sha1').update(url).digest('hex').slice(0, 10)}` } }];
      });
    } catch { failed.push(f.pub); return []; }
  }))).flat();
  noteFeed('newsroom', 'Company and Fed newsrooms', 'Nvidia、OpenAI、Microsoft、Meta 与美联储的新闻稿', 'https://www.federalreserve.gov/feeds/feeds.htm', failed.length ? `未取到 ${failed.join('、')}` : undefined);
  cache = { at: Date.now(), list };
  return list.filter((x) => (x.item.publish_time as number) >= since);
}
