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
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
TPL = HERE / "templates"
OUT = HERE / "out"

EXISTING_VOLUMES = [1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 25, 30, 35, 40, 45, 50, 100]
NEW_VOLUMES = [1.5, 150, 200, 250, 300, 400, 500, 600, 800, 1000]
VOLUMES = [1, 1.5, 2, 3, 4, 5, 6, 8, 10, 15, 20, 25, 30, 35, 40, 45, 50, 100, 150, 200, 250, 300, 400, 500, 600, 800, 1000]

# Live prices, taken from the 68-lot snapshot. New tiers follow the same rule
# the live ladder already uses: price = ceil(millions / 2) in euro.
LIVE_PRICES = {1: 1, 2: 1, 3: 2, 4: 2, 5: 3, 6: 3, 8: 4, 10: 5, 15: 8, 20: 10,
               25: 13, 30: 15, 35: 18, 40: 20, 45: 23, 50: 25, 100: 50}


def price_for(millions: float) -> int:
    return LIVE_PRICES[int(millions)] if int(millions) in LIVE_PRICES and millions == int(millions) else math.ceil(millions / 2)


FAMILIES = {
    "claude": {
        "models": "Claude Fable 5.2 · Opus 5.5 · Sonnet 5.5",
        "models_en": "Claude Fable 5.2 · Opus 5.5 · Sonnet 5.5",
        "experimental": True,
    },
    "gpt": {
        "models": "GPT-6.2 · Astra · Sol · Terra",
        "models_en": "GPT-6.2 · Astra · Sol · Terra",
        "experimental": False,
    },
    "glm": {
        "models": "GLM 5.3 · 5.3 Flash · 5.2",
        "models_en": "GLM 5.3 · 5.3 Flash · 5.2",
        "experimental": False,
    },
    "grok": {
        "models": "Grok 4.7",
        "models_en": "Grok 4.7",
        "experimental": False,
    },
}


def vol_ru(millions: float) -> str:
    if millions >= 1000:
        return "1 МЛРД"
    if millions == int(millions):
        return f"{int(millions)} МЛН"
    return f"{millions:.1f}".replace(".", ",") + " МЛН"


def vol_en(millions: float) -> str:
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


def product_file(millions: float) -> str:
    if int(millions) == 1 and millions == 1:
        return "APIs.txt"
    slug = f"{int(millions)}m" if millions == int(millions) else f"{millions:.1f}".replace(".", "_") + "m"
    if millions >= 1000:
        slug = "1b"
    return f"APIs_{slug}_tokens.txt"


def tier_line_ru(millions: float) -> str:
    if millions <= 6:
        return "Идеальный запас, чтобы попробовать модели в деле и закрыть задачи недели."
    if millions <= 35:
        return "Комфортный запас для ежедневной работы с кодом, текстами и анализом."
    if millions <= 150:
        return "Запас для больших проектов, длинных сессий и работы в нескольких инструментах."
    return "Максимальный запас — на месяцы интенсивной разработки без мыслей о лимитах."


def tier_line_en(millions: float) -> str:
    if millions <= 6:
        return "A perfect starter reserve to try the models out and clear a week of tasks."
    if millions <= 35:
        return "A comfortable reserve for daily work with code, copy and analysis."
    if millions <= 150:
        return "A reserve for big projects, long sessions and several tools at once."
    return "The maximum reserve — months of intensive development without thinking about limits."


def title_claude_ru(millions: float) -> str:
    return f"❄️ {vol_ru(millions)} ТОКЕНОВ · Claude Fable 5.2 × Opus 5.5 × Sonnet 5.5 · 🔑 API-ключ · ⚡ Автовыдача за секунды · 🎁 +10%"


def title_claude_en(millions: float) -> str:
    return f"❄️ {vol_en(millions)} TOKENS · Claude Fable 5.2 × Opus 5.5 × Sonnet 5.5 · 🔑 API Key · ⚡ Instant delivery · 🎁 +10%"


def title_plain_ru(millions: float, models: str) -> str:
    return f"✨ {vol_ru(millions)} ТОКЕНОВ | {models} | 🔑 API-КЛЮЧ | ⚡ АВТОВЫДАЧА | 🎁 БОНУС +10%"


def title_plain_en(millions: float, models: str) -> str:
    return f"✨ {vol_en(millions)} TOKENS | {models} | 🔑 UNIFIED API ACCESS | ⚡ INSTANT DELIVERY"


def render(name: str, **values: str) -> str:
    text = (TPL / name).read_text(encoding="utf-8").rstrip()
    for key, value in values.items():
        text = text.replace("{" + key + "}", value)
    return text


def live_lot_ids(lots_path: Path | None) -> dict[tuple[str, int], int]:
    """Map (family, volume) -> lot id from the assistant's live snapshot."""
    if not lots_path or not lots_path.exists():
        return {}
    data = json.loads(lots_path.read_text(encoding="utf-8"))
    families = {
        "Fable": "claude",
        "GPT-6.2": "gpt",
        "GLM 5.3": "glm",
        "Grok 4.7": "grok",
    }
    result = {}
    for lot in data["lots"]:
        title = lot["title"]
        family = next((key for needle, key in families.items() if needle in title), None)
        if not family:
            continue
        head = title.split("|")[0]
        number, unit = head.replace("✨", "").strip().split(" ", 1)
        try:
            millions = float(number.replace(",", "."))
        except ValueError:
            continue
        if "МЛРД" in unit:
            millions *= 1000
        result[(family, int(millions))] = int(lot["id"])
    return result


def build(lots_path: Path | None) -> dict:
    ids = live_lot_ids(lots_path)
    claude_ru = render("claude_ru.txt", TOKENS="{TOKENS}", TIER_LINE="{TIER_LINE}")
    claude_en = render("claude_en.txt", TOKENS="{TOKENS}", TIER_LINE="{TIER_LINE}")
    generic_ru = render("generic_ru.txt", TOKENS="{TOKENS}")
    generic_en = render("generic_en.txt", TOKENS="{TOKENS}")
    delivery_ru = render("delivery_ru.txt", TOKENS="{TOKENS}")

    lots = []
    for family, meta in FAMILIES.items():
        for millions in VOLUMES:
            experimental = meta["experimental"]
            if experimental:
                title_ru = title_claude_ru(millions)
                title_en = title_claude_en(millions)
                desc_ru = (claude_ru
                           .replace("{TOKENS}", tokens_ru(millions))
                           .replace("{TIER_LINE}", tier_line_ru(millions)))
                desc_en = (claude_en
                           .replace("{TOKENS}", tokens_en(millions))
                           .replace("{TIER_LINE}", tier_line_en(millions)))
            else:
                title_ru = title_plain_ru(millions, meta["models"])
                title_en = title_plain_en(millions, meta["models_en"])
                desc_ru = generic_ru.replace("{TOKENS}", tokens_ru(millions))
                desc_en = generic_en.replace("{TOKENS}", tokens_en(millions))

            lot_id = ids.get((family, int(millions)))
            existing = int(millions) in EXISTING_VOLUMES and millions == int(millions)
            if not existing:
                action = "create"
            elif experimental:
                action = "update"
            else:
                # Non-Claude families keep their current styling and copy untouched.
                action = "keep"
            lots.append({
                "family": family,
                "volume_m": millions,
                "price": price_for(millions),
                "currency": "EUR",
                "amount": 200,
                "product_file": product_file(millions),
                "action": action,
                "lot_id": lot_id if existing else None,
                "title_ru": title_ru,
                "title_en": title_en,
                "desc_ru": desc_ru,
                "desc_en": desc_en,
                "delivery_ru": delivery_ru.replace("{TOKENS}", tokens_ru(millions)),
                "image": f"claude_{f'{millions:g}'.replace('.', '_')}m.png" if experimental else None,
            })

    return {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "families": FAMILIES,
        "volumes": VOLUMES,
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
    spec = build(snapshot)
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "listings.json").write_text(json.dumps(spec, ensure_ascii=False, indent=1), encoding="utf-8")
    (OUT / "preview.md").write_text(preview(spec), encoding="utf-8")
    missing = [l for l in spec["lots"] if l["action"] == "update" and not l["lot_id"]]
    print("lots:", len(spec["lots"]), "create:", sum(1 for l in spec["lots"] if l["action"] == "create"),
          "update:", sum(1 for l in spec["lots"] if l["action"] == "update"), "missing ids:", len(missing))
    if missing:
        for lot in missing[:5]:
            print("  no id:", lot["family"], lot["volume_m"], lot["title_ru"][:40])
