/**
 * ZANA Teacher Referral Code & Link Utilities
 * - Case-insensitive unique referral codes
 * - Public referral URLs never expose internal teacher or student IDs
 */

const REFERRAL_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // Excludes ambiguous 0/O, 1/I
const REFERRAL_CODE_REGEX = /^[A-Z0-9_-]{4,24}$/;
export const DEFAULT_PUBLIC_ORIGIN = "https://zana.idggov.tech";

/**
 * Normalizes a referral code to uppercase trimmed format.
 * Returns null if invalid.
 */
export function normalizeReferralCode(rawCode: string | null | undefined): string | null {
  if (!rawCode || typeof rawCode !== "string") return null;
  const normalized = rawCode.trim().toUpperCase();
  if (!REFERRAL_CODE_REGEX.test(normalized)) {
    return null;
  }
  return normalized;
}

/**
 * Generates a random 6-character suffix using Web Crypto API.
 */
function randomCodeSuffix(length = 6): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += REFERRAL_ALPHABET[bytes[i] % REFERRAL_ALPHABET.length];
  }
  return out;
}

/**
 * Builds a clean, ASCII-safe prefix from display name if possible, otherwise defaults to "ZANA".
 */
function deriveCodePrefix(displayName: string): string {
  const asciiLetters = (displayName || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 4);
  return asciiLetters.length >= 2 ? asciiLetters : "ZANA";
}

/**
 * Generates a unique case-insensitive referral code verified against the database.
 */
export async function generateUniqueReferralCode(
  displayName: string,
  existsCheck: (normalizedCode: string) => Promise<boolean>,
  maxAttempts = 12
): Promise<string> {
  const prefix = deriveCodePrefix(displayName);
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const candidate = `${prefix}-${randomCodeSuffix(5)}`;
    const taken = await existsCheck(candidate);
    if (!taken) {
      return candidate;
    }
  }
  // Fallback with longer suffix
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const candidate = `ZN-${randomCodeSuffix(8)}`;
    const taken = await existsCheck(candidate);
    if (!taken) {
      return candidate;
    }
  }
  throw new Error("Failed to generate a unique referral code after multiple attempts");
}

/**
 * Builds a public referral URL containing only the public referral code.
 * Never exposes internal teacherId, userId, or studentId.
 */
export function buildReferralLink(referralCode: string, origin?: string): string {
  const safeOrigin = (origin && /^https?:\/\//i.test(origin) ? origin : DEFAULT_PUBLIC_ORIGIN).replace(/\/+$/, "");
  return `${safeOrigin}/r/${encodeURIComponent(referralCode)}`;
}
