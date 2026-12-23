// 右键菜单注入：克隆 X 原生 menuitem、适配新旧两代菜单 UI、hover 背景探测、菜单观察器
import { directVideoURL } from '../api/tweet-media.js';
import { isTweetImage, directImageURL } from '../media/image-source.js';
import { collectTweetTargets } from '../media/tweet-target.js';
import { cancelHoverPrefetches, prefetchResolveForCtx, prefetchForCtx, pinCtxPrefetch } from '../net/prefetch.js';
import { hasPaint, setMenuTheme } from './theme.js';
import { toast } from './toast.js';
import { enqueueGifJob, enqueueImageJob } from '../jobs/queue.js';
import { startVideoSave } from '../jobs/video-job.js';

let lastCtx = null;      // { kind, id, author, candidates, videoURL, imageURL, video, image }

export function getLastCtx() {
  return lastCtx;
}

function isVisible(el) {
  if (!el || !el.isConnected) return false;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  const cs = getComputedStyle(el);
  return cs.visibility !== 'hidden' && cs.display !== 'none';
}

// 右键落点常被媒体上层的按钮/遮罩挡住，所以用 elementsFromPoint 找光标下的 video 或推文图片
function findMediaAtPoint(x, y, target) {
  if (typeof document.elementsFromPoint === 'function') {
    const els = document.elementsFromPoint(x, y);
    for (const el of els) {
      if (!el || el.nodeType !== 1) continue;
      if (el.tagName === 'VIDEO') return { kind: 'video', el };
      if (el.tagName === 'IMG' && isTweetImage(el)) return { kind: 'image', el };
      if (el.querySelectorAll) {
        const vids = el.querySelectorAll('video');
        if (vids.length === 1) {
          const r = vids[0].getBoundingClientRect();
          if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return { kind: 'video', el: vids[0] };
        }
        for (const img of el.querySelectorAll('img')) {
          if (!isTweetImage(img)) continue;
          const r = img.getBoundingClientRect();
          if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return { kind: 'image', el: img };
        }
      }
    }
  }
  if (target && target.closest) {
    const img = target.closest('img');
    if (img && isTweetImage(img)) return { kind: 'image', el: img };
    const art = target.closest('article');
    if (art) {
      const v = art.querySelector('video');
      if (v) return { kind: 'video', el: v };
      for (const im of art.querySelectorAll('img')) {
        if (isTweetImage(im)) return { kind: 'image', el: im };
      }
    }
  }
  return null;
}

function downloadIconSVG() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('xmlns', NS);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '1em');
  svg.setAttribute('height', '1em');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('data-icon', 'icon-download');
  svg.setAttribute('display', 'flex');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d',
    'M11 3a1 1 0 0 1 2 0v9.586l2.293-2.293a1 1 0 0 1 1.414 1.414l-4 4a1 1 0 0 1-1.414 0l-4-4a1 1 0 1 1 1.414-1.414L11 12.586V3Z' +
    'm-8 12a1 1 0 0 1 1 1v2h14v-2a1 1 0 1 1 2 0v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1Z');
  svg.appendChild(path);
  return svg;
}

const MENU_INJECT = {
  gif: { attr: '1', text: '保存 GIF 图片' },
  video: { attr: 'video', text: '保存视频' },
  image: { attr: 'image', text: '保存图片' },
};

// 每个菜单只探测一次原生 hover 背景：
// 新版 X 的 hover 由 React 给原生项切换 class 加背景，克隆出来的项不在 React 树里，必须自己复现；
// 旧版紧凑菜单依赖 data-highlighted CSS，合成 mouseover 不会改变背景，探测不到时走原逻辑。
let menuHoverStates = new WeakMap();

function getMenuHoverState(menu) {
  let state = menuHoverStates.get(menu);
  if (!state) {
    state = { bg: null, probed: false, watchers: [] };
    menuHoverStates.set(menu, state);
  }
  return state;
}

// 注意：必须在克隆完所有注入项之后再调用。探测期间原生项会短暂带上 hover class，
// 若先探测再克隆，克隆节点会永久带着 hover class / 背景。
function startMenuHoverProbe(styleAnchor, state) {
  if (!styleAnchor || state.probed) return;
  state.probed = true;
  try {
    const baseBg = getComputedStyle(styleAnchor).backgroundColor;
    styleAnchor.dispatchEvent(new MouseEvent('mouseover', {
      bubbles: true, cancelable: true, relatedTarget: document.body,
    }));
    const startedAt = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    let lastBg = null;
    let stable = 0;
    const finish = () => {
      try {
        styleAnchor.dispatchEvent(new MouseEvent('mouseout', {
          bubbles: true, cancelable: true, relatedTarget: document.body,
        }));
      } catch (e) { /* ignore */ }
    };
    const done = bg => {
      finish();
      if (hasPaint(bg) && bg !== baseBg) {
        state.bg = bg;
        for (const fn of state.watchers) { try { fn(); } catch (e) { /* ignore */ } }
      }
    };
    const tick = () => {
      if (!styleAnchor.isConnected) return;
      const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      const bg = getComputedStyle(styleAnchor).backgroundColor;
      // 真实 X 的 React hover 类可能异步挂上，且背景有约 300ms 过渡：
      // 必须等背景真正离开 baseBg 并连续 4 帧不变，才记为最终 hover 色
      if (hasPaint(bg) && bg !== baseBg) {
        if (bg === lastBg) stable++;
        else { stable = 0; lastBg = bg; }
        if (stable >= 4) { done(bg); return; }
      }
      if (now - startedAt > 1200) {
        done(hasPaint(bg) && bg !== baseBg ? bg : null);
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  } catch (e) { /* ignore */ }
}

function findMenuLabel(item, anchorLabel) {
  const els = Array.from(item.querySelectorAll('div, span'))
    .filter(el => (el.textContent || '').trim() === anchorLabel);
  if (els.length) return els[els.length - 1]; // 取最深层的纯文字节点（真实 X 是 span，harness 是 div.lbl）
  return Array.from(item.querySelectorAll('div, span'))
    .find(el => anchorLabel && (el.textContent || '').trim().includes(anchorLabel)) || null;
}

// 克隆 X 原生菜单项，保留全部 Tailwind 类，只换文字；原生项带图标时把图标换成下载箭头
// ctx 在注入时快照，避免菜单 A 还开着时右键 B 导致 A 的点击用错推文
function makeMenuItem(anchorItem, ctx, opts) {
  const requested = opts && opts.kind;
  const kind = requested === 'video' || requested === 'image' ? requested : 'gif';
  const meta = MENU_INJECT[kind];
  const item = anchorItem.cloneNode(true);
  item.removeAttribute('id');
  item.setAttribute('data-twgif-menu', meta.attr);

  const anchorLabel = (opts && opts.anchorLabel ? opts.anchorLabel : (anchorItem.textContent || '')).trim();
  const label = findMenuLabel(item, anchorLabel);
  if (label) label.textContent = meta.text;
  else item.textContent = meta.text;

  // 真实 X 的菜单项没有图标，此时保持纯文字；harness / 旧版菜单带 svg 时替换为下载箭头
  const oldIcon = item.querySelector('svg');
  if (oldIcon) oldIcon.replaceWith(downloadIconSVG());

  // hover：旧版 UI 手动补 data-highlighted 让 CSS 生效；
  // 新版 UI 用探测到的原生 hover 背景内联到注入项上（主题/新版改色都会自动跟随）
  const hoverState = opts && opts.hoverState;
  const applyHoverBg = () => {
    if (hoverState && hoverState.bg) item.style.backgroundColor = hoverState.bg;
  };
  const highlight = () => {
    item.setAttribute('data-highlighted', '');
    applyHoverBg();
  };
  const unhighlight = () => {
    item.removeAttribute('data-highlighted');
    item.style.backgroundColor = '';
  };
  const onHover = () => {
    highlight();
    // 保存视频走 GM_download 直接落盘，不预取到内存；仅 GIF 任务需要悬停预下载
    if (kind === 'video') return;
    try { prefetchForCtx(ctx); } catch (err) { /* ignore */ }
  };
  item.addEventListener('mouseenter', onHover);
  item.addEventListener('mouseleave', unhighlight);
  item.addEventListener('focus', onHover);
  item.addEventListener('blur', unhighlight);
  if (hoverState) {
    hoverState.watchers.push(() => {
      if (item.hasAttribute('data-highlighted')) applyHoverBg();
    });
  }

  item.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    // 先接管悬停预取，再触发菜单关闭/Escape，避免已被点击的任务被当成未接管预取取消
    pinCtxPrefetch(ctx);
    closeXMenu();
    stopMenuObservation();
    if (!ctx || !ctx.id) {
      toast('未找到推文信息', 3000);
      return;
    }
    if (kind === 'video') startVideoSave(ctx);
    else if (kind === 'image') enqueueImageJob(ctx);
    else enqueueGifJob(ctx);
  });
  item.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      item.click();
    }
  });

  return item;
}

function captureTheme(menu, item) {
  try {
    const ms = getComputedStyle(menu);
    const is = getComputedStyle(item);
    setMenuTheme({ bg: ms.backgroundColor, fg: is.color, border: ms.borderColor });
  } catch (e) {
    // ignore
  }
}

// 真实 X 菜单文案：GIF 为“复制 GIF 地址”，普通视频为“复制视频地址”；兼容英文界面
const GIF_NATIVE_RE = /复制\s*GIF\s*(地址|链接)|copy\s+gif\s+(address|link)/i;
const VIDEO_NATIVE_RE = /复制\s*视频\s*(地址|链接)|copy\s+video\s+(address|link)/i;
const IMAGE_NATIVE_RE = /复制\s*图片\s*(地址|链接)|copy\s+image\s+(address|link)/i;

export function enhanceMenus() {
  if (!lastCtx) return false;
  let found = false;
  document.querySelectorAll('[role="menu"]').forEach(menu => {
    if (!isVisible(menu)) return;
    const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
    if (!items.length) return;
    found = true;
    const nativeItems = items.filter(it => !it.hasAttribute('data-twgif-menu'));
    if (!nativeItems.length) return;
    const gifNative = nativeItems.find(it => GIF_NATIVE_RE.test((it.textContent || '').trim())) || null;
    const videoNative = nativeItems.find(it => VIDEO_NATIVE_RE.test((it.textContent || '').trim())) || null;
    const imageNative = nativeItems.find(it => IMAGE_NATIVE_RE.test((it.textContent || '').trim())) || null;
    const isImageCtx = lastCtx.kind === 'image';
    const styleAnchor = isImageCtx
      ? (imageNative || nativeItems[0])
      : (gifNative || videoNative || nativeItems[0]);

    captureTheme(menu, styleAnchor);
    const hoverState = getMenuHoverState(menu);

    if (isImageCtx) {
      if (!menu.querySelector('[data-twgif-menu="image"]')) {
        const anchor = imageNative || nativeItems[0];
        const imageItem = makeMenuItem(anchor, lastCtx, {
          kind: 'image',
          anchorLabel: (anchor.textContent || '').trim(),
          hoverState,
        });
        anchor.insertAdjacentElement('afterend', imageItem);
      }
      startMenuHoverProbe(styleAnchor, hoverState);
      return;
    }

    const hasGif = !!menu.querySelector('[data-twgif-menu="1"]');
    const hasVideo = !!menu.querySelector('[data-twgif-menu="video"]');

    if (gifNative && !hasGif) {
      const gifItem = makeMenuItem(gifNative, lastCtx, {
        kind: 'gif',
        anchorLabel: (gifNative.textContent || '').trim(),
        hoverState,
      });
      gifNative.insertAdjacentElement('afterend', gifItem);
    }

    if (!hasVideo) {
      // GIF 菜单：排在“保存 GIF 图片”之后；普通视频菜单：排在“复制视频地址”之后；文案不识别时兜底第一个原生项
      const videoItem = makeMenuItem(styleAnchor, lastCtx, {
        kind: 'video',
        anchorLabel: (styleAnchor.textContent || '').trim(),
        hoverState,
      });
      if (gifNative) {
        const gifInjected = menu.querySelector('[data-twgif-menu="1"]');
        (gifInjected || gifNative).insertAdjacentElement('afterend', videoItem);
      } else if (videoNative) {
        videoNative.insertAdjacentElement('afterend', videoItem);
      } else {
        styleAnchor.insertAdjacentElement('afterend', videoItem);
      }
    }

    // 克隆完成后再探测原生 hover 背景，避免把临时 hover class 带进注入项
    startMenuHoverProbe(styleAnchor, hoverState);
  });
  if (found) menuSeen = true;
  return found;
}

function closeXMenu() {
  const targets = [document.activeElement, document, document.body];
  for (const t of targets) {
    if (!t || typeof t.dispatchEvent !== 'function') continue;
    t.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape', code: 'Escape', keyCode: 27, which: 27,
      bubbles: true, cancelable: true,
    }));
  }
}

/* ---------- 菜单观察器：只在右键菜单会话期间监听 DOM ---------- */

let menuTimer = null;
let menuObserverActive = false;
let menuSeen = false;
let menuFallbackTimer = null;

const menuObserver = new MutationObserver(() => {
  if (!lastCtx || menuTimer) return;
  menuTimer = setTimeout(() => {
    menuTimer = null;
    const found = enhanceMenus();
    if (menuSeen && !found) stopMenuObservation();
  }, 60);
});

function startMenuObservation() {
  if (!menuObserverActive) {
    menuObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-open'],
    });
    menuObserverActive = true;
  }
  menuSeen = false;
  if (menuFallbackTimer) clearTimeout(menuFallbackTimer);
  menuFallbackTimer = setTimeout(() => {
    menuFallbackTimer = null;
    if (!menuSeen) stopMenuObservation();
  }, 3000);
}

function stopMenuObservation() {
  if (menuObserverActive) {
    menuObserver.disconnect();
    menuObserverActive = false;
  }
  if (menuTimer) {
    clearTimeout(menuTimer);
    menuTimer = null;
  }
  if (menuFallbackTimer) {
    clearTimeout(menuFallbackTimer);
    menuFallbackTimer = null;
  }
}

/* ---------- 事件监听 ---------- */

export function initMenuListeners() {
  document.addEventListener('contextmenu', e => {
    try {
      cancelHoverPrefetches();
      stopMenuObservation();
      const media = findMediaAtPoint(e.clientX, e.clientY, e.target);
      if (!media) {
        lastCtx = null;
        return;
      }

      // 每次右键都是新的一次菜单会话：清空 hover 背景缓存，重新按当前主题/UI 探测
      menuHoverStates = new WeakMap();
      const targets = collectTweetTargets(media.el);
      const primary = targets[0] || null;
      const isImage = media.kind === 'image';

      lastCtx = primary ? {
        kind: media.kind,
        id: primary.id,
        author: primary.author,
        candidates: targets,
        videoURL: isImage ? null : directVideoURL(media.el),
        imageURL: isImage ? directImageURL(media.el) : null,
        video: isImage ? null : media.el,
        image: isImage ? media.el : null,
      } : null;
      // 只在右键菜单会话期间启用 DOM 观察；无 DOM 直链时右键即预解析，菜单打开/悬停保存项期间把延迟藏起来
      if (lastCtx) {
        startMenuObservation();
        prefetchResolveForCtx(lastCtx);
      }
      setTimeout(enhanceMenus, 30);
      setTimeout(enhanceMenus, 150);
      setTimeout(enhanceMenus, 450);
    } catch (err) {
      console.error('[twgif] contextmenu', err);
    }
  }, true);

  // 未点击就关闭菜单时取消未接管的悬停预下载并停止观察：Escape、点菜单外区域、页面滚动、下一次右键
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      cancelHoverPrefetches();
      stopMenuObservation();
    }
  }, true);
  document.addEventListener('pointerdown', e => {
    const t = e.target;
    if (t && t.closest && t.closest('[data-twgif-menu]')) return;
    cancelHoverPrefetches();
    stopMenuObservation();
  }, true);
  window.addEventListener('scroll', e => {
    const t = e.target;
    if (t && t.closest && t.closest('[role="menu"]')) return;
    cancelHoverPrefetches();
    stopMenuObservation();
  }, true);
  window.addEventListener('pagehide', () => {
    cancelHoverPrefetches();
    stopMenuObservation();
  }, true);
}
