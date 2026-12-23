# Blura Engine — Political Saga

RSS scraper for Indian political news (national + Telangana + Karimnagar constituency).
Feeds into the **Grievances → RSS News** tab of the Political Saga dashboard.

## Setup

```bash
cd "political saga/Blura-Engine-master"
pip install -r requirements.txt
```

Edit `.env.political` with your MongoDB URI (same DB as the Node.js backend):

```env
MONGODB_URI=mongodb://3.229.20.156:27017
DB_NAME=test              # per-tenant mode: the tenant DB, e.g. state_tenant_jsp
REGISTRY_DB_NAME=         # per-tenant mode: the backend's DB_NAME (tenants registry)
TENANT_ID=                # REQUIRED — one engine process per tenant
COHERE_API_KEY=           # optional — enables non-English → English translation

# Optional, per-tenant feed tuning
TENANT_NEWS_QUERIES=      # leader/seat terms, comma-separated
TENANT_NEWS_WINDOW=180d   # window for those terms
KEYWORD_FEED_WINDOW=30d   # window for keyword-built feeds
KEYWORDS_PER_FEED=6       # keywords OR-ed into one Google News query
MAX_KEYWORD_FEEDS=12      # 0 = no cap; excess is logged, never dropped silently
TENANT_LANGUAGES_TTL=300  # seconds; the loop re-reads each cycle regardless
```

## Languages are per client

The engine reads `tenants.state_config.monitoring_languages` (falling back to
`political_config`) for `TENANT_ID` — the same field Super Admin writes and the
same one the app's pickers and filters read. It is re-read at the top of every
cycle, so a change takes effect on the next scrape without a restart.

That list does three things:

1. **Filters the feed list.** `RSS_FEEDS` stays hardcoded in `political_config`,
   but each feed declares the language it publishes in, and a feed in a language
   this client does not monitor is skipped — a Telugu feed is wasted traffic for
   a Punjab client.
2. **Builds searches from the tenant's own keywords.** Keywords in `rsskeywords`
   are grouped by the language they are filed under and turned into Google News
   feeds in that language's edition (`hl=pa&ceid=IN:pa` for Punjabi). This is
   what makes a Punjabi keyword return Punjabi articles rather than English ones
   that happen to mention Punjab. A keyword filed as `all` is placed by its own
   script; one in a language since removed from the config still gets searched.
3. **Decides what each article is filed under.** Script first, resolved against
   this client's list; then the feed's own label; English last, and only if
   monitored. A script the client does not monitor is stored as `unknown` — never
   relabelled English.

A client whose languages match no configured feed and who has no keywords fetches
**nothing**, and says so in the log, rather than falling back to another client's
languages. Adding feeds for a new language means adding them to `RSS_FEEDS` with
the right `language` tag.

## Run

```bash
# One-shot scrape
python political_main.py --once

# Continuous (every 15 minutes)
python political_main.py
```

## What it does

1. Fetches the configured RSS feeds that are in this tenant's languages, plus
   Google News searches built from this tenant's own keywords, one per language
2. Filters articles for Indian political / Telangana / Karimnagar relevance
3. Detects language from its script, resolved against this tenant's languages
4. Classifies into categories: politics, crime, development, agriculture, health, etc.
5. Detects Telangana district from article text
6. Optionally translates non-English titles+summaries to English via Cohere
7. Deduplicates via semantic similarity (sentence-transformers)
8. Upserts into MongoDB `newsarticles` collection

The Node.js backend serves these articles at `/api/news` and the frontend
displays them in the **Grievances → RSS News** tab.
