/**
 * Client-side referral code persistence across registration & login flows.
 */

const REFERRAL_STORAGE_KEY = "zana_pending_referral_code";

export function extractReferralCodeFromUrl(pathname: string, search: string): string | null {
  const pathMatch = pathname.match(/^\/r\/([A-Za-z0-9_-]{4,24})\/?$/i);
  if (pathMatch && pathMatch[1]) {
    return pathMatch[1].trim().toUpperCase();
  }
  if (search) {
    const params = new URLSearchParams(search);
    const ref = params.get("ref");
    if (ref && /^[A-Za-z0-9_-]{4,24}$/.test(ref.trim())) {
      return ref.trim().toUpperCase();
    }
  }
  return null;
}

export function savePendingReferralCode(code: string): void {
  if (typeof window === "undefined") return;
  const normalized = code.trim().toUpperCase();
  if (/^[A-Z0-9_-]{4,24}$/.test(normalized)) {
    try {
      window.localStorage.setItem(REFERRAL_STORAGE_KEY, normalized);
    } catch {
      // ignore storage quota errors
    }
  }
}

export function getPendingReferralCode(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(REFERRAL_STORAGE_KEY);
    if (raw && /^[A-Z0-9_-]{4,24}$/.test(raw.trim().toUpperCase())) {
      return raw.trim().toUpperCase();
    }
  } catch {
    // ignore
  }
  return null;
}

export function clearPendingReferralCode(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(REFERRAL_STORAGE_KEY);
  } catch {
    // ignore
  }
}
