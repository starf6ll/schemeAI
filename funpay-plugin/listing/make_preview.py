"""Render a visual preview of the redesigned Claude lot (internal, not published)."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / "out"
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"


def main() -> None:
    spec = json.loads((OUT / "listings.json").read_text(encoding="utf-8"))
    claude = [l for l in spec["lots"] if l["family"] == "claude"]
    new = next(l for l in claude if l["volume_m"] == 1.5)
    big = next(l for l in claude if l["volume_m"] == 1000)

    rows = "".join(
        f"<tr><td>{l['volume_m']:g} МЛН</td><td>{l['price']} €</td><td>{l['product_file']}</td>"
        f"<td class='tag {'new' if l['action'] == 'create' else ''}'>{'новый' if l['action'] == 'create' else 'редизайн'}</td></tr>"
        for l in claude
    )

    def block(title, text):
        escaped = text.replace("&", "&amp;").replace("<", "&lt;")
        return f"<div class='copy'><h4>{title}</h4><pre>{escaped}</pre></div>"

    html = f"""<!doctype html><meta charset="utf-8"><title>FreezerAI lot preview</title>
<style>
  :root {{
    --sky:#0c1729; --surface:#142238; --raised:#1b2c45; --text:#edf5fd; --muted:#aec1d9;
    --line:#304663; --action:#b7dcfb; --warm:#ffda95;
  }}
  * {{ box-sizing:border-box; }}
  body {{ margin:0; background:var(--sky); color:var(--text);
    font-family:"Segoe UI", Inter, system-ui, sans-serif; padding:48px 56px 64px; }}
  .head {{ display:flex; align-items:center; gap:14px; margin-bottom:36px; }}
  .mark {{ width:44px; height:44px; border-radius:13px; background:var(--surface); display:grid; place-items:center; }}
  .mark svg {{ width:26px; height:26px; fill:var(--action); }}
  .head b {{ letter-spacing:2.6px; font-size:15px; }}
  .head span {{ color:var(--muted); font-size:12px; letter-spacing:2.2px; display:block; margin-top:3px; }}
  h2 {{ font-size:20px; margin:0 0 14px; font-weight:600; }}
  h3 {{ font-size:13px; letter-spacing:2.4px; color:var(--action); margin:38px 0 14px; font-weight:700; }}
  .lot {{ background:var(--surface); border:1px solid var(--line); border-radius:16px; overflow:hidden;
         display:grid; grid-template-columns: 900px 1fr; }}
  .lot img {{ width:100%; display:block; border-right:1px solid var(--line); }}
  .side {{ padding:28px 30px; display:flex; flex-direction:column; gap:14px; justify-content:center; }}
  .side .price {{ font-size:38px; font-weight:600; }}
  .side .price small {{ font-size:14px; color:var(--muted); font-weight:400; margin-left:6px; }}
  .side .name {{ font-size:19px; font-weight:600; line-height:1.35; }}
  .badges {{ display:flex; gap:8px; flex-wrap:wrap; }}
  .badge {{ border:1px solid var(--line); background:var(--raised); border-radius:999px; padding:7px 13px;
            font-size:12.5px; color:var(--muted); }}
  .badge.hot {{ color:var(--warm); border-color:#5b4a2a; }}
  .cols {{ display:grid; grid-template-columns:1fr 1fr; gap:24px; }}
  .copy {{ background:var(--surface); border:1px solid var(--line); border-radius:16px; padding:22px 24px; }}
  .copy h4 {{ margin:0 0 12px; font-size:11.5px; letter-spacing:2.2px; color:var(--action); font-weight:700; }}
  pre {{ margin:0; white-space:pre-wrap; font-family:inherit; font-size:12.5px; line-height:1.55; color:#dbe8f6; }}
  table {{ width:100%; border-collapse:collapse; background:var(--surface); border:1px solid var(--line);
          border-radius:16px; overflow:hidden; font-size:13.5px; }}
  th {{ text-align:left; padding:12px 16px; color:var(--muted); font-weight:600; font-size:11.5px;
        letter-spacing:1.6px; border-bottom:1px solid var(--line); }}
  td {{ padding:10px 16px; border-bottom:1px solid #22334a; }}
  tr:last-child td {{ border-bottom:0; }}
  .tag {{ color:var(--muted); }}
  .tag.new {{ color:var(--warm); }}
  .small {{ color:var(--muted); font-size:12.5px; }}
</style>
<div class="head">
  <div class="mark"><svg viewBox="0 0 48 48"><path d="M24 4c1.2 0 2.2.6 2.9 1.6l7.8 11.6c1 1.5-.1 3.5-1.9 3.5H15.2c-1.8 0-2.9-2-1.9-3.5l7.8-11.6C21.8 4.6 22.8 4 24 4Z"/><path d="M24 18c1.7 0 3.2.8 4.1 2.2l12.1 18.1c1.2 1.8-.1 4.2-2.3 4.2H10.1c-2.2 0-3.5-2.4-2.3-4.2l12.1-18.1C20.8 18.8 22.3 18 24 18Z"/></svg></div>
  <div><b>FREEZERAI</b><span>ПРЕВЬЮ ЛОТА · CLAUDE</span></div>
</div>

<h2>Новый объём 1,5 млн — карточка лота</h2>
<div class="lot">
  <img src="infographics/{new['image']}" alt="">
  <div class="side">
    <div class="price">{new['price']} € <small>за {new['volume_m']:g} млн токенов</small></div>
    <div class="name">{new['title_ru']}</div>
    <div class="badges">
      <span class="badge">⚡ Автовыдача</span>
      <span class="badge">🔑 API-ключ</span>
      <span class="badge hot">🎁 +10% за отзыв</span>
    </div>
    <div class="small">Цена и наличие 200 шт. — как у текущих лотов.</div>
  </div>
</div>

<h3>ПОДРОБНОЕ ОПИСАНИЕ · RU / EN</h3>
<div class="cols">
  {block("РУССКИЙ", new['desc_ru'])}
  {block("ENGLISH", new['desc_en'])}
</div>

<h3>ЛЕСТНИЦА ОБЪЁМОВ CLAUDE</h3>
<table>
  <tr><th>ОБЪЁМ</th><th>ЦЕНА</th><th>ФАЙЛ ТОВАРОВ</th><th>СТАТУС</th></tr>
  {rows}
</table>

<h3>САМЫЙ БОЛЬШОЙ ОБЪЁМ</h3>
<div class="lot">
  <img src="infographics/{big['image']}" alt="">
  <div class="side">
    <div class="price">{big['price']} € <small>за 1 млрд токенов</small></div>
    <div class="name">{big['title_ru']}</div>
    <div class="badges">
      <span class="badge">⚡ Автовыдача</span>
      <span class="badge">🔑 API-ключ</span>
      <span class="badge hot">🎁 +10% за отзыв</span>
    </div>
  </div>
</div>
"""
    (OUT / "preview.html").write_text(html, encoding="utf-8")
    png = OUT / "preview.png"
    subprocess.run(
        [EDGE, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run",
         "--window-size=1480,3450", "--force-device-scale-factor=1",
         f"--screenshot={png}", (OUT / "preview.html").as_uri()],
        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    print(png)


if __name__ == "__main__":
    main()
