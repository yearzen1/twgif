// 画质选择面板：普通视频多码率变体时弹出
import { getMenuTheme, isDarkColor } from './theme.js';
import { formatEstimatedSize } from '../api/tweet-media.js';

// 返回选中的变体对象，取消/Esc/点遮罩返回 null
export function showQualityPicker(variants) {
  return new Promise(resolve => {
    const menuTheme = getMenuTheme();
    const bg = menuTheme && menuTheme.bg && menuTheme.bg !== 'rgba(0, 0, 0, 0)'
      ? menuTheme.bg : '#ffffff';
    const fg = menuTheme && menuTheme.fg ? menuTheme.fg : '#0f1419';
    const bd = menuTheme && menuTheme.border ? menuTheme.border : 'rgba(0,0,0,0.15)';
    const dark = isDarkColor(bg);
    const itemBg = dark ? 'rgba(255,255,255,0.07)' : 'rgba(15,20,25,0.045)';
    const itemHover = dark ? 'rgba(255,255,255,0.14)' : 'rgba(15,20,25,0.09)';
    const muted = dark ? 'rgba(231,233,234,0.68)' : 'rgba(15,20,25,0.6)';

    const overlay = document.createElement('div');
    overlay.setAttribute('data-twgif-quality-picker', '1');
    overlay.style.cssText = [
      'position:fixed;inset:0;z-index:2147483646;display:flex;align-items:center;justify-content:center;',
      'padding:16px;box-sizing:border-box;background:rgba(0,0,0,0.35);',
    ].join('');

    const panel = document.createElement('div');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', '选择视频画质');
    panel.setAttribute('data-twgif-quality-panel', '1');
    panel.style.cssText = [
      'box-sizing:border-box;width:min(420px,100%);max-height:min(80vh,600px);overflow:auto;',
      `background:${bg};color:${fg};border:1px solid ${bd};border-radius:16px;padding:14px;`,
      'box-shadow:0 12px 32px rgba(0,0,0,.28);',
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;',
    ].join('');

    const title = document.createElement('div');
    title.textContent = '选择视频画质';
    title.style.cssText = 'font-size:15px;font-weight:700;line-height:20px;margin:2px 4px 10px;';
    panel.appendChild(title);

    let done = false;
    const onKey = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(null);
      }
    };
    const finish = value => {
      if (done) return;
      done = true;
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(value);
    };
    document.addEventListener('keydown', onKey, true);
    overlay.addEventListener('click', e => {
      if (e.target === overlay) finish(null);
    });

    const list = document.createElement('div');
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', '视频画质列表');
    list.style.cssText = 'display:flex;flex-direction:column;gap:8px;';

    variants.forEach((v, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('role', 'option');
      btn.setAttribute('data-twgif-quality', String(idx));
      btn.setAttribute('data-twgif-quality-url', v.url);
      btn.setAttribute('data-twgif-quality-bitrate', String(v.bitrate || 0));
      btn.setAttribute('data-twgif-quality-size', String(Math.round(v.sizeBytes || 0)));
      if (idx === 0) btn.setAttribute('data-twgif-quality-best', '1');
      btn.style.cssText = [
        'display:flex;flex-direction:column;align-items:flex-start;gap:3px;width:100%;box-sizing:border-box;',
        'appearance:none;-webkit-appearance:none;margin:0;font:inherit;text-align:left;cursor:pointer;',
        `border:1px solid ${idx === 0 ? '#1d9bf0' : bd};background:${itemBg};color:${fg};`,
        'border-radius:12px;padding:10px 12px;',
      ].join('');

      const top = document.createElement('div');
      top.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;width:100%;';
      const q = document.createElement('span');
      q.textContent = v.quality || '视频';
      q.style.cssText = 'font-size:14px;font-weight:700;line-height:18px;';
      top.appendChild(q);
      if (idx === 0) {
        const badge = document.createElement('span');
        badge.textContent = '最高画质';
        badge.style.cssText = [
          'font-size:11px;line-height:15px;font-weight:600;padding:1px 7px;border-radius:9999px;',
          'background:#1d9bf0;color:#fff;',
        ].join('');
        top.appendChild(badge);
      }

      const meta = document.createElement('div');
      const parts = [];
      if (v.width && v.height) parts.push(v.width + '×' + v.height);
      if (v.bitrate > 0) parts.push((v.bitrate / 1e6).toFixed(1) + ' Mbps');
      parts.push(v.sizeBytes > 0 ? '预计约 ' + formatEstimatedSize(v.sizeBytes) : '体积未知');
      meta.textContent = parts.join(' · ');
      meta.style.cssText = 'font-size:12px;line-height:16px;color:' + muted + ';';

      btn.appendChild(top);
      btn.appendChild(meta);
      btn.addEventListener('mouseenter', () => { btn.style.background = itemHover; });
      btn.addEventListener('mouseleave', () => { btn.style.background = itemBg; });
      btn.addEventListener('focus', () => { btn.style.background = itemHover; });
      btn.addEventListener('blur', () => { btn.style.background = itemBg; });
      btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        finish(v);
      });
      list.appendChild(btn);
    });
    panel.appendChild(list);

    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.setAttribute('data-twgif-quality-cancel', '1');
    cancel.textContent = '取消';
    cancel.style.cssText = [
      'display:block;width:100%;box-sizing:border-box;margin-top:10px;padding:9px 12px;',
      `border:1px solid ${bd};border-radius:9999px;background:transparent;color:${fg};`,
      'font:inherit;font-size:13px;font-weight:600;cursor:pointer;',
    ].join('');
    cancel.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      finish(null);
    });
    panel.appendChild(cancel);

    overlay.appendChild(panel);
    document.body.appendChild(overlay);
  });
}
