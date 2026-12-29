"""roadsurfer rallies (one-way relocations), from the JSON endpoints behind booking.roadsurfer.com/rally.

Each endpoint needs an X-Requested-Alias header naming it, otherwise the server answers with a 404 page.

    stations                    rally.startStations   all stations (with coordinates)
    stations/<start>            rally.fetchRoutes     destinations reachable from <start>
    timeframes/<start>-<end>    rally.timeframes      bookable date windows for one route
    search?stations=&range=     rally.search          the vans offered for one route and date window
"""

import json
from urllib.parse import urlencode

API = "https://booking.roadsurfer.com/api/{locale}/rally"

# Give up on the whole source if more than this share of routes fail.
MAX_FAILURE_RATE = 0.2

# Share of the progress bar for the destination lists, before the number of routes is known.
# It's about one request in six, so the bar hardly jumps when the date requests start.
DESTINATIONS_SHARE = 0.15

# Stop looking up vans after this many failures in a row: the search is broken or blocked then.
MAX_VEHICLE_FAILURES = 5


def slim_station(s):
    coord = s.get("coordinate") or {}
    city = s.get("city") or {}
    return {
        "id": s["id"],
        "provider": "roadsurfer",
        "name": s["name"],
        "city": city.get("name"),
        "country": city.get("country"),
        "lat": coord.get("latitude"),
        "lon": coord.get("longitude"),
    }


def fetch_all(client, log, locale="en", bar=None):
    """log(text) prints warnings; bar (a progress.Progress, optional) shows how far it got."""
    base = API.format(locale=locale)
    show = bar.update if bar else (lambda fraction, detail=None: None)

    def get(path, alias):
        return client.fetch(base + path, {"X-Requested-Alias": alias})

    show(0, "station list")
    stations = get("/stations", "rally.startStations")
    if not stations:
        raise RuntimeError("Station list came back empty")

    starts = [s for s in stations if s.get("one_way") and s.get("public") and s.get("enabled")]

    routes = []
    for i, s in enumerate(starts, 1):
        detail = get(f"/stations/{s['id']}", "rally.fetchRoutes") or {}
        for end in detail.get("returns") or []:
            routes.append((s["id"], end))
        show(DESTINATIONS_SHARE * i / len(starts), f"destinations {i}/{len(starts)} · {s['name']}")

    requests = len(starts) + len(routes)
    rallies, failures = [], 0
    for i, (start, end) in enumerate(routes, 1):
        try:
            frames = get(f"/timeframes/{start}-{end}", "rally.timeframes") or []
        except Exception as e:  # keep going; one bad route shouldn't sink the run
            failures += 1
            log(f"  ! {start}-{end}: {e}")
            continue
        finally:
            show((len(starts) + i) / requests, f"dates {i}/{len(routes)} · {len(rallies)} rallies")
        for f in frames:
            rallies.append({
                "from": start,
                "to": end,
                "pickup": f["startDate"][:10],
                "return": f["endDate"][:10],
            })

    if routes and failures / len(routes) > MAX_FAILURE_RATE:
        raise RuntimeError(f"{failures} of {len(routes)} routes failed")

    used = {r["from"] for r in rallies} | {r["to"] for r in rallies}
    return {
        "stations": [slim_station(s) for s in stations if s["id"] in used],
        "rallies": rallies,
        "failed_routes": failures,
    }


def slim_vehicle(found):
    """One van from the search: {"name": "Road House", "type": "box_van", "base": "Peugeot / Fiat", "seats": 4, "beds": 4}.
    type is camper_van, box_van or rv. What the search leaves out is left out here too."""
    m = found["model"]
    name = m["name"]
    vehicle = {
        "name": name.title() if name.isupper() else name,  # some come as "SURFER SUITE"
        "type": m.get("camper_type"),
        "base": m.get("subname"),
        "seats": m.get("seats"),
        "beds": m.get("beds"),
    }
    return {k: v for k, v in vehicle.items() if v}


def vehicle_key(rally):
    return (rally["from"], rally["to"], rally["pickup"], rally["return"])


def add_vehicles(client, rallies, previous, log, locale="en", bar=None):
    """Give each rally its "vehicles", a list since some rallies offer a choice of vans.

    The search answers for one route and date window at a time, so the vans of rallies that already
    had them in `previous` (the rallies of the last run) are taken from there. A rally without an
    answer goes without and is looked up again on the next run. Returns how many were looked up.
    """
    known = {vehicle_key(r): r["vehicles"] for r in previous if r.get("vehicles")}
    missing = []
    for r in rallies:
        if vehicle_key(r) in known:
            r["vehicles"] = known[vehicle_key(r)]
        else:
            missing.append(r)

    in_a_row = 0
    for i, r in enumerate(missing, 1):
        query = urlencode({
            "stations": json.dumps([[r["from"], r["to"]]], separators=(",", ":")),
            "range": json.dumps([r["pickup"], r["return"]], separators=(",", ":")),
            "currency": "EUR",
            "models": "[]",
        })
        try:
            found = client.fetch(f"{API.format(locale=locale)}/search?{query}", {"X-Requested-Alias": "rally.search"})
            # Without a van the answer is one entry with only the stations and dates.
            vehicles = [slim_vehicle(v) for v in found or [] if v.get("model")]
            in_a_row = 0
        except Exception as e:  # the van is a detail; the rally is still good without it
            log(f"  ! van of {r['from']}-{r['to']} on {r['pickup']}: {e}")
            in_a_row += 1
            if in_a_row == MAX_VEHICLE_FAILURES:
                raise RuntimeError(f"{in_a_row} lookups in a row failed, the rest is tried on the next run")
            continue
        if vehicles:
            r["vehicles"] = vehicles
        if bar:
            bar.update(i / len(missing), f"vans {i}/{len(missing)}")
    return len(missing)
