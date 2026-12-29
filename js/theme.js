// Применение оформления: тема (авто/светлая/тёмная), цвет кнопок, стекло.
import { ACCENTS } from './core/store.js';
import { inkFor, glassAlpha } from './core/color.js';

const darkMq = matchMedia('(prefers-color-scheme: dark)');
let current = null;

export const resolveTheme = (look) => (look.theme === 'auto' ? (darkMq.matches ? 'dark' : 'light') : look.theme);

export function applyLook(look) {
  current = look;
  const root = document.documentElement;
  const theme = resolveTheme(look);
  const acc = (ACCENTS[look.accent] || ACCENTS.cappuccino)[theme];
  root.dataset.theme = theme;
  root.style.setProperty('--acc', acc);
  root.style.setProperty('--acc-ink', inkFor(acc));
  root.style.setProperty('--glass-a', String(glassAlpha(look.glass, theme)));
  root.style.setProperty('--blur', `${look.blur}px`);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#07132d');
}

// «Авто»: тема диалогов следует системе.
darkMq.addEventListener?.('change', () => { if (current) applyLook(current); });
