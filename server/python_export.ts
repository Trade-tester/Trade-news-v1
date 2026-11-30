export function generateAlwaysOnDeploymentBundle(): {
  pythonCollector: string;
  systemdService: string;
  dockerCompose: string;
  readme: string;
} {
  const pythonCollector = `#!/usr/bin/env python3
"""
DalalWire Always-On Headless Python News Collector
Zero-cost open-source daemon for local machine (Windows/macOS/Linux) or VPS.
Requirements: pip install feedparser requests
"""
import hashlib
import logging
import os
import sqlite3
import time
from datetime import datetime, timezone
import feedparser
import requests

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")

DB_PATH = os.getenv("DALALWIRE_DB", "dalalwire_headless.db")
ALERT_WEBHOOK_URL = os.getenv("ALERT_WEBHOOK_URL", "")

SOURCES = [
    ("nse-announcements", "https://www.nseindia.com/api/corporate-announcements?index=equities", "json", 20),
    ("rbi-press", "https://www.rbi.org.in/pressreleases_rss.xml", "rss", 20),
    ("sebi-press", "https://www.sebi.gov.in/sebirss.xml", "rss", 25),
    ("moneycontrol-markets", "https://www.moneycontrol.com/rss/marketreports.xml", "rss", 20),
    ("et-markets", "https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms", "rss", 20),
    ("livemint-markets", "https://www.livemint.com/rss/markets", "rss", 20),
    ("bs-markets", "https://www.business-standard.com/rss/markets-106.rss", "rss", 25),
    ("cnbctv18-market", "https://www.cnbctv18.com/commonfeeds/v1/cne/rss/market.xml", "rss", 20),
    ("fed-press", "https://www.federalreserve.gov/feeds/press_all.xml", "rss", 30),
]

CRITICAL_KWS = ("rbi repo", "monetary policy", "mpc", "rate cut", "rate hike", "emergency", "sebi ban", "fomc", "war")
HIGH_KWS = ("inflation", "cpi", "gdp", "fii", "dii", "crude oil", "brent", "earnings", "rupee", "bond yield", "nifty", "bank nifty", "sensex")

def init_db():
    conn = sqlite3.connect(DB_PATH)
    conn.execute("CREATE TABLE IF NOT EXISTS seen (dedupe_key TEXT PRIMARY KEY, headline TEXT, source TEXT, detected_at TEXT)")
    conn.commit()
    return conn

def classify(text: str):
    low = text.lower()
    if any(k in low for k in CRITICAL_KWS):
        return "CRITICAL"
    if any(k in low for k in HIGH_KWS):
        return "HIGH"
    return "MEDIUM"

def send_webhook(payload: dict):
    if not ALERT_WEBHOOK_URL.startswith("https://"):
        return
    try:
        requests.post(ALERT_WEBHOOK_URL, json=payload, timeout=8)
    except Exception as exc:
        logging.warning("Webhook error: %s", exc)

def poll_once(conn):
    headers = {"User-Agent": "Mozilla/5.0 (compatible; DalalWirePython/1.0)", "Referer": "https://www.nseindia.com/"}
    for sid, url, kind, _ in SOURCES:
        try:
            resp = requests.get(url, headers=headers, timeout=9)
            if resp.status_code != 200:
                continue
            entries = []
            if kind == "json":
                for row in resp.json()[:20]:
                    entries.append((f"{row.get('sm_name','')}: {row.get('desc','')}", url))
            else:
                parsed = feedparser.parse(resp.content)
                for e in parsed.entries[:20]:
                    entries.append((e.get("title", ""), e.get("link", url)))
            for headline, link in entries:
                if not headline:
                    continue
                dkey = hashlib.sha256(f"{sid}::{link}::{headline}".encode()).hexdigest()[:24]
                cur = conn.execute("SELECT 1 FROM seen WHERE dedupe_key = ?", (dkey,)).fetchone()
                if cur:
                    continue
                now_iso = datetime.now(timezone.utc).isoformat()
                conn.execute("INSERT INTO seen VALUES (?, ?, ?, ?)", (dkey, headline, sid, now_iso))
                conn.commit()
                prio = classify(headline)
                if prio in ("CRITICAL", "HIGH"):
                    send_webhook({"priority": prio, "headline": headline, "source": sid, "detectedAt": now_iso, "url": link})
                    logging.info("[%s] %s: %s", prio, sid, headline)
        except Exception as exc:
            logging.warning("Source %s error: %s", sid, exc)

if __name__ == "__main__":
    db = init_db()
    logging.info("DalalWire standalone Python collector started.")
    while True:
        poll_once(db)
        time.sleep(20)
`;

  const systemdService = `[Unit]
Description=DalalWire Autonomous Indian Market News Intelligence Service
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/dalalwire
Environment=NODE_ENV=production
EnvironmentFile=/opt/dalalwire/.env
ExecStart=/usr/bin/npx tsx server.ts
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
`;

  const dockerCompose = `services:
  dalalwire:
    build: .
    restart: unless-stopped
    ports:
      - "3000:3000"
    env_file:
      - .env
    volumes:
      - ./data:/app/data
`;

  const readme = `# DalalWire Always-On Deployment Guide

## Important Operating Note
For uninterrupted 24/7 news collection and alerts when your browser dashboard is closed, the host machine running the collector must remain powered on and connected to the internet.

## Option A: Run This Full-Stack Platform Locally on Startup (Linux systemd)
1. Clone/copy this project to /opt/dalalwire and run \`npm install && npm run build\`.
2. Create \`/opt/dalalwire/.env\` with your free-tier \`GEMINI_API_KEY\` (optional) and optional \`ALERT_WEBHOOK_URL\`.
3. Install \`dalalwire.service\` into \`/etc/systemd/system/dalalwire.service\`.
4. Run \`sudo systemctl enable --now dalalwire\`.

## Option B: Headless Python Collector Script
Run \`python3 collector_service.py\`. It polls RBI, SEBI, NSE, Moneycontrol, Economic Times, Mint, Business Standard, CNBC-TV18, and the US Federal Reserve every 20 seconds and persists seen hashes in SQLite.

## Option C: Cloud Run / Always-On Container
Deploy via Docker Compose (\`docker compose up -d\`) or keep the service running privately on your own machine or low-cost Linux VPS.
`;

  return { pythonCollector, systemdService, dockerCompose, readme };
}
