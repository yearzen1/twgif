// 推文定位：作者名规范化、status 链接解析、从媒体元素向上收集候选推文

export function cleanAuthor(name) {
  return String(name || '').replace(/[^\w]/g, '') || 'x';
}

// 解析 /<author>/status/<id>（兼容 /video/1、/photo/1、绝对地址与 query）
export function parseStatusLink(link) {
  const href = link && (link.getAttribute ? link.getAttribute('href') : link);
  const m = String(href || '').match(/\/([^/?#]+)\/status(?:es)?\/(\d+)(?:[/?#]|$)/);
  if (!m) return null;
  return { id: m[2], author: cleanAuthor(m[1]) };
}

function pageTweetTarget() {
  const pathname = (typeof location !== 'undefined' && location.pathname) || '';
  const m = pathname.match(/^\/([^/]+)\/status(?:es)?\/(\d+)/);
  if (m) return { id: m[2], author: cleanAuthor(m[1]) };
  const m2 = pathname.match(/\/status(?:es)?\/(\d+)/);
  return m2 ? { id: m2[1], author: 'x' } : null;
}

// 从 video 收集候选推文，按“离视频由近到远”排序：
// 1) 包裹 video 的链接；2) 各层祖先里的 /status/ 链接（同一祖先内按 DOM 顺序）；
// 3) 当前页面 URL。引用推文卡片通常没有自己的 [role="group"]，但其卡片内（或包裹视频的
// <a>）有指向被引用推文的状态链接，因此第一个候选就是被引用推文，而不是外层回复。
export function collectTweetTargets(mediaEl) {
  const out = [];
  const seen = new Set();
  const add = t => {
    if (t && t.id && !seen.has(t.id)) {
      seen.add(t.id);
      out.push({ id: t.id, author: t.author || 'x' });
    }
  };

  try {
    if (mediaEl.closest) add(parseStatusLink(mediaEl.closest('a[href*="/status/"]')));
  } catch (e) { /* ignore */ }

  let el = mediaEl.parentElement;
  for (let depth = 0; el && el !== document.body && el !== document.documentElement && depth < 40; depth++, el = el.parentElement) {
    if (!el.querySelectorAll) continue;
    const links = el.querySelectorAll('a[href*="/status/"]');
    for (let i = 0; i < links.length; i++) add(parseStatusLink(links[i]));
  }

  add(pageTweetTarget());
  return out;
}
