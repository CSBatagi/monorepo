#!/usr/bin/env python3
"""Reactive TeamSpeak 6 recovery daemon.

Watches Docker events for the teamspeak-server container and triggers
update-teamspeak.sh whenever the server exits because its beta default
license expired. Rate-limits pulls if Docker Hub still serves the expired image,
and schedules a retry at the cooldown deadline even if no new die event arrives.
"""
import datetime
import json
import os
import re
import select
import subprocess
import sys
import time

CONTAINER_NAME = os.environ.get("CONTAINER_NAME", "teamspeak-server")
UPDATE_SCRIPT = os.environ.get(
    "UPDATE_SCRIPT", "/srv/csbatagi/ops/teamspeak/update-teamspeak.sh"
)
COOLDOWN_SECONDS = int(os.environ.get("COOLDOWN_SECONDS", "900"))
LICENSE_ERROR_RE = re.compile(r"default license has expired", re.IGNORECASE)
IGNORED_EXIT_CODES = {"0", "137", "143"}


def log(msg: str) -> None:
    ts = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%SZ")
    print(f"[{ts}] {msg}", flush=True)


def inspect_container() -> dict | None:
    res = subprocess.run(
        ["docker", "inspect", CONTAINER_NAME],
        capture_output=True,
        text=True,
    )
    if res.returncode != 0:
        return None
    try:
        items = json.loads(res.stdout)
        return items[0] if items else None
    except json.JSONDecodeError:
        return None


def event_timestamp_ns(event: dict) -> int:
    if "timeNano" in event and event["timeNano"]:
        return int(event["timeNano"])
    return int(float(event.get("time") or 0) * 1_000_000_000)


def recent_logs_show_license_expiry(since_epoch_sec: float | None = None) -> bool:
    cmd = ["docker", "logs", "--tail", "30"]
    if since_epoch_sec is not None and since_epoch_sec > 0:
        since_dt = datetime.datetime.fromtimestamp(
            max(0.0, since_epoch_sec), tz=datetime.timezone.utc
        )
        cmd.extend(["--since", since_dt.strftime("%Y-%m-%dT%H:%M:%SZ")])
    cmd.append(CONTAINER_NAME)
    res = subprocess.run(cmd, capture_output=True, text=True)
    output = (res.stdout or "") + "\n" + (res.stderr or "")
    return bool(LICENSE_ERROR_RE.search(output))


def attempt_recovery(last_failed_pull: float) -> tuple[float, int]:
    """Run update-teamspeak.sh unless still inside cooldown from an unchanged pull."""
    now = time.monotonic()
    if last_failed_pull > 0 and (now - last_failed_pull) < COOLDOWN_SECONDS:
        remaining = int(COOLDOWN_SECONDS - (now - last_failed_pull))
        log(
            f"License expiry detected, but waiting {remaining}s before retrying "
            "Docker Hub pull."
        )
        return last_failed_pull, time.time_ns()

    old_image = (inspect_container() or {}).get("Image", "")
    log("Triggering reactive TeamSpeak recovery via update-teamspeak.sh --force-recovery...")
    res = subprocess.run([UPDATE_SCRIPT, "--force-recovery"])
    ignore_before_ns = time.time_ns()

    time.sleep(2)
    info = inspect_container() or {}
    state = info.get("State", {})
    new_image = info.get("Image", "")
    image_changed = bool(new_image) and new_image != old_image
    if (
        res.returncode == 0
        and image_changed
        and state.get("Running")
        and not state.get("Restarting")
    ):
        log(f"Reactive recovery succeeded on new image ({new_image}); container is running cleanly.")
        return 0.0, ignore_before_ns

    log(
        "Reactive recovery did not verify a new healthy container yet "
        f"(rc={res.returncode}, image_changed={image_changed}, "
        f"running={state.get('Running')}, restarting={state.get('Restarting')}); "
        f"entering {COOLDOWN_SECONDS}s cooldown."
    )
    return time.monotonic(), ignore_before_ns


def check_container_state(
    last_failed_pull: float, ignore_before_ns: int
) -> tuple[float, int]:
    info = inspect_container()
    if not info:
        return 0.0, ignore_before_ns
    state = info.get("State", {})
    is_healthy = bool(state.get("Running")) and not bool(state.get("Restarting"))
    if is_healthy:
        return 0.0, ignore_before_ns
    exit_code = str(state.get("ExitCode") or 0)
    if exit_code not in IGNORED_EXIT_CODES and recent_logs_show_license_expiry():
        log("Container is in license-expiry failure state; checking recovery...")
        return attempt_recovery(last_failed_pull)
    return 0.0, ignore_before_ns


def handle_event_line(
    line: str, last_failed_pull: float, ignore_before_ns: int
) -> tuple[float, int]:
    line = line.strip()
    if not line:
        return last_failed_pull, ignore_before_ns
    try:
        event = json.loads(line)
    except json.JSONDecodeError:
        return last_failed_pull, ignore_before_ns

    ts_ns = event_timestamp_ns(event)
    if ts_ns <= ignore_before_ns:
        return last_failed_pull, ignore_before_ns

    attrs = event.get("Actor", {}).get("Attributes", {})
    exit_code = str(attrs.get("exitCode", "0"))
    if exit_code in IGNORED_EXIT_CODES:
        return last_failed_pull, ignore_before_ns

    event_sec = ts_ns / 1_000_000_000
    if recent_logs_show_license_expiry(since_epoch_sec=event_sec - 15.0):
        log(f"Detected license expiry exit (exitCode={exit_code}).")
        return attempt_recovery(last_failed_pull)

    return last_failed_pull, ignore_before_ns


def cooldown_timeout(last_failed_pull: float) -> float | None:
    if last_failed_pull <= 0:
        return None
    return max(0.0, COOLDOWN_SECONDS - (time.monotonic() - last_failed_pull))


def main() -> int:
    log(f"Starting reactive TeamSpeak watcher for '{CONTAINER_NAME}'...")
    last_failed_pull, ignore_before_ns = check_container_state(0.0, 0)

    while True:
        proc = subprocess.Popen(
            [
                "docker",
                "events",
                "--filter",
                f"container={CONTAINER_NAME}",
                "--filter",
                "event=die",
                "--format",
                "{{json .}}",
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            bufsize=0,
        )
        assert proc.stdout is not None
        fd = proc.stdout.fileno()
        buf = bytearray()

        while True:
            timeout = cooldown_timeout(last_failed_pull)
            ready, _, _ = select.select([fd], [], [], timeout)
            if not ready:
                last_failed_pull, ignore_before_ns = check_container_state(
                    last_failed_pull, ignore_before_ns
                )
                continue

            chunk = os.read(fd, 4096)
            if not chunk:
                break
            buf.extend(chunk)
            while True:
                newline_idx = buf.find(b"\n")
                if newline_idx < 0:
                    break
                raw_line = bytes(buf[:newline_idx]).decode("utf-8", errors="replace")
                del buf[: newline_idx + 1]
                last_failed_pull, ignore_before_ns = handle_event_line(
                    raw_line, last_failed_pull, ignore_before_ns
                )

        rc = proc.wait()
        err = proc.stderr.read().decode("utf-8", errors="replace").strip() if proc.stderr else ""
        log(f"docker events stream ended (rc={rc}: {err}); reconnecting in 5s...")
        time.sleep(5)
        last_failed_pull, ignore_before_ns = check_container_state(
            last_failed_pull, ignore_before_ns
        )


if __name__ == "__main__":
    sys.exit(main())
