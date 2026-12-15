/**
 * ZANA Trial Metadata Bootstrap
 *
 * D1 is the sole authority for subscription and trial entitlement decisions.
 * Firestore retains only original trial timestamps for non-authoritative display use.
 */
import { doc, getDoc, setDoc, updateDoc, serverTimestamp, Timestamp } from 'firebase/firestore'
import { getFirestoreDb } from '../services/firebase.ts'
import { ADMIN_EMAIL } from '../auth/roles.ts'

export const TRIAL_DAYS = 3

/** Initialize display-only trial timestamps when a student first registers. */
export async function initializeTrial(uid: string, email: string): Promise<void> {
  const db = getFirestoreDb()
  if (!db || !uid) return
  if (email?.toLowerCase() === ADMIN_EMAIL.toLowerCase()) return

  const userRef = doc(db, 'users', uid)
  const snap = await getDoc(userRef)
  const isPhone = Boolean(email && !email.includes('@'))
  const emailPayload = email ? (isPhone ? { phoneNumber: email } : { email }) : {}

  if (snap.exists() && snap.data().trialStartedAt) {
    if (email && (!snap.data().email && !snap.data().phoneNumber)) {
      await setDoc(userRef, emailPayload, { merge: true }).catch(() => {})
    }
    return
  }

  const now = new Date()
  const expiresAt = new Date(now.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000)
  const trialMetadata = {
    ...emailPayload,
    trialStartedAt: Timestamp.fromDate(now),
    trialExpiresAt: Timestamp.fromDate(expiresAt),
    updatedAt: serverTimestamp(),
  }

  await updateDoc(userRef, trialMetadata).catch(async () => {
    await setDoc(userRef, trialMetadata, { merge: true })
  })
}
