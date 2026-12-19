import { useEffect, useState } from 'react';
import { useSettingsStore } from '../stores/useSettingsStore';

export function PlayTimeReminderBanner() {
  const min = useSettingsStore((s) => s.playTimeReminderMin);
  const startedAt = useSettingsStore((s) => s.sessionStartedAtMs);
  const dismissedAt = useSettingsStore((s) => s.reminderDismissedAtMs);
  const dismiss = useSettingsStore((s) => s.dismissReminder);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (min === 0) return;
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [min]);

  if (min === 0) return null;
  const elapsedMin = (nowMs - (dismissedAt ?? startedAt)) / 60_000;
  if (elapsedMin < min) return null;

  return (
    <div className="flex items-center justify-between gap-3 border-b border-[#8B5CF6]/40 bg-[#1B1333] px-4 py-2 text-xs text-[#F8FAFC]">
      <span>Friendly reminder: you have been playing for {min}+ mins. Take a short break!</span>
      <button
        type="button"
        onClick={dismiss}
        className="shrink-0 rounded-lg border border-[#8B5CF6]/50 px-2.5 py-1 font-semibold text-[#E879F9]"
      >
        OK
      </button>
    </div>
  );
}
