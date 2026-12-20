import {
  ALL_THEMES,
  THEME_LABELS,
  THEME_SWATCHES,
  type FontFamily,
  type ReaderSettings,
  type ReadingWidth,
} from '../lib/theme';

interface TypographyPopoverProps {
  settings: ReaderSettings;
  onChange: (next: ReaderSettings) => void;
}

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
    <div className="cr-card cr-border max-h-[calc(100vh-5rem)] w-72 max-w-[calc(100vw-1.5rem)] space-y-4 overflow-y-auto rounded-2xl border p-4 text-xs shadow-xl">
      <div>
        <div className="cr-muted mb-2 font-semibold">主题风格</div>
        <div className="grid grid-cols-2 gap-1.5">
          {ALL_THEMES.map((t) => {
            const active = settings.theme === t;
            const sw = THEME_SWATCHES[t];
            return (
              <button
                key={t}
                type="button"
                onClick={() => onChange({ ...settings, theme: t })}
                className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 text-left font-medium transition ${
                  active ? 'cr-badge-pin border-transparent' : 'cr-border hover:bg-slate-500/10'
                }`}
                style={active ? { borderColor: sw.primary } : undefined}
              >
                <span className="flex shrink-0 -space-x-1">
                  <span
                    className="h-3 w-3 rounded-full border border-black/10"
                    style={{ backgroundColor: sw.primary }}
                  />
                  <span
                    className="h-3 w-3 rounded-full border border-black/10"
                    style={{ backgroundColor: sw.accent }}
                  />
                </span>
                <span className="truncate">{THEME_LABELS[t]}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <div className="cr-muted mb-1 flex justify-between font-semibold">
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
          className="w-full"
          style={{ accentColor: THEME_SWATCHES[settings.theme].primary }}
        />
      </div>

      <div>
        <div className="cr-muted mb-1 flex justify-between font-semibold">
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
          className="w-full"
          style={{ accentColor: THEME_SWATCHES[settings.theme].primary }}
        />
      </div>

      <div>
        <div className="cr-muted mb-1.5 font-semibold">版心宽度</div>
        <div className="grid grid-cols-3 gap-1.5">
          {WIDTHS.map((w) => {
            const active = settings.width === w.value;
            return (
              <button
                key={w.value}
                type="button"
                onClick={() => onChange({ ...settings, width: w.value })}
                className={`rounded-lg border py-1 font-medium transition ${
                  active ? 'cr-badge-pin border-transparent' : 'cr-border hover:bg-slate-500/10'
                }`}
              >
                {w.label}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <div className="cr-muted mb-1.5 font-semibold">字体</div>
        <div className="grid grid-cols-3 gap-1.5">
          {FONTS.map((f) => {
            const active = settings.fontFamily === f.value;
            return (
              <button
                key={f.value}
                type="button"
                onClick={() => onChange({ ...settings, fontFamily: f.value })}
                className={`rounded-lg border py-1 font-medium transition ${
                  active ? 'cr-badge-pin border-transparent' : 'cr-border hover:bg-slate-500/10'
                }`}
              >
                {f.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
