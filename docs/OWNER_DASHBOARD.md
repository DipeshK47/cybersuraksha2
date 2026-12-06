# CyberShiksha Owner Dashboard

## Local owner account

1. Run `npm run owner:setup` from the repository in an interactive terminal. Choose your email and a unique password.
2. In your authenticator app, add a time-based account and enter the setup key shown in the terminal. Keep the key private. The command writes the owner credentials to the ignored `.env.local` with owner-only file permissions.
3. Restart `npm run dev`. Open `http://127.0.0.1:3000/owner` and enter your email, password, and current authenticator code.

Use `npm run owner:setup -- --rotate` if you need to reset the local account or replace the authenticator. Configure the new key in your authenticator before signing in. Credential changes invalidate the previous sessions. Set `CYBERSURAKSHA_EPHEMERAL_WORKERS=1` to use a disposable database during local testing.

## Staging and production

The production owner dashboard and school portal run on the same `cybershiksha` Worker and D1 binding. Use that Worker’s existing database for production. The dashboard reads those school records directly.

1. Use a separate Worker, database, and owner credential set in staging. Run `npm run owner:setup -- --deployment` to generate a new credential file for that environment. Enter its owner email, password hash, and authenticator secret as Worker secrets. Keep the generated file private and remove it from the workstation once its values are stored securely.
2. Verify the Worker name, domain, and D1 binding. Require HTTPS. Keep production auth disabled until setup is ready, then set `CYBERSHIKSHA_OWNER_ENABLED=1`. Use Workers Paid and check the password verification cost on the target Worker. Verify correct sign-in, rejection of invalid codes, one-time code enforcement, sign-out, and the recovery procedure.
3. Back up D1, capture a Time Travel bookmark, and verify restoration to an isolated database. Apply and verify migration tags through `0008_school_account_activation`. Confirm existing school grants, records, and sign-ins before enabling access for a pilot school. [D1 recovery](https://developers.cloudflare.com/d1/reference/time-travel/)
4. Test delegated permissions, access revocation, narration, roster limits, resets, suspension, and renewal in staging. Confirm that the owner domain and Worker hostname use the intended deployment settings.

Credential rotation requires access to the Worker settings and the replacement key in the owner’s authenticator app. For staging or production recovery, generate a new set with `npm run owner:setup -- --deployment --rotate`, replace the affected Worker secrets, and test sign-in. Setting `CYBERSHIKSHA_OWNER_ENABLED=0` revokes access to the owner dashboard. Published school and learner grants continue to apply. Use a prior Worker version that understands those grants for app rollback and follow the separate D1 recovery process for data loss. [Worker rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)

## Account and content notes

Schools receive an internal sign-in identifier automatically. The owner sets curriculum access directly from the school or customer page. Staff and school students receive password emails automatically once Email Sending is configured. Individual customer activation links still have a separate manual flow. Lesson routes and narration use the access policy. Shared artwork, translation catalogs, and front-end bundles are distributed as static assets.

## School account email

1. Onboard the sender domain in Cloudflare Email Sending and verify its DNS records. Use a separate staging sender and accounts you control when checking delivery. Use Workers Paid for sending to school recipients outside the verified test list. [Cloudflare setup](https://developers.cloudflare.com/email-service/get-started/send-emails/)
2. The `cybershiksha` Worker build enables account email by default. Set `CYBERSHIKSHA_ENABLE_ACCOUNT_EMAIL=1` to enable it on a differently named test Worker. The build adds the `SCHOOL_ACCOUNT_EMAIL` binding and a one-minute retry schedule. Set `CYBERSHIKSHA_ACTIVATION_ORIGIN` to the deployed CyberShiksha HTTPS origin and `CYBERSHIKSHA_ACTIVATION_FROM` to the verified sender address. Store `CYBERSHIKSHA_ACTIVATION_SECRET` as a Worker secret generated with `openssl rand -hex 32`. Use separate secrets per environment. [Workers email binding](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/)
3. Verify the recipient, the link domain, setting a password, and subsequent sign-in for one teacher and one learner account in staging. Track actual delivery and bounces in the Email Sending activity log. The dashboard’s Sent status means the email service accepted the send request.
4. Apply production edge rate limits to teacher, student, and activation sign-in requests. Load-test school sign-in bursts with the expected class size before opening enrollment to a large school.

Student CSVs need a name, roll number, and student or guardian email. Siblings can share a guardian mailbox. Each link is tied to one account, expires after 48 hours, and can be redeemed once. An existing learner may keep signing in with their current credentials until a reset is requested. Only the owner or a school administrator can enroll the first email on a legacy learner account. Later resets use the saved recipient. A reset revokes existing sessions and blocks the old password until setup is complete.

If delivery is interrupted, the Worker retries queued mail. Resend from the roster for expired or failed links. Resending invalidates the earlier link, including any copy a delayed mail job submits. Rotating the signing secret invalidates links signed with the previous secret. Issue replacement links for anyone who still needs to set a password. Local development can queue messages without a live mail binding.
