import {
  THEME_LABELS,
  type FontFamily,
  type ReaderSettings,
  type ReaderTheme,
  type ReadingWidth,
} from '../lib/theme';

interface TypographyPopoverProps {
  settings: ReaderSettings;
  onChange: (next: ReaderSettings) => void;
}

const THEMES: ReaderTheme[] = ['light', 'sepia', 'dark', 'black'];
const WIDTHS: Array<{ value: ReadingWidth; label: string }> = [
  { value: '60ch', label: '紧凑' },
  { value: '68ch', label: '标准' },
  { value: '82ch', label: '宽屏' },
];
const FONTS: Array<{ value: FontFamily; label: string }> = [
  { value: 'sans', label: '无衬线' },
  { value: 'serif', label: '衬线' },
  { value: 'mono', label: '等宽' },
];

export function TypographyPopover({ settings, onChange }: TypographyPopoverProps) {
  return (
    <div className="w-72 space-y-4 rounded-2xl border border-slate-300/60 bg-white p-4 text-xs text-slate-800 shadow-lg">
      <div>
        <div className="mb-1.5 font-semibold text-slate-600">阅读主题</div>
        <div className="grid grid-cols-2 gap-1.5">
          {THEMES.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => onChange({ ...settings, theme: t })}
              className={`rounded-lg border px-2.5 py-1.5 font-medium transition ${
                settings.theme === t
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                  : 'border-slate-200 hover:bg-slate-50'
              }`}
            >
              {THEME_LABELS[t]}
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className="mb-1 flex justify-between font-semibold text-slate-600">
          <span>字号</span>
          <span>{settings.fontSize}px</span>
        </div>
        <input
          type="range"
          min={14}
          max={22}
          step={1}
          value={settings.fontSize}
          onChange={(e) => onChange({ ...settings, fontSize: Number(e.target.value) })}
          className="w-full accent-indigo-600"
        />
      </div>

      <div>
        <div className="mb-1 flex justify-between font-semibold text-slate-600">
          <span>行高</span>
          <span>{settings.lineHeight.toFixed(1)}</span>
        </div>
        <input
          type="range"
          min={1.5}
          max={2.0}
          step={0.1}
          value={settings.lineHeight}
          onChange={(e) => onChange({ ...settings, lineHeight: Number(e.target.value) })}
          className="w-full accent-indigo-600"
        />
      </div>

      <div>
        <div className="mb-1.5 font-semibold text-slate-600">版心宽度</div>
        <div className="grid grid-cols-3 gap-1.5">
          {WIDTHS.map((w) => (
            <button
              key={w.value}
              type="button"
              onClick={() => onChange({ ...settings, width: w.value })}
              className={`rounded-lg border py-1 font-medium ${
                settings.width === w.value
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                  : 'border-slate-200 hover:bg-slate-50'
              }`}
            >
              {w.label}
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className="mb-1.5 font-semibold text-slate-600">字体</div>
        <div className="grid grid-cols-3 gap-1.5">
          {FONTS.map((f) => (
            <button
              key={f.value}
              type="button"
              onClick={() => onChange({ ...settings, fontFamily: f.value })}
              className={`rounded-lg border py-1 font-medium ${
                settings.fontFamily === f.value
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                  : 'border-slate-200 hover:bg-slate-50'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
