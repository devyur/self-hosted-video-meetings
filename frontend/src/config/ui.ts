/** Look and layout settled in the design canvas. Change them here, in one place. */
export const UI_CONFIG = {
  theme: 'dark' as 'dark' | 'light',
  accent: '#5558E8',
  controlBarPosition: 'bottom' as 'bottom' | 'top' | 'left' | 'right',
  panelSide: 'right' as 'right' | 'left',
};

export function applyTheme(root: HTMLElement = document.documentElement) {
  root.dataset.theme = UI_CONFIG.theme;
  root.style.setProperty('--accent', UI_CONFIG.accent);
}
