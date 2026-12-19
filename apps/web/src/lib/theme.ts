export type ReaderTheme = 'light' | 'sepia' | 'dark' | 'black';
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

export const DEFAULT_SETTINGS: ReaderSettings = {
  theme: 'light',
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
    return {
      theme: parsed.theme && ['light', 'sepia', 'dark', 'black'].includes(parsed.theme) ? parsed.theme : 'light',
      fontSize: typeof parsed.fontSize === 'number' ? Math.min(22, Math.max(14, parsed.fontSize)) : 16,
      lineHeight: typeof parsed.lineHeight === 'number' ? Math.min(2.0, Math.max(1.5, parsed.lineHeight)) : 1.75,
      width: parsed.width && ['60ch', '68ch', '82ch'].includes(parsed.width) ? parsed.width : '68ch',
      fontFamily: parsed.fontFamily && ['sans', 'serif', 'mono'].includes(parsed.fontFamily) ? parsed.fontFamily : 'sans',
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
}

export function isDarkTheme(theme: ReaderTheme): boolean {
  return theme === 'dark' || theme === 'black';
}

export const THEME_LABELS: Record<ReaderTheme, string> = {
  light: '纯净白',
  sepia: '护眼纸张',
  dark: '深灰暗黑',
  black: 'OLED 纯黑',
};

export const FONT_STACKS: Record<FontFamily, string> = {
  sans: 'system-ui, -apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  serif: 'Georgia, "Noto Serif SC", "Source Han Serif SC", "Songti SC", serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
};
