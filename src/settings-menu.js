// 脚本管理器菜单项：切换保存/复制开关、默认视频画质、GIF 参数
import {
  VIDEO_QUALITY_MODES,
  getVideoQualityPref,
  setVideoQualityPref,
  getCfg,
  setCfg,
  setAutoCopy,
  setSaveFile,
  setImageSaveFile,
  isAutoCopyEnabled,
  isSaveFileEnabled,
  isImageSaveFileEnabled,
} from './config.js';

export function registerSettingsMenu() {
  GM_registerMenuCommand('切换自动复制到剪贴板', () => {
    setAutoCopy(!isAutoCopyEnabled());
    alert('生成后自动复制到剪贴板：' + (isAutoCopyEnabled() ? '已开启' : '已关闭'));
  });

  GM_registerMenuCommand('切换保存 GIF 文件', () => {
    setSaveFile(!isSaveFileEnabled());
    alert('生成后保存 GIF 文件：' + (isSaveFileEnabled() ? '已开启' : '已关闭'));
  });

  GM_registerMenuCommand('切换保存图片文件', () => {
    setImageSaveFile(!isImageSaveFileEnabled());
    alert('生成后保存图片文件：' + (isImageSaveFileEnabled() ? '已开启' : '已关闭'));
  });

  GM_registerMenuCommand('设置默认视频画质', () => {
    const keys = Object.keys(VIDEO_QUALITY_MODES);
    const cur = getVideoQualityPref();
    const lines = keys.map((k, i) =>
      (i + 1) + '. ' + VIDEO_QUALITY_MODES[k] + (k === cur ? '（当前）' : '')).join('\n');
    const ans = prompt('默认视频画质（输入序号或名称；每次询问=弹窗选择）\n' + lines,
      String(keys.indexOf(cur) + 1));
    if (ans === null) return;
    const raw = String(ans).trim();
    let key = null;
    if (/^\d+$/.test(raw)) {
      const idx = Number(raw) - 1;
      if (idx >= 0 && idx < keys.length) key = keys[idx];
    } else {
      const lower = raw.toLowerCase();
      key = keys.find(k => k === raw || VIDEO_QUALITY_MODES[k] === raw ||
        VIDEO_QUALITY_MODES[k].toLowerCase() === lower) || null;
    }
    if (!key) {
      alert('无效选项，保持：' + VIDEO_QUALITY_MODES[getVideoQualityPref()]);
      return;
    }
    setVideoQualityPref(key);
    alert('默认视频画质：' + VIDEO_QUALITY_MODES[getVideoQualityPref()]);
  });

  GM_registerMenuCommand('设置 GIF 参数', () => {
    const cur = getCfg();
    const w = parseInt(prompt('GIF 宽度（像素，建议 320–720）', String(cur.width)), 10);
    if (!w || w < 80) return;
    const f = parseInt(prompt('帧率（建议 8–20）', String(cur.fps)), 10);
    if (!f || f < 2) return;
    const s = parseFloat(prompt('最长截取秒数', String(cur.maxSeconds)));
    if (!s || s <= 0) return;
    const m = parseFloat(prompt('GIF 转码视频体积上限（MB，仅影响生成 GIF，保存视频不受此限制）', String(cur.maxMB)));
    if (!m || m <= 0) return;

    const next = {
      width: Math.min(1080, w),
      fps: Math.min(30, f),
      maxSeconds: Math.min(60, s),
      maxMB: Math.min(500, m),
    };
    setCfg(next);
    GM_setValue('twgif.config', next);
    alert('已保存：' + next.width + 'px / ' + next.fps + 'fps / ' + next.maxSeconds + 's / GIF 体积上限 ' + next.maxMB + 'MB');
  });
}
