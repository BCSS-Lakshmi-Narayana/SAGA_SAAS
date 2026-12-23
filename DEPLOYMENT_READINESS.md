# Deployment readiness — state saga + superadmin (19 Dec 2026)

Status of the uncommitted work in this folder and the steps for the next server deploy.
Key **names** only; values live in each server's `.env`.

## 1. Verified locally on 19 Dec

| Check | Result |
|---|---|
| State backend `npm test` | 1500 / 1500 (23 Dec, after the shorter analysis prompt). The 11 brief tests that used to fail were pinned to 9 Dec; the harness now seeds relative to today. |
| State backend `npm run test:e2e` | 145 / 145 (includes the new single-politician onboarding suite) |
| Blura engine `test_languages.py` | 40 / 40 (21 Dec) |
| Live test tenant (21 Dec) | `lokesh` (Nara Lokesh, TDP, Mangalagiri) was created through the real superadmin create path, branded, given JSP's BluGate keys, and walked in a headless browser on `lokesh.localhost:3002`. See §4c. **Removed 23 Dec**, database and registry record included. |
| New tests | translation + location rules, live-chat LLM pass, security guards (all pass) |
| State frontend `npm run test:all` | 290 / 290 |
| Builds | State frontend `npm run build` passes (with warnings). Superadmin `vite build` passes. |
| ESLint `no-undef`, every source file of all four codebases (752 files) | clean (23 Dec, after the fixes in §4e) |
| API smoke (102 parameter-free GETs, JSP admin) | 95 return 2xx. The 7 4xx are expected: a required parameter is missing, or the route is admin-only. |
| Live CORS | unknown origin is refused; `localhost:3002` and `*.blurasaga.com` are allowed |
| Superadmin token gate | influencer token → 403; token without permissions → 403; tenant admin → 200 |

## 2. Server `.env` keys to add or confirm

**State backend (`political-state saga/backend/.env`)**

| Key | Value / note |
|---|---|
| `ANALYSIS_TRANSLATE_ENABLED` | `true`. Translates tenant-language text before the LLM passes. Uses the free translator; no new key. |
| `LIVE_CHAT_LLM_ENABLED` | `true`. Runs the YouTube live-chat LLM pass. |
| `SMTP_ENC_KEY` | Must equal the superadmin's `SMTP_ENC_KEY`. Encrypts SMTP passwords. Without it, reset mail cannot decrypt the SMTP password. |
| `CORS_ORIGINS` | Comma list. A listed origin also covers its subdomains (`https://blurasaga.com` covers `https://jsp.blurasaga.com`). |
| `NODE_ENV` | `production`. Hides reset links from the logs. |
| `FRONTEND_URL` | Fallback for reset links when the request host does not match. |
| `STANCE_LLM_NUM_PREDICT` | Optional, default 1100. Leave unset. |
| `ANALYSIS_RETRY_GRACE_MS` | Optional, default 10 minutes. |
| `MEDIA_PROXY_INSECURE_TLS` | Optional. Set `true` only if a media CDN fails certificate checks. |
| `MEDIA_ANALYZER_URL` | **Set it** to the media-download service (default now `http://127.0.0.1:8501`). Before 21 Dec one default pointed at the backend's own port, so video download, the alert-card download and transcription silently did nothing. |
| `DEEPFAKE_ML_URL` | Leave unset unless a forensics service exists. When unset, the forensics stage is skipped. |
| `BACKGROUND_JOBS_ENABLED` | Leave unset (on). `false` serves the API only: no fetch, monitor, analysis-retry, engager, availability, live-chat or Telegram loops. Use it for a second API instance, or for checks that must not pull new content. |
| `TENANT_BASE_DOMAIN` | **Set it** to the domain tenant subdomains live under (for example `blurasaga.com`). Unset, onboarding stores `<slug>.saga.in` as the tenant's domain and site address. That is what happened to bjp, ysrcp and the test tenant lokesh; correct those three records once the domain is set. |

**Superadmin backend (`superadmin/backend/.env`)**

| Key | Value / note |
|---|---|
| `SMTP_ENC_KEY` | Same value as the state backend. |
| `NODE_ENV` | `production`. Drops the localhost CORS origins. |
| `CORS_ORIGINS` | The superadmin UI origin(s). |
| `GODADDY_PAT` | GoDaddy Personal Access Token with `domains.domain:read` and `domains.dns:update`. With the two keys below, creating, renaming or deleting a political/state tenant adds, moves or removes its DNS record. Any of the three missing: DNS is left to you. |
| `TENANT_DNS_ZONE` | The GoDaddy domain, `blurasaga.com`. Must equal the state backend's `TENANT_BASE_DOMAIN`. |
| `TENANT_DNS_IP` | Public IP of the server that runs the political/state app. |
| `SEED_ADMIN_PASSWORD` | Needed only if you run the seed script, which now has no default password. |

**Blura engine (`.env.political`)**

`MONGODB_URI`, `DB_NAME`, `REGISTRY_DB_NAME`, `TENANT_ID`, `TENANT_NEWS_WINDOW`, `KEYWORD_FEED_WINDOW`. Run one engine process per tenant.

## 3. Deploy order

1. Back up the server's superadmin `.env` files and `media-download/cookies.txt`, then pull. Restore them afterwards.
2. Add the env keys from section 2.
3. State backend: `npm ci`. There are no new dependencies. Then restart **only** the state backend process.
4. Superadmin backend: restart only that process.
5. Build both frontends and publish them.
6. Blura engine: copy `political_rss.py`, `tenant_languages.py` and `DB/mongo_connect.py`, then restart the engine for each tenant.
7. Smoke test, per tenant:
   - log in;
   - Mentions, Alerts and the RSS News tab load;
   - the Translate button works on a news card;
   - the YouTube LIVE tab shows analysed rows;
   - superadmin tenant list and SMTP settings load.

## 4. Security changes in this round (behaviour to expect)

**Superadmin access**
- `protect` admits only super-admin tokens. Influencer tokens are refused.
- New logins carry `typ: 'superadmin'`.
- SMTP settings and tenant reads need a tenant-management permission.

**Onboarding**
- The onboarding API no longer stores the admin password in `wizard_data`.
- It returns the password only when it was auto-generated.

**Password reset**
- The reset link is built only from the tenant's own host or domain (or `FRONTEND_URL`). It is no longer taken from the caller's `Origin`.
- The reset URL is not logged in production.

**Outbound fetches (SSRF guard)**
- All server-side fetches of user-supplied URLs go through `utils/safeFetch.js`: http(s) only, private, loopback and metadata addresses refused, re-checked on every redirect and every DNS answer.
- This covers:
  - the upload proxy;
  - alert Investigate;
  - the criticism media download;
  - the media stream.
- The AP dashboard PDF no longer accepts a caller URL.

**Uploads**
- Script-capable types are refused: HTML, SVG, XML, JS and executables. This applies to the state uploads and the superadmin chat and media uploads.
- `/uploads` is served with `nosniff`. Active types are served as attachments.

**XSS in print views**
- Events print reports and the Query Report print window escape all text.

**Roles instead of one hardcoded email**
- Restricted edits are now decided by role (`admin` / `tenant_admin` / `superadmin`), in both UI and API:
  - alert verdict override and delete;
  - Mentions risk/sentiment edit;
  - X post edit and delete.
- Previously these were limited to one hard-coded email address.
- Telegram sign-in, join, leave and delete are admin-only, and the policy write routes are admin-only.

**Rate limits and headers**
- Login and password-reset endpoints are rate-limited on both apps: 20 per 15 minutes per IP and email; reset mail 5 per 15 minutes.
- Responses carry `nosniff` and `Referrer-Policy`; `X-Powered-By` is removed.
- Login logs no longer print emails or password-match results.

**Other**
- The service key is compared in constant time.
- The deepfake forensics filename is reduced to a bare name.
- The policy update ignores `_id` / `tenant_id` in the request body.
- The superadmin seed script requires `SEED_ADMIN_PASSWORD`, never prints it, and resets an existing admin's password only with `SEED_RESET_PASSWORD=true`.
- `clean-db.js` requires `--yes` and refuses to run in production.

## 4b. Per-tenant branding and single-politician tenants (19 Dec, later round)

**What a tenant subdomain now shows**
- Tab title: the tenant's Application Name (`branding.app_name`), else the tenant name.
- Favicon and home-screen icon: favicon if uploaded, else the login-page logo, else the map-page photo.
- The title and icon are cached per host, so a reload shows them before the app loads. There is no flash of another brand.
- `public/index.html` no longer carries the old BSK title, meta tags, splash or logo.
- The PostHog session recorder and the emergent.sh debug scripts are removed from `public/index.html`. Until now they recorded every tenant's screens.
- PDF exports (audit log, YouTube report), the Help guide, alert emails and reset emails carry the tenant's app name. The vendor wordmark is gone from all of them.
- `/api/tenant/public-config` (used before login) now returns only id, slug, name, type, branding and the leader, party, seat and state names. The full config needs a login.

**Single-politician (`type: political`) onboarding**
- The wizard now asks for:
  - leader aliases, party aliases and opposition parties
  - **whether the client holds office** (required)
  - optional monitoring languages
- What onboarding now does:
  - Languages default to English plus the state's language.
  - With no seat picked, the statewide map is used.
  - Keywords, RSS keywords and a starter roster (leader as principal, party as ally, opposition parties) are seeded.
  - The old keyword seed used an invalid category, so any political onboarding with keywords failed and rolled back. That is fixed.
- When the client is out of power, the stance engine and the "ruling party" label follow that setting.
- Live LLM check on a scratch tenant (client out of power, 8 posts): 7 / 8 correct on the first pass. The miss, praise of the opposition party, was correct on rerun, so it was model variance, not a rule gap.

## 4c. Live single-politician test tenant `lokesh` (21 Dec, removed 23 Dec)

**Removed on 23 Dec at the owner's request:** database `state_tenant_lokesh`, its registry record and a stray copy of that record in the `test` database. The rest of this section and §4d are kept as the test record.

**How it was created**
- Created by calling superadmin `createTenant` in-process (wizard payload, welcome email off), then the branding endpoints, then a copy of JSP's BluGate record. The copy is ciphertext only; the key was never decrypted.
- Tenant id `d61f4850-d1e2-4e6c-9bce-93a2008a63d0`, database `state_tenant_lokesh`.
- Admin login `lokesh-admin@example.com`. The saved password file was deleted with the tenant.

**What onboarding produced**
- Languages `en, te`, client holds office, Mangalagiri / Guntur map.
- 9 keywords and 9 news keywords, plus a 3-entity roster that passes the gate.
- No password stored.

**Browser walk (`lokesh.localhost:3002`)**
- On every page checked (14), the title, favicon, home-screen icon, theme colour and app-name meta are Lokesh's.
- The title shows before React loads on reload; plain `localhost:3002` still opens JSP.
- No page errors. No vendor or other-tenant names in the interface.
- A Lokesh token used on JSP is refused (`TENANT_MISMATCH`).

**Live fetch and sentiment**
- The scheduler fetched 41 posts through BluGate.
- The first config used the bare first name "Lokesh" as an alias and a fetch keyword. That pulled in 15 posts about other people (the X user @lokesh, director Lokesh Kanagaraj, a Nepali cricketer), and 10 of them were scored as about the client.
- Fixed for this tenant: the bare first name was replaced by the official handle `@naralokesh`, and the "Lokesh" keyword was retired.
- In-memory re-analysis after the fix: all 15 come out `unrelated`, and every genuine post keeps its verdict. One sarcastic post is still neutral.
- Stored verdicts were not re-scored (standing rule).
- The roster validator now warns about this case (`target_alias_is_part_name`), and the wizard says it next to the alias field.

**Fixes made during this test**
- **Tenant from page subdomain.** When the API is called on a bare host (dev, or an IP), the page's own subdomain (from `Origin`) now names the tenant. Before, every local request landed on the tenant whose domain is `localhost` (JSP).
- **Onboarding runs the roster gate** and sets `roster_set`; a Branding save with a logo sets `branding_set`.
- **No user emails in auth logs.** The per-request auth and RBAC logs no longer print user emails.
- **Vendor and third-party leftovers removed.**
  - The made-up `support@blurahub.internal` on the Help page.
  - The `blura.in` QR fallback in person-of-interest reports.
  - A noise texture loaded from `grainy-gradients.vercel.app`.

## 4d. Full end-to-end round on `lokesh` (21 Dec, later)

**What was run**
- **Browser:** every route (44) on `lokesh.localhost:3002`, clicking every tab, filter, dropdown and dialog opener (328 controls). Buttons that write, spend quota or delete were tested through the API instead.
- **API write flows (30 checks):**
  - keyword create, list and delete;
  - Settings and alert-threshold save as tenant admin;
  - a restricted user who can open Mentions only, is refused everywhere else and on the JSP host, and can no longer log in once deleted;
  - add a monitored profile.
- **Isolation:**
  - every tenant database scanned for rows of another tenant: none;
  - 108 list endpoints and 315 by-ID lookups with JSP record ids as the lokesh admin: no JSP data returned;
  - the lokesh token is refused on the JSP host;
  - superadmin API: 168 routes with no token, a tenant token, a wrong-secret token and an unsigned token, all refused;
  - superadmin → tenant console reads: 21/21 return lokesh's data only, and BluGate keys are never returned.
- **Pipelines, live:**
  - keyword search on X, Facebook and YouTube: 195 mentions, all analysed;
  - profile monitor on @naralokesh: 20 tweets gave 11 content items and 11 alerts;
  - news engine (one capped run of 20 articles), then news analysis: all 20 analysed;
  - brief, leader report and political report cover Nara Lokesh and Mangalagiri, with nothing from other tenants;
  - PDF export, including Telugu text; the renderer blocks all network access;
  - video download, transcription and the media proxy.

**Fixed in this round**
- **Pages that crashed:** Content feed and Intel processed (response shape).
- **Buttons and data that did nothing or failed:**
  - Mentions "#hashtag → Fetch" called a route that did not exist; it is now implemented.
  - The suggestion-report PDF path was wrong (404 on every open).
  - Intelligence Dashboard "Escalations" was always 0; the counts endpoint now exists.
  - Content-feed download failures left the loading toast spinning.
  - Announcements exports now show the server's reason (for example "No programmes found for this date").
  - Telegram status returned 500 when Telegram is not set up.
  - Alert-card downloads and the Mentions video player got 401; the media proxy is now public like the stream route (public post media only).
- **Tenant admin refused:** tenant admins (role `admin`) could not save Settings or alert thresholds, or list `/api/users`.
- **RBAC:** three duplicate alert routes bypassed the alert feature permissions; removed.
- **Isolation hardening:**
  - Telegram's one client is bound to the tenant that opened it; others are refused.
  - S3 upload keys carry the tenant id, and a caller-supplied key outside its own tenant is refused.
  - Story and daily-programme S3 keys carry the tenant id.
  - One tenant's X bearer token is no longer copied into the process for every tenant.
  - Background queue jobs now run in their own tenant's context. A test proves the old code ran queued jobs in the wrong tenant's context.
  - A request body can no longer set `tenant_id`/`id` on keyword create, source, threshold or daily-programme updates.
  - Candidate photo names are no longer guessable.
- **Data hygiene:**
  - A GET for an unknown profile no longer creates an empty "Unknown" person-of-interest. The 9 that the test probe had created were removed from lokesh.
  - POI by bad id returns 404, not 500.
  - Engine-built grievances now match the tenant's keywords.
- **Media service:**
  - `/transcribe` treated a (metadata, error) pair as metadata, so every video was refused.
  - A forced YouTube client setting broke all YouTube downloads; it is now opt-in through `YTDLP_YOUTUBE_PLAYER_CLIENT`.
- **Engine:**
  - Telangana-only feeds are skipped for tenants in other states.
  - Articles are no longer marked translated when no translator ran.
- **Production 5xx bodies** no longer carry raw error text (`scrubServerErrors`). The text still goes to the server log.
- **Maps:** duplicate seat names (two Gannavarams, two Prathipadus) broke the AP map keys.
- **Logs:** the remaining user emails in RBAC failure logs were replaced by user ids.

**Seen, not changed (decide)**
- **Round-robin seat tagging:** 169 of 195 lokesh mentions carry no place; on a single-seat tenant all of them are tagged Mangalagiri (round robin). The seat figures therefore count statewide chatter.
- **Short keywords:** "TDP" matches the protein "TDP-43". The analysis marked that article unrelated, so it does not count.
- **Transcription quality:** the CPU Whisper model gives poor text for short or music-heavy clips. The language is detected correctly.
- **Engager analysis:** this automatic job pulls a month of a monitored X handle's tweets and retweeters. That was 132 tweets and 3,636 accounts for @naralokesh, at most once a week per handle.
- **Not tested here:**
  - OCR: PaddleOCR is not installed on this machine. The influencer flow already handles OCR being offline.
  - The superadmin UI: no superadmin login was created for testing.

## 4e. Production-readiness round, both verticals, existing data only (22–23 Dec)

No new content was fetched. Background jobs were off for every run (`BACKGROUND_JOBS_ENABLED=false`), and both backends were stopped after each run.

**What was run**
- **Read-only diagnostics on all 4 tenants:** `audit:tenants`, `health:pipeline`, `verify:stance-tenancy` (29 pass), `check:stance-writers`, `stance:coverage`, plus a scan of every tenant collection for stored error strings.
- **GET sweep on all 4 tenants** (lokesh political; jsp, bjp, ysrcp state): every tenant route, about 117 per tenant, run as that tenant's own admin.
  - 0 server errors.
  - No other tenant's id appears in any response.
  - The 10 4xx per tenant are missing required parameters (seat pair, date), or ids of the wrong kind.
  - GETs that write: only the first-open defaults (grievance settings row, built-in roles, RSS language list).
- **Live analysis on stored posts, in memory, nothing saved:** 18 posts across the 4 tenants. All 18 completed.
  - lokesh and jsp: 9 / 10 match the stored verdict. The miss is a factual candidate announcement (stored pro-client, now neutral).
  - bjp and ysrcp: 3 / 8 match. Their records were scored by an older pipeline (no status field, no stored tone), and both tenants have no monitoring languages, so Telugu and Hindi are not translated before analysis.
  - With en, te, hi applied in memory, the Hindi "BJP infighting" post moves to the correct `pro_client_indirect`.
  - Each post took about 30 s on the configured model host.
- **Static route checks:**
  - every state frontend call (475) has a backend route;
  - every superadmin frontend call (181) has a superadmin route;
  - every superadmin → state call (77) has a state super-admin route. Templates and Policies are police-only tabs, so not applicable.
- **Production boot of both backends** (`NODE_ENV=production`):
  - headers (`nosniff`, no `X-Powered-By`) and CORS refusal checked;
  - superadmin guard on every route: only `/api/health` answers anonymous or forged tokens;
  - superadmin → state reads 21 / 21;
  - write flows 30 / 30;
  - isolation probe: 108 list GETs and 315 by-id GETs, with no JSP data returned. The by-id hits are routes that echo the id they were given;
  - 0 server errors logged.
- **Suites and builds:**

| Suite / build | Result |
|---|---|
| Backend tests | 1500 / 1500 |
| Backend e2e | 145 / 145 |
| Frontend tests | 290 / 290 |
| Engine tests | 40 / 40 |
| State frontend build | passes |
| Superadmin build | passes |

**Fixed in this round**
- **Retried posts could never complete.** When a post's first analysis failed (for example a model timeout), the retry sweep built its alert without `tenant_id`, so validation failed on every attempt and the post ended `failed`. 15 JSP posts (18–21 Dec) are in that state. A test now checks every inline alert literal for `tenant_id`.
- **Undefined names that threw at runtime:**
  - Search Analytics: changing Country or Range after a search blanked the page.
  - X Monitor: the download error path read an undefined toast id.
  - The multilingual toxicity fallback logged through an undefined `log()`.
  - Dead story-viewer code in Sources.
- **Mentions → report status menu:** setting a workflow report back to Pending (and the inline status change) called a route that does not exist (404). It now calls `/grievance-workflow/reports/:id/status`.
- **Brief tests** no longer depend on the calendar date.
- **New `BACKGROUND_JOBS_ENABLED` switch** (§2).

**Done after approval (23 Dec)**
- **bjp and ysrcp monitoring languages** set to en, te, hi.
- **The 15 failed JSP posts** were re-queued and re-analysed: 15 completed, 0 failed. 12 alerts were created, all with the right tenant.
- **Shorter analysis prompt** (`DEFAULT_SENTIMENT_TEMPLATE`): one-line JSON, one reasoning field, no translation of text already in English, and four fields that nothing read are no longer asked for.
  - The sentiment call now writes about 193–260 tokens, down from about 418.
  - The 15 JSP posts took 161 s in total on the shared GPU server, several at once: one finished every 10.7 s. That is throughput, not the time for a single post, so don't compare it with the 20–35 s per post of the old prompt. One post at a time on the RTX 5060 laptop takes about 5–7 s.
  - The shared T4 gives about 32 tokens/s at best and 14–15 when other apps are using it; the laptop gives 67. Speed at launch therefore depends on what else runs on that server.
  - Measured 23 Dec, 12:16 PM IST, with Punjab running: about 29 s per single post (5 posts, 23–35 s) at about 14 tokens/s. With up to 4 at once, about 8,000 posts a day.
  - **Owner decision, 23 Dec:** launch on the shared GPU server for now. Move to a separate GPU if the analysis queue keeps growing.
  - On 48 stored posts the old prompt matched 41 stored verdicts and the new one 38. Of the 7 posts where the two prompts differed, on reading the new one was right on 3, the old on 2, and 2 were unclear.

**Seen, not changed (decide)**
- **bjp and ysrcp have no new data source:**
  - Neither has a BluGate key; their newest data is from 11 Dec and 15 Sep.
- **Not covered:**
  - The superadmin UI and the state-party tenants' UI in a browser. There is no login for them; their APIs were covered by the sweeps above.
  - OCR: PaddleOCR is not installed.

## 5. Owner actions still open (not done automatically)

1. **Rotate secrets.**
   - Rotate the superadmin `JWT_SECRET`. The old AES key literal equalled it and has been in the code.
   - Then re-save the SMTP password in superadmin Settings, so it is re-encrypted under `SMTP_ENC_KEY`.
   - Rotate the demo seed passwords exposed during the audit.
2. **Untrack credential files** (`git rm --cached`), then rotate those credentials:
   - `x.com_cookies.txt`
   - `police saga/media-download/cookies.txt`
   - `police saga/frontend/.env`
   - `police saga/Blura-Engine-master/.env.police`
3. ~~Clear stored onboarding passwords~~ — **done 19 Dec**: removed from bjp, ysrcp and jsp; re-check found 0 left. New onboardings no longer store it.
4. **Commit the working tree.** Use one-line messages. Do not commit `reports/`, `.env` files, cookies or the superadmin frontend `package-lock.json`.

## 6. Known gaps (not blockers for this deploy, but decide soon)

**Not working or not wired**
- WhatsApp webhook and X OAuth callback sit behind the global JWT, so they are unreachable.
- Telegram has no API keys configured. Its single client now serves only the tenant that connected it.
- No deepfake or ML service exists. The UI pages remain.
- The YouTube Gemini analysis, Groq event keywords, OpenAI Glance and Google AI-mode have no keys.
- AWS S3 keys are absent, so archiving and S3 uploads are off.

**Data and analysis quality**
- Whisper transcription is forced to English and runs on CPU for every Mention with video.
- Mentions with no place found get a round-robin assembly constituency (`source: round_robin`).
- Blura engine feeds and its district/lat-lng logic are Telangana-specific. The backend re-tags location per tenant.

**Superadmin**
- No separate favicon upload in Branding; the favicon falls back to the login logo, then the map photo.
- Tenant Config has no editors for leader/party aliases or "holds office" after onboarding; the Roster page covers aliases and camps.
- Some dashboard widgets are still Andhra-specific (AP map party legend, pinned MLA order, the TDP fallback in the constituency panel).
- Influencer OTP is not enforced at login.
- KYC documents under `/uploads` are reachable by URL.
- Backups are unencrypted and there is no restore.
- Viral requests and AI suggestions are not routed per tenant on the state side (P9).

**Operations**
- There are no deploy files: no PM2 ecosystem file, no nginx config, no Dockerfile.
