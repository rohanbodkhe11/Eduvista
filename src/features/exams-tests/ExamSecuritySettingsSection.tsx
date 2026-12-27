import { useState } from 'react';
import { ChevronDown, ChevronUp, Info, ShieldCheck } from 'lucide-react';
import type { ExamSecuritySettings } from '../../types/erp';

interface Props {
  value: ExamSecuritySettings;
  onChange: (next: ExamSecuritySettings) => void;
  resultsReleaseMode?: 'immediately' | 'after_end_time' | 'manual';
  onResultsReleaseChange?: (mode: 'immediately' | 'after_end_time' | 'manual') => void;
  defaultOpen?: boolean;
  compact?: boolean;
}

export function ExamSecuritySettingsSection({
  value,
  onChange,
  resultsReleaseMode,
  onResultsReleaseChange,
  defaultOpen = true,
  compact = false,
}: Props) {
  const [open, setOpen] = useState(defaultOpen);

  const toggle = (key: keyof ExamSecuritySettings, checked: boolean) => {
    if (key === 'strict_mode') {
      if (!checked) {
        onChange({ ...value, strict_mode: false, require_fullscreen: false });
      } else {
        onChange({
          ...value,
          strict_mode: true,
          require_fullscreen: true,
          auto_submit_on_max_warnings: true,
          disable_copy_paste: true,
          disable_context_menu: true,
          enable_watermark: true,
          enable_activity_monitoring: true,
        });
      }
      return;
    }
    onChange({ ...value, [key]: checked });
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/70 overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-100/70 transition-colors"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${value.strict_mode ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-200 text-slate-600'}`}>
            <ShieldCheck className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-900">Strict Exam Security</div>
            <div className="text-xs text-slate-500 truncate">
              {value.strict_mode
                ? `Enabled • Max ${value.max_tab_warnings} warnings${value.require_fullscreen ? ' • Fullscreen required' : ''}`
                : 'Disabled (standard exam mode)'}
            </div>
          </div>
        </div>
        {open ? <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" /> : <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />}
      </button>

      {open && (
        <div className={`border-t border-slate-200 bg-white ${compact ? 'p-3 space-y-3' : 'p-4 space-y-4'}`}>
          <label className="flex items-start gap-3 p-3 rounded-lg border border-indigo-100 bg-indigo-50/50 cursor-pointer">
            <input
              type="checkbox"
              checked={value.strict_mode}
              onChange={(e) => toggle('strict_mode', e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-indigo-600"
            />
            <div>
              <div className="text-sm font-semibold text-slate-900">Enable Strict Exam Mode</div>
              <div className="text-xs text-slate-600">
                Requires students to accept all 10 examination rules before starting and activates monitoring controls.
              </div>
            </div>
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="flex items-start gap-2.5 p-2.5 rounded-lg border border-slate-200 cursor-pointer hover:border-slate-300">
              <input
                type="checkbox"
                checked={value.require_fullscreen}
                disabled={!value.strict_mode}
                onChange={(e) => toggle('require_fullscreen', e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-indigo-600"
              />
              <div>
                <div className="text-xs font-semibold text-slate-800">Require Fullscreen</div>
                <div className="text-[11px] text-slate-500">Prompts fullscreen before & during the exam.</div>
              </div>
            </label>

            <label className="flex items-start gap-2.5 p-2.5 rounded-lg border border-slate-200 cursor-pointer hover:border-slate-300">
              <input
                type="checkbox"
                checked={value.auto_submit_on_max_warnings}
                disabled={!value.strict_mode}
                onChange={(e) => toggle('auto_submit_on_max_warnings', e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-indigo-600"
              />
              <div>
                <div className="text-xs font-semibold text-slate-800">Auto-Submit After Max Warnings</div>
                <div className="text-[11px] text-slate-500">Saves responses first, then submits automatically.</div>
              </div>
            </label>

            <label className="flex items-start gap-2.5 p-2.5 rounded-lg border border-slate-200 cursor-pointer hover:border-slate-300">
              <input
                type="checkbox"
                checked={value.disable_copy_paste}
                onChange={(e) => toggle('disable_copy_paste', e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-indigo-600"
              />
              <div>
                <div className="text-xs font-semibold text-slate-800">Disable Copy / Cut / Paste</div>
                <div className="text-[11px] text-slate-500">Blocks clipboard actions & print shortcuts.</div>
              </div>
            </label>

            <label className="flex items-start gap-2.5 p-2.5 rounded-lg border border-slate-200 cursor-pointer hover:border-slate-300">
              <input
                type="checkbox"
                checked={value.disable_context_menu}
                onChange={(e) => toggle('disable_context_menu', e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-indigo-600"
              />
              <div>
                <div className="text-xs font-semibold text-slate-800">Disable Right-Click Menu</div>
                <div className="text-[11px] text-slate-500">Prevents context menu and image/text dragging.</div>
              </div>
            </label>

            <label className="flex items-start gap-2.5 p-2.5 rounded-lg border border-slate-200 cursor-pointer hover:border-slate-300">
              <input
                type="checkbox"
                checked={value.enable_watermark}
                onChange={(e) => toggle('enable_watermark', e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-indigo-600"
              />
              <div>
                <div className="text-xs font-semibold text-slate-800">Enable Student Watermark</div>
                <div className="text-[11px] text-slate-500">Subtle student ID & exam title overlay deterrent.</div>
              </div>
            </label>

            <label className="flex items-start gap-2.5 p-2.5 rounded-lg border border-slate-200 cursor-pointer hover:border-slate-300">
              <input
                type="checkbox"
                checked={value.enable_activity_monitoring}
                onChange={(e) => toggle('enable_activity_monitoring', e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-indigo-600"
              />
              <div>
                <div className="text-xs font-semibold text-slate-800">Enable Activity Monitoring</div>
                <div className="text-[11px] text-slate-500">Logs tab switches, fullscreen exits & attempts server-side.</div>
              </div>
            </label>
            <label className="flex items-start gap-2.5 p-2.5 rounded-lg border border-slate-200 cursor-pointer hover:border-slate-300 sm:col-span-2">
              <input
                type="checkbox"
                checked={Boolean(value.allow_mobile_auto_submit)}
                disabled={!value.strict_mode || !value.auto_submit_on_max_warnings}
                onChange={(e) => toggle('allow_mobile_auto_submit', e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-indigo-600"
              />
              <div>
                <div className="text-xs font-semibold text-slate-800">Allow Auto-Submit on Mobile Browser Warnings</div>
                <div className="text-[11px] text-slate-500">
                  Off by default so unreliable mobile browser signals (notifications, keyboard focus, rotation) only warn &amp; log for faculty review instead of auto-submitting. Verified native Android APK violations still follow your main warning policy.
                </div>
              </div>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Max Tab-Switch Warnings</label>
              <input
                type="number"
                min={1}
                max={20}
                value={value.max_tab_warnings}
                onChange={(e) =>
                  onChange({
                    ...value,
                    max_tab_warnings: Math.min(20, Math.max(1, Number(e.target.value || 1))),
                  })
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
              />
              <p className="text-[11px] text-slate-500 mt-1">Default is 3 warnings before limit is reached.</p>
            </div>

            {resultsReleaseMode && onResultsReleaseChange && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Results & Answer Key Release</label>
                <select
                  value={resultsReleaseMode}
                  onChange={(e) => onResultsReleaseChange(e.target.value as 'immediately' | 'after_end_time' | 'manual')}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:border-indigo-500 focus:outline-none"
                >
                  <option value="after_end_time">Later (After Exam End Time)</option>
                  <option value="manual">Manual Release by Owner</option>
                  <option value="immediately">Immediately After Submission</option>
                </select>
                <p className="text-[11px] text-slate-500 mt-1">Answer keys remain locked on the server until released.</p>
              </div>
            )}
          </div>

          <div className="flex items-start gap-2 rounded-lg bg-slate-50 border border-slate-200 p-2.5 text-[11px] text-slate-600">
            <Info className="w-3.5 h-3.5 text-slate-500 mt-0.5 shrink-0" />
            <span>
              Desktop browsers monitor fullscreen, focus, and clipboard actions. Mobile browsers (Android Chrome, iOS/iPad Safari) cannot block OS-level screenshots or screen recording; hardware screenshot blocking requires the native Android APK with FLAG_SECURE enabled.
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
