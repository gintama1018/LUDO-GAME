import { create } from 'zustand';

export type QuickMatchModePref = 'QUICK_2P' | 'QUICK_4P';
export type QuickMatchTierPref = 0 | 100 | 500;

interface SettingsState {
  soundEnabled: boolean;
  vibrationEnabled: boolean;
  playTimeReminderMin: 0 | 30 | 60 | 120;
  lastQuickMode: QuickMatchModePref;
  lastQuickTier: QuickMatchTierPref;
  sessionStartedAtMs: number;
  reminderDismissedAtMs: number | null;
  toggleSound: () => void;
  toggleVibration: () => void;
  setPlayTimeReminderMin: (min: 0 | 30 | 60 | 120) => void;
  setLastQuickSelection: (mode: QuickMatchModePref, tier: QuickMatchTierPref) => void;
  dismissReminder: () => void;
}

const STORAGE_KEY = 'ludo_thunder_settings_v1';

interface PersistedSettings {
  soundEnabled: boolean;
  vibrationEnabled: boolean;
  playTimeReminderMin: 0 | 30 | 60 | 120;
  lastQuickMode: QuickMatchModePref;
  lastQuickTier: QuickMatchTierPref;
}

function loadPersisted(): PersistedSettings {
  const defaults: PersistedSettings = {
    soundEnabled: true,
    vibrationEnabled: true,
    playTimeReminderMin: 60,
    lastQuickMode: 'QUICK_2P',
    lastQuickTier: 100,
  };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PersistedSettings>;
    const min = parsed.playTimeReminderMin;
    const tier = parsed.lastQuickTier;
    return {
      soundEnabled: parsed.soundEnabled ?? defaults.soundEnabled,
      vibrationEnabled: parsed.vibrationEnabled ?? defaults.vibrationEnabled,
      playTimeReminderMin: min === 0 || min === 30 || min === 60 || min === 120 ? min : 60,
      lastQuickMode: parsed.lastQuickMode === 'QUICK_4P' ? 'QUICK_4P' : 'QUICK_2P',
      lastQuickTier: tier === 0 || tier === 100 || tier === 500 ? tier : 100,
    };
  } catch {
    return defaults;
  }
}

function savePersisted(s: PersistedSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // Ignore private-mode storage errors.
  }
}

const initial = loadPersisted();

export const useSettingsStore = create<SettingsState>((set, get) => ({
  soundEnabled: initial.soundEnabled,
  vibrationEnabled: initial.vibrationEnabled,
  playTimeReminderMin: initial.playTimeReminderMin,
  lastQuickMode: initial.lastQuickMode,
  lastQuickTier: initial.lastQuickTier,
  sessionStartedAtMs: Date.now(),
  reminderDismissedAtMs: null,

  toggleSound: () => {
    const next = !get().soundEnabled;
    set({ soundEnabled: next });
    savePersisted({
      soundEnabled: next,
      vibrationEnabled: get().vibrationEnabled,
      playTimeReminderMin: get().playTimeReminderMin,
      lastQuickMode: get().lastQuickMode,
      lastQuickTier: get().lastQuickTier,
    });
  },

  toggleVibration: () => {
    const next = !get().vibrationEnabled;
    set({ vibrationEnabled: next });
    savePersisted({
      soundEnabled: get().soundEnabled,
      vibrationEnabled: next,
      playTimeReminderMin: get().playTimeReminderMin,
      lastQuickMode: get().lastQuickMode,
      lastQuickTier: get().lastQuickTier,
    });
  },

  setPlayTimeReminderMin: (min) => {
    set({ playTimeReminderMin: min, reminderDismissedAtMs: null });
    savePersisted({
      soundEnabled: get().soundEnabled,
      vibrationEnabled: get().vibrationEnabled,
      playTimeReminderMin: min,
      lastQuickMode: get().lastQuickMode,
      lastQuickTier: get().lastQuickTier,
    });
  },

  setLastQuickSelection: (mode, tier) => {
    set({ lastQuickMode: mode, lastQuickTier: tier });
    savePersisted({
      soundEnabled: get().soundEnabled,
      vibrationEnabled: get().vibrationEnabled,
      playTimeReminderMin: get().playTimeReminderMin,
      lastQuickMode: mode,
      lastQuickTier: tier,
    });
  },

  dismissReminder: () => set({ reminderDismissedAtMs: Date.now() }),
}));
