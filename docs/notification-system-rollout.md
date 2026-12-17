# ZANA Engagement & Intelligent Notification System

## Scope

This change adds an opt-in browser push channel alongside ZANA's existing in-app notification system.

- Browser push uses Firebase Cloud Messaging (FCM) with a dedicated service worker scope. It does not replace the PWA offline service worker.
- Device tokens are registered and revoked through authenticated Cloudflare Worker endpoints and stored in D1, scoped to the verified Firebase UID.
- Daily study reminders are evaluated by the Worker Cron in the Asia/Baghdad timezone, at 15-minute scheduling resolution, and respect each student's configured quiet hours.
- Expired/unregistered FCM tokens are disabled automatically after a permanent FCM delivery failure.
- Administrators can send audited campaigns to all opted-in devices, trial/expired accounts, or active subscribers.
- Student-facing push permission is requested only after an explicit click in Profile & Settings. No first-load permission prompt is introduced.

## Required external configuration

The implementation intentionally fails closed when push delivery credentials are missing.

### Firebase

1. Enable the Firebase Cloud Messaging HTTP v1 API for project `gen-lang-client-0009572581`.
2. In Firebase Console → Project settings → Cloud Messaging, configure Web Push certificates and obtain the public VAPID key.
3. Confirm the app's production domain `zana-ai.tech` is authorized for Firebase web messaging.

### GitHub Actions build variable

Add repository variable `VITE_FIREBASE_VAPID_KEY` with the Firebase Web Push public VAPID key. The value is public browser configuration, not a server secret. The CI and deployment build jobs read it.

### Cloudflare Worker secret

Add secret `FIREBASE_SERVICE_ACCOUNT_KEY` containing the service-account JSON. The service account must have permission to send Firebase Cloud Messaging v1 messages for this project. Never add the JSON to Git, GitHub variables, client environment variables, or browser bundles.

Example interactive setup (run by an authorized operator in the correct Cloudflare account):

```bash
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT_KEY
```

Paste the service-account JSON only into the secure prompt. Do not place it in shell history or a committed file.

## D1 migration

Before enabling the new Worker code in production, apply `migrations_production/0013_push_subscriptions.sql` using the repository's production migration procedure and after taking the required verified backup. The migration creates only:

- `push_subscriptions`
- `notification_campaigns`

It does not modify existing student, subscription, payment, curriculum, or teacher-partnership records.

Do not apply the migration automatically as part of a routine Worker deployment. Verify the pending migration list and record parity before applying it.

## Scheduling

The Worker Cron is changed from hourly to every 15 minutes. Existing commission release remains idempotent and continues to run on each invocation. Daily study reminders are sent once per device per Baghdad calendar day, in the first 15-minute slot at or after the configured reminder time. Trial-expiry reminders are sent approximately 24 hours and 2 hours before the trial ends, only when the student explicitly enables marketing messages; each stage is deduplicated per student and trial. Both reminder types enforce the student's quiet hours in the same timezone.

## Campaign audience rules

- `all_opted_in`: every enabled push subscription.
- `trial_or_expired`: users with no D1 subscription row or status `trial` / `expired`.
- `active_subscribers`: users whose D1 subscription status is `active`.

Each campaign is stored in `notification_campaigns` with administrator UID, audience, timestamp, and delivery counts. The endpoint accepts no client-supplied student IDs and requires backend `verifyAdmin` authorization. A campaign processes at most 500 device registrations per request and sends in bounded batches.

## User controls and privacy

- Browser permission is requested only after the student presses the enable button.
- Disabling push removes the token from D1 before clearing local FCM state.
- In-app notification preferences and push permission remain separate controls.
- Quiet hours default to 22:00–07:00.
- FCM tokens are never returned in API responses or written to logs.
- Campaign links are restricted to same-origin relative paths.
- No marketing push is sent to users who have not granted browser permission.

## Release gates

Do not merge or deploy until:

1. CI passes TypeScript, lint, unit, migration, PWA, Worker build, and security tests.
2. Production D1 migration 0013 has been reviewed and applied through the controlled migration procedure.
3. The VAPID public key and Cloudflare service-account secret are configured.
4. A real test account verifies permission grant, browser background delivery, notification click-through, daily reminder timing, quiet hours, and opt-out.
5. An admin verifies each campaign audience against known test subscriptions.

This branch is a preparation for review and release. It does not deploy the Worker or apply production D1 migrations.
