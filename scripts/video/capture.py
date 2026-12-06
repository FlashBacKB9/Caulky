"""Captura pantallas reales de Caulky (servidor de serve_demo.py) para el vídeo.

    python capture.py seed        -> crea y rellena el usuario de demo (servidor recién arrancado)
    python capture.py survey      -> data/survey/*.png, una por página del menú
    python capture.py shots [n]   -> data/shots/*.png, los planos del vídeo (a 2x, modo oscuro)
    python capture.py light [n]   -> los mismos en modo claro (sufijo -light)
"""
import json
import re
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

HERE = Path(__file__).parent
BASE = "http://127.0.0.1:7899"
# Credenciales del usuario de demo que crea backend/app/routers/demo.py
DEMO = ("demo@caulky.app", "demo123456")

ROUTES = ["/", "/movements", "/cuentas", "/annual", "/charts", "/comparaciones",
          "/budgets", "/inversiones", "/import", "/proyeccion", "/analisis", "/docs",
          "/consultor-ia", "/tickets", "/gastos", "/huchas", "/deudas", "/settings"]


def seed():
    """Crea el usuario de demo y adelanta un año sus fechas (el seeder acaba en mayo de 2026)."""
    import datetime
    import sqlite3
    import urllib.request
    urllib.request.urlopen(urllib.request.Request(BASE + "/api/demo/setup", method="POST"))
    con = sqlite3.connect(HERE / "data" / "demo" / "caulky.db")
    for mid, d in con.execute("select id, date from movements").fetchall():
        d = datetime.date.fromisoformat(d[:10])
        con.execute("update movements set date=? where id=?",
                    (d.replace(year=d.year + 1, day=min(d.day, 28) if d.month == 2 else d.day).isoformat(), mid))
    con.execute("delete from movements where date > '2026-10-07'")
    con.commit()


def login(page):
    page.goto(BASE + "/")
    page.wait_for_load_state("networkidle")
    if page.locator('input[type="password"]').count():
        page.fill('input[type="email"]', DEMO[0])
        page.fill('input[type="password"]', DEMO[1])
        page.keyboard.press("Enter")
        page.wait_for_load_state("networkidle")
        page.wait_for_timeout(1200)


def api(page, method, path, body=None):
    r = page.request.fetch(BASE + "/api" + path, method=method,
                           data=json.dumps(body) if body is not None else None,
                           headers={"Content-Type": "application/json"})
    if not r.ok:
        raise RuntimeError(f"{method} {path}: {r.status} {r.text()}")
    return r.json() if r.status != 204 and r.text() else None


def pref(page, key, value):
    api(page, "PUT", f"/preferences/{key}", {"value": json.dumps(value)})


def demo_db():
    import sqlite3
    return sqlite3.connect(HERE / "data" / "demo" / "caulky.db")


def ticket_image(path, store, day, items, total):
    """Foto de un ticket de compra para la pantalla de Tickets (tienda inventada)."""
    from PIL import Image, ImageDraw, ImageFilter, ImageFont
    font = ImageFont.truetype("consola.ttf", 26)
    bold = ImageFont.truetype("consolab.ttf", 34)
    w, h = 620, 330 + 40 * len(items)
    im = Image.new("RGB", (w, h), "#fbfaf6")
    d = ImageDraw.Draw(im)
    d.text((w / 2, 40), store, font=bold, fill="#222", anchor="mm")
    d.text((w / 2, 82), "C/ Mayor 12 · Madrid", font=font, fill="#444", anchor="mm")
    d.text((w / 2, 118), f"{day[8:10]}/{day[5:7]}/{day[:4]}  18:42", font=font, fill="#444", anchor="mm")
    y = 170
    for it in items:
        name = (f"{it['qty']:g}x " if it["qty"] != 1 else "") + it["name"].upper()
        d.text((36, y), name[:28], font=font, fill="#222")
        d.text((w - 36, y), f"{it['amount']:.2f}".replace(".", ","), font=font, fill="#222", anchor="ra")
        y += 40
    d.line((36, y + 10, w - 36, y + 10), fill="#999", width=2)
    d.text((36, y + 30), "TOTAL", font=bold, fill="#111")
    d.text((w - 36, y + 30), f"{total:.2f} €".replace(".", ","), font=bold, fill="#111", anchor="ra")
    d.text((w / 2, h - 50), "GRACIAS POR SU COMPRA", font=font, fill="#555", anchor="mm")
    im = im.rotate(-1.2, expand=True, fillcolor="#d9d4ca").filter(ImageFilter.GaussianBlur(0.4))
    im.save(path)


def enrich(page):
    """Rellena lo que el seeder de demo deja vacío o pobre para que cada pantalla tenga contenido:
    huchas, deuda, presupuestos, inversiones, suscripciones, un ticket, ingresos extra
    (para que la proyección no salga negativa), la configuración de Análisis y el
    dashboard con la disposición que usa el autor (tarjetas + presupuestos + dona del mes
    + barras apiladas por categoría con los ingresos en área)."""
    if any(a["category"] == "hucha" for a in api(page, "GET", "/accounts")):
        return
    groups = {g["name"]: g["id"] for g in api(page, "GET", "/groups")}
    inversion_g = api(page, "POST", "/groups", {"name": "Inversión", "color": "#0ea5e9"})
    groups["Inversión"] = inversion_g["id"]

    def new_type(name, group):
        return api(page, "POST", "/movement-types", {"name": name, "category": group,
                   "income_expense_group_id": groups[group]})["id"]
    cuota = new_type("Cuota coche", "Transporte")
    icloud = new_type("iCloud+", "Suscripciones")
    prime = new_type("Amazon Prime", "Suscripciones")
    gym = new_type("Gimnasio", "Salud")
    fondo = new_type("Fondo indexado", "Inversión")
    types = {t["name"]: t["id"] for t in api(page, "GET", "/movement-types")}
    accounts = api(page, "GET", "/accounts")
    main_acc = next(a for a in accounts if a["is_main"])
    ahorro_acc = next(a for a in accounts if a["name"] == "Ahorro")

    japon = api(page, "POST", "/accounts", {"name": "Viaje a Japón", "color": "#ec4899",
                "icon": "plane", "initial_balance": 1840, "category": "hucha"})
    bici = api(page, "POST", "/accounts", {"name": "Bici nueva", "color": "#14b8a6",
               "icon": "bike", "initial_balance": 610, "category": "hucha"})
    coche = api(page, "POST", "/accounts", {"name": "Coche", "color": "#0ea5e9", "icon": "car",
                "initial_balance": 16500, "category": "vehiculo", "depreciation_rate": 12,
                "value_date": "2024-03-01"})
    api(page, "PUT", f"/accounts/{main_acc['id']}", {"initial_balance": 9800})

    # movimientos en bloque, directamente en la BD (por la API, el registro de
    # auditoría de SQLite tarda segundos por movimiento)
    import random
    rnd = random.Random(7)
    con = demo_db()
    # SQLAlchemy guarda los UUID sin guiones
    uid = con.execute("select id from users").fetchone()[0].replace("-", "")
    rows = []

    def mov(name, money, day, type_id):
        rows.append((name, money, day, type_id))
    for name, money, day, t in [
        ("Mercadona", 64.30, "2026-10-01", "Supermercado"), ("Suministros", 92.15, "2026-10-02", "Suministros"),
        ("Gasolina", 51.80, "2026-10-03", "Gasolina"), ("Cena con amigos", 38.50, "2026-10-04", "Restaurantes"),
        ("Netflix", 17.99, "2026-10-04", "Netflix"), ("Spotify", 10.99, "2026-10-04", "Spotify"),
        ("Lidl", 47.25, "2026-10-06", "Supermercado"), ("Cine", 19.00, "2026-10-06", "Entretenimiento"),
        ("Ahorro mensual", 200, "2026-10-06", "Ahorro"), ("Farmacia", 12.40, "2026-10-07", "Farmacia"),
    ]:
        mov(name, money, day, types[t])
    months = [(y, m) for y in (2024, 2025, 2026) for m in range(1, 13) if (y, m) <= (2026, 10)]
    for y, m in months:
        if (y, m) >= (2024, 3) and (y, m) <= (2026, 9):
            mov("Cuota préstamo coche", 270.01, f"{y}-{m:02}-01", cuota)
        if (y, m) <= (2026, 9):
            mov("Gimnasio", 39.90, f"{y}-{m:02}-03", gym)
            mov("iCloud+", 2.99, f"{y}-{m:02}-02", icloud)
            if (y, m) >= (2025, 1):
                mov("Proyecto freelance", round(rnd.uniform(380, 640), 2), f"{y}-{m:02}-{rnd.randint(18, 26)}", types["Freelance"])
        if m == 2:
            mov("Amazon Prime", 49.90, f"{y}-02-14", prime)
    purchases = []
    price = 10.0
    for y, m in months:
        if (y, m) < (2025, 1) or (y, m) > (2026, 9):
            continue
        price *= 1 + rnd.uniform(-0.012, 0.03)
        purchases.append((len(rows), round(price, 4), round(150 / price, 6)))
        mov("Aportación fondo indexado", 150, f"{y}-{m:02}-15", fondo)
    ids = []
    for name, money, day, tid in rows:
        cur = con.execute(
            "insert into movements (name, money, date, movement_type_id, paid, no_count, is_transfer, is_shared, user_id)"
            " values (?, ?, ?, ?, 1, 0, 0, 0, ?)", (name, money, day, tid, uid))
        ids.append(cur.lastrowid)
    for idx, p, units in purchases:
        con.execute("insert into investment_purchases (movement_id, price_at_purchase, units) values (?, ?, ?)",
                    (ids[idx], p, units))

    # un ticket ya escaneado, con su foto
    items = [
        {"name": "Plátanos de Canarias", "qty": 1.2, "unit": "kg", "price": 2.15, "amount": 2.58, "category": "Fruta y verdura"},
        {"name": "Tomate en rama", "qty": 1, "unit": "kg", "price": 2.40, "amount": 2.40, "category": "Fruta y verdura"},
        {"name": "Pechuga de pollo", "qty": 1, "unit": "ud", "price": 5.95, "amount": 5.95, "category": "Carne"},
        {"name": "Leche semidesnatada 6x1L", "qty": 1, "unit": "ud", "price": 5.34, "amount": 5.34, "category": "Huevos leche y mantequilla"},
        {"name": "Huevos camperos 12", "qty": 1, "unit": "ud", "price": 3.10, "amount": 3.10, "category": "Huevos leche y mantequilla"},
        {"name": "Queso curado", "qty": 1, "unit": "ud", "price": 4.85, "amount": 4.85, "category": "Charcutería y quesos"},
        {"name": "Spaghetti", "qty": 2, "unit": "ud", "price": 1.05, "amount": 2.10, "category": "Arroz legumbres y pasta"},
        {"name": "Café molido", "qty": 1, "unit": "ud", "price": 4.29, "amount": 4.29, "category": "Cacao café e infusiones"},
        {"name": "Agua mineral 6x1,5L", "qty": 1, "unit": "ud", "price": 2.34, "amount": 2.34, "category": "Agua y refrescos"},
        {"name": "Detergente", "qty": 1, "unit": "ud", "price": 6.75, "amount": 6.75, "category": "Limpieza y hogar"},
        {"name": "Galletas", "qty": 1, "unit": "ud", "price": 1.89, "amount": 1.89, "category": "Cereales y galletas"},
    ]
    total = round(sum(i["amount"] for i in items), 2)
    cats = {}
    for i in items:
        cats[i["category"]] = round(cats.get(i["category"], 0) + i["amount"], 2)
    up = HERE / "data" / "demo" / "uploads"
    up.mkdir(parents=True, exist_ok=True)
    ticket_image(up / "ticket-demo.png", "SUPER PLAZA", "2026-10-06", items, total)
    con.execute(
        "insert into tickets (user_id, original_name, filename, mime_type, store_name, ticket_date, total, items,"
        " categories, ocr_source, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (uid, "ticket-super-plaza.png", "ticket-demo.png", "image/png", "Super Plaza", "2026-10-06", total,
         json.dumps(items, ensure_ascii=False), json.dumps(cats, ensure_ascii=False), "mistral", "2026-10-06 18:50:00"))
    con.commit()
    con.close()

    fund = api(page, "POST", "/investments/funds", {"name": "Fondo indexado MSCI World", "color": "#0ea5e9",
               "movement_type_id": fondo})
    api(page, "PUT", f"/investments/funds/{fund['id']}", {"current_price": round(price * 1.035, 4)})

    pref(page, "huchas-config", {
        str(japon["id"]): {"goal": 3500, "targetDate": "2027-04-01", "monthly": 150},
        str(bici["id"]): {"goal": 1200, "targetDate": "2027-03-01", "monthly": 80},
    })
    pref(page, "debts-config", [{
        "id": "demo-coche", "name": "Préstamo coche", "accountId": coche["id"],
        "movementTypeId": cuota, "capitalInitial": 14000, "interestRate": 5.9,
        "termMonths": 60, "startDate": "2024-03-01", "marketValue": 12800,
    }])

    def budget(i, name, type_names, amount):
        return {"id": f"demo-b{i}", "name": name, "typeIds": [types[n] for n in type_names],
                "period": "monthly", "trackingStart": "2026-01-01",
                "versions": [{"id": f"demo-v{i}", "amount": amount, "effectiveFrom": "2026-01-01"}]}
    pref(page, "spendly-budgets", [
        budget(1, "Ocio mensual", ["Entretenimiento", "Restaurantes"], 150),
        budget(2, "Comida", ["Supermercado"], 420),
        budget(3, "Coche", ["Gasolina"], 90),
        budget(4, "Casa", ["Suministros"], 140),
    ])
    pref(page, "caulky-show-investments", True)
    pref(page, "spendly-analysis-config", {
        "emergencyAccountId": ahorro_acc["id"],
        "savingsGroupIds": [groups["Ahorro"], groups["Ahorro capricho"], groups["Inversión"]],
        "excludedMovementIds": [],
    })

    # dashboard: la disposición del autor
    stacked = [{"key": str(gid), "display": "bar", "color": "", "label": name, "stacked": True}
               for name, gid in groups.items() if name not in ("Ingreso", "Ahorro", "Ahorro capricho")]
    hidden = [{"key": str(groups[n]), "display": "hidden", "color": "", "label": n}
              for n in ("Ahorro", "Ahorro capricho")]
    income = [{"key": str(groups["Ingreso"]), "display": "area", "color": "", "label": "Ingreso"}]
    charts = [
        {"id": "demo-cat", "title": "Gastos por categoría", "colSpan": 3, "year": 2026,
         "filter": {"combinator": "and", "conditions": []}, "sign": "all", "xAxis": "month",
         "splitBy": "group", "metric": "sum", "defaultDisplay": "bar", "defaultColor": "#3b82f6",
         "overrides": stacked + hidden + income, "lineType": "monotone", "dataSource": "movements"},
        {"id": "demo-mes", "title": "Gastos mes actual", "colSpan": 1, "year": 2026,
         "filter": {"combinator": "and", "conditions": []}, "sign": "expense", "xAxis": "none",
         "splitBy": "group", "metric": "sum", "defaultDisplay": "donut", "defaultColor": "#3b82f6",
         "overrides": [], "dataSource": "movements", "donutSide": "bottom", "noneAxisPeriod": "month"},
    ]
    pref(page, "spendly-custom-charts-v2", charts)
    pref(page, "spendly-dashboard-config", {"widgets": [
        {"id": "stat-uso", "colSpan": 1}, {"id": "stat-income", "colSpan": 1},
        {"id": "stat-expense", "colSpan": 1}, {"id": "stat-accounts", "colSpan": 1},
        {"id": "demo-b1", "colSpan": 1}, {"id": "demo-cat", "colSpan": 3, "period": "year"},
        {"id": "demo-b2", "colSpan": 1}, {"id": "demo-mes", "colSpan": 1, "period": "month"},
    ]})
    pref(page, "spendly-dashboard-layout-v1", [
        {"i": "stat-uso", "x": 0, "y": 0, "w": 1, "h": 1}, {"i": "stat-income", "x": 1, "y": 0, "w": 1, "h": 1},
        {"i": "stat-expense", "x": 2, "y": 0, "w": 1, "h": 1}, {"i": "stat-accounts", "x": 3, "y": 0, "w": 1, "h": 1},
        {"i": "demo-b1", "x": 0, "y": 1, "w": 1, "h": 1}, {"i": "demo-b2", "x": 0, "y": 2, "w": 1, "h": 1},
        {"i": "demo-mes", "x": 0, "y": 3, "w": 1, "h": 3}, {"i": "demo-cat", "x": 1, "y": 1, "w": 3, "h": 5},
    ])
    api(page, "PUT", "/preferences/theme", {"value": "dark"})


def local_prefs(page):
    """Lo que la app guarda solo en el navegador: suscripciones marcadas y barra lateral abierta."""
    types = {t["name"]: t["id"] for t in api(page, "GET", "/movement-types")}
    subs = {str(types[n]): {"period": "mensual"} for n in ("Netflix", "Spotify", "iCloud+", "Gimnasio")}
    subs[str(types["Amazon Prime"])] = {"period": "anual"}
    page.evaluate("""s => { localStorage.setItem('suscripciones-config', s);
                            localStorage.setItem('sidebar-collapsed', '0'); }""", json.dumps(subs))


def survey(page, routes=ROUTES):
    out = HERE / "data" / "survey"
    out.mkdir(parents=True, exist_ok=True)
    for r in routes:
        page.goto(BASE + r)
        page.wait_for_load_state("networkidle")
        page.wait_for_timeout(1500)
        name = r.strip("/") or "dashboard"
        page.screenshot(path=str(out / f"{name}.png"))
        print(name)


def click(page, *locators):
    for loc in locators:
        try:
            loc.first.click(timeout=4000)
            page.wait_for_timeout(900)
        except Exception as e:  # noqa: BLE001
            print("  ! no se pudo pulsar:", str(e).splitlines()[0])


# (nombre, ruta, acciones, captura de página completa)
SHOTS = [
    ("dashboard", "/", None, False),
    ("mov-calendar", "/movements", None, False),
    ("mov-table", "/movements", lambda p: click(p, p.locator('button[title="Vista tabla"]')), False),
    ("mov-kanban", "/movements", lambda p: click(p, p.locator('button[title="Vista kanban"]')), False),
    ("mov-new", "/movements", lambda p: click(p, p.get_by_role("button", name="Nuevo", exact=False)), False),
    ("cuentas", "/cuentas", None, False),
    ("annual", "/annual", None, False),
    ("charts", "/charts", None, False),
    ("comparaciones", "/comparaciones", None, False),
    ("gastos", "/gastos", None, False),
    ("gastos-subs", "/gastos", lambda p: click(p, p.get_by_role("button", name="Suscripciones")), False),
    ("budgets", "/budgets", None, False),
    ("huchas", "/huchas", None, False),
    ("deudas", "/deudas", None, False),
    ("deudas-detail", "/deudas", lambda p: click(p, p.get_by_text("Préstamo coche")), False),
    ("inversiones", "/inversiones", None, False),
    ("analisis", "/analisis", None, False),
    ("proyeccion-manual", "/proyeccion", None, False),
    ("proyeccion", "/proyeccion", lambda p: click(p, p.get_by_role("button", name="Usar mis datos")), False),
    ("tickets", "/tickets", None, False),
    ("tickets-detail", "/tickets", lambda p: click(p, p.get_by_text("Super Plaza")), False),
    ("import", "/import", None, False),
    ("settings", "/settings", None, False),
    ("settings-apariencia", "/settings", lambda p: click(p, p.get_by_role("button", name="Apariencia")), False),
    ("settings-api", "/settings", lambda p: (
        click(p, p.get_by_role("button", name="API", exact=True)),
        p.get_by_placeholder("Nombre de la clave", exact=False).first.fill("Script de importación"),
        click(p, p.get_by_role("button", name="Generar clave"))), False),
]


def set_theme(page, theme):
    api(page, "PUT", "/preferences/theme", {"value": theme})
    page.evaluate(f"localStorage.setItem('theme', '{theme}')")


def shots(page, only=None, theme="dark"):
    """Por defecto en oscuro, como lo usa el autor; con theme='light' añade el sufijo -light."""
    out = HERE / "data" / "shots"
    out.mkdir(parents=True, exist_ok=True)
    set_theme(page, theme)
    for name, route, action, full in SHOTS:
        if only and name not in only:
            continue
        page.goto(BASE + route)
        page.wait_for_load_state("networkidle")
        page.wait_for_timeout(1600)
        if action:
            action(page)
            page.wait_for_timeout(800)
        page.mouse.move(1599, 999)
        suffix = "-light" if theme == "light" else ""
        page.screenshot(path=str(out / f"{name}{suffix}.png"), full_page=full)
        print(name + suffix)
    set_theme(page, "dark")


def boxes(page):
    """Posiciones (en px de la ventana de 1600x1000) de lo que el cursor del vídeo toca."""
    out = {}
    def box(key, loc):
        b = loc.first.bounding_box()
        out[key] = [round(b["x"]), round(b["y"]), round(b["width"]), round(b["height"])]
    page.goto(BASE + "/movements")
    page.wait_for_load_state("networkidle")
    page.wait_for_timeout(1200)
    for label in ["Inicio", "Movimientos", "Cuentas", "Finanzas del Año", "Gráficos", "Comparaciones",
                  "Presupuestos", "Inversiones", "Importar Excel", "Proyección", "Análisis",
                  "Documentación", "Consultor IA", "Tickets", "Control de Gastos", "Huchas", "Deudas",
                  "Configuración", "Calculadora", "Cerrar sesión"]:
        box("nav:" + label, page.locator("aside, nav").get_by_text(label, exact=False))
    for v in ["calendario", "tabla", "kanban"]:
        box("view:" + v, page.locator(f'button[title="Vista {v}"]'))
    box("nuevo", page.get_by_role("button", name="Nuevo"))
    page.goto(BASE + "/settings")
    page.wait_for_load_state("networkidle")
    page.wait_for_timeout(1000)
    for tab in ["Apariencia", "API"]:
        box("tab:" + tab, page.get_by_role("button", name=tab, exact=True))
    click(page, page.get_by_role("button", name="Apariencia", exact=True))
    box("dark-btn", page.get_by_role("button", name=re.compile("Modo (oscuro|claro)")))
    for lang in ["Español", "Italiano"]:
        box("lang:" + lang, page.get_by_role("button", name=lang, exact=False))
    box("moneda", page.get_by_text("Moneda", exact=True))
    page.goto(BASE + "/deudas")
    page.wait_for_load_state("networkidle")
    page.wait_for_timeout(1000)
    box("debt-card", page.get_by_text("Préstamo coche"))
    for route, key, loc in [
        ("/gastos", "subs-tab", lambda: page.get_by_role("button", name="Suscripciones")),
        ("/proyeccion", "misdatos", lambda: page.get_by_role("button", name="Usar mis datos")),
        ("/tickets", "ticket-row", lambda: page.get_by_text("Super Plaza")),
    ]:
        page.goto(BASE + route)
        page.wait_for_load_state("networkidle")
        page.wait_for_timeout(1200)
        box(key, loc())
    (HERE / "data" / "boxes.json").write_text(json.dumps(out, indent=1, ensure_ascii=False), encoding="utf-8")
    print(out)


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "shots"
    if mode == "seed":
        seed()
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        ctx = browser.new_context(viewport={"width": 1600, "height": 1000},
                                  device_scale_factor=1 if mode == "survey" else 2,
                                  locale="es-ES", color_scheme="light")
        page = ctx.new_page()
        login(page)
        enrich(page)
        login(page)
        local_prefs(page)
        if mode == "survey":
            survey(page, ["/" + a.strip("/") for a in sys.argv[2:]] or ROUTES)
        elif mode == "boxes":
            boxes(page)
        elif mode in ("shots", "light"):
            shots(page, sys.argv[2:], theme="dark" if mode == "shots" else "light")
        browser.close()


if __name__ == "__main__":
    main()
