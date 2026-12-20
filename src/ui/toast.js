// 进度提示：底部堆叠容器、任务卡、单例通知卡
import { getMenuTheme, isDarkColor } from './theme.js';

let toastStackEl = null;
let noticeCard = null;

// 所有卡片共用的底部堆叠容器：卡片自上而下排列，容器锚定底部居中
function ensureToastStack() {
  if (toastStackEl && toastStackEl.isConnected) return toastStackEl;
  toastStackEl = document.createElement('div');
  toastStackEl.id = 'twgif-toasts';
  toastStackEl.setAttribute('data-twgif-toasts', '1');
  toastStackEl.style.cssText = [
    'position:fixed;left:50%;bottom:48px;transform:translateX(-50%);',
    'z-index:2147483647;display:flex;flex-direction:column;gap:8px;',
    'align-items:center;pointer-events:none;',
  ].join('');
  document.body.appendChild(toastStackEl);
  return toastStackEl;
}

function applyCardTheme(card) {
  const menuTheme = getMenuTheme();
  const bg = menuTheme && menuTheme.bg && menuTheme.bg !== 'rgba(0, 0, 0, 0)'
    ? menuTheme.bg : '#ffffff';
  const fg = menuTheme && menuTheme.fg ? menuTheme.fg : '#0f1419';
  const bd = menuTheme && menuTheme.border ? menuTheme.border : 'rgba(0,0,0,0.15)';

  card.el.style.background = bg;
  card.el.style.color = fg;
  card.el.style.border = '1px solid ' + bd;
  card.trackEl.style.background = isDarkColor(bg)
    ? 'rgba(255,255,255,0.18)'
    : 'rgba(15,20,25,0.10)';
}

// 每个任务一张独立卡片；opts.id 用于单例通知卡（#twgif-toast），opts.job 用于任务卡
export function createToastCard(opts) {
  const o = opts || {};
  const el = document.createElement('div');
  if (o.id) el.id = o.id;
  el.setAttribute('data-twgif-toast', '1');
  el.setAttribute('data-mode', 'hidden');
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  if (o.job) {
    el.setAttribute('data-twgif-job', String(o.job));
    el.setAttribute('data-state', 'queued');
  }
  el.style.cssText = [
    'box-sizing:border-box;min-width:240px;max-width:min(360px,80vw);',
    'padding:10px 14px 12px;border-radius:16px;',
    'box-shadow:0 4px 14px rgba(0,0,0,.18);',
    'pointer-events:none;opacity:1;transition:opacity .22s ease;',
    'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;',
    'font-size:13px;font-weight:500;line-height:17px;',
  ].join('');

  const row = document.createElement('div');
  row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0;';

  const labelEl = document.createElement('span');
  labelEl.style.cssText = 'flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';

  const pctEl = document.createElement('span');
  pctEl.style.cssText = 'flex:0 0 auto;display:none;opacity:.65;font-variant-numeric:tabular-nums;';

  row.appendChild(labelEl);
  row.appendChild(pctEl);

  const trackEl = document.createElement('div');
  trackEl.setAttribute('role', 'progressbar');
  trackEl.setAttribute('aria-valuemin', '0');
  trackEl.setAttribute('aria-valuemax', '100');
  trackEl.style.cssText = [
    'position:relative;display:none;height:4px;margin-top:8px;',
    'border-radius:9999px;overflow:hidden;',
  ].join('');

  const fillEl = document.createElement('div');
  fillEl.style.cssText = [
    'height:100%;width:0%;border-radius:9999px;background:#1d9bf0;',
    'will-change:transform;',
  ].join('');
  trackEl.appendChild(fillEl);

  el.appendChild(row);
  el.appendChild(trackEl);

  const card = { el, labelEl, pctEl, trackEl, fillEl, anim: null, timer: null };

  card.stopAnim = () => {
    if (!card.anim) return;
    try { card.anim.cancel(); } catch (e) { /* ignore */ }
    card.anim = null;
  };

  // progress: 省略/null → 不显示进度条；'indeterminate' → 不定进度滑动；0–100 → 百分比进度条
  card.set = (text, progress) => {
    applyCardTheme(card);
    card.labelEl.textContent = text;

    if (typeof progress === 'number' && isFinite(progress)) {
      const pct = Math.max(0, Math.min(100, Math.round(progress)));
      el.dataset.mode = 'determinate';
      trackEl.style.display = 'block';
      trackEl.setAttribute('aria-valuenow', String(pct));
      card.stopAnim();
      fillEl.style.transform = 'none';
      fillEl.style.width = pct + '%';
      pctEl.textContent = pct + '%';
      pctEl.style.display = '';
    } else if (progress === 'indeterminate') {
      el.dataset.mode = 'indeterminate';
      trackEl.style.display = 'block';
      trackEl.removeAttribute('aria-valuenow');
      pctEl.style.display = 'none';
      pctEl.textContent = '';
      fillEl.style.width = '35%';
      if (!card.anim && typeof fillEl.animate === 'function') {
        card.anim = fillEl.animate(
          [{ transform: 'translateX(-100%)' }, { transform: 'translateX(290%)' }],
          { duration: 1100, iterations: Infinity, easing: 'ease-in-out' }
        );
      }
    } else {
      el.dataset.mode = 'hidden';
      trackEl.style.display = 'none';
      trackEl.removeAttribute('aria-valuenow');
      pctEl.style.display = 'none';
      pctEl.textContent = '';
      card.stopAnim();
      fillEl.style.transform = 'none';
      fillEl.style.width = '0%';
    }

    el.style.display = 'block';
    el.style.opacity = '1';
    clearTimeout(card.timer);
    card.timer = null;
  };

  // remove=true 用于任务卡：淡出后从堆叠里移除，避免卡片越积越多
  card.hideAfter = (ms, remove) => {
    clearTimeout(card.timer);
    card.timer = setTimeout(() => {
      el.style.opacity = '0';
      card.timer = setTimeout(() => {
        el.style.display = 'none';
        if (remove) el.remove();
      }, 220);
    }, ms);
  };

  ensureToastStack().appendChild(el);
  return card;
}

function ensureNoticeCard() {
  if (noticeCard && noticeCard.el.isConnected) return noticeCard;
  noticeCard = createToastCard({ id: 'twgif-toast' });
  return noticeCard;
}

// 一次性提示（未找到推文 / 队列已满等），复用单例 #twgif-toast，行为与旧版一致
export function toast(text, hideAfterMs, progress) {
  const card = ensureNoticeCard();
  card.set(text, progress);
  if (hideAfterMs) card.hideAfter(hideAfterMs, false);
}

export function hideNotice() {
  if (noticeCard) noticeCard.hideAfter(0, false);
}
