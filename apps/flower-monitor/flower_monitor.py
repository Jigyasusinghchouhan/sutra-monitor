#!/usr/bin/env python3
"""
Fetches Celery worker status from one or more Flower instances and emails a
consolidated HTML report — so you don't have to check the dashboard manually.

Two scheduled run modes (systemd timers or cron):

  1. Full report (no flags): fetches every configured instance, sends a
     status-report email showing only currently-reachable instances, an
     Instance Reachability summary (curl check), and the per-worker tables
     — everything sorted with DOWN items on top. Also runs the threshold
     check below (reusing the same fetch). Recommended cadence: every 30 min.

  2. --alert-only: the 2-min check. Combines the required Celery workers
     ([thresholds] required_workers) AND raw instance reachability (curl)
     into ONE alert email. Sends nothing at all when everything's fine.
     Only sends when something's state actually CHANGES (down for N
     consecutive checks, or recovered) — no repeat notifications for
     something that's still in the same state. Recommended cadence: every
     2 min.

--ping-check also still exists as a standalone manual/ad-hoc tool (sends a
DOWN-only email per instance immediately, no debounce) — it's no longer
meant to be on its own timer now that reachability is folded into
--alert-only, but it's handy for testing.

Configure everything in config.ini (copy config.ini.example -> config.ini
and fill it in), then schedule this with systemd timers or cron.
"""

import argparse
import configparser
import fcntl
import html as html_lib
import json
import logging
import os
import smtplib
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from logging.handlers import TimedRotatingFileHandler
from pathlib import Path

import requests
from bs4 import BeautifulSoup
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

BASE_DIR = Path(__file__).parent
CONFIG_PATH = BASE_DIR / "config.ini"
STATE_PATH = BASE_DIR / "alert_state.json"
# Separate lock per mode: alert-only (2 min) and the full report (30 min) are
# independent jobs on independent schedules. They used to share one lock,
# which meant a slow alert-only run could make a report cycle silently
# no-op with zero email sent — see SingleInstanceLock usage in main(). Each
# lock still prevents its OWN mode from double-running if one cycle overruns
# into the next, which is the actual thing worth guarding against.
REPORT_LOCK_PATH = BASE_DIR / ".flower_report.lock"
ALERT_LOCK_PATH = BASE_DIR / ".flower_alert.lock"
PING_LOCK_PATH = BASE_DIR / ".flower_ping.lock"
LOG_DIR = BASE_DIR / "logs"
LOG_DIR.mkdir(exist_ok=True)
LOG_PATH = LOG_DIR / "app.log"

logger = logging.getLogger("flower_report")
logger.setLevel(logging.INFO)
# Rotates at midnight into date-stamped files (app.log.YYYY-MM-DD) and keeps
# the last 7 days automatically - older rotated files are deleted, not just
# left to accumulate like the old size-based RotatingFileHandler did.
_handler = TimedRotatingFileHandler(LOG_PATH, when="midnight", backupCount=7, encoding="utf-8")
_handler.suffix = "%Y-%m-%d"
_handler.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s"))
logger.addHandler(_handler)
_console = logging.StreamHandler(sys.stdout)
_console.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s"))
logger.addHandler(_console)


def make_session():
    """HTTP session with automatic retries (transient network/5xx errors)."""
    session = requests.Session()
    retry = Retry(
        total=2,
        backoff_factor=1.0,  # 1s, 2s between retries — kept short since fetches now run
        status_forcelist=[500, 502, 503, 504],  # concurrently; total worst case per
        allowed_methods=["GET"],                 # instance is ~timeout*3 + backoff, and
    )                                             # that no longer stacks across instances.
    adapter = HTTPAdapter(max_retries=retry)
    session.mount("https://", adapter)
    session.mount("http://", adapter)
    return session


HTTP = make_session()
FETCH_TIMEOUT = 15  # seconds, per HTTP attempt


class SingleInstanceLock:
    """
    Prevents overlapping runs (e.g. if one run hangs past the next
    scheduled trigger). Uses a plain flock on a lockfile.
    """
    def __init__(self, path):
        self.path = path
        self.fh = None

    def __enter__(self):
        self.fh = open(self.path, "w")
        try:
            fcntl.flock(self.fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            logger.warning("Another run is already in progress. Exiting without action.")
            sys.exit(0)
        return self

    def __exit__(self, *exc):
        fcntl.flock(self.fh, fcntl.LOCK_UN)
        self.fh.close()


REQUIRED_INSTANCE_KEYS = ["url", "required_workers", "environment"]
VALID_ENVIRONMENTS = {"stage", "prod"}


def load_config():
    if not CONFIG_PATH.exists():
        sys.exit(f"Missing config file: {CONFIG_PATH}. Copy config.ini.example to config.ini and fill it in.")
    # interpolation=None: several config values (e.g. the Teams webhook URL's
    # URL-encoded query string, "...%2Ftriggers...") contain literal '%'
    # characters. Default ConfigParser interpolation treats '%' as its own
    # syntax and raises InterpolationSyntaxError just reading the value back.
    cfg = configparser.ConfigParser(interpolation=None)
    cfg.read(CONFIG_PATH)
    validate_instances_config(cfg)
    return cfg


RESERVED_SECTIONS = {"flower", "thresholds", "monitoring", "smtp", "teams"}


def instance_names(cfg):
    """
    Names of the Flower instances: those listed in [flower] instances=, PLUS every other section that fully declares an
    instance (url + required_workers + environment). Adding a new [section] to config.ini is therefore enough - no
    need to also edit the instances= line. A section with a url but missing keys is skipped with a warning, so a
    half-edited config never stops the monitor.
    """
    listed = [n.strip() for n in cfg["flower"].get("instances", "").split(",") if n.strip()] if "flower" in cfg else []
    found = []
    for name in cfg.sections():
        if name in RESERVED_SECTIONS or name in listed:
            continue
        section = cfg[name]
        missing = [k for k in REQUIRED_INSTANCE_KEYS if not section.get(k, "").strip()]
        if not missing:
            found.append(name)
        elif section.get("url", "").strip():
            logger.warning(f"[{name}] looks like an instance but is missing {', '.join(missing)} - ignored until complete.")
    return listed + found


def validate_instances_config(cfg):
    """
    Every instance in [flower] instances= must fully declare its own
    url/required_workers/environment —
    no falling back to a shared/global default. This is what lets a new
    instance (e.g. [stage7]) be added purely by editing config.ini: there's
    no code-level assumption about which worker set
    applies, so nothing can silently reuse another instance's settings.
    """
    if "flower" not in cfg:
        return
    names = instance_names(cfg)

    errors = []
    for name in names:
        if name not in cfg:
            errors.append(f"[{name}] section is missing (listed in [flower] instances=)")
            continue
        section = cfg[name]
        for key in REQUIRED_INSTANCE_KEYS:
            if not section.get(key, "").strip():
                errors.append(f"[{name}] is missing required '{key}='")
        environment = section.get("environment", "").strip()
        if environment and environment not in VALID_ENVIRONMENTS:
            errors.append(f"[{name}] has environment='{environment}' - must be one of {sorted(VALID_ENVIRONMENTS)}")

    if errors:
        sys.exit("Invalid config.ini - every instance must fully define its own settings:\n  " + "\n  ".join(errors))


def get_instance_setting(cfg, instance_label, key):
    """Reads a required per-instance setting. Raises loudly if missing rather
    than silently falling back to some other instance's value or a hardcoded
    default — for SSH-executed service actions, a wrong guess is dangerous."""
    if instance_label not in cfg or not cfg[instance_label].get(key, "").strip():
        raise ValueError(f"[{instance_label}] is missing required '{key}=' in config.ini")
    return cfg[instance_label][key].strip()


def get_required_workers_for_instance(cfg, instance_label):
    raw = cfg[instance_label].get("required_workers", "") if instance_label in cfg else ""
    return [w.strip() for w in raw.split(",") if w.strip()]


def get_instances(cfg):
    """
    Returns a list of (label, url, username, password) for every configured
    Flower instance. Supports multiple instances via:
        [flower]
        instances = callmanager1,callmanager2,callmanager3

        [callmanager1]
        url = https://callmanager.sutra.breezestay.in/flower
        username = admin
        password = admin
    """
    flower = cfg["flower"]
    names = instance_names(cfg)

    if not names:
        # Fallback: single-instance config (old style, [flower] has url/username/password directly)
        return [("default", flower["url"], flower.get("username", ""), flower.get("password", ""))]

    instances = []
    for name in names:
        section = cfg[name]
        instances.append((name, section["url"], section.get("username", ""), section.get("password", "")))
    return instances


def get_instance_active_hours(cfg, instance_label):
    """Return the active-hours window for an instance. Defaults to 24x7."""
    if instance_label in cfg and cfg[instance_label].get("active_hours"):
        return cfg[instance_label].get("active_hours", "24x7").strip()
    if "thresholds" in cfg and cfg["thresholds"].get("active_hours"):
        return cfg["thresholds"].get("active_hours", "24x7").strip()
    return "24x7"


def is_expected_up_after_cutoff(instance_label, cfg, now=None):
    """Until 10:30 AM we check every configured instance. After that we only monitor
    instances that are expected to be running (e.g. 24x7 or 9am-10pm)."""
    if now is None:
        now = datetime.now()

    cutoff = datetime.strptime("10:30", "%H:%M").time()
    if now.time() <= cutoff:
        return True

    active_hours = get_instance_active_hours(cfg, instance_label).lower().replace("*", "").strip()
    if active_hours in ("off", "disabled", "inactive", "stopped", "stop", "not_running", "none", "na"):
        return False
    if active_hours in ("24x7", "24x7 ", "always", "all_day", "all-day"):
        return True

    # Accept common formats like "9am-10pm", "9:00am-10:00pm", "9-22".
    stripped = active_hours.replace(" ", "")
    if "-" not in stripped:
        return True

    def parse_hour(token):
        token = token.lower()
        if token.endswith("am"):
            hour = int(token[:-2])
            return 0 if hour == 12 else hour
        if token.endswith("pm"):
            hour = int(token[:-2])
            return 12 if hour == 12 else hour + 12
        return int(token)

    try:
        start_text, end_text = stripped.split("-", 1)
        start_hour = parse_hour(start_text)
        end_hour = parse_hour(end_text)
        current_hour = now.hour
        if end_hour <= start_hour:
            return True
        return start_hour <= current_hour < end_hour
    except ValueError:
        return True


def filter_instances_for_monitoring(cfg, instances=None, now=None):
    """Only include expected-live instances after 10:30 AM."""
    if instances is None:
        instances = get_instances(cfg)
    if now is None:
        now = datetime.now()
    filtered = []
    for label, url, username, password in instances:
        if is_expected_up_after_cutoff(label, cfg, now):
            filtered.append((label, url, username, password))
    return filtered


def fetch_dashboard_html(url, username, password):
    """Fetch the raw HTML of a Flower instance's dashboard page. Retries transient failures."""
    base_url = url.rstrip("/")
    auth = (username, password) if username and password else None
    resp = HTTP.get(f"{base_url}/", auth=auth, timeout=FETCH_TIMEOUT)
    resp.raise_for_status()
    return resp.text


def build_rows(html_text):
    """
    Parse the Flower dashboard's workers table directly from HTML.
    Columns: Worker, Status, Active, Processed, Failed, Succeeded, Retried, Load Average.
    This mirrors the dashboard exactly, since Flower doesn't expose these
    aggregated counters via its REST API.
    """
    soup = BeautifulSoup(html_text, "html.parser")
    rows = []
    for row in soup.select("table tbody tr"):
        cols = [c.get_text(strip=True) for c in row.find_all("td")]
        if len(cols) < 8:
            continue
        status_text = cols[1].strip().lower()
        is_up = status_text in ("true", "online")
        rows.append({
            "worker": cols[0],
            "status": is_up,
            "active": cols[2],
            "processed": cols[3],
            "failed": cols[4],
            "succeeded": cols[5],
            "retried": cols[6],
            "loadavg": cols[7],
        })
    return rows


def fetch_all_instances(instances):
    """
    Fetches every configured Flower instance CONCURRENTLY (not sequentially).
    This matters for the timing budget of the systemd/cron job: fetching N
    instances one-at-a-time means total wall time is the SUM of every
    instance's timeout+retries — one slow/dead instance delays the whole
    run and can push it past the service's TimeoutStartSec. Fetching in
    parallel bounds total wall time to roughly the slowest single instance.

    Returns list of dicts: {label, url, rows (or None), error (or None)}.
    """
    results = []
    with ThreadPoolExecutor(max_workers=max(len(instances), 1)) as pool:
        future_to_instance = {
            pool.submit(fetch_dashboard_html, url, username, password): (label, url)
            for label, url, username, password in instances
        }
        for future in as_completed(future_to_instance):
            label, url = future_to_instance[future]
            try:
                html_text = future.result()
                rows = build_rows(html_text)
                results.append({"label": label, "url": url, "rows": rows, "error": None})
                logger.info(f"[{label}] OK - {len(rows)} workers")
            except Exception as e:
                results.append({"label": label, "url": url, "rows": None, "error": str(e)})
                logger.error(f"[{label}] FAILED - {e}")

    # Keep output order stable (matches config order) instead of completion order.
    order = {label: i for i, (label, _, _, _) in enumerate(instances)}
    results.sort(key=lambda r: order.get(r["label"], 0))
    return results


# ------------------------------------------------------------------ #
# Raw reachability check (--ping-check) - independent of the Flower    #
# dashboard scrape above. Checks whether the HOST responds at all,     #
# not whether specific workers are running on it.                     #
# ------------------------------------------------------------------ #

PING_TIMEOUT_SECONDS = 5


def curl_check_instance(label, url):
    """
    Runs: curl -v --connect-timeout 5 --max-time 5 <url>/flower/
    (via -o /dev/null -s -w '%{http_code}' instead of raw -v output, since
    we need the status/exit code back in the script, not printed to a
    terminal — functionally identical decision, just machine-readable.)

    ANY HTTP response — 200, 301, 302, 401, 403, 404, etc. — counts as UP:
    it proves the host is listening and answering HTTP at all, which is
    the point of this check (Flower's own auth/routing status doesn't
    matter here). A connection failure, timeout, or any curl error
    (e.g. exit code 28 = timeout) counts as DOWN.
    """
    base_url = url.rstrip("/")
    target = base_url if base_url.endswith("/flower") else f"{base_url}/flower"
    target = f"{target}/"

    try:
        result = subprocess.run(
            [
                "curl",
                "--connect-timeout", str(PING_TIMEOUT_SECONDS),
                "--max-time", str(PING_TIMEOUT_SECONDS),
                "-o", "/dev/null",
                "-s",
                "-w", "%{http_code}",
                target,
            ],
            capture_output=True,
            text=True,
            timeout=PING_TIMEOUT_SECONDS + 3,  # small buffer above curl's own cap
        )
    except subprocess.TimeoutExpired:
        return {"label": label, "url": target, "up": False, "detail": "curl subprocess timed out"}
    except FileNotFoundError:
        return {"label": label, "url": target, "up": False, "detail": "curl is not installed on this host"}

    if result.returncode != 0:
        stderr_tail = (result.stderr or "").strip().splitlines()[-1] if result.stderr else ""
        detail = f"curl exit code {result.returncode}"
        if stderr_tail:
            detail += f" ({stderr_tail})"
        return {"label": label, "url": target, "up": False, "detail": detail}

    http_code = (result.stdout or "").strip()
    return {"label": label, "url": target, "up": True, "detail": f"HTTP {http_code}"}


# ------------------------------------------------------------------ #
# Shared email styling - one small design system so the report email,  #
# the critical alert email, and the single-instance ping alert all     #
# read as the same product instead of three differently-styled emails. #
# ------------------------------------------------------------------ #

EMAIL_FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
EMAIL_BG = "#f3f4f6"
EMAIL_CARD_BG = "#ffffff"
EMAIL_BORDER = "#e5e7eb"
EMAIL_TEXT = "#111827"
EMAIL_MUTED = "#6b7280"
EMAIL_BRAND = "#4338ca"

EMAIL_SUCCESS = {"text": "#15803d", "bg": "#f0fdf4", "border": "#86efac"}
EMAIL_DANGER = {"text": "#b91c1c", "bg": "#fef2f2", "border": "#fca5a5"}
EMAIL_WARNING = {"text": "#b45309", "bg": "#fffbeb", "border": "#fde68a"}
EMAIL_INFO = {"text": "#1d4ed8", "bg": "#eff6ff", "border": "#93c5fd"}

TH_STYLE = (
    f"text-align:left;padding:8px 12px;font-size:11px;text-transform:uppercase;"
    f"letter-spacing:.04em;color:{EMAIL_MUTED};border-bottom:1px solid {EMAIL_BORDER};white-space:nowrap;"
)
TD_STYLE = f"padding:10px 12px;color:{EMAIL_MUTED};border-bottom:1px solid {EMAIL_BORDER};"
TD_STRONG_STYLE = f"padding:10px 12px;color:{EMAIL_TEXT};font-weight:600;border-bottom:1px solid {EMAIL_BORDER};"


def render_email_shell(title, subtitle, body_html):
    """
    Wraps template-specific body_html in the header/card/footer shell shared
    by every outbound email (report, alert, ping) so they read as one
    consistent product instead of three differently-styled one-offs.
    """
    checked_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    subtitle_html = f'<div style="font-size:13px;color:{EMAIL_MUTED};margin-top:2px;">{subtitle}</div>' if subtitle else ""
    return f"""
    <html>
    <body style="margin:0;padding:24px 12px;background:{EMAIL_BG};font-family:{EMAIL_FONT};">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:680px;margin:0 auto;">
        <tr>
          <td style="padding:0 4px 16px 4px;">
            <div style="font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:{EMAIL_BRAND};">Sutra &middot; Celery Monitoring</div>
            <div style="font-size:20px;font-weight:700;color:{EMAIL_TEXT};margin-top:4px;">{html_lib.escape(title)}</div>
            {subtitle_html}
          </td>
        </tr>
        <tr>
          <td style="background:{EMAIL_CARD_BG};border:1px solid {EMAIL_BORDER};border-radius:12px;padding:20px;">
            {body_html}
          </td>
        </tr>
        <tr>
          <td style="padding:14px 4px 0 4px;font-size:11px;color:{EMAIL_MUTED};">
            Automated message from flower-monitor &middot; {checked_at}
          </td>
        </tr>
      </table>
    </body>
    </html>
    """


def send_ping_alert(cfg, result):
    """Sends one email for one instance's ping result — see module docstring for why this is per-instance, not batched."""
    label = result["label"]
    checked_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")

    if result["up"]:
        symbol_line = f"✅ {label} is UP"
        palette = EMAIL_SUCCESS
    else:
        symbol_line = f"❌ {label} is DOWN"
        palette = EMAIL_DANGER

    subject = symbol_line
    body_html = f"""
    <div style="background:{palette['bg']};border:1px solid {palette['border']};border-radius:8px;padding:16px;">
      <div style="font-size:16px;font-weight:700;color:{palette['text']};">{html_lib.escape(symbol_line)}</div>
      <div style="font-size:12px;color:{EMAIL_MUTED};margin-top:6px;">{html_lib.escape(result['url'])}</div>
      <div style="font-size:12px;color:{EMAIL_MUTED};margin-top:2px;">{html_lib.escape(result['detail'])} &mdash; checked {checked_at}</div>
    </div>
    """
    body = render_email_shell("Instance Reachability Alert", "", body_html)
    alert_to = cfg["thresholds"].get("alert_to_email") if "thresholds" in cfg else None
    alert_to = alert_to or cfg["smtp"]["to_email"]
    smtp_cfg_copy = dict(cfg["smtp"])
    smtp_cfg_copy["to_email"] = alert_to
    cfg_for_send = configparser.ConfigParser(interpolation=None)
    cfg_for_send["smtp"] = smtp_cfg_copy
    send_email(cfg_for_send, body, subject)
    logger.info(f"{symbol_line} ({result['detail']}) - alert email sent")


def run_ping_check(cfg, send_alerts=True, alert_on_up=False, instances=None):
    """
    Checks every configured instance concurrently.

    send_alerts=True, alert_on_up=False (the --ping-check default): sends an
    alert email only for instances that are DOWN, as soon as that instance's
    own result is in — does not wait for the slowest instance, and does not
    batch results into a single combined email. UP instances are logged but
    not emailed, since they're already visible in the merged report section.

    send_alerts=False: silent collection only, used when this check is
    folded into the main 30-min report instead of firing its own emails.
    """
    if instances is None:
        instances = filter_instances_for_monitoring(cfg)
    if not instances:
        logger.info("No instances expected to be running at this time. Skipping ping-check.")
        return []

    results = []
    with ThreadPoolExecutor(max_workers=len(instances)) as pool:
        future_to_label = {
            pool.submit(curl_check_instance, label, url): label
            for label, url, _username, _password in instances
        }
        for future in as_completed(future_to_label):
            label = future_to_label[future]
            try:
                result = future.result()
            except Exception as e:
                # Should not normally happen (curl_check_instance catches its own errors),
                # but never let one instance's unexpected failure kill the whole check.
                result = {"label": label, "url": "", "up": False, "detail": f"unexpected error: {e}"}
            results.append(result)

            if send_alerts and (alert_on_up or not result["up"]):
                try:
                    send_ping_alert(cfg, result)
                except Exception as e:
                    logger.error(f"[{label}] ping-check email failed to send: {e}")
            elif not result["up"]:
                logger.warning(f"[{label}] DOWN via ping-check: {result['detail']}")
            else:
                logger.info(f"[{label}] UP via ping-check: {result['detail']}")

    return results


def render_ping_summary(ping_results):
    """Compact reachability table for the top of the main report — raw HTTP reachability, independent of worker status."""
    if not ping_results:
        return ""

    # Stable order: down instances first, so problems are visible without scrolling.
    ordered = sorted(ping_results, key=lambda r: (r["up"], r["label"]))

    rows = "\n".join(
        f"<tr>"
        f'<td style="{TD_STRONG_STYLE}">{html_lib.escape(r["label"])}</td>'
        f'<td style="{TD_STYLE}">{status_cell(r["up"])}</td>'
        f'<td style="{TD_STYLE}">{html_lib.escape(r["detail"])}</td>'
        f"</tr>"
        for r in ordered
    )

    return f"""
    <div style="margin-bottom:24px;">
      <div style="font-size:15px;font-weight:700;color:{EMAIL_TEXT};margin-bottom:2px;">Instance Reachability</div>
      <div style="font-size:12px;color:{EMAIL_MUTED};margin-bottom:8px;">Raw HTTP check (curl) &mdash; independent of the per-worker status below.</div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:13px;">
        <tr>
          <th style="{TH_STYLE}">Instance</th><th style="{TH_STYLE}">Reachability</th><th style="{TH_STYLE}">Detail</th>
        </tr>
        {rows}
      </table>
    </div>
    """


def status_cell(ok):
    palette = EMAIL_SUCCESS if ok else EMAIL_DANGER
    label = "UP" if ok else "DOWN"
    return (
        f'<span style="display:inline-block;padding:2px 10px;border-radius:999px;'
        f'font-size:11px;font-weight:700;letter-spacing:.03em;'
        f'background:{palette["bg"]};color:{palette["text"]};border:1px solid {palette["border"]};">{label}</span>'
    )


def render_instance_table(label, url, rows):
    ordered_rows = sorted(rows, key=lambda r: r["status"])  # False (down) sorts before True (up)
    table_rows = "\n".join(
        f"<tr>"
        f'<td style="{TD_STRONG_STYLE}">{html_lib.escape(r["worker"])}</td>'
        f'<td style="{TD_STYLE}">{status_cell(r["status"])}</td>'
        f'<td style="{TD_STYLE}">{html_lib.escape(r["active"])}</td>'
        f'<td style="{TD_STYLE}">{html_lib.escape(r["processed"])}</td>'
        f'<td style="{TD_STYLE}">{html_lib.escape(r["failed"])}</td>'
        f'<td style="{TD_STYLE}">{html_lib.escape(r["succeeded"])}</td>'
        f'<td style="{TD_STYLE}">{html_lib.escape(r["retried"])}</td>'
        f'<td style="{TD_STYLE}">{html_lib.escape(r["loadavg"])}</td>'
        f"</tr>"
        for r in ordered_rows
    )

    return f"""
    <div style="margin-bottom:24px;">
      <div style="font-size:15px;font-weight:700;color:{EMAIL_TEXT};margin-bottom:2px;">{html_lib.escape(label)}</div>
      <div style="font-size:12px;color:{EMAIL_MUTED};margin-bottom:8px;">{html_lib.escape(url)}</div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:13px;">
        <tr>
          <th style="{TH_STYLE}">Worker</th><th style="{TH_STYLE}">Status</th><th style="{TH_STYLE}">Active</th><th style="{TH_STYLE}">Processed</th>
          <th style="{TH_STYLE}">Failed</th><th style="{TH_STYLE}">Succeeded</th><th style="{TH_STYLE}">Retried</th><th style="{TH_STYLE}">Load Average</th>
        </tr>
        {table_rows}
      </table>
    </div>
    """


def render_html(instance_results, ping_results=None):
    """
    instance_results: list of dicts with keys: label, url, rows (or None), error (or None)
    ping_results: optional list from run_ping_check() — raw HTTP reachability per instance,
                  rendered as a summary section above the per-worker tables.

    Only instances that were successfully reached this run get a full table.
    Instances that failed to load are summarized in one line instead of a
    repeated error block every 30 minutes — the dedicated --alert-only job
    (running every 2 min) is what actually pages you about an outage; this
    report is a periodic snapshot, not the alert channel.
    """
    active = [r for r in instance_results if r["error"] is None]
    unreachable = [r for r in instance_results if r["error"] is not None]

    any_worker_down = any(not row["status"] for r in active for row in r["rows"])
    any_ping_down = any(not r["up"] for r in (ping_results or []))
    any_issue = any_worker_down or bool(unreachable) or any_ping_down

    banner = ""
    if any_issue:
        banner = (
            f'<div style="background:{EMAIL_DANGER["bg"]};border:1px solid {EMAIL_DANGER["border"]};'
            f'color:{EMAIL_DANGER["text"]};border-radius:8px;padding:10px 14px;font-weight:700;'
            f'font-size:13px;margin-bottom:16px;">&#9888; One or more workers or instances need attention.</div>'
        )

    unreachable_note = ""
    if unreachable:
        items = "; ".join(
            f"{html_lib.escape(r['label'])} ({html_lib.escape(r['error'])})" for r in unreachable
        )
        unreachable_note = (
            f'<div style="background:{EMAIL_DANGER["bg"]};border:1px solid {EMAIL_DANGER["border"]};'
            f'color:{EMAIL_DANGER["text"]};border-radius:8px;padding:10px 14px;font-size:12px;margin-bottom:16px;">'
            f'Unreachable this run &mdash; not shown below: {items}. '
            f'See the critical-worker alert email for confirmed-outage notifications.</div>'
        )

    ping_section = render_ping_summary(ping_results) if ping_results else ""

    active_ordered = sorted(
        active,
        key=lambda r: (not any(not row["status"] for row in r["rows"]), r["label"]),
    )
    sections = "\n".join(
        render_instance_table(r["label"], r["url"], r["rows"])
        for r in active_ordered
    )

    body_html = f"""
    {banner}
    {ping_section}
    {unreachable_note}
    {sections}
    """
    subtitle = f"{len(active)} active / {len(instance_results)} configured instance(s)"
    return render_email_shell("Celery Worker Status Report", subtitle, body_html)


def send_email(cfg, html_body, subject, retries=3):
    smtp_cfg = cfg["smtp"]
    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = smtp_cfg["from_email"]
    msg["To"] = smtp_cfg["to_email"]
    msg.attach(MIMEText(html_body, "html"))

    last_error = None
    for attempt in range(1, retries + 1):
        try:
            with smtplib.SMTP(smtp_cfg["host"], int(smtp_cfg.get("port", 587)), timeout=20) as server:
                server.starttls()
                server.login(smtp_cfg["username"], smtp_cfg["password"])
                server.sendmail(smtp_cfg["from_email"], smtp_cfg["to_email"].split(","), msg.as_string())
            return
        except Exception as e:
            last_error = e
            logger.warning(f"SMTP send attempt {attempt}/{retries} failed: {e}")
            if attempt < retries:
                time.sleep(5 * attempt)
    raise RuntimeError(f"Failed to send email after {retries} attempts: {last_error}")


# ------------------------------------------------------------------ #
# Threshold / critical-worker alerting                                 #
# ------------------------------------------------------------------ #

def any_instance_has_required_workers(cfg, instances):
    return any(get_required_workers_for_instance(cfg, label) for label, *_ in instances)


def load_alert_state():
    if not STATE_PATH.exists():
        return {}
    try:
        raw = json.loads(STATE_PATH.read_text())
    except Exception:
        logger.warning("alert_state.json is not valid JSON - starting from empty state.")
        return {}

    if not isinstance(raw, dict):
        logger.warning("alert_state.json has an unexpected top-level shape - starting from empty state.")
        return {}

    # Defensively normalize: each instance -> {worker: {"consecutive_fails": int, "alerted": bool}}.
    # Guards against stale/foreign data (e.g. an older script version, a manual edit, or a
    # partial write) that would otherwise crash process_alert_state with something like
    # 'bool' object has no attribute 'get'.
    cleaned = {}
    dropped = 0
    for instance, workers in raw.items():
        if not isinstance(workers, dict):
            dropped += 1
            continue
        cleaned[instance] = {}
        for worker, info in workers.items():
            if worker.startswith("_"):
                cleaned[instance][worker] = info
                continue
            if isinstance(info, dict) and "alerted" in info and "consecutive_fails" in info:
                cleaned[instance][worker] = {
                    "consecutive_fails": int(info.get("consecutive_fails", 0) or 0),
                    "alerted": bool(info.get("alerted", False)),
                }
            else:
                # Old/foreign format (e.g. a bare bool) - treat as "no history yet"
                # rather than crashing or guessing at what it meant.
                dropped += 1
                cleaned[instance][worker] = {"consecutive_fails": 0, "alerted": False}

    if dropped:
        logger.warning(f"Discarded {dropped} malformed entr{'y' if dropped == 1 else 'ies'} from alert_state.json.")

    return cleaned


def save_alert_state(state):
    """Atomic write: write to a temp file then rename, so a crash/kill mid-write
    never leaves alert_state.json corrupted or half-written."""
    fd, tmp_path = tempfile.mkstemp(dir=BASE_DIR, prefix=".alert_state_", suffix=".tmp")
    try:
        with os.fdopen(fd, "w") as f:
            json.dump(state, f, indent=2)
        os.replace(tmp_path, STATE_PATH)
    except Exception:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        raise


def check_required_workers(instance_results, cfg):
    """
    For each instance, check that every worker in ITS OWN required_workers
    (config.ini [<instance>] required_workers=) is present AND up. Returns
    dict: {instance_label: {worker_name: bool_is_ok}}. An instance that
    failed to load entirely counts every required worker as not-ok — this
    is what lets a fully-down machine surface through the same worker-level
    alert path without a separate "instance down" code path.
    """
    status = {}
    for r in instance_results:
        label = r["label"]
        required_workers = get_required_workers_for_instance(cfg, label)
        status[label] = {}
        if r["error"] is not None or r["rows"] is None:
            for w in required_workers:
                status[label][w] = False
            continue
        present = {row["worker"]: row["status"] for row in r["rows"]}
        for w in required_workers:
            status[label][w] = present.get(w, False) is True
    return status


def get_confirm_threshold(cfg):
    """Number of consecutive failed checks required before alerting (default 3)."""
    if "thresholds" not in cfg:
        return 3
    try:
        return int(cfg["thresholds"].get("confirm_checks", 3))
    except ValueError:
        return 3


def process_alert_state(current_status, previous_state, threshold):
    """
    Tracks consecutive failures per (instance, worker). Only fires an alert
    once a worker has been down for `threshold` consecutive checks in a row —
    this avoids false alarms from a single transient blip (network hiccup,
    momentary timeout, etc). Recovery is reported as soon as it's back up.

    previous_state / returned state shape:
        {instance: {worker: {"consecutive_fails": int, "alerted": bool}}}
    """
    updated_state = {}
    newly_broken = []
    newly_recovered = []

    for instance, workers in current_status.items():
        updated_state[instance] = {}
        prev_workers = previous_state.get(instance, {})
        for worker, is_ok in workers.items():
            prev = prev_workers.get(worker, {"consecutive_fails": 0, "alerted": False})

            if is_ok:
                if prev.get("alerted"):
                    newly_recovered.append((instance, worker))
                updated_state[instance][worker] = {"consecutive_fails": 0, "alerted": False}
            else:
                fails = prev.get("consecutive_fails", 0) + 1
                alerted = prev.get("alerted", False)
                if fails >= threshold and not alerted:
                    newly_broken.append((instance, worker))
                    alerted = True
                updated_state[instance][worker] = {"consecutive_fails": fails, "alerted": alerted}
                if not alerted:
                    logger.info(
                        f"{instance}/{worker} down ({fails}/{threshold} consecutive checks) "
                        f"- not yet alerting"
                    )

    return newly_broken, newly_recovered, updated_state


def render_alert_email(newly_broken, newly_recovered, updated_state, threshold, instance_urls=None):
    """
    Styled to match the main report email. Only sent when something actually
    CHANGED state (see process_alert_state) — not on every check — so a
    machine that's been down for hours doesn't re-notify you every 2 min.

    "Worker" here covers both actual Celery worker names (from the Flower
    scrape) and the synthetic "HTTP Reachability" entry (from the curl
    check) — both go through the same debounce/alerting logic, so both can
    show up in the same email. Down items are always sorted to the top,
    both which instance-section comes first and which rows within it.
    """
    instance_urls = instance_urls or {}

    total_items = sum(len([w for w in workers if not w.startswith("_")]) for workers in updated_state.values())
    down_items = sum(
        1 for workers in updated_state.values()
        for w, info in workers.items()
        if not w.startswith("_") and info.get("alerted")
    )
    summary = f'<div style="font-size:13px;color:{EMAIL_MUTED};margin-bottom:16px;">{down_items} of {total_items} monitored item(s) currently down.</div>'


    banners = ""
    if newly_broken:
        items = "".join(f"<li>{html_lib.escape(i)} / {html_lib.escape(w)}</li>" for i, w in newly_broken)
        banners += (
            f'<div style="background:{EMAIL_DANGER["bg"]};border:1px solid {EMAIL_DANGER["border"]};'
            f'border-radius:8px;padding:12px 14px;margin-bottom:12px;">'
            f'<div style="color:{EMAIL_DANGER["text"]};font-weight:700;font-size:13px;margin-bottom:4px;">\U0001f6a8 Confirmed down '
            f'(after {threshold} consecutive checks):</div>'
            f'<ul style="color:{EMAIL_DANGER["text"]};font-size:13px;margin:0;padding-left:20px;">{items}</ul>'
            f'</div>'
        )
    if newly_recovered:
        items = "".join(f"<li>{html_lib.escape(i)} / {html_lib.escape(w)}</li>" for i, w in newly_recovered)
        banners += (
            f'<div style="background:{EMAIL_SUCCESS["bg"]};border:1px solid {EMAIL_SUCCESS["border"]};'
            f'border-radius:8px;padding:12px 14px;margin-bottom:12px;">'
            f'<div style="color:{EMAIL_SUCCESS["text"]};font-weight:700;font-size:13px;margin-bottom:4px;">✅ Recovered:</div>'
            f'<ul style="color:{EMAIL_SUCCESS["text"]};font-size:13px;margin:0;padding-left:20px;">{items}</ul>'
            f'</div>'
        )

    def instance_has_down(workers):
        return any(info.get("alerted") for w, info in workers.items() if not w.startswith("_"))

    ordered_instances = sorted(updated_state.items(), key=lambda kv: (not instance_has_down(kv[1]), kv[0]))

    sections = ""
    for instance, workers in ordered_instances:
        url = instance_urls.get(instance, "")
        reg_workers = {w: info for w, info in workers.items() if not w.startswith("_")}
        ordered_workers = sorted(reg_workers.items(), key=lambda kv: (not kv[1].get("alerted"), kv[0]))
        table_rows = "\n".join(
            f"<tr>"
            f'<td style="{TD_STRONG_STYLE}">{html_lib.escape(worker)}</td>'
            f'<td style="{TD_STYLE}">{status_cell(not info.get("alerted"))}</td>'
            f'<td style="{TD_STYLE}">{info.get("consecutive_fails", 0) if info.get("alerted") else "-"}</td>'
            f"</tr>"
            for worker, info in ordered_workers
        )
        link_html = f'<div style="font-size:12px;color:{EMAIL_MUTED};margin-bottom:8px;">{html_lib.escape(url)}</div>' if url else ""
        sections += f"""
        <div style="margin-bottom:24px;">
          <div style="font-size:15px;font-weight:700;color:{EMAIL_TEXT};margin-bottom:2px;">{html_lib.escape(instance)}</div>
          {link_html}
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:13px;">
            <tr>
              <th style="{TH_STYLE}">Worker</th><th style="{TH_STYLE}">Status</th><th style="{TH_STYLE}">Consecutive Failed Checks</th>
            </tr>
            {table_rows}
          </table>
        </div>
        """

    body_html = f"""
    {summary}
    {banners}
    {sections}
    """
    subtitle = f"{len(updated_state)} instance(s)"
    return render_email_shell("Critical Worker & Service Alert", subtitle, body_html)


def run_threshold_check(cfg, instance_results=None, ping_results=None):
    """
    The 2-min alert check. Combines TWO independent signals into ONE alert
    email: the required Celery workers (from the Flower dashboard scrape)
    AND raw instance-level HTTP reachability (curl, same check used in
    --ping-check / the report's Instance Reachability section). Both go
    through the same consecutive-checks debounce so neither flaps on a
    single blip, and both land in the same email when something's wrong.
    Sends nothing at all when everything's fine.
    """
    threshold = get_confirm_threshold(cfg)

    instances = filter_instances_for_monitoring(cfg)
    if not instances:
        logger.info("No instances expected to be running at this time. Skipping alert check.")
        return

    have_required_workers = any_instance_has_required_workers(cfg, instances)

    if instance_results is None:
        if have_required_workers:
            instance_results = fetch_all_instances(instances)
        else:
            instance_results = []

    if ping_results is None:
        ping_results = run_ping_check(cfg, send_alerts=False, instances=instances)

    if not have_required_workers and not ping_results:
        logger.info("No required_workers configured and no instances to check. Skipping alert check.")
        return

    current_status = check_required_workers(instance_results, cfg) if have_required_workers else {}

    ping_by_label = {r["label"]: r["up"] for r in ping_results}

    # Merge in HTTP Reachability alongside whatever check_required_workers already
    # found - do NOT wipe the worker entries here. check_required_workers already
    # marks every required worker False when the instance's fetch failed, so an
    # unreachable host is represented correctly without discarding the debounce
    # history for its individual workers.
    for label, server_up in ping_by_label.items():
        current_status.setdefault(label, {})
        current_status[label]["HTTP Reachability"] = server_up

    previous_state = load_alert_state()
    newly_broken, newly_recovered, updated_state = process_alert_state(current_status, previous_state, threshold)

    # Preserve metadata keys (starting with '_') from previous state
    for inst in updated_state:
        prev_inst = previous_state.get(inst, {})
        for k, v in prev_inst.items():
            if k.startswith("_"):
                updated_state[inst][k] = v

    # Instances not checked THIS cycle (e.g. outside active_hours right now)
    # keep their full prior entry instead of being dropped when save_alert_state
    # overwrites alert_state.json below - losing an instance here would silently
    # wipe its worker debounce
    # counters the moment it falls outside its active_hours window.
    for inst, workers in previous_state.items():
        if inst not in updated_state:
            updated_state[inst] = workers

    should_alert = bool(newly_broken) or bool(newly_recovered)

    if should_alert:
        instance_urls = {label: url for label, url, *_ in get_instances(cfg)}
        alert_html = render_alert_email(
            newly_broken, newly_recovered, updated_state, threshold, instance_urls
        )
        subject_cfg = cfg["thresholds"].get("alert_subject", "Critical Worker & Service Alert") if "thresholds" in cfg else "Critical Worker & Service Alert"

        http_down = [inst for inst, item in newly_broken if item == "HTTP Reachability"]
        http_up = [inst for inst, item in newly_recovered if item == "HTTP Reachability"]

        if http_down:
            subject = f"🚨 [INSTANCE DOWN] {', '.join(http_down)} Unreachable"
        elif http_up:
            subject = f"✅ [INSTANCE RECOVERED] {', '.join(http_up)} Online"
        elif newly_broken:
            inst_str = ", ".join(list(set(i for i, _ in newly_broken)))
            subject = f"🚨 {subject_cfg} - {inst_str}"
        elif newly_recovered:
            inst_str = ", ".join(list(set(i for i, _ in newly_recovered)))
            subject = f"✅ {subject_cfg} - Recovered - {inst_str}"
        else:
            subject = subject_cfg

        send_teams_alert(cfg, subject, newly_broken, newly_recovered, updated_state)

        if "smtp" in cfg:
            alert_to = (cfg["thresholds"].get("alert_to_email") if "thresholds" in cfg else "") or cfg["smtp"].get("to_email", "")
            smtp_cfg_copy = dict(cfg["smtp"])
            if alert_to:
                smtp_cfg_copy["to_email"] = alert_to
            cfg_for_send = configparser.ConfigParser(interpolation=None)
            cfg_for_send["smtp"] = smtp_cfg_copy
            try:
                send_email(cfg_for_send, alert_html, subject)
                logger.info(
                    f"Alert email sent - {len(newly_broken)} newly broken, {len(newly_recovered)} recovered."
                )
            except Exception as e:
                logger.error(f"Failed to send alert email: {e}")
        else:
            logger.info("SMTP section is not configured/active in config.ini. Skipping email alert.")
    else:
        logger.info("No confirmed state change. No alert sent.")

    save_alert_state(updated_state)


# ------------------------------------------------------------------ #
# Teams notification - mirrors the critical alert email to a Power     #
# Automate webhook (configured in [teams] webhook_url). Best-effort:   #
# email is the primary channel, Teams must never block or fail a run.  #
# ------------------------------------------------------------------ #

def get_teams_webhook_url(cfg):
    if "teams" not in cfg:
        return ""
    return cfg["teams"].get("webhook_url", "").strip()


def send_teams_alert(cfg, subject, newly_broken, newly_recovered, updated_state):
    """
    POSTs the same event the critical alert email covers to the configured
    Teams/Power Automate webhook. Only called from the should_alert branch of
    run_threshold_check, i.e. the same trigger as the email - not the 30-min
    report and not single-instance ping alerts.
    """
    webhook_url = get_teams_webhook_url(cfg)
    if not webhook_url:
        return

    total_items = sum(len([w for w in workers if not w.startswith("_")]) for workers in updated_state.values())
    down_items = sum(
        1 for workers in updated_state.values()
        for w, info in workers.items()
        if not w.startswith("_") and info.get("alerted")
    )

    payload = {
        "title": subject,
        "summary": f"{down_items} of {total_items} monitored item(s) currently down.",
        "newly_broken": [f"{instance} / {worker}" for instance, worker in newly_broken],
        "newly_recovered": [f"{instance} / {worker}" for instance, worker in newly_recovered],
        "service_actions": [],
        "checked_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC"),
    }

    try:
        resp = requests.post(webhook_url, json=payload, timeout=10)
        resp.raise_for_status()
        logger.info("Teams notification sent.")
    except Exception as e:
        # Never let a Teams failure break the run - email already went out
        # (or was attempted) as the primary channel.
        logger.warning(f"Teams notification failed (non-fatal): {e}")


# ------------------------------------------------------------------ #
# Heartbeat (dead-man's-switch) - lets an external monitor detect if   #
# THIS script itself stops running (server down, systemd broken, etc) #
# ------------------------------------------------------------------ #

def get_heartbeat_url(cfg):
    """
    Reads heartbeat_url from [monitoring] (preferred) and falls back to
    [thresholds] for backward compatibility with older config files where
    it was placed there by mistake.
    """
    if "monitoring" in cfg:
        url = cfg["monitoring"].get("heartbeat_url", "").strip()
        if url:
            return url
    if "thresholds" in cfg:
        return cfg["thresholds"].get("heartbeat_url", "").strip()
    return ""


def send_heartbeat(cfg):
    """
    Pings an external heartbeat URL (e.g. https://hc-ping.com/<uuid> from
    healthchecks.io) on every successful run. If configured, that external
    service will alert you if it DOESN'T hear from this script within the
    expected interval — the only way to catch "the monitor itself is dead"
    (server down, systemd broken, etc), since nothing inside a dead process
    can alert about itself.
    """
    url = get_heartbeat_url(cfg)
    if not url:
        return
    try:
        requests.get(url, timeout=10)
        logger.info("Heartbeat ping sent.")
    except Exception as e:
        # Never let a heartbeat failure break the actual run.
        logger.warning(f"Heartbeat ping failed (non-fatal): {e}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--alert-only", action="store_true",
        help="Only run the lightweight required-worker check (for the 2-min timer/cron). "
             "Does not send the full report."
    )
    parser.add_argument(
        "--test-alert", action="store_true",
        help="Send a sample alert email immediately, regardless of actual worker state, "
             "to verify SMTP/alert config end-to-end."
    )
    parser.add_argument(
        "--test-alert-all", action="store_true",
        help="Like --test-alert, but simulates EVERY configured instance and required "
             "worker as down at once, to preview a full multi-instance outage email."
    )
    parser.add_argument(
        "--ping-check", action="store_true",
        help="Raw curl reachability check per instance (any HTTP response = UP, "
             "connection failure/timeout = DOWN). Sends an email only for instances "
             "that are DOWN, as soon as that instance's own result is ready. "
             "UP instances are logged, not emailed — see them in the main report. "
             "See module docstring."
    )
    parser.add_argument(
        "--test-alert-real", action="store_true",
        help="Fetches REAL live data from all configured instances and sends the alert "
             "email showing actual current status of the required workers, bypassing "
             "the consecutive-failure confirmation threshold. Does not modify saved state."
    )
    args = parser.parse_args()

    cfg = load_config()

    if args.ping_check:
        with SingleInstanceLock(PING_LOCK_PATH):
            results = run_ping_check(cfg)
            up = sum(1 for r in results if r["up"])
            logger.info(f"Ping-check complete: {up}/{len(results)} instances UP.")
            send_heartbeat(cfg)
        return

    if args.test_alert_real:
        threshold = get_confirm_threshold(cfg)
        instances = get_instances(cfg)
        instance_urls = {label: url for label, url, *_ in instances}

        instance_results = fetch_all_instances(instances)

        current_status = check_required_workers(instance_results, cfg)
        # Build a fake "state" from real current status so the email accurately shows
        # what's up/down right now, without touching the real saved alert_state.json
        # or requiring 3 consecutive failures first.
        real_state = {
            instance: {
                worker: {"consecutive_fails": threshold if not is_ok else 0, "alerted": not is_ok}
                for worker, is_ok in workers.items()
            }
            for instance, workers in current_status.items()
        }
        broken_now = [
            (instance, worker)
            for instance, workers in current_status.items()
            for worker, is_ok in workers.items()
            if not is_ok
        ]

        alert_html = render_alert_email(broken_now, [], real_state, threshold, instance_urls)
        subject_cfg = cfg["thresholds"].get("alert_subject", "Critical Worker Alert") if "thresholds" in cfg else "Critical Worker Alert"
        subject_prefix = "🚨" if broken_now else "✅"
        inst_names = ", ".join(list(set(i for i, _ in broken_now))) if broken_now else ", ".join(instance_urls.keys())
        if "smtp" in cfg:
            alert_to = (cfg["thresholds"].get("alert_to_email") if "thresholds" in cfg else "") or cfg["smtp"].get("to_email", "")
            smtp_cfg_copy = dict(cfg["smtp"])
            if alert_to:
                smtp_cfg_copy["to_email"] = alert_to
            cfg_for_send = configparser.ConfigParser(interpolation=None)
            cfg_for_send["smtp"] = smtp_cfg_copy
            send_email(cfg_for_send, alert_html, f"[TEST-REAL] {subject_prefix} {subject_cfg} - {inst_names}")
            logger.info(f"Real-data test alert sent to {alert_to} ({len(broken_now)} currently down).")
        else:
            logger.info("SMTP block is disabled/commented in config.ini. Skipping test email sending.")
        return

    if args.test_alert or args.test_alert_all:
        threshold = get_confirm_threshold(cfg)
        all_instances = get_instances(cfg)
        if not all_instances:
            sys.exit("No instances configured in config.ini under [flower] instances=.")

        if args.test_alert_all:
            instance_labels = [name for name, *_ in all_instances]
        else:
            instance_labels = [all_instances[0][0]]

        fake_broken = [
            (label, w)
            for label in instance_labels
            for w in get_required_workers_for_instance(cfg, label)
        ]
        fake_state = {
            label: {
                w: {"consecutive_fails": threshold, "alerted": True}
                for w in get_required_workers_for_instance(cfg, label)
            }
            for label in instance_labels
        }
        alert_html = render_alert_email(fake_broken, [], fake_state, threshold, {label: url for label, url, *_ in get_instances(cfg)})
        subject_cfg = cfg["thresholds"].get("alert_subject", "Critical Worker & Service Alert") if "thresholds" in cfg else "Critical Worker & Service Alert"
        inst_str = ", ".join(instance_labels)
        if "smtp" in cfg:
            alert_to = (cfg["thresholds"].get("alert_to_email") if "thresholds" in cfg else "") or cfg["smtp"].get("to_email", "")
            smtp_cfg_copy = dict(cfg["smtp"])
            if alert_to:
                smtp_cfg_copy["to_email"] = alert_to
            cfg_for_send = configparser.ConfigParser(interpolation=None)
            cfg_for_send["smtp"] = smtp_cfg_copy
            send_email(cfg_for_send, alert_html, f"[TEST] 🚨 {subject_cfg} - {inst_str}")
            logger.info(f"Test alert email sent to {alert_to} ({len(fake_broken)} simulated failures).")
        else:
            logger.info(f"Test alert preview generated for instance(s): {inst_str}. (SMTP is disabled/commented in config.ini)")
        return

    if args.alert_only:
        with SingleInstanceLock(ALERT_LOCK_PATH):
            run_threshold_check(cfg)
            send_heartbeat(cfg)
        return

    with SingleInstanceLock(REPORT_LOCK_PATH):
        instances = get_instances(cfg)
        instance_results = fetch_all_instances(instances)

        # Silent reachability check (no per-instance emails here — those are
        # DOWN-only and fire separately from --ping-check) merged into the report.
        ping_results = run_ping_check(cfg, send_alerts=False)

        report_html = render_html(instance_results, ping_results=ping_results)

        any_issue = any(
            (r["error"] is not None) or any(not row["status"] for row in (r["rows"] or []))
            for r in instance_results
        ) or any(not r["up"] for r in ping_results)
        subject = cfg["smtp"].get("subject", "Celery Worker Status Report")
        if any_issue:
            subject = "⚠ " + subject + " - NEEDS ATTENTION"

        send_email(cfg, report_html, subject)
        logger.info("Report sent successfully.")

        # Also run the threshold check (reusing the data we already fetched) so
        # the alert state stays current and any critical-worker issue is flagged.
        # Note: this writes alert_state.json, which --alert-only also writes on
        # its own independent schedule/lock — if both happen to land at the same
        # moment, last-writer-wins on that file (atomic write, never corrupted,
        # worst case one cycle's debounce counters get overwritten by the
        # other's). Rare in practice and self-corrects on the next check either
        # way, which is a better trade-off than the previous shared-lock bug
        # where a report could silently not send at all.
        #
        # instance_results/ping_results above intentionally cover EVERY configured
        # instance (the report shows a full snapshot regardless of active_hours).
        # run_threshold_check must NOT see instances outside their active_hours
        # window though, or it'll alert on / auto-manage a server that's expected
        # to be off right now - so filter both down to the same active-hours set
        # run_threshold_check would compute itself.
        active_labels = {label for label, *_ in filter_instances_for_monitoring(cfg)}
        threshold_instance_results = [r for r in instance_results if r["label"] in active_labels]
        threshold_ping_results = [r for r in ping_results if r["label"] in active_labels]
        run_threshold_check(cfg, instance_results=threshold_instance_results, ping_results=threshold_ping_results)
        send_heartbeat(cfg)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        logger.exception("Fatal error - script exiting with failure")
        sys.exit(1)
