// 菜单配色探测结果与颜色工具（toast / 画质面板 / 菜单 hover 共用）

let menuTheme = null;    // { bg, fg, border } 取自 X 菜单本身，toast 复用

export function getMenuTheme() {
  return menuTheme;
}

export function setMenuTheme(theme) {
  menuTheme = theme;
}

export function isDarkColor(color) {
  const m = String(color || '').match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?/i);
  if (!m) return false;
  const alpha = m[4] === undefined ? 1 : parseFloat(m[4]);
  if (alpha < 0.5) return false;
  return 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]) < 128;
}

export function hasPaint(bg) {
  if (!bg || bg === 'transparent') return false;
  const m = String(bg).match(/^rgba?\(([^)]+)\)$/i);
  if (!m) return true;
  const parts = m[1].split(/[,\s/]+/).filter(Boolean);
  return parts.length < 4 || parseFloat(parts[3]) > 0;
}
