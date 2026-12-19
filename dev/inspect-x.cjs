'use strict';

// 诊断当前 x.com 推文页 DOM 结构，用于修正按钮注入选择器
const { chromium } = require('playwright-core');

const TWEET_URL = process.argv[2] || 'https://x.com/tctm52/status/2133203457381384649';

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await browser.newContext({
    locale: 'zh-CN',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  });
  const page = await ctx.newPage();
  await page.goto(TWEET_URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
  console.log('url after goto:', page.url(), '| title:', await page.title());
  await page.waitForSelector('video, article', { timeout: 30000 }).catch(() => console.log('no video/article within 30s'));
  await page.waitForTimeout(6000);
  console.log('url after wait:', page.url(), '| title:', await page.title());
  console.log('body len:', (await page.evaluate(() => document.body.innerText.length)));

  const info = await page.evaluate(() => {
    const out = {};

    out.testids = {};
    document.querySelectorAll('[data-testid]').forEach(e => {
      const k = e.getAttribute('data-testid');
      out.testids[k] = (out.testids[k] || 0) + 1;
    });

    out.roles = {};
    document.querySelectorAll('[role]').forEach(e => {
      const k = e.getAttribute('role');
      out.roles[k] = (out.roles[k] || 0) + 1;
    });

    out.articles = document.querySelectorAll('article').length;

    out.videos = Array.from(document.querySelectorAll('video')).map(v => {
      const chain = [];
      let el = v;
      for (let i = 0; i < 14 && el; i++) {
        const tid = el.getAttribute && el.getAttribute('data-testid');
        const role = el.getAttribute && el.getAttribute('role');
        chain.push(el.tagName.toLowerCase() +
          (tid ? `[${tid}]` : '') +
          (role ? `{${role}}` : ''));
        el = el.parentElement;
      }
      return chain;
    });

    out.statusLinks = Array.from(document.querySelectorAll('a[href*="/status/"]'))
      .slice(0, 12)
      .map(a => a.getAttribute('href'));

    // 找包含视频的最近容器里所有 role=group
    const container = document.querySelector('video')?.closest('[data-testid="cellInnerDiv"]') ||
      document.querySelector('video')?.parentElement?.parentElement?.parentElement;
    out.containerTag = container ? container.tagName + ' testid=' + container.getAttribute('data-testid') : null;
    if (container) {
      out.containerGroups = Array.from(container.querySelectorAll('[role="group"]')).map(g => {
        const btns = Array.from(g.querySelectorAll('button')).map(b => b.getAttribute('aria-label') || b.textContent.trim().slice(0, 20));
        return { cls: g.className.slice(0, 40), buttons: btns.slice(0, 12) };
      });
      out.containerStatusLinks = Array.from(container.querySelectorAll('a[href*="/status/"]')).map(a => a.getAttribute('href'));
      out.containerHTMLHead = container.outerHTML.slice(0, 1200);
    }

    const art = document.querySelector('video')?.closest('article') ||
      document.querySelector('video')?.closest('[role="article"]');
    if (art) {
      out.artTag = art.tagName + ' role=' + art.getAttribute('role') + ' testid=' + art.getAttribute('data-testid');
      out.artLinks = Array.from(art.querySelectorAll('a[href*="/status/"]')).map(a => a.getAttribute('href'));
      out.artGroups = Array.from(art.querySelectorAll('[role="group"]')).map(g => ({
        html: g.outerHTML.slice(0, 260),
        buttons: Array.from(g.querySelectorAll('button,[role="button"]')).map(b => (b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 24)),
      }));
      out.artRoleButtons = art.querySelectorAll('[role="button"]').length;
      out.artButtons = art.querySelectorAll('button').length;
      out.artVideoCount = art.querySelectorAll('video').length;
    }

    out.bodyText = (document.body.innerText || '').slice(0, 400).replace(/\n+/g, ' | ');
    return out;
  });

  console.log(JSON.stringify(info, null, 2));
  await browser.close().catch(() => {});
  process.exit(0);
})().catch(err => {
  console.error('INSPECT FAILED:', err);
  process.exit(1);
});
