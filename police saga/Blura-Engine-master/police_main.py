"""
Entry point for Police Saga Blura Engine.
  python police_main.py          — run once then schedule every 15 min
  python police_main.py --once   — run once and exit
"""
import sys
import schedule
import time
from police_rss import run_scraper

def main():
    once = '--once' in sys.argv
    run_scraper()
    if once:
        print('[police_main] Single run complete. Exiting.')
        return
    schedule.every(15).minutes.do(run_scraper)
    print('[police_main] Scheduler started — scraping every 15 minutes.')
    while True:
        schedule.run_pending()
        time.sleep(30)

if __name__ == '__main__':
    main()
