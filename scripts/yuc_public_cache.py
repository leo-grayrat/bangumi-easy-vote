"""Bounded HTTP cache for public stylesheets and fonts, never visual assets."""
import email.utils
import json
import pathlib
import re
import sqlite3
import time
from urllib.parse import urlsplit
from contextlib import contextmanager

MAX_PUBLIC_CACHE = 64 * 1024 * 1024
MAX_AGE = 24 * 3600

def expiry(headers, now, response_time=None, response_delay=0):
    response_time = now if response_time is None else response_time
    control = headers.get("Cache-Control", "").lower()
    if re.search(r"(?:^|,)\s*(?:private|no-store)(?:\s*[,=]|$)", control):
        return None
    if re.search(r"(?:^|,)\s*no-cache(?:\s*[,=]|$)", control):
        return now
    match = re.search(r"(?:^|,)\s*max-age\s*=\s*\"?(\d+)", control)
    try:
        age = max(0, int(headers.get("Age", "0")))
    except ValueError:
        age = 0
    try:
        date = email.utils.parsedate_to_datetime(headers["Date"]).timestamp()
    except (KeyError,ValueError,TypeError,OverflowError):
        date = response_time
    current_age = max(0,response_time-date,age+max(0,response_delay)) + max(0,now-response_time)
    if match:
        return now + min(MAX_AGE,max(0,int(match.group(1))-current_age))
    try:
        expires = email.utils.parsedate_to_datetime(headers["Expires"]).timestamp()
        return now + min(MAX_AGE,max(0,expires-date-current_age))
    except (KeyError, ValueError, TypeError, OverflowError):
        return now

class PublicCache:
    def __init__(self, directory):
        self.path = None
        if directory:
            directory = pathlib.Path(directory)
            directory.mkdir(parents=True, exist_ok=True)
            self.path = directory / "http-v2.sqlite3"
            with self.connect() as db:
                db.execute("""CREATE TABLE IF NOT EXISTS resources (
                    url TEXT PRIMARY KEY, body BLOB NOT NULL, mime TEXT, final TEXT,
                    headers TEXT NOT NULL, expires REAL NOT NULL, accessed REAL NOT NULL)""")

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.path,timeout=5)
        try:
            with db:
                yield db
        finally:
            db.close()

    def get(self, url):
        if self.path is None or urlsplit(url).scheme != "https":
            return None
        with self.connect() as db:
            row = db.execute("SELECT body,mime,final,headers,expires FROM resources WHERE url=?", (url,)).fetchone()
            if row:
                db.execute("UPDATE resources SET accessed=? WHERE url=?", (time.time(),url))
                return (*row[:3], json.loads(row[3]), row[4])
        return None

    def delete(self, url):
        if self.path:
            with self.connect() as db:
                db.execute("DELETE FROM resources WHERE url=?", (url,))

    def put(self, url, body, mime, final, headers, *, response_time=None, response_delay=0):
        if self.path is None or urlsplit(url).scheme != "https" or final != url:
            return
        now = time.time()
        until = expiry(headers, now,response_time,response_delay)
        vary = {v.strip().lower() for v in headers.get("Vary","").split(",") if v.strip()}
        if until is None or vary - {"user-agent","accept-encoding","accept"} or "Set-Cookie" in headers:
            self.delete(url)
            return
        relevant = {k:v for k,v in headers.items()
                    if k.lower() in ("cache-control","expires","age","date","etag","last-modified","vary")}
        # Do not retain responses with neither freshness nor validators.
        if until <= now and not (headers.get("ETag") or headers.get("Last-Modified")):
            self.delete(url)
            return
        with self.connect() as db:
            db.execute("INSERT OR REPLACE INTO resources VALUES (?,?,?,?,?,?,?)",
                       (url, body, mime, final, json.dumps(relevant), until, now))
            total = db.execute("SELECT coalesce(sum(length(body)),0) FROM resources").fetchone()[0]
            if total > MAX_PUBLIC_CACHE:
                for old_url, size in db.execute("SELECT url,length(body) FROM resources ORDER BY accessed").fetchall():
                    db.execute("DELETE FROM resources WHERE url=?", (old_url,))
                    total -= size
                    if total <= MAX_PUBLIC_CACHE:
                        break
