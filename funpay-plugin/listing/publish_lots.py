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
    if not state["images"]:
        raise RuntimeError("run the images phase first")

    # FunPay builds the section name from the live lot: title + quantity + method.
    # The quantity dropdown only accepts whole millions, so the live text is the
    # only reliable source — read it instead of guessing.
    acc = account()
    live_titles = {}
    for family, node in (("claude", 4234), ("gpt", 4448), ("glm", 4676), ("grok", 4629)):
        for lot in acc.get_my_subcategory_lots(node):
            live_titles[(family, str(lot.description or "").strip())] = int(lot.id)

    backup_path = backup(CFG_PATH)
    print("  backup:", backup_path.name)

    cfg = read_cfg()
    template = (HERE / "templates" / "delivery_ru.txt").read_text(encoding="utf-8").rstrip("\n")
    added = 0
    unresolved = []

    for lot in spec["lots"]:
        if lot["action"] == "keep":
            continue

        prefix = lot["title_ru"].strip()
        matches = [text for (family, text) in live_titles
                   if family == lot["family"] and text.startswith(prefix)]
        if not matches:
            unresolved.append(f"{lot['family']}:{lot['volume_m']:g}")
            continue

        tokens = f"{int(round(lot['volume_m'] * 1_000_000)):,}".replace(",", " ")
        response = delivery_text(template, tokens)
        for name in matches:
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
    state["cfg_done"] = True
    state["cfg_sections"] = added
    state["cfg_unresolved"] = unresolved
    save_state(state)
    print(f"  added {added} sections, total {len(cfg.sections())}")
    if unresolved:
        print("  unresolved:", unresolved)

    # validate with Cardinal's own loader (it resolves storage/products relatively)
    sys.path.insert(0, str(CARDINAL))
    from Utils import config_loader

    cwd = Path.cwd()
    os.chdir(CARDINAL)
    try:
        loaded = config_loader.load_auto_delivery_config(str(CFG_PATH))
    finally:
        os.chdir(cwd)
    print("  loader ok, sections:", len(loaded.sections()))


def phase_prune(state: dict) -> None:
    """Drop ✨ Claude sections that no live lot can match any more."""
    backup_path = backup(CFG_PATH)
    print("  backup:", backup_path.name)
    cfg = read_cfg()
    dead = [s for s in cfg.sections() if s.startswith("✨") and "Fable 5.2" in s]
    for name in dead:
        cfg.remove_section(name)
    write_cfg(cfg)
    state["pruned"] = len(dead)
    save_state(state)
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
        phase_prune(state)
    elif phase == "sync":
        phase_sync(state, spec)
    else:
        raise SystemExit(f"unknown phase {phase}")


if __name__ == "__main__":
    main()
