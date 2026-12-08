"""Build the complete FunPay listing spec for FreezerAI token lots.

Single source of truth for:
  * the ten new volume tiers (1.5M ... 1B),
  * the redesigned Claude copy (RU + EN),
  * every auto-delivery response template,
  * product-file names.

Nothing is published here: the script only writes listing/out/listings.json and
listing/out/preview.md. Publishing is a separate, explicit step.
"""

from __future__ import annotations

import json
import math
import re
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
TPL = HERE / "templates"
OUT = HERE / "out"

EXISTING_VOLUMES = [1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 25, 30, 35, 40, 45, 50, 100]
NEW_VOLUMES = [0.5, 1.5, 150, 200, 250, 300, 400, 500, 600, 800, 1000]
VOLUMES = [1, 1.5, 2, 3, 4, 5, 6, 8, 10, 15, 20, 25, 30, 35, 40, 45, 50, 100, 150, 200, 250, 300, 400, 500, 600, 800, 1000]

# The smallest lot: 500 000 tokens for 0.5 ₽. FunPay's minimum purchase is 1 ₽,
# so a buyer takes two units and receives two 500K keys (1M in total).
LOW_VOLUME = 0.5
LOW_PRICE = ".5"  # FunPay rejects "0.5"; it stores the price exactly as written.

# FunPay's token-quantity field only accepts whole millions from 1 up, so the
# 500K offer shows "1кк токенов" in FunPay's own suffix. The lot title,
# description and delivery text always state the real 500 000, and the
# description spells out what one unit means.
UNIT_NOTE_RU = " (1 единица = 500 000 токенов; минимум к покупке 1 ₽ — 2 единицы = 1 000 000)"
UNIT_NOTE_EN = " (1 unit = 500,000 tokens; minimum purchase is 1 ₽ — 2 units = 1,000,000)"

# FunPay caps how many offers a seller may keep in some subcategories (20 is
# the usual ceiling). Cursor (3736) refuses the 21st with «Много предложений в
# разделе «Услуги»», Gemini (4615) with «...в разделе «Токены»», so both ladders
# stop at 200M. OpenCode (4752) accepts all 27.
VOLUME_CAP = {"cursor": 20, "gemini": 20}


def volumes_for(family: str) -> list[float]:
    # Capped ladders are already full: a new 500K offer would exceed the cap.
    cap = VOLUME_CAP.get(family)
    return VOLUMES[:cap] if cap else [LOW_VOLUME, *VOLUMES]


# Live prices, taken from the 68-lot snapshot. New tiers follow the same rule
# the live ladder already uses: price = ceil(millions / 2) in euro.
LIVE_PRICES = {1: 1, 2: 1, 3: 2, 4: 2, 5: 3, 6: 3, 8: 4, 10: 5, 15: 8, 20: 10,
               25: 13, 30: 15, 35: 18, 40: 20, 45: 23, 50: 25, 100: 50}


def price_for(millions: float) -> float | str:
    if millions == LOW_VOLUME:
        return LOW_PRICE
    return LIVE_PRICES[int(millions)] if int(millions) in LIVE_PRICES and millions == int(millions) else math.ceil(millions / 2)


FAMILIES = {
    "claude": {
        "emoji": "🌊",
        "models": "Fable 5.2 ✦ Opus 5.5 ✦ Sonnet 5.5",
        "models_en": "Fable 5.2 ✦ Opus 5.5 ✦ Sonnet 5.5",
    },
    "gpt": {
        "emoji": "🌠",
        "models": "GPT-6.2 ✦ Astra ✦ Sol ✦ Terra",
        "models_en": "GPT-6.2 ✦ Astra ✦ Sol ✦ Terra",
    },
    "glm": {
        "emoji": "🧊",
        "models": "GLM 5.3 ✦ 5.3 Flash ✦ 5.2",
        "models_en": "GLM 5.3 ✦ 5.3 Flash ✦ 5.2",
    },
    "grok": {
        "emoji": "🌌",
        "models": "Grok 4.7",
        "models_en": "Grok 4.7",
    },
    "opencode": {
        "emoji": "🌺",
        "models": "GPT-6.2 ✦ Fable 5.2 ✦ Opus 5.5",
        "models_en": "GPT-6.2 ✦ Fable 5.2 ✦ Opus 5.5",
    },
    "cursor": {
        "emoji": "🌺",
        "models": "GPT-6.2 ✦ Fable 5.2 ✦ Opus 5.5",
        "models_en": "GPT-6.2 ✦ Fable 5.2 ✦ Opus 5.5",
    },
    "gemini": {
        "emoji": "💠",
        "models": "Gemini 4 Neon",
        "models_en": "Gemini 4 Neon",
    },
}

# FunPay subcategory each family lives in. The title alone cannot tell OpenCode
# from Cursor (same emoji and model list), so ids are mapped by node.
NODES = {
    "claude": 4234,
    "gpt": 4448,
    "glm": 4676,
    "grok": 4629,
    "opencode": 4752,
    "cursor": 3736,
    "gemini": 4615,
}


def vol_ru(millions: float) -> str:
    if millions == LOW_VOLUME:
        return "500К"  # Cyrillic К, as buyers see it on FunPay
    if millions >= 1000:
        return "1 МЛРД"
    if millions == int(millions):
        return f"{int(millions)} МЛН"
    return f"{millions:.1f}".replace(".", ",") + " МЛН"


def vol_en(millions: float) -> str:
    if millions == LOW_VOLUME:
        return "500K"  # Latin K for the English title
    if millions >= 1000:
        return "1B"
    if millions == int(millions):
        return f"{int(millions)}M"
    return f"{millions:.1f}".replace(".0", "") + "M"


def tokens_ru(millions: float) -> str:
    value = int(round(millions * 1_000_000))
    return f"{value:,}".replace(",", " ")


def tokens_en(millions: float) -> str:
    return f"{int(round(millions * 1_000_000)):,}"


def product_file(millions: float, family: str | None = None) -> str:
    if int(millions) == 1 and millions == 1:
        return "APIs.txt"
    # Every 500K offer needs its own queue, otherwise five sections would share
    # one product file and could oversell the same 200 keys.
    if millions == LOW_VOLUME:
        return f"APIs_{family or 'shared'}_500k_tokens.txt"
    slug = f"{int(millions)}m" if millions == int(millions) else f"{millions:.1f}".replace(".", "_") + "m"
    if millions >= 1000:
        slug = "1b"
    return f"APIs_{slug}_tokens.txt"


def title_ru(millions: float, emoji: str, models: str) -> str:
    return (f"{emoji} {vol_ru(millions)} ТОКЕНОВ【 {models} 】{emoji}"
            f"🔑 API-КЛЮЧ 🔑⚡ АВТОВЫДАЧА ⚡🎁 БОНУС +10% 🎁")


def title_en(millions: float, emoji: str, models: str) -> str:
    return (f"{emoji} {vol_en(millions)} TOKENS【 {models} 】{emoji}"
            f"🔑 API KEY 🔑⚡ INSTANT DELIVERY ⚡🎁 BONUS +10% 🎁")


def render(name: str, **values: str) -> str:
    text = (TPL / name).read_text(encoding="utf-8").rstrip()
    for key, value in values.items():
        text = text.replace("{" + key + "}", value)
    return text


def vol_key(millions: float) -> float:
    """Exact volume key. int() would collapse 1.5 onto 1 and lose a lot id."""
    return round(float(millions), 3)


def live_lot_ids(lots_path: Path | None, state_path: Path | None = None) -> dict[tuple[str, float], int]:
    """Map (family, volume) -> lot id, preferring ids we already published.

    Titles arrive through FunPay with extra fields glued on the end
    (``, Другое количество, 5кк токенов, Без захода на аккаунт``), so the
    volume is read with a regex from the head of the title, not by splitting.

    The Cardinal plugin rewrites its snapshot and drops our ``node`` field. Without
    it OpenCode and Cursor titles look like Claude ones (same model list), so the
    title alone cannot classify every lot. ``publish_state.json`` remembers the id
    and the exact title we wrote for each lot, so it drives the mapping first;
    a title still has to match before an id is trusted.
    """
    if not lots_path or not lots_path.exists():
        return {}

    data = json.loads(lots_path.read_text(encoding="utf-8"))
    volume_re = re.compile(r"(\d+(?:[.,]\d+)?)\s*(МЛН|МЛРД)", re.IGNORECASE)
    node_family = {node: family for family, node in NODES.items()}
    live = {int(lot["id"]): lot for lot in data["lots"]}

    result: dict[tuple[str, float], int] = {}
    taken: set[int] = set()

    # 1. Ids we published, validated against the title from the snapshot.
    if state_path and state_path.exists():
        try:
            saved = json.loads(state_path.read_text(encoding="utf-8")).get("lots", {})
        except json.JSONDecodeError:
            saved = {}
        for label, entry in saved.items():
            family, _, volume = label.partition(":")
            lot_id = entry.get("lot_id")
            if not lot_id or family not in FAMILIES or int(lot_id) in taken:
                continue
            lot = live.get(int(lot_id))
            if not lot:
                continue
            title = str(lot["title"])
            expected = str(entry.get("title_ru") or "").strip()
            if expected and not title.startswith(expected):
                continue  # renamed or repurposed: do not trust the saved id
            try:
                key = (family, vol_key(float(volume)))
            except ValueError:
                continue
            result[key] = int(lot_id)
            taken.add(int(lot_id))

    # 2. Anything else, classified from the title (only the older families).
    is_active: dict[tuple[str, float], bool] = {}
    for key, lot_id in result.items():
        is_active[key] = bool(live[lot_id].get("active", True))

    for lot in data["lots"]:
        lot_id = int(lot["id"])
        if lot_id in taken:
            continue
        title = lot["title"]
        node = lot.get("node")
        family = node_family.get(int(node)) if node else None
        if not family:
            family = family_of(title)
        if not family:
            continue
        match = volume_re.search(title[:80])
        if not match:
            continue
        millions = float(match.group(1).replace(",", "."))
        if match.group(2).upper() == "МЛРД":
            millions *= 1000
        key = (family, vol_key(millions))
        active = bool(lot.get("active", True))

        if key not in result:
            result[key] = lot_id
            is_active[key] = active
            taken.add(lot_id)
            continue
        # A hidden duplicate can share the title of a live lot. Never let it
        # steal the id: buyers can only open the active one.
        if is_active[key] and not active:
            continue
        if active and not is_active[key]:
            taken.discard(result[key])
            result[key] = lot_id
            is_active[key] = active
            taken.add(lot_id)
            continue
        if lot_id < result[key]:
            taken.discard(result[key])
            result[key] = lot_id
            taken.add(lot_id)
    return result


def family_of(title: str) -> str | None:
    """Recognise the family in both the old and the new title style."""
    lowered = title.lower()
    if "fable" in lowered or "claude" in lowered:
        return "claude"
    if "grok" in lowered:
        return "grok"
    if "glm" in lowered:
        return "glm"
    if "gpt" in lowered:
        return "gpt"
    return None


def build(lots_path: Path | None, state_path: Path | None = None) -> dict:
    ids = live_lot_ids(lots_path, state_path)
    desc_ru = render("universal_ru.txt", TOKENS="{TOKENS}")
    desc_en = render("universal_en.txt", TOKENS="{TOKENS}")
    delivery_ru = render("delivery_ru.txt", TOKENS="{TOKENS}")

    lots = []
    for family, meta in FAMILIES.items():
        for millions in volumes_for(family):
            title_text_ru = title_ru(millions, meta["emoji"], meta["models"])
            title_text_en = title_en(millions, meta["emoji"], meta["models_en"])

            lot_id = ids.get((family, vol_key(millions)))
            if lot_id:
                # Already live — rename/rewrite in place, never duplicate.
                action = "update"
            else:
                action = "create"
            note_ru = UNIT_NOTE_RU if millions == LOW_VOLUME else ""
            note_en = UNIT_NOTE_EN if millions == LOW_VOLUME else ""
            # FunPay caps the description at 30 lines, so the 500K note is inline
            # in the "API key" bullet instead of an extra paragraph.
            desc_ru_text = (desc_ru.replace("{TOKENS}", tokens_ru(millions))
                            .replace("{UNIT_NOTE}", note_ru))
            desc_en_text = (desc_en.replace("{TOKENS}", tokens_en(millions))
                            .replace("{UNIT_NOTE}", note_en))
            lots.append({
                "family": family,
                "node": NODES[family],
                "volume_m": millions,
                "price": price_for(millions),
                "currency": "EUR",
                "amount": 200,
                "product_file": product_file(millions, family),
                "action": action,
                "lot_id": lot_id,
                "title_ru": title_text_ru,
                "title_en": title_text_en,
                "desc_ru": desc_ru_text,
                "desc_en": desc_en_text,
                "delivery_ru": delivery_ru.replace("{TOKENS}", tokens_ru(millions)),
                "image": f"claude_{f'{millions:g}'.replace('.', '_')}m.png",
            })

    return {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "families": FAMILIES,
        "volumes": [LOW_VOLUME, *VOLUMES],
        "new_volumes": NEW_VOLUMES,
        "lots": lots,
    }


def preview(spec: dict, sample: str = "claude") -> str:
    rows = []
    for lot in spec["lots"]:
        if lot["family"] != sample:
            continue
        rows.append(
            f"| {lot['volume_m']:g}M | {lot['price']} € | {lot['product_file']} | {lot['action']} |"
        )
    sample_lot = next(l for l in spec["lots"] if l["family"] == "claude" and l["volume_m"] == 1.5)

    new_count = sum(1 for l in spec["lots"] if l["action"] == "create")
    upd_count = sum(1 for l in spec["lots"] if l["action"] == "update")
    keep_count = sum(1 for l in spec["lots"] if l["action"] == "keep")
    out = [
        "# FreezerAI · новая линейка объёмов и редизайн Claude",
        "",
        f"Сгенерировано: {spec['generated_at']}",
        "",
        f"- Новых лотов: **{new_count}** (10 объёмов × 4 семейства)",
        f"- Редизайн Claude: **{upd_count}** существующих лотов (копия + инфографика, цена не меняется)",
        f"- Не трогаем: **{keep_count}** лотов GPT / GLM / Grok — обычный стиль остаётся как есть",
        "- Цена: `ceil(объём_в_млн / 2)` €, существующие цены совпадают с этой формулой.",
        "",
        "## Лестница объёмов (Claude)",
        "",
        "| Объём | Цена | Файл товаров | Действие |",
        "|---|---|---|---|",
        *rows,
        "",
        "## Пример нового лота (1,5 млн)",
        "",
        "**Краткое описание (RU)**",
        "",
        "```",
        sample_lot["title_ru"],
        "```",
        "",
        "**Short description (EN)**",
        "",
        "```",
        sample_lot["title_en"],
        "```",
        "",
        "**Подробное описание (RU)**",
        "",
        "```",
        sample_lot["desc_ru"],
        "```",
        "",
        "**Detailed description (EN)**",
        "",
        "```",
        sample_lot["desc_en"],
        "```",
        "",
        "**Сообщение автовыдачи (RU, стиль не менялся)**",
        "",
        "```",
        sample_lot["delivery_ru"],
        "```",
        "",
    ]
    return "\n".join(out)


if __name__ == "__main__":
    import sys

    snapshot = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(
        r"C:\Users\MSI\Downloads\FunPayCardinal-main\storage\plugins\freezerai_ai_assistant_lots.json"
    )
    spec = build(snapshot, OUT / "publish_state.json")
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "listings.json").write_text(json.dumps(spec, ensure_ascii=False, indent=1), encoding="utf-8")
    (OUT / "preview.md").write_text(preview(spec), encoding="utf-8")
    missing = [l for l in spec["lots"] if l["action"] == "update" and not l["lot_id"]]
    print("lots:", len(spec["lots"]), "create:", sum(1 for l in spec["lots"] if l["action"] == "create"),
          "update:", sum(1 for l in spec["lots"] if l["action"] == "update"), "missing ids:", len(missing))
    if missing:
        for lot in missing[:5]:
            print("  no id:", lot["family"], lot["volume_m"], lot["title_ru"][:40])
