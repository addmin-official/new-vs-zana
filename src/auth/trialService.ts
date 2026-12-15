/**
 * ZANA Trial Period Service — Firestore display metadata only
 *
 * AUTHORITATIVE ENTITLEMENT: Cloudflare D1 `subscriptions` table, enforced by
 * Worker `checkSubscription` / `verifyEntitlementWorker` and client
 * `getSubscriptionStatus` → GET /api/subscription/status.
 *
 * Firestore fields written here (subscriptionStatus, trialStartedAt,
 * trialExpiresAt, queriesUsedToday) are NON-AUTHORITATIVE display/profile
 * metadata for compatibility with existing profile documents and local UI
 * helpers. They MUST NOT grant or deny protected feature access.
 *
 * New students still get trial timestamps written on first profile creation
 * for display continuity; gating decisions always use D1.
 */

import {
  doc, getDoc, setDoc, updateDoc, serverTimestamp, Timestamp
} from 'firebase/firestore'
import { getFirestoreDb } from '../services/firebase.ts'
import { ADMIN_EMAIL } from '../auth/roles.ts'

export const TRIAL_DAYS = 3
/** Historical constant; post-trial access is controlled by D1 entitlement, not this limit. */
export const TRIAL_DAILY_LIMIT_AFTER = 2

export type SubscriptionStatus =
  | 'trial_active'       // within 3 days (Firestore display only)
  | 'trial_expired'      // trial ended, no subscription (Firestore display only)
  | 'subscribed'         // paid subscriber (Firestore display only)
  | 'admin'              // unlimited, never restricted

export interface TrialInfo {
  status: SubscriptionStatus
  trialStartedAt: Date | null
  trialExpiresAt: Date | null
  daysRemaining: number
  hoursRemaining: number
  isExpired: boolean
  queriesUsedToday: number
  dailyLimitAfterTrial: number
  /**
   * @deprecated Do not use for access control. Protected features must use
   * D1-backed `getSubscriptionStatus` / Worker `verifyEntitlementWorker`.
   * Retained for display compatibility only.
   */
  canQuery: boolean
}

/**
 * Initialize Firestore trial timestamps when a student first registers.
 * Called from userProfileService after profile creation.
 *
 * Does NOT authorize API access — D1 subscription rows are created by Worker
 * registration/trial routes.
 */
export async function initializeTrial(
  uid: string,
  email: string
): Promise<void> {
  const db = getFirestoreDb()
  if (!db || !uid) return

  if (email?.toLowerCase() === ADMIN_EMAIL.toLowerCase()) return

  const userRef = doc(db, 'users', uid)
  const snap = await getDoc(userRef)

  const isPhone = Boolean(email && !email.includes('@'))
  const emailPayload = email
    ? isPhone
      ? { phoneNumber: email }
      : { email }
    : {}

  if (snap.exists() && snap.data().trialStartedAt) {
    if (email && (!snap.data().email && !snap.data().phoneNumber)) {
      await setDoc(userRef, emailPayload, { merge: true }).catch(() => {})
    }
    return
  }

  const now = new Date()
  const expiresAt = new Date(now.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000)

  const trialData = {
    ...emailPayload,
    subscriptionStatus: 'trial_active',
    trialStartedAt: Timestamp.fromDate(now),
    trialExpiresAt: Timestamp.fromDate(expiresAt),
    queriesUsedToday: 0,
    queriesResetDate: now.toISOString().split('T')[0],
    updatedAt: serverTimestamp(),
  }

  await updateDoc(userRef, trialData).catch(async () => {
    await setDoc(userRef, trialData, { merge: true })
  })
}

/**
 * Read Firestore trial display metadata for a student.
 *
 * NOT authoritative for entitlement. Prefer `getSubscriptionStatus` from
 * `subscriptionService.ts` (D1) for any access or paywall decision.
 */
export async function getTrialInfo(
  uid: string,
  email?: string
): Promise<TrialInfo> {
  const defaultInfo: TrialInfo = {
    status: 'trial_active',
    trialStartedAt: null,
    trialExpiresAt: null,
    daysRemaining: TRIAL_DAYS,
    hoursRemaining: TRIAL_DAYS * 24,
    isExpired: false,
    queriesUsedToday: 0,
    dailyLimitAfterTrial: TRIAL_DAILY_LIMIT_AFTER,
    canQuery: true,
  }

  if (email?.toLowerCase() === ADMIN_EMAIL.toLowerCase()) {
    return { ...defaultInfo, status: 'admin', daysRemaining: 999 }
  }

  const db = getFirestoreDb()
  if (!db || !uid) return defaultInfo

  try {
    const snap = await getDoc(doc(db, 'users', uid))
    if (!snap.exists()) return defaultInfo

    const data = snap.data()
    const now = new Date()
    const today = now.toISOString().split('T')[0]

    const trialStartedAt = data.trialStartedAt instanceof Timestamp
      ? data.trialStartedAt.toDate()
      : data.trialStartedAt ? new Date(data.trialStartedAt) : null

    const trialExpiresAt = data.trialExpiresAt instanceof Timestamp
      ? data.trialExpiresAt.toDate()
      : data.trialExpiresAt ? new Date(data.trialExpiresAt) : null

    const dbStatus = data.subscriptionStatus as SubscriptionStatus || 'trial_active'
    if (dbStatus === 'subscribed') {
      return { ...defaultInfo, status: 'subscribed', daysRemaining: 999 }
    }

    const isExpired = trialExpiresAt ? now > trialExpiresAt : false
    const msRemaining = trialExpiresAt ? Math.max(0, trialExpiresAt.getTime() - now.getTime()) : 0
    const hoursRemaining = Math.floor(msRemaining / (1000 * 60 * 60))
    const daysRemaining = Math.floor(msRemaining / (1000 * 60 * 60 * 24))

    let queriesUsedToday = data.queriesUsedToday || 0
    if (data.queriesResetDate !== today) {
      updateDoc(doc(db, 'users', uid), {
        queriesUsedToday: 0,
        queriesResetDate: today,
      }).catch(() => {})
      queriesUsedToday = 0
    }

    const status: SubscriptionStatus = isExpired ? 'trial_expired' : 'trial_active'

    // Display-only field; must not be used for protected-route access control.
    const canQuery = !isExpired ||
      queriesUsedToday < TRIAL_DAILY_LIMIT_AFTER

    return {
      status,
      trialStartedAt,
      trialExpiresAt,
      daysRemaining,
      hoursRemaining,
      isExpired,
      queriesUsedToday,
      dailyLimitAfterTrial: TRIAL_DAILY_LIMIT_AFTER,
      canQuery,
    }
  } catch (err) {
    console.warn('[TrialService]', err)
    return defaultInfo
  }
}

/**
 * @deprecated Non-gating no-op for compatibility.
 *
 * Historical helper that incremented Firestore queriesUsedToday. It is not
 * used for Worker or AppShell entitlement (D1 is authoritative). Retained so
 * any residual dynamic imports do not throw; performs no access-control side
 * effects required for feature unlock.
 */
export async function incrementQueryCount(_uid: string): Promise<void> {
  // Intentionally empty: D1 entitlement does not use Firestore query counters.
  return
}

/**
 * Kurdish trial status label for UI display (Firestore metadata only).
 */
export function getTrialStatusLabel(info: TrialInfo): string {
  if (info.status === 'admin') return 'بەڕێوەبەر — بێ سنور'
  if (info.status === 'subscribed') return 'بەکارهێنەری سەرجەم'
  if (!info.isExpired) {
    if (info.daysRemaining === 0) {
      return `ئەمڕۆ کۆتا ڕۆژی تاقیکردنەوەیە — ${info.hoursRemaining} کاتژمێر ماوە`
    }
    return `${info.daysRemaining} ڕۆژی تاقیکردنەوەی خۆڕای ماوە`
  }
  return `کاتی تاقیکردنەوە تەواو بوو — ${info.queriesUsedToday}/${info.dailyLimitAfterTrial} پرسیاری ئەمڕۆ`
}
