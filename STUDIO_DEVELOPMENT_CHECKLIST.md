# BayMarin Website Studio development and release

## Repository baseline

The starting revision was `a8a2cce`. Firebase Hosting serves `BayMarin_Firebase_Master_V36/public` from project `bay-marin-church-website`. The checkout includes an approved tree SVG, existing sermon publishing and podcast code, an archive fallback, a Church Center registration link, a public group events API, form delivery through Resend, and visitor reminders.

The Firebase Hosting domain responded during the audit. The form, sermon and group event Cloud Functions URLs checked during the audit returned HTTP 404. The custom domain `baymarin.org` served Squarespace. The workspace did not have live Google Cloud credentials. Repository secrets and variables could not be listed with the connected GitHub credential. These observations do not establish whether equivalent functions exist under another deployment URL or region.

## Implementation checklist

| Area | In this branch | Remaining verification or scope |
| --- | --- | --- |
| Public website | Existing design and routes, reused tree mark, tablet centering, larger homepage tree, text-only homepage team section linking to the About Us staff directory, website Events navigation, a dedicated Directions page with three map providers, verified parking and elevator guidance, Sunday family details, narrow phone group-card sizing, accessible dialogs, and native Starting Point with staff email and a private registration record | Human review in Safari on real iPad and iPhone. Confirm live form delivery and provider playback restrictions. Church Center public events and giving pages responded during verification. Calendar synchronization and giving transactions require authorized checks. |
| Sermon sharing | Homepage and sermon action, browser email and SMS composer, recipient page, sermon-specific Open Graph metadata, sender and note, audio, and downloads where permitted | Live branded server email requires Turnstile configuration and sender verification. External audio hosts control cross-origin downloads. |
| Studio and accounts | `/admin`, `/updates`, role-gated API, invitations, first-time account setup by email, Google and email/password sign-in, email verification, a one-time welcome email after verified sign-in, Firebase password recovery, password change, editable name/phone and notification preferences | Provision Firebase email/password authentication, authorize preview origins and verify email templates. Optional MFA, account photos, and separate verified notification addresses are pending. |
| Intake and tracking | Structured and general typed requests, browser speech dictation with editable text, files and links, clarifications, human review estimates, timeline, staff replies and BGM queue | Browser dictation depends on device support and user permission. Larger resumable uploads, transcription of uploaded recordings, and analysis beyond the deterministic rules remain open. |
| Publishing | BGM-only review, structured event and announcement previews, scheduling, expiration, publication version retention, rollback, read-back verification and publishing to the selected website page | General website code changes remain manual. Event recurrence remains open. Cloud backup policy and restore testing require approval. |
| Sermons and media | Studio links authorized media users to the existing upload and review dashboard. Private library supports search, image previews, files and BGM-approved staff reuse. | Verify the existing publisher grants and live RSS and Spotify delivery. Public asset grants, full browser media previews, malware scanning and large-file limits need further work. |
| Church Center | Read-only Planning Center Calendar adapter can create drafts for event IDs explicitly allowed for the tenant and marked visible by Planning Center. | Confirm credentials, API permissions, response schema and permitted event IDs. Church Center registration and event writes stay with the existing systems. |
| Incoming email | Optional Gmail label intake, verified membership match, plaintext request and thread ingestion, deduplication, and optional acknowledgments. | Requires approved mailbox, OAuth and a dedicated intake label. Configure Gmail to place only verified, approved website requests on that label. Attachments remain in Gmail for manual review. Existing mailboxes and financial systems are unchanged. |
| BGM control | BGM-granted BGM queue, tenant picker, isolated requests and assets, invitation management and approval workflow | Existing external BGM master dashboard integration requires its API or integration contract and credentials. Tenant-by-tenant onboarding and centralized system health and backup controls are pending. |
| Delivery | Branch checks, a gated staging Hosting preview workflow and an explicit production workflow using Workload Identity Federation | Create protected GitHub environments, grant the deployment identities and validate both deployed environments before release. |

## Public visitor information

The Sunday Directions page hosts a focused crop of [Dominican University's campus map](https://www.dominican.edu/sites/default/files/2026-11/dominican-university-california-campus-map.pdf) with BayMarin's Sunday parking details from [its published Directions page](https://baymarin.org/directions). Use those sources together when reviewing changes to the map or parking guidance.

## Emulator checks

Install pinned dependencies with `npm ci` and `npm ci --prefix functions`. Run `npm test`, then `npx playwright install chromium` if Chromium is unavailable. Start the full integration suite with:

```sh
BAYMARIN_EMULATOR_MAIL=true npx firebase emulators:exec \
  --project demo-baymarin --only auth,firestore,storage,functions,hosting \
  'npm run test:integration && npm run test:browser'
```

The test mail server binds to loopback and is used only with the Firebase emulator flag. Do not configure the emulator mail flag on any live project. The CI runner uses Node.js 22 and Java 21.

## Approval and environment configuration

1. Use a **separate Firebase staging project and Hosting site**. Provision Authentication, Firestore, Storage and the base functions there and test with synthetic data. Set repository variable `FIREBASE_PREVIEW_ENABLED=true` after staging is ready. In the protected `firebase-preview` environment, set `FIREBASE_PREVIEW_PROJECT_ID`, `FIREBASE_PREVIEW_SITE`, `GCP_WIF_PROVIDER` and `GCP_DEPLOY_SERVICE_ACCOUNT`. Restrict the workload identity binding to this repository and the preview environment. Limit the preview deploy identity to staging.
2. Verify the live project, database location and edition, existing indexes and rules, Hosting targets, and Firebase Auth providers and authorized domains. Configure the protected `firebase-production` environment with required reviewers, the production workload identity provider and its scoped service account. The production workflow requires dispatch from `main` and a release approval reference. It runs the tests again before the protected release job.
3. Set `RESEND_API_KEY` and `BAYMARIN_MAIL_FROM` in Secret Manager using the approved domain identity. Verify Resend delivery to `info@baymarin.org` and a designated test inbox. Use the approved Workspace address and Firebase Authentication email templates for password recovery and verification.
4. After authorization, run `node scripts/seed-studio.cjs PROJECT_ID OPERATOR_EMAIL PUBLIC_URL` with Application Default Credentials and the verified initial BGM operator account. Set `publicUrl` to the deployed Firebase Hosting origin until the DNS cutover is separately approved. Existing sermon permissions still use `media_publishers/{uid}`.
5. Optional branded email sharing uses `BAYMARIN_SHARE_TURNSTILE_SECRET` in Secret Manager and a public `baymarin-share-site-key` meta value on the Hosting page. Restrict allowed hostnames in Turnstile, use action `sermon_share`, then deploy `emailSermonShare` separately. Configure Firestore TTL for `sermon_share_limits.expiresAt`.
6. Optional Calendar sync uses `BAYMARIN_PLANNING_CALENDAR_APP_ID` and `BAYMARIN_PLANNING_CALENDAR_SECRET`, with access limited to Calendar read operations. Set `calendarSyncEnabled` and approved `churchCenterCalendarEventIds` on the tenant. Deploy `syncStudioCalendar` separately.
7. Optional Gmail intake uses a restricted read-only OAuth refresh token in the Secret Manager JSON secret `BGM_STUDIO_GMAIL_OAUTH` with `clientId`, `clientSecret` and `refreshToken`. The mailbox administrator must designate its intake label. Set `inboxEnabled`, `inboxLabel` and optionally `inboxMode=acknowledge` on the tenant. Deploy `syncStudioInbox` separately. Mail without the designated label is outside the importer.
8. Verify stage and production separately. Exercise one real sign-in, password recovery, Starting Point submission, approved event publication, recipient sermon link, and restricted attachment. Check the existing Church Center and podcast routes against their providers. DNS and financial integrations require separate authorization before any changes.

## Rollback

BGM can restore the previous structured publication from the request review or withdraw a first publication. For a site release, record the previous Hosting release and Git revision before deploying. If deployment verification fails, stop the release, restore the preceding Hosting version with the approved Firebase account, and redeploy the previous revision of any affected Functions through their protected environment. Preserve Firestore data and preserve the prior rules and indexes for any independently authorized migration.
