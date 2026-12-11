"""Top up every Cardinal product file to exactly 500 valid FreezerAI keys.

The script is safe to rerun:

* every line must be a full ``sk-`` + 32 base62 key; broken, blank and duplicate
  lines are dropped;
* a key whose balance is below the product volume is considered used and is
  removed (it must not be sold twice);
* only the missing lines are minted, with the balance matching the volume in
  the file name;
* the original file is backed up before it is replaced.

Run a plan first, then apply:

    python refill_products.py --dry-run
    python refill_products.py --apply

The FreezerAI admin secret is read from
``storage/plugins/freezerai_review_bonus.json`` (or the environment), the same
way as ``publish_lots.py``.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
CARDINAL = Path(r"C:\Users\MSI\Downloads\FunPayCardinal-main")
PRODUCTS = CARDINAL / "storage" / "products"
BONUS_CFG = CARDINAL / "storage" / "plugins" / "freezerai_review_bonus.json"
TARGET_LINES = 500
KEY_RE = re.compile(r"^sk-[A-Za-z0-9]{32}$")

sys.path.insert(0, str(HERE))
from publish_lots import api_post, gateway  # noqa: E402  (same admin auth)


def volume_for(name: str) -> float:
    """Return the product volume in millions encoded in the file name."""
    if name == "APIs.txt":
        return 1.0
    match = re.fullmatch(r"APIs_(.+)_tokens\.txt", name)
    if not match:
        raise ValueError(f"cannot parse volume from {name}")
    slug = match.group(1)
    if slug.endswith("_500k"):
        return 0.5
    if slug == "1b":
        return 1000.0
    if slug.endswith("m") and re.fullmatch(r"[0-9_]+m", slug):
        return float(slug[:-1].replace("_", "."))
    if slug.endswith("k") and re.fullmatch(r"[0-9_]+k", slug):
        return float(slug[:-1].replace("_", ".")) / 1000.0
    raise ValueError(f"cannot parse volume from {name}")


def check_balance(base: str, api_key: str, timeout: int = 30) -> int | None:
    request = urllib.request.Request(
        f"{base}/v1/account",
        headers={"authorization": f"Bearer {api_key}"},
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return int(json.loads(response.read()).get("balance") or 0)
    except Exception:
        return None


def read_keys(path: Path) -> tuple[list[str], int, int]:
    """Return (unique valid keys, blank lines, duplicate lines)."""
    raw = path.read_text(encoding="utf-8").splitlines()
    blank = 0
    duplicates = 0
    seen: set[str] = set()
    keys: list[str] = []
    for line in raw:
        value = line.strip()
        if not value:
            blank += 1
            continue
        if not KEY_RE.fullmatch(value):
            continue
        if value in seen:
            duplicates += 1
            continue
        seen.add(value)
        keys.append(value)
    return keys, blank, duplicates


def verify_balances(base: str, keys: list[str], expected: int, workers: int) -> tuple[list[str], int]:
    """Drop used or unknown keys; keep keys with at least the product balance."""
    keep: list[str] = []
    dropped = 0
    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        futures = {pool.submit(check_balance, base, key): key for key in keys}
        for future in as_completed(futures):
            key = futures[future]
            try:
                balance = future.result()
            except Exception:
                balance = None
            if balance is not None and balance >= expected:
                keep.append(key)
            else:
                dropped += 1
    # Preserve the original order, not the completion order.
    kept = set(keep)
    return [key for key in keys if key in kept], dropped


def mint(base: str, secret: str, volume: float, count: int) -> list[str]:
    keys: list[str] = []
    while len(keys) < count:
        chunk = min(500, count - len(keys))
        result = api_post(
            f"{base}/api/admin/keys",
            {"millions": volume, "count": chunk},
            secret,
            timeout=120,
        )
        created = result.get("keys") or []
        if len(created) != chunk:
            raise RuntimeError(f"minted {len(created)} keys instead of {chunk}")
        keys.extend(created)
    return keys


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true", help="mint keys and rewrite files")
    parser.add_argument("--dry-run", action="store_true", help="show the plan only")
    parser.add_argument("--no-balance-check", action="store_true", help="skip the /v1/account check")
    parser.add_argument("--workers", type=int, default=16, help="parallel balance checks")
    args = parser.parse_args()
    if not args.apply and not args.dry_run:
        parser.error("choose --dry-run or --apply")
    if args.apply and args.dry_run:
        parser.error("--apply and --dry-run are mutually exclusive")

    base, secret = gateway()
    base = base.rstrip("/")
    if not secret:
        print("adminSecret is empty: cannot mint keys", file=sys.stderr)
        return 1

    files = sorted(PRODUCTS.glob("APIs*.txt"))
    if not files:
        print(f"no product files in {PRODUCTS}", file=sys.stderr)
        return 1

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    total_need = 0
    results: list[tuple[Path, float, int, int, int, int]] = []
    prepared: dict[Path, tuple[float, list[str]]] = {}

    for path in files:
        try:
            volume = volume_for(path.name)
        except ValueError as error:
            print(f"  SKIP {path.name}: {error}", file=sys.stderr)
            continue
        expected = int(round(volume * 1_000_000))
        keys, blank, duplicates = read_keys(path)
        before = len(keys)
        dropped = 0
        if keys and not args.no_balance_check:
            keys, dropped = verify_balances(base, keys, expected, args.workers)
        need = max(0, TARGET_LINES - len(keys))
        total_need += need
        prepared[path] = (volume, keys)
        results.append((path, volume, before, dropped, need, len(keys)))
        print(
            f"  {path.name:<34} volume={volume:g}M  valid={len(keys):3d}  "
            f"dropped={dropped:3d}  blank={blank}  dup={duplicates}  "
            f"need={need:3d}  -> {len(keys) + need}",
            flush=True,
        )

    print(f"\nTotal new keys to mint: {total_need}")
    if args.dry_run:
        print("dry-run: nothing written")
        return 0

    for path, volume, before, dropped, need, kept in results:
        if need == 0:
            continue
        print(f"\n{path.name}: minting {need} keys at {volume:g}M ...", flush=True)
        new_keys = mint(base, secret, volume, need)
        sample = new_keys[0] if new_keys else ""
        if sample:
            balance = check_balance(base, sample)
            expected = int(round(volume * 1_000_000))
            if balance != expected:
                print(f"  ABORT {path.name}: sample balance {balance}, expected {expected}", file=sys.stderr)
                return 1
        volume, keys = prepared[path]
        # Never keep a key that was already dropped as used or broken.
        existing = set(keys)
        new_keys = [key for key in new_keys if key not in existing]
        final = keys + new_keys
        if len(final) < TARGET_LINES:
            print(f"  ABORT {path.name}: only {len(final)} keys after mint", file=sys.stderr)
            return 1
        final = final[:TARGET_LINES]
        if len(final) != len(set(final)) or not all(KEY_RE.fullmatch(item) for item in final):
            print(f"  ABORT {path.name}: validation failed", file=sys.stderr)
            return 1

        backup = path.with_name(f"{path.name}.bak-{stamp}")
        shutil.copy2(path, backup)
        temporary = path.with_name(f"{path.name}.tmp")
        temporary.write_text("\n".join(final) + "\n", encoding="utf-8")
        temporary.replace(path)
        print(f"  ok {path.name}: {len(final)} keys (backup {backup.name})", flush=True)

    print("\nRechecking every file ...")
    failed = False
    for path in files:
        keys, blank, duplicates = read_keys(path)
        ok = len(keys) == TARGET_LINES and blank == 0 and duplicates == 0
        failed = failed or not ok
        print(f"  {'OK  ' if ok else 'FAIL'} {path.name:<34} lines={len(keys)} blank={blank} dup={duplicates}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
