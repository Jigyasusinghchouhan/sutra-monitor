# flower-monitor

Read-only monitor for the Celery/Flower instances. It polls each Flower URL, checks that the required workers are up and
the instance is reachable, and writes `alert_state.json`, which the dashboard's Celery Workers page reads. It alerts by
email and/or Teams when something changes and sends a heartbeat ping.

**It never changes anything.** No SSH, no service stop/start/restart, no process kills. If workers go down you are told;
fixing them is a human decision.

## Files
| File | Purpose |
|---|---|
| `flower_monitor.py` | The job. `--alert-only` (1 min check) or no flag (full report). `--ping-check`, `--test-alert*` for testing. |
| `config.example.ini` | Template. Copy to `config.ini` (git-ignored, `chmod 600`). |
| `flower-monitor-alert.{service,timer}` | systemd: alert check every minute. |
| `flower-monitor-report.{service,timer}` | systemd: full report every 30 minutes (optional). |
| `requirements.txt` | `python3 -m venv .venv && .venv/bin/pip install -r requirements.txt` |

Git-ignored runtime files: `config.ini`, `.venv/`, `logs/`, `alert_state.json`, `dashboard.html`.

## Install
```
cd apps/flower-monitor
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
cp config.example.ini config.ini && chmod 600 config.ini   # then edit
sudo cp flower-monitor-alert.* /etc/systemd/system/ && sudo systemctl daemon-reload
sudo systemctl enable --now flower-monitor-alert.timer
```
The web container mounts this folder read-only (`docker-compose.yml`, `FLOWER_MONITOR_DIR`).
