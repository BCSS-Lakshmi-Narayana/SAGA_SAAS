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
DB_NAME=test
COHERE_API_KEY=          # optional — enables Hindi/Telugu → English translation
```

## Run

```bash
# One-shot scrape
python political_main.py --once

# Continuous (every 15 minutes)
python political_main.py
```

## What it does

1. Fetches ~40+ RSS feeds (national English, Telangana English, Hindi, Telugu, Google News)
2. Filters articles for Indian political / Telangana / Karimnagar relevance
3. Detects language (en / hi / te)
4. Classifies into categories: politics, crime, development, agriculture, health, etc.
5. Detects Telangana district from article text
6. Optionally translates Hindi/Telugu titles+summaries to English via Cohere
7. Deduplicates via semantic similarity (sentence-transformers)
8. Upserts into MongoDB `newsarticles` collection

The Node.js backend serves these articles at `/api/news` and the frontend
displays them in the **Grievances → RSS News** tab.
