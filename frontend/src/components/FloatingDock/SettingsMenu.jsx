import React, { useContext, useState, useRef, useEffect } from 'react';
import { Settings, Check } from 'lucide-react';
import { ThemeContext } from '../ThemeProvider/ThemeProvider';
import TextSizeControl from '../TextSize/TextSizeControl';
import { useTextScale } from '../../lib/textScale';

/**
 * Top-bar Settings popover consolidating global preferences
 * (Display Zoom and Theme) behind a single clean gear button.
 */
const SettingsMenu = () => {
  const { themeName, setThemeName, themeIds, themes } = useContext(ThemeContext);
  const { percent } = useTextScale();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className={`p-2 rounded-xl transition-all duration-200 flex items-center justify-center ${
          open
            ? 'bg-brand/10 text-brand'
            : 'text-content-muted hover:text-brand hover:bg-surface-inset/60'
        }`}
        title="App settings"
        aria-label="App settings"
        aria-expanded={open}
      >
        <Settings className="w-4 h-4" />
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-2 z-50 w-60 rounded-xl border border-brd/60 bg-surface-overlay/95 backdrop-blur-xl shadow-xl overflow-hidden animate-fade-in">
          <div className="px-3 py-2 border-b border-brd/40 flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-content-muted">Settings</span>
          </div>

          {/* Display zoom */}
          <div className="px-3 py-2.5 border-b border-brd/40 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-content-secondary">Display zoom</span>
              <TextSizeControl label={false} />
            </div>
            {percent !== 100 && (
              <p className="text-[10px] text-content-muted">
                Click {percent}% to reset to default.
              </p>
            )}
          </div>

          {/* Theme */}
          <div className="py-1">
            <div className="px-3 py-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-content-muted">Theme</span>
            </div>
            {themeIds.map((id) => {
              const t = themes[id];
              const isActive = id === themeName;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setThemeName(id)}
                  className={`w-full flex items-center gap-2.5 px-3 py-1.5 text-left text-xs transition-colors ${
                    isActive
                      ? 'bg-brand/10 text-brand font-semibold'
                      : 'text-content hover:bg-surface-inset/60'
                  }`}
                >
                  <div className="flex items-center gap-0.5 flex-shrink-0">
                    <span
                      className="w-3 h-3 rounded-full border border-brd/40 shadow-sm"
                      style={{ backgroundColor: t.swatch.bg }}
                    />
                    <span
                      className="w-3 h-3 rounded-full border border-brd/40 shadow-sm -ml-1"
                      style={{ backgroundColor: t.swatch.accent }}
                    />
                    <span
                      className="w-3 h-3 rounded-full border border-brd/40 shadow-sm -ml-1"
                      style={{ backgroundColor: t.swatch.text }}
                    />
                  </div>
                  <span className="flex-1 truncate">{t.label}</span>
                  {isActive && <Check className="w-3.5 h-3.5 flex-shrink-0 text-brand" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export default SettingsMenu;
