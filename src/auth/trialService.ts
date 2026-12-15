/**
 * ZANA Trial Period Service (Firestore display metadata only)
 *
 * AUTHORITATIVE ENTITLEMENT is D1 via Worker:
 *   - checkSubscription / verifyEntitlementWorker
 *   - GET /api/subscription/status (client: getSubscriptionStatus)
 *
 * Firestore trial fields (trialStartedAt, trialExpiresAt, queriesUsedToday,
 * subscriptionStatus on users/{uid}) are NON-AUTHORITATIVE display metadata
 * for profile/UI compatibility only. They MUST NOT grant or deny backend
 * access to protected features (chat, assessment, study, learning, etc.).
 *
 * initializeTrial still writes trial timestamps for display/profile
 * compatibility when a student first registers.
 *
 * Admin (addmin.official.idg@gmail.com) is NEVER restricted on the backend.
 */

import {
  doc, getDoc, setDoc, updateDoc, serverTimestamp, Timestamp
} from 'firebase/firestore'
import { getFirestoreDb } from '../services/firebase.ts'
import { ADMIN_EMAIL } from '../auth/roles.ts'

export const TRIAL_DAYS = 3
export const TRIAL_DAILY_LIMIT_AFTER = 2  // queries/day after trial ends

export type SubscriptionStatus =
  | 'trial_active'       // within 3 days
  | 'trial_expired'      // trial ended, no subscription
  | 'subscribed'         // paid subscriber
  | 'admin'              // unlimited, never restricted

export interface TrialInfo {
  status: SubscriptionStatus
  trialStartedAt: Date | null
  trialExpiresAt: Date | null
  daysRemaining: number         // 0 if expired
  hoursRemaining: number        // for last-day display
  isExpired: boolean
  queriesUsedToday: number
  dailyLimitAfterTrial: number
  canQuery: boolean             // false when trial expired + limit reached
}

/**
 * Initialize trial when student first registers.
 * Called once from createUserDocumentIfMissing.
 */
export async function initializeTrial(
  uid: string,
  email: string
): Promise<void> {
  const db = getFirestoreDb()
  if (!db || !uid) return

  // Admin is never on trial
  if (email?.toLowerCase() === ADMIN_EMAIL.toLowerCase()) return

  const userRef = doc(db, 'users', uid)
  const snap = await getDoc(userRef)

  const isPhone = Boolean(email && !email.includes('@'))
  const emailPayload = email
    ? isPhone
      ? { phoneNumber: email }
      : { email }
    : {}

  // Only set trial dates if not already initialized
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
    queriesResetDate: now.toISOString().split('T')[0],  // 'YYYY-MM-DD'
    updatedAt: serverTimestamp(),
  }

  await updateDoc(userRef, trialData).catch(async () => {
    // If updateDoc fails (doc might not exist yet), try setDoc merge
    await setDoc(userRef, trialData, { merge: true })
  })
}

/**
 * Get current trial/subscription status for a student from Firestore.
 *
 * DISPLAY / PROFILE ONLY. Do not use canQuery or status from this function
 * to gate protected features. Use getSubscriptionStatus (D1) instead.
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

  // Admin: unlimited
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

    // Parse trial dates
    const trialStartedAt = data.trialStartedAt instanceof Timestamp
      ? data.trialStartedAt.toDate()
      : data.trialStartedAt ? new Date(data.trialStartedAt) : null

    const trialExpiresAt = data.trialExpiresAt instanceof Timestamp
      ? data.trialExpiresAt.toDate()
      : data.trialExpiresAt ? new Date(data.trialExpiresAt) : null

    // Check subscription status
    const dbStatus = data.subscriptionStatus as SubscriptionStatus || 'trial_active'
    if (dbStatus === 'subscribed') {
      return { ...defaultInfo, status: 'subscribed', daysRemaining: 999 }
    }

    // Check if trial is still active
    const isExpired = trialExpiresAt ? now > trialExpiresAt : false
    const msRemaining = trialExpiresAt ? Math.max(0, trialExpiresAt.getTime() - now.getTime()) : 0
    const hoursRemaining = Math.floor(msRemaining / (1000 * 60 * 60))
    const daysRemaining = Math.floor(msRemaining / (1000 * 60 * 60 * 24))

    // Reset daily query counter if new day
    let queriesUsedToday = data.queriesUsedToday || 0
    if (data.queriesResetDate !== today) {
      // New day — reset counter in background
      updateDoc(doc(db, 'users', uid), {
        queriesUsedToday: 0,
        queriesResetDate: today,
      }).catch(() => {})
      queriesUsedToday = 0
    }

    const status: SubscriptionStatus = isExpired ? 'trial_expired' : 'trial_active'

    // Can query: trial active = yes; trial expired = only if under daily limit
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
 * @deprecated Non-gating no-op.
 *
 * Previously incremented Firestore queriesUsedToday for client-side display.
 * Access control is enforced exclusively by D1 (Worker checkSubscription /
 * verifyEntitlementWorker and /api/subscription/status). There are no remaining
 * production callers that use this as an access-control mechanism.
 *
 * Retained as a deprecated stub for interface compatibility; does not write
 * to Firestore and does not affect entitlement.
 */
export async function incrementQueryCount(_uid: string): Promise<void> {
  // Intentionally a no-op. Do not use for access control.
}

/**
 * Kurdish trial status label for UI display.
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
