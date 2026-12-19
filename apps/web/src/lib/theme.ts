export type ReaderTheme =
  | 'soft-bili'
  | 'bili-pink'
  | 'acfun-coral'
  | 'night'
  | 'sepia'
  | 'black';
export type FontFamily = 'sans' | 'serif' | 'mono';
export type ReadingWidth = '60ch' | '68ch' | '82ch';

export interface ReaderSettings {
  theme: ReaderTheme;
  fontSize: number;
  lineHeight: number;
  width: ReadingWidth;
  fontFamily: FontFamily;
}

const STORAGE_KEY = 'cloud-reader:settings:v1';

export const ALL_THEMES: ReaderTheme[] = [
  'soft-bili',
  'bili-pink',
  'acfun-coral',
  'night',
  'sepia',
  'black',
];

export const DEFAULT_SETTINGS: ReaderSettings = {
  theme: 'soft-bili',
  fontSize: 16,
  lineHeight: 1.75,
  width: '68ch',
  fontFamily: 'sans',
};

export function loadReaderSettings(): ReaderSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<ReaderSettings>;
    const theme =
      parsed.theme && ALL_THEMES.includes(parsed.theme)
        ? parsed.theme
        : DEFAULT_SETTINGS.theme;
    return {
      theme,
      fontSize:
        typeof parsed.fontSize === 'number'
          ? Math.min(22, Math.max(14, parsed.fontSize))
          : 16,
      lineHeight:
        typeof parsed.lineHeight === 'number'
          ? Math.min(2.0, Math.max(1.5, parsed.lineHeight))
          : 1.75,
      width:
        parsed.width && ['60ch', '68ch', '82ch'].includes(parsed.width)
          ? parsed.width
          : '68ch',
      fontFamily:
        parsed.fontFamily && ['sans', 'serif', 'mono'].includes(parsed.fontFamily)
          ? parsed.fontFamily
          : 'sans',
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveReaderSettings(settings: ReaderSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
  applyThemeToDocument(settings.theme);
}

export function applyThemeToDocument(theme: ReaderTheme): void {
  const root = document.documentElement;
  ALL_THEMES.forEach((t) => root.classList.remove(`theme-${t}`));
  root.classList.add(`theme-${theme}`);
  root.classList.toggle('dark', isDarkTheme(theme));
}

export function isDarkTheme(theme: ReaderTheme): boolean {
  return theme === 'night' || theme === 'black';
}

export const THEME_LABELS: Record<ReaderTheme, string> = {
  'soft-bili': '轻粉蓝（默认）',
  'bili-pink': 'B站晴空粉',
  'acfun-coral': 'A站元气橘红',
  night: '夜幕放映',
  sepia: '护眼纸张',
  black: 'OLED 纯黑',
};

export const THEME_SWATCHES: Record<ReaderTheme, { primary: string; accent: string; bg: string }> = {
  'soft-bili': { primary: '#e86b8b', accent: '#23ade5', bg: '#f7f9fc' },
  'bili-pink': { primary: '#fb7299', accent: '#00aeec', bg: '#f6f7f8' },
  'acfun-coral': { primary: '#fd4c5d', accent: '#e86f1c', bg: '#faf7f5' },
  night: { primary: '#fb7299', accent: '#38bdf8', bg: '#111319' },
  sepia: { primary: '#a65e32', accent: '#7a6652', bg: '#f6efe2' },
  black: { primary: '#60a5fa', accent: '#93c5fd', bg: '#000000' },
};

export const FONT_STACKS: Record<FontFamily, string> = {
  sans: 'system-ui, -apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  serif: 'Georgia, "Noto Serif SC", "Source Han Serif SC", "Songti SC", serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
};
