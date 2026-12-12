"""Clip OSM roads and water to Ulaanbaatar for a vector basemap.
Usage: python3 -I basemap.py <roads.gpkg> <water.gpkg> <districts.json> <out.json>
"""
import sys, json, sqlite3, struct
from shapely import wkb, set_precision
from shapely.geometry import shape, mapping, box, MultiLineString, LineString
from shapely.geometry.polygon import orient
from shapely.ops import unary_union, linemerge

roads_p, water_p, dist_p, out_p = sys.argv[1:5]

ub = unary_union([shape(json.loads(r["geom"])) for r in json.load(open(dist_p))])
minx, miny, maxx, maxy = ub.bounds
pad = 0.05
bb = box(minx - pad, miny - pad, maxx + pad, maxy + pad)
area = ub.buffer(0.03)


def gpkg_geom(blob):
    flags = blob[3]
    env = (flags >> 1) & 0b111
    n = {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}[env]
    return wkb.loads(bytes(blob[8 + n:]))


def read(path, table, cols, where=""):
    c = sqlite3.connect(path)
    rt = f"rtree_{table}_geom"
    q = (f'select {",".join("t." + x for x in cols)}, t.geom from "{table}" t join "{rt}" r on t.fid = r.id '
         f"where r.maxx >= ? and r.minx <= ? and r.maxy >= ? and r.miny <= ? {where}")
    for row in c.execute(q, (minx - pad, maxx + pad, miny - pad, maxy + pad)):
        yield row[:-1], gpkg_geom(row[-1])


def simp(g, tol, prec=1e-5):
    return set_precision(g.simplify(tol, preserve_topology=False), prec)


rows = []
# Roads: main network everywhere in UB; minor streets only inside the six central districts' area
core = unary_union([shape(json.loads(r["geom"])) for r in json.load(open(dist_p))
                    if r["district"] in ("Баянгол", "Баянзүрх", "Сонгинохайрхан", "Сүхбаатар", "Хан-Уул", "Чингэлтэй")])
core_bb = box(*core.bounds)
groups = {"primary": [], "secondary": []}
for (hw, cls), g in read(roads_p, "roads", ["highway", "class"]):
    if not g.intersects(area):
        continue
    if hw in ("motorway", "trunk", "primary", "motorway_link", "trunk_link", "primary_link"):
        groups["primary"].append(g)
    elif hw in ("secondary", "tertiary", "secondary_link", "tertiary_link"):
        groups["secondary"].append(g)
tol = {"primary": 0.00006, "secondary": 0.00006, "minor": 0.0003}
for k, gs in groups.items():
    merged = linemerge(unary_union(gs).intersection(core if k == "minor" else area))
    s = simp(merged, tol[k], 1e-4 if k == "minor" else 1e-5)
    rows.append({"layer": "road", "class": k, "geom": json.dumps(mapping(s), separators=(",", ":"))})

# Rivers and streams
rivers, streams = [], []
for (cls,), g in read(water_p, "waterways", ["class"]):
    if not g.intersects(area):
        continue
    (rivers if cls in ("river", "canal") else streams).append(g)
for k, gs in (("river", rivers), ("stream", streams)):
    if gs:
        s = simp(linemerge(unary_union(gs).intersection(area)), 0.00008 if k == "river" else 0.0002)
        rows.append({"layer": "waterway", "class": k, "geom": json.dumps(mapping(s), separators=(",", ":"))})

# Water bodies (lakes, ponds, riverbanks) larger than ~1 ha
polys = []
for (cls,), g in read(water_p, "water", ["class"]):
    g = g.buffer(0)
    if g.intersects(area) and g.area * 111000 * 75000 > 10000:
        polys.append(g.intersection(area))
if polys:
    w = simp(unary_union(polys), 0.00005)
    parts = [p for p in getattr(w, "geoms", [w]) if p.geom_type == "Polygon"]
    from shapely.geometry import MultiPolygon
    w = MultiPolygon([orient(p, sign=-1.0) for p in parts])
    rows.append({"layer": "water", "class": "water", "geom": json.dumps(mapping(w), separators=(",", ":"))})

json.dump(rows, open(out_p, "w"), ensure_ascii=False, separators=(",", ":"))
for r in rows:
    print(r["layer"], r["class"], len(r["geom"]))
