/**
 * Typed access to `Constants.expoConfig.extra` (CONTRACTS §2.24).
 *
 * This is the ONLY place `extra` is cast — and only to `AppExtra`, never to a loose type. Everything
 * else reads `getAppExtra().<key>`. Keys are populated by `app.config.js` from `EXPO_PUBLIC_*` env
 * vars; a key that is unset there arrives as `''` or `undefined`, so callers that need a fallback
 * chain use `||` (an empty string must never win — see `getDevPin()` in lib/devFlags.ts).
 */
import * as Application from 'expo-application';
import Constants from 'expo-constants';

export type AppExtra = {
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  apiBaseUrl?: string;
  googleMapsApiKey?: string;
  sentryDsn?: string;
  devPanelPin?: string;
  supportPhone?: string;
  supportEmail?: string;
  /** 'local' | 'development' | 'preview' | 'production' */
  buildProfile?: string;
  savedMethodsEnabled?: string;
  eas?: { projectId?: string };
};

export type BuildProfile = 'local' | 'development' | 'preview' | 'production';

/** `(Constants.expoConfig?.extra ?? {}) as AppExtra` — the single cast. Always returns an object. */
export function getAppExtra(): AppExtra {
  return (Constants.expoConfig?.extra ?? {}) as AppExtra;
}

/** expo-application reads are null on web and can throw in odd runtimes — never let a version string crash a screen. */
function safeNative(read: () => string | null | undefined): string | null {
  try {
    return read() ?? null;
  } catch {
    return null;
  }
}

/**
 * The version and build number shown on the Support screen and the profile footer.
 *
 * The build number is read from the installed binary first. Play builds get their versionCode from
 * EAS (`appVersionSource: remote`), so `android.versionCode` in app.config.js is not the number on
 * the phone (it has drifted between 7 and 12). The config values are used only where the binary
 * cannot say: Expo Go (which reports its own version), web, or an odd runtime. Falls back to '—'.
 */
export function getAppVersion(): { version: string; build: string } {
  const cfg = Constants.expoConfig;
  const inExpoGo = Constants.executionEnvironment === 'storeClient';
  const nativeVersion = inExpoGo ? null : safeNative(() => Application.nativeApplicationVersion);
  const nativeBuild = inExpoGo ? null : safeNative(() => Application.nativeBuildVersion);
  const configBuild = cfg?.android?.versionCode;
  const version = nativeVersion ?? cfg?.version ?? '—';
  const build = nativeBuild ?? (configBuild != null ? String(configBuild) : '—');
  return { version, build };
}

/**
 * The installed binary's build number (Android versionCode). EAS assigns it (`appVersionSource: remote`), so it is
 * read from the binary, never from app.config. `null` on web, in Expo Go or when unknown.
 */
export function getNativeBuildNumber(): number | null {
  const raw = safeNative(() => Application.nativeBuildVersion);
  const n = raw == null ? NaN : Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Normalised from `extra.buildProfile`; anything unknown (including unset) → 'local'. */
export function getBuildProfile(): BuildProfile {
  const raw = getAppExtra().buildProfile;
  switch (raw) {
    case 'development':
    case 'preview':
    case 'production':
      return raw;
    default:
      return 'local';
  }
}
