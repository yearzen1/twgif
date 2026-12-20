// 配置与持久化开关：GIF 参数、保存/复制开关、默认视频画质

const DEFAULTS = { width: 480, fps: 12, maxSeconds: 10, maxMB: 80 };
let cfg = Object.assign({}, DEFAULTS, GM_getValue('twgif.config', {}));

export function getCfg() {
  return cfg;
}

export function setCfg(next) {
  cfg = next;
  return cfg;
}

// 剪贴板自动复制默认开启；保存 GIF 文件默认关闭（只进剪贴板，不下载文件）
const storedCopy = GM_getValue('twgif.copy', null);
const copyCfg = { enabled: !storedCopy || storedCopy.enabled !== false };
const storedSave = GM_getValue('twgif.save', null);
const saveCfg = { enabled: !!(storedSave && storedSave.enabled === true) };
const storedImageSave = GM_getValue('twgif.imageSave', null);
const imageSaveCfg = { enabled: !!(storedImageSave && storedImageSave.enabled === true) };

export const VIDEO_QUALITY_MODES = {
  ask: '每次询问',
  best: '最高画质',
  '1080': '1080p',
  '720': '720p',
  '480': '480p',
  lowest: '最低画质',
};

let videoQualityPref = (() => {
  const stored = GM_getValue('twgif.videoQuality', 'ask');
  return Object.prototype.hasOwnProperty.call(VIDEO_QUALITY_MODES, stored) ? stored : 'ask';
})();

export function getVideoQualityPref() {
  return videoQualityPref;
}

export function setVideoQualityPref(pref) {
  const key = String(pref);
  videoQualityPref = Object.prototype.hasOwnProperty.call(VIDEO_QUALITY_MODES, key) ? key : 'ask';
  GM_setValue('twgif.videoQuality', videoQualityPref);
  return videoQualityPref;
}

export function setAutoCopy(enabled) {
  copyCfg.enabled = !!enabled;
  GM_setValue('twgif.copy', { enabled: copyCfg.enabled });
}

export function setSaveFile(enabled) {
  saveCfg.enabled = !!enabled;
  GM_setValue('twgif.save', { enabled: saveCfg.enabled });
}

export function setImageSaveFile(enabled) {
  imageSaveCfg.enabled = !!enabled;
  GM_setValue('twgif.imageSave', { enabled: imageSaveCfg.enabled });
}

export function isAutoCopyEnabled() {
  return copyCfg.enabled;
}

export function isSaveFileEnabled() {
  return saveCfg.enabled;
}

export function isImageSaveFileEnabled() {
  return imageSaveCfg.enabled;
}
