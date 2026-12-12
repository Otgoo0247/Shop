"""Prepare the app data: khoroo/district boundaries, customer points, zones.
Usage: python3 -I prep.py <kml> <khoroos.json> <outdir>
"""
import sys, json, re, math
from lxml import etree
from shapely.geometry import shape, mapping, Point, Polygon
from shapely.ops import unary_union
from shapely import set_precision
from shapely.geometry.polygon import orient
from shapely.geometry import MultiPolygon

kml_path, khoroo_path, out = sys.argv[1:4]
NS = {"k": "http://www.opengis.net/kml/2.2"}

# Icon colors per style id (normal style) -> used as the marker colour group in the KML
tree = etree.parse(kml_path)
doc = tree.getroot().find("k:Document", NS)
style_color = {}
for cs in doc.iter("{http://www.google.com/kml/ext/2.2}CascadingStyle"):
    sid = cs.get("{http://www.opengis.net/kml/2.2}id")
    href = cs.find(".//k:Icon/k:href", NS)
    if sid and href is not None and sid.endswith("_normal"):
        m = re.search(r"color=([0-9a-f]{6})", href.text)
        if m:
            style_color[sid[:-len("_normal")]] = "#" + m.group(1)

points, zones = [], []
for pm in doc.findall("k:Placemark", NS):
    name = (pm.findtext("k:name", namespaces=NS) or "").strip()
    st = (pm.findtext("k:styleUrl", namespaces=NS) or "").lstrip("#")
    pt = pm.find("k:Point/k:coordinates", NS)
    poly = pm.find(".//k:Polygon/k:outerBoundaryIs/k:LinearRing/k:coordinates", NS)
    if pt is not None:
        lon, lat = [float(v) for v in pt.text.strip().split(",")[:2]]
        points.append({"name": name, "lon": lon, "lat": lat, "kml_color": style_color.get(st, "")})
    elif poly is not None:
        coords = [tuple(float(v) for v in c.split(",")[:2]) for c in poly.text.split()]
        zones.append({"zone": name.replace("-р бүс", ""), "geom": Polygon(coords).buffer(0)})

# Khoroos
raw = json.load(open(khoroo_path))
khoroos = []
for r in raw:
    g = shape(r["geometry"]).buffer(0)
    khoroos.append({"district": r["district"].strip(), "khoroo": r["khoroo"].strip(),
                    "number": int(r["khoroo_number"]), "geom": g})

def area_km2(g):
    lat0 = math.radians(g.centroid.y)
    return g.area * (111.32 ** 2) * math.cos(lat0)

def simp(g, tol):
    s = set_precision(g.simplify(tol, preserve_topology=True), 1e-5)
    # d3-geo wants clockwise exterior rings (opposite of RFC 7946)
    if s.geom_type == "Polygon":
        return orient(s, sign=-1.0)
    if s.geom_type == "MultiPolygon":
        return MultiPolygon([orient(q, sign=-1.0) for q in s.geoms])
    polys = [q for q in getattr(s, "geoms", []) if q.geom_type == "Polygon"]
    return MultiPolygon([orient(q, sign=-1.0) for q in polys])

# Districts dissolved from khoroos
dnames = sorted({k["district"] for k in khoroos})
districts = []
for d in dnames:
    g = unary_union([k["geom"] for k in khoroos if k["district"] == d]).buffer(0.00002).buffer(-0.00002)
    districts.append({"district": d, "geom": g})

# Spatial join
def find(pt, items, key):
    hits = [it for it in items if it["geom"].covers(pt)]
    if hits:
        return hits[0]
    return None

brands = [("Номин", "Номин"), ("Carrefour", "Carrefour"), ("E-mart", "E-mart"), ("Оргил", "Оргил"),
          ("Наран", "Наран"), ("Ханбүргэдэй", "Ханбүргэдэй"), ("O'Resh", "O'Resh"), ("O'resh", "O'Resh"),
          ("BSB", "BSB"), ("Баясах", "Баясах"), ("Fresco", "Fresco"), ("Jetro", "Jetro")]
cust = []
for i, p in enumerate(points, 1):
    pt = Point(p["lon"], p["lat"])
    k = find(pt, khoroos, "khoroo")
    # nearest khoroo within 300 m for points just outside a boundary line
    if k is None:
        best = min(khoroos, key=lambda x: x["geom"].distance(pt))
        if best["geom"].distance(pt) * 111000 < 300:
            k = best
    z1 = [z["zone"] for z in zones if z["zone"].startswith("1") and z["geom"].covers(pt)]
    z2 = [z["zone"] for z in zones if z["zone"].startswith("2") and z["geom"].covers(pt)]
    brand = next((b for pre, b in brands if p["name"].startswith(pre)), "Бусад")
    cust.append({
        "id": i, "name": p["name"] or "(нэргүй)", "brand": brand,
        "district": k["district"] if k else "УБ-аас гадна",
        "khoroo": k["khoroo"] if k else "",
        "khoroo_number": k["number"] if k else None,
        "zone_1xx": ", ".join(z1), "zone_2xx": ", ".join(z2),
        "lon": round(p["lon"], 6), "lat": round(p["lat"], 6),
    })

# Outputs: rows with geometry as GeoJSON text
cust_count = {}
for c in cust:
    cust_count[(c["district"], c["khoroo"])] = cust_count.get((c["district"], c["khoroo"]), 0) + 1

kh_rows = [{"district": k["district"], "khoroo": k["khoroo"], "number": k["number"],
            "area_km2": round(area_km2(k["geom"]), 2),
            "geom": json.dumps(mapping(simp(k["geom"], 0.0004)), separators=(",", ":"))}
           for k in sorted(khoroos, key=lambda x: (x["district"], x["number"]))]
def label_point(g):
    c = g.centroid
    if g.contains(c):
        return c
    part = max(g.geoms, key=lambda x: x.area) if hasattr(g, "geoms") else g
    return part.representative_point()

d_rows = [{"district": d["district"], "khoroo_count": sum(1 for k in khoroos if k["district"] == d["district"]),
           "area_km2": round(area_km2(d["geom"]), 1),
           "label_lat": round(label_point(d["geom"]).y, 5), "label_lon": round(label_point(d["geom"]).x, 5),
           "geom": json.dumps(mapping(simp(d["geom"], 0.0006)), separators=(",", ":"))}
          for d in districts]
z_rows = [{"zone": z["zone"], "series": z["zone"][0] + "xx",
           "geom": json.dumps(mapping(simp(z["geom"], 0.0002)), separators=(",", ":"))}
          for z in sorted(zones, key=lambda z: int(z["zone"]))]

for fn, rows in [("khoroos.json", kh_rows), ("districts.json", d_rows), ("zones.json", z_rows), ("customers.json", cust)]:
    with open(f"{out}/{fn}", "w") as f:
        json.dump(rows, f, ensure_ascii=False, separators=(",", ":"))

print("points", len(cust), "zones", len(zones), "khoroos", len(khoroos), "districts", dnames)
from collections import Counter
print(Counter(c["district"] for c in cust))
print(Counter(c["brand"] for c in cust))
print([ (c["name"], c["lon"], c["lat"]) for c in cust if c["district"] == "УБ-аас гадна"])
print([(c["name"], c["district"], c["khoroo"]) for c in cust if not c["zone_1xx"] and not c["zone_2xx"]][:20])
