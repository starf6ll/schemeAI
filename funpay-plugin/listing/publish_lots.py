"""Publish the FreezerAI listing spec to FunPay + Cardinal.

Phases (run separately, each is resumable via out/publish_state.json):

    python publish_lots.py keys       # 10 product files x 200 keys
    python publish_lots.py images     # upload 27 Claude infographics
    python publish_lots.py create     # 40 new lots (inactive) + 17 Claude updates
    python publish_lots.py cfg        # write auto_delivery sections
    python publish_lots.py activate   # switch the 40 new lots on
    python publish_lots.py prune      # drop the dead ✨ Claude sections

Every destructive step keeps a timestamped backup next to the original.
"""

from __future__ import annotations

import configparser
import json
import os
import shutil
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / "out"
CARDINAL = Path(r"C:\Users\MSI\Downloads\FunPayCardinal-main")
PRODUCTS = CARDINAL / "storage" / "products"
CFG_PATH = CARDINAL / "configs" / "auto_delivery.cfg"
BONUS_CFG = CARDINAL / "storage" / "plugins" / "freezerai_review_bonus.json"
STATE_PATH = OUT / "publish_state.json"

KEYS_PER_LOT = 200
SOURCE_LOT = {"claude": 84201001, "gpt": 84192728, "glm": 84380329, "grok": 84380371}


# --------------------------------------------------------------------------- #
# state
# --------------------------------------------------------------------------- #
def load_state() -> dict:
    if STATE_PATH.exists():
        return json.loads(STATE_PATH.read_text(encoding="utf-8"))
    return {"products": {}, "images": {}, "lots": {}, "cfg_done": False}


def save_state(state: dict) -> None:
    STATE_PATH.write_text(json.dumps(state, ensure_ascii=False, indent=1), encoding="utf-8")


def backup(path: Path) -> Path:
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    target = path.with_name(f"{path.name}.bak-{stamp}")
    shutil.copy2(path, target)
    return target


# --------------------------------------------------------------------------- #
# gateway (keys)
# --------------------------------------------------------------------------- #
def gateway() -> tuple[str, str]:
    cfg = json.loads(BONUS_CFG.read_text(encoding="utf-8"))
    return cfg["apiBase"].rstrip("/"), cfg["adminSecret"]


def api_post(url: str, body: dict, secret: str, timeout: int = 90) -> dict:
    data = json.dumps(body).encode()
    req = urllib.request.Request(
        url, data=data, method="POST",
        headers={"content-type": "application/json", "x-admin-secret": secret},
    )
    with urllib.request.urlopen(req, timeout=timeout) as response:
        return json.loads(response.read() or b"{}")


def create_keys(volume: float) -> list[str]:
    """200 keys with balance == volume. 1.5M is minted at 1M and then credited."""
    base, secret = gateway()
    millions = int(volume)
    whole = volume == millions
    payload_millions = millions if whole else 1

    result = api_post(f"{base}/api/admin/keys",
                      {"millions": payload_millions, "count": KEYS_PER_LOT}, secret)
    keys = result["keys"]
    if len(keys) != KEYS_PER_LOT:
        raise RuntimeError(f"created {len(keys)} keys instead of {KEYS_PER_LOT}")

    if whole:
        return keys

    extra = int(round((volume - payload_millions) * 1_000_000))
    for index, key in enumerate(keys, 1):
        api_post(f"{base}/api/admin/credit",
                 {"apiKey": key, "tokens": extra, "reason": "FunPay lot mint"}, secret)
        if index % 25 == 0:
            print(f"    credited {index}/{KEYS_PER_LOT}", flush=True)
    return keys


def check_balance(key: str) -> int:
    base, _ = gateway()
    req = urllib.request.Request(f"{base}/v1/account",
                                 headers={"authorization": "Bearer " + key})
    with urllib.request.urlopen(req, timeout=30) as response:
        return int(json.loads(response.read()).get("balance") or 0)


def phase_keys(state: dict, spec: dict) -> None:
    todo = []
    for lot in spec["lots"]:
        if lot["action"] != "create":
            continue
        name = lot["product_file"]
        target = PRODUCTS / name
        if name in state["products"] and target.exists():
            continue
        if target.exists():
            existing = [x for x in target.read_text(encoding="utf-8").splitlines() if x.strip()]
            if len(existing) == KEYS_PER_LOT:
                state["products"][name] = {"reused": True, "count": len(existing)}
                print(f"  reuse {name} ({len(existing)} keys)")
                continue
        todo.append((lot["volume_m"], name))

    for volume, name in todo:
        print(f"  minting {name} ({volume:g}M x {KEYS_PER_LOT}) ...", flush=True)
        keys = create_keys(volume)
        expected = int(round(volume * 1_000_000))
        probe = check_balance(keys[0])
        if probe != expected:
            raise RuntimeError(f"{name}: first key balance {probe}, expected {expected}")
        (PRODUCTS / name).write_text("\n".join(keys) + "\n", encoding="utf-8")
        state["products"][name] = {"count": len(keys), "volume_m": volume, "probe": probe}
        save_state(state)
        print(f"    ok {name}: {len(keys)} keys, balance {probe}")


# --------------------------------------------------------------------------- #
# FunPay
# --------------------------------------------------------------------------- #
def account():
    sys.path.insert(0, str(CARDINAL))
    import configparser as cp
    from FunPayAPI import account as fp_account

    cfg = cp.ConfigParser(delimiters=(":",), interpolation=None)
    cfg.optionxform = str
    cfg.read(CARDINAL / "configs" / "_main.cfg", encoding="utf-8")
    acc = fp_account.Account(cfg["FunPay"]["golden_key"], cfg["FunPay"]["user_agent"],
                             requests_timeout=40, locale="ru")
    acc.get()
    return acc


def quantity_fields(volume: float) -> tuple[str, str]:
    """FunPay's lot form: canonical dropdown option when it exists, otherwise free text."""
    canonical = {2: "2кк токенов", 5: "5кк токенов", 15: "15кк токенов", 35: "35кк токенов",
                 60: "60кк токенов", 100: "100кк токенов", 200: "200кк токенов"}
    if volume in canonical:
        return canonical[volume], ""
    label = f"{volume:g}".replace(".", ",")
    return "Другое количество", label


def phase_images(state: dict, spec: dict) -> None:
    acc = account()
    pending = [l for l in spec["lots"]
               if l["family"] == "claude" and l["image"]
               and l["image"] not in state["images"]]
    for lot in pending:
        path = OUT / "infographics" / lot["image"]
        if not path.exists():
            raise FileNotFoundError(path)
        image_id = acc.upload_image(str(path), type_="offer")
        state["images"][lot["image"]] = int(image_id)
        save_state(state)
        print(f"  uploaded {lot['image']} -> {image_id}")
        time.sleep(1.2)


def phase_create(state: dict, spec: dict, limit: int | None = None) -> None:
    acc = account()

    def snapshot() -> list[dict]:
        """Live lots per family node — used to recover the id of a freshly created lot."""
        nodes = {"claude": 4234, "gpt": 4448, "glm": 4676, "grok": 4629}
        result = []
        for family, node in nodes.items():
            for lot in acc.get_my_subcategory_lots(node):
                result.append({"family": family, "text": str(lot.description or "").strip(),
                               "id": int(lot.id), "price": lot.price,
                               "active": lot.active, "amount": lot.amount})
        return result

    def find(live: list[dict], family: str, title: str):
        # FunPay appends the lot's extra fields to the short description, so match by prefix.
        hits = [item for item in live
                if item["family"] == family and item["text"].startswith(title.strip())]
        return max(hits, key=lambda item: len(item["text"])) if hits else None

    before = snapshot()
    done = 0
    for lot in spec["lots"]:
        key = f"{lot['family']}:{lot['volume_m']:g}"
        if key in state["lots"]:
            continue
        if lot["action"] == "keep":
            continue
        if limit is not None and done >= limit:
            print("  limit reached, stopping")
            return

        existing = find(before, lot["family"], lot["title_ru"])
        if existing:
            state["lots"][key] = {
                "action": lot["action"], "lot_id": existing["id"],
                "title_ru": lot["title_ru"], "price": lot["price"],
                "reused": True, "active": existing["active"],
            }
            save_state(state)
            print(f"  reuse  {key:16} id={existing['id']} (already live)")
            continue

        quantity, quantity2 = quantity_fields(lot["volume_m"])
        if lot["action"] == "create":
            fields = acc.get_lot_fields(SOURCE_LOT[lot["family"]])
            fields.lot_id = 0
            fields.active = False
            time.sleep(1.0)
        else:
            fields = acc.get_lot_fields(lot["lot_id"])
            time.sleep(1.0)

        fields.title_ru = lot["title_ru"]
        fields.title_en = lot["title_en"]
        fields.description_ru = lot["desc_ru"]
        fields.description_en = lot["desc_en"]
        fields.price = lot["price"]
        fields._amount = KEYS_PER_LOT
        fields.fields["fields[quantity]"] = quantity
        fields.fields["fields[quantity2]"] = quantity2
        if lot["image"] and lot["image"] in state["images"]:
            fields.images = [state["images"][lot["image"]]]

        acc.save_lot(fields)

        lot_id = lot["lot_id"] if lot["action"] == "update" else None
        if lot_id is None:
            # The seller's lot list is cached for a few seconds, so poll it.
            for _ in range(6):
                time.sleep(4)
                after = snapshot()
                found = find(after, lot["family"], lot["title_ru"])
                if found:
                    lot_id = found["id"]
                    before = after
                    break
            if lot_id is None:
                print(f"  WARN  {key}: saved, id not found yet — recover it with 'python publish_lots.py sync'")

        state["lots"][key] = {
            "action": lot["action"], "lot_id": lot_id,
            "title_ru": lot["title_ru"], "price": lot["price"],
        }
        save_state(state)
        done += 1
        print(f"  {lot['action']:6} {key:16} id={lot_id} price={lot['price']}")
        time.sleep(2.5)


def phase_activate(state: dict, spec: dict) -> None:
    acc = account()
    for lot in spec["lots"]:
        if lot["action"] != "create":
            continue
        key = f"{lot['family']}:{lot['volume_m']:g}"
        info = state["lots"].get(key)
        if not info or info.get("active"):
            continue
        lot_id = info["lot_id"]
        fields = acc.get_lot_fields(lot_id)
        if fields.active:
            info["active"] = True
            save_state(state)
            continue
        fields.active = True
        acc.save_lot(fields)
        info["active"] = True
        save_state(state)
        print(f"  activated {key} id={lot_id}")
        time.sleep(2.5)


# --------------------------------------------------------------------------- #
# auto_delivery.cfg
# --------------------------------------------------------------------------- #
def read_cfg(path: Path = CFG_PATH) -> configparser.ConfigParser:
    cfg = configparser.ConfigParser(delimiters=(":",), interpolation=None)
    cfg.optionxform = str
    cfg.read(path, encoding="utf-8")
    return cfg


def write_cfg(cfg: configparser.ConfigParser, path: Path = CFG_PATH) -> None:
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        cfg.write(handle, space_around_delimiters=True)


def delivery_text(template: str, tokens: str) -> str:
    return template.replace("{TOKENS}", tokens)


def section_variants(title: str, volume: float) -> list[str]:
    quantity, quantity2 = quantity_fields(volume)
    if quantity == "Другое количество":
        tail = f"{quantity}, {quantity2}кк токенов, Без захода на аккаунт"
    else:
        tail = f"{quantity}, Без захода на аккаунт"
    return [title, f"{title}, {tail}"]


def phase_cfg(state: dict, spec: dict) -> None:
    """Add sections for the new titles, keeping the old ones so the running
    Cardinal keeps matching every lot until it is restarted."""
    if not state["images"]:
        raise RuntimeError("run the images phase first")
    backup_path = backup(CFG_PATH)
    print("  backup:", backup_path.name)

    cfg = read_cfg()
    template = (HERE / "templates" / "delivery_ru.txt").read_text(encoding="utf-8").rstrip("\n")
    added = 0

    for lot in spec["lots"]:
        tokens = f"{int(round(lot['volume_m'] * 1_000_000)):,}".replace(",", " ")
        response = delivery_text(template, tokens)

        # A live lot's section name is its title plus FunPay's own suffixes.
        # Add the plain title and the known suffix variants; the real suffix set
        # is reconciled later by phase_cfg_sync against the live lots.
        for name in section_variants(lot["title_ru"], lot["volume_m"]):
            if name in cfg.sections():
                continue
            cfg.add_section(name)
            cfg.set(name, "response", response)
            cfg.set(name, "productsFileName", lot["product_file"])
            cfg.set(name, "disable", "0")
            cfg.set(name, "disableAutoRestore", "1")
            cfg.set(name, "disableAutoDisable", "1")
            added += 1

    write_cfg(cfg)
    state["cfg_sections_added"] = state.get("cfg_sections_added", 0) + added
    save_state(state)
    print(f"  added {added} candidate sections, total {len(cfg.sections())}")


def vol_key(millions: float) -> float:
    """Exact volume key. int() would collapse 1.5 onto 1 and lose a lot id."""
    return round(float(millions), 3)


def live_section_name(fields, title: str) -> str:
    """Rebuild the exact section name FunPay shows for a lot.

    FunPay glues the quantity and the top-up method onto the short description:
        <title>, Другое количество, 5кк токенов, Без захода на аккаунт
        <title>, 5кк токенов, Без захода на аккаунт
        <title>, Без захода на аккаунт            (no quantity field in the node)
    The values come from the edit form, which is not cached like the trade page.
    """
    parts = [title.strip()]
    quantity = (fields.fields.get("fields[quantity]") or "").strip()
    quantity2 = (fields.fields.get("fields[quantity2]") or "").strip()
    method = (fields.fields.get("fields[method]") or "").strip()

    if quantity:
        if quantity == "Другое количество":
            try:
                rounded = int(float(quantity2.replace(",", ".")))
            except ValueError:
                rounded = 0
            parts.append(f"Другое количество, {rounded}кк токенов")
        else:
            parts.append(quantity)
    if method:
        parts.append(method)
    return ", ".join(parts)


def apply_lot(acc, lot: dict, images: dict) -> tuple[bool, str]:
    """Bring one lot to the wanted state. Returns (changed, note).

    Compares against the live edit form, so it is safe to run twice and it does
    not care what the local state file remembers.
    """
    fields = acc.get_lot_fields(lot["lot_id"])

    wanted_image = images.get(lot["image"]) if lot.get("image") else None
    image_ok = (not wanted_image) or (fields.images == [wanted_image])

    needs = (
        fields.title_ru.strip() != lot["title_ru"].strip()
        or fields.title_en.strip() != lot["title_en"].strip()
        or fields.description_ru.strip() != lot["desc_ru"].strip()
        or fields.description_en.strip() != lot["desc_en"].strip()
        or float(fields.price or 0) != float(lot["price"])
        or not image_ok
    )
    if not needs:
        return False, "already correct"

    quantity, quantity2 = quantity_fields(lot["volume_m"])
    fields.title_ru = lot["title_ru"]
    fields.title_en = lot["title_en"]
    fields.description_ru = lot["desc_ru"]
    fields.description_en = lot["desc_en"]
    fields.price = lot["price"]
    fields._amount = KEYS_PER_LOT
    if "fields[quantity]" in fields.fields:
        fields.fields["fields[quantity]"] = quantity
        fields.fields["fields[quantity2]"] = quantity2
    if wanted_image:
        fields.images = [wanted_image]

    acc.save_lot(fields)
    return True, "saved"


def phase_apply(state: dict, spec: dict, only: str | None = None) -> None:
    """Idempotent pass over every lot: fix whatever does not match the spec."""
    acc = account()
    changed = skipped = 0
    for lot in spec["lots"]:
        label = f"{lot['family']}:{lot['volume_m']:g}"
        if only and not label.startswith(only):
            continue
        try:
            did, note = apply_lot(acc, lot, state["images"])
        except Exception as exc:
            print(f"  ERROR {label:16} {type(exc).__name__}: {str(exc)[:120]}")
            time.sleep(3)
            continue
        if did:
            changed += 1
            print(f"  fixed {label:16} id={lot['lot_id']} price={lot['price']}")
        else:
            skipped += 1
        time.sleep(2.2)
    print(f"  changed {changed}, already correct {skipped}")


def phase_cfg_sync(state: dict, spec: dict) -> None:
    """Create the exact section every live lot resolves to, and drop the rest.

    Reads the edit form (fresh) instead of the trade page (edge-cached), so the
    names are right immediately after a rename.
    """
    acc = account()
    backup_path = backup(CFG_PATH)
    print("  backup:", backup_path.name)

    cfg = read_cfg()
    template = (HERE / "templates" / "delivery_ru.txt").read_text(encoding="utf-8").rstrip("\n")

    added = 0
    names = {}
    for lot in spec["lots"]:
        fields = acc.get_lot_fields(lot["lot_id"])
        name = live_section_name(fields, lot["title_ru"])
        names[(lot["family"], vol_key(lot["volume_m"]))] = name
        if name in cfg.sections():
            continue
        tokens = f"{int(round(lot['volume_m'] * 1_000_000)):,}".replace(",", " ")
        cfg.add_section(name)
        cfg.set(name, "response", delivery_text(template, tokens))
        cfg.set(name, "productsFileName", lot["product_file"])
        cfg.set(name, "disable", "0")
        cfg.set(name, "disableAutoRestore", "1")
        cfg.set(name, "disableAutoDisable", "1")
        added += 1

    # Everything not needed by a live lot is dead weight and can mis-match later.
    needed = set(names.values())
    dead = [s for s in cfg.sections() if s not in needed]
    for name in dead:
        cfg.remove_section(name)

    write_cfg(cfg)
    save_state(state)
    print(f"  added {added} sections, pruned {len(dead)}, total {len(cfg.sections())}")


def phase_prune(state: dict, spec: dict) -> None:
    """Drop sections that no live lot resolves to any more."""
    acc = account()
    nodes = {"claude": 4234, "gpt": 4448, "glm": 4676, "grok": 4629}
    live = [str(l.description or "").strip()
            for node in nodes.values() for l in acc.get_my_subcategory_lots(node)]

    backup_path = backup(CFG_PATH)
    print("  backup:", backup_path.name)
    cfg = read_cfg()

    needed = set()
    for text in live:
        for pass_no in range(3):
            hits = [n for n in cfg.sections()
                    if (text == n) if pass_no == 0] if pass_no == 0 else []
            if pass_no == 0:
                hits = [n for n in cfg.sections() if text == n]
            elif pass_no == 1:
                hits = [n for n in cfg.sections() if text.startswith(n)]
            else:
                hits = [n for n in cfg.sections() if n in text]
            if hits:
                needed.add(max(hits, key=len))
                break

    dead = [s for s in cfg.sections() if s not in needed]
    for name in dead:
        cfg.remove_section(name)
    write_cfg(cfg)
    print(f"  pruned {len(dead)} dead sections, total {len(cfg.sections())}")


# --------------------------------------------------------------------------- #
def phase_sync(state: dict, spec: dict) -> None:
    """Fill in lot ids for lots that were saved but whose id was not seen yet."""
    acc = account()
    nodes = {"claude": 4234, "gpt": 4448, "glm": 4676, "grok": 4629}
    live = []
    for family, node in nodes.items():
        for lot in acc.get_my_subcategory_lots(node):
            live.append({
                "family": family,
                "text": str(lot.description or "").strip(),
                "id": int(lot.id), "active": lot.active, "amount": lot.amount,
                "price": lot.price,
            })

    def find(family: str, title: str):
        # FunPay appends the lot's extra fields to the short description, so match by prefix.
        hits = [item for item in live
                if item["family"] == family and item["text"].startswith(title.strip())]
        return max(hits, key=lambda item: len(item["text"])) if hits else None

    fixed = 0
    for lot in spec["lots"]:
        if lot["action"] == "keep":
            continue
        key = f"{lot['family']}:{lot['volume_m']:g}"
        info = state["lots"].get(key, {})
        match = find(lot["family"], lot["title_ru"])
        if not match:
            print(f"  MISSING {key:16} (not live)")
            continue
        if info.get("lot_id") != match["id"] or info.get("active") != match["active"]:
            state["lots"][key] = {**info, "action": lot["action"], "lot_id": match["id"],
                                  "title_ru": lot["title_ru"], "price": match["price"],
                                  "active": match["active"]}
            fixed += 1
            print(f"  synced  {key:16} id={match['id']} active={match['active']} "
                  f"amount={match['amount']}")
    save_state(state)
    print(f"  {fixed} entries updated")


def main() -> None:
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    phase = sys.argv[1]
    spec = json.loads((OUT / "listings.json").read_text(encoding="utf-8"))
    state = load_state()

    if phase == "keys":
        phase_keys(state, spec)
    elif phase == "images":
        phase_images(state, spec)
    elif phase == "create":
        limit = int(sys.argv[2]) if len(sys.argv) > 2 else None
        phase_create(state, spec, limit)
    elif phase == "cfg":
        phase_cfg(state, spec)
    elif phase == "activate":
        phase_activate(state, spec)
    elif phase == "prune":
        phase_prune(state, spec)
    elif phase == "cfg-sync":
        phase_cfg_sync(state, spec)
    elif phase == "apply":
        phase_apply(state, spec, sys.argv[2] if len(sys.argv) > 2 else None)
    elif phase == "sync":
        phase_sync(state, spec)
    else:
        raise SystemExit(f"unknown phase {phase}")


if __name__ == "__main__":
    main()
