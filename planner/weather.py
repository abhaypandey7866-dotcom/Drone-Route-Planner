"""Live weather, terrain elevation, and location geocoding via free Open-Meteo & OSM Nominatim APIs."""
import json
import math
import urllib.parse
import urllib.request

from django.conf import settings

from .geo import haversine_m

FALLBACK_WIND = {
    "speed_kmh": 12.0,
    "from_deg": 270.0,
    "temperature_c": 26.0,
    "gusts_kmh": 18.0,
    "humidity": 55,
    "source": "fallback (weather service unavailable)",
}

LOCAL_LANDMARKS = [
    {"name": "Master Canteen Square, Bhubaneswar", "lat": 20.2684, "lng": 85.8436},
    {"name": "Saheed Nagar, Bhubaneswar", "lat": 20.2925, "lng": 85.8452},
    {"name": "Vani Vihar (Utkal University), Bhubaneswar", "lat": 20.2965, "lng": 85.8425},
    {"name": "Kalinga Stadium, Bhubaneswar", "lat": 20.2908, "lng": 85.8244},
    {"name": "KIIT Campus, Patia, Bhubaneswar", "lat": 20.3533, "lng": 85.8194},
    {"name": "Infocity IT Park, Patia, Bhubaneswar", "lat": 20.3489, "lng": 85.8075},
    {"name": "AIIMS Bhubaneswar, Sijua", "lat": 20.2312, "lng": 85.7755},
    {"name": "Khandagiri Caves, Bhubaneswar", "lat": 20.2569, "lng": 85.7792},
    {"name": "Nandankanan Zoological Park, Bhubaneswar", "lat": 20.3958, "lng": 85.8260},
    {"name": "Rasulgarh Square, Bhubaneswar", "lat": 20.2915, "lng": 85.8645},
    {"name": "Biju Patnaik Airport Area, Bhubaneswar", "lat": 20.2444, "lng": 85.8178},
    {"name": "Jayadev Vihar, Bhubaneswar", "lat": 20.2986, "lng": 85.8249},
]


def _fetch_json(url, timeout=None):
    req = urllib.request.Request(url, headers={"User-Agent": "SkyRouteGCS/2.0 (Educational Drone Simulator)"})
    with urllib.request.urlopen(req, timeout=timeout or settings.WEATHER_TIMEOUT_SECONDS) as resp:
        return json.loads(resp.read().decode("utf-8"))


def get_wind(lat, lng):
    params = urllib.parse.urlencode({
        "latitude": lat,
        "longitude": lng,
        "current": "wind_speed_10m,wind_direction_10m,wind_gusts_10m,temperature_2m,relative_humidity_2m",
        "wind_speed_unit": "kmh",
    })
    url = "https://api.open-meteo.com/v1/forecast?" + params
    try:
        data = _fetch_json(url)
        cur = data["current"]
        return {
            "speed_kmh": float(cur["wind_speed_10m"]),
            "from_deg": float(cur["wind_direction_10m"]),
            "temperature_c": cur.get("temperature_2m"),
            "gusts_kmh": float(cur.get("wind_gusts_10m") or cur["wind_speed_10m"] * 1.3),
            "humidity": cur.get("relative_humidity_2m"),
            "source": "Open-Meteo (live)",
        }
    except Exception:
        return dict(FALLBACK_WIND)


def _sample_route_points(waypoints, samples=24):
    if not waypoints:
        return []
    if len(waypoints) == 1:
        return [(0.0, waypoints[0][0], waypoints[0][1])]

    cum = [0.0]
    for a, b in zip(waypoints, waypoints[1:]):
        cum.append(cum[-1] + haversine_m(a[0], a[1], b[0], b[1]))
    total = cum[-1]
    if total <= 0:
        return [(0.0, waypoints[0][0], waypoints[0][1])]

    pts = []
    for k in range(samples):
        target = total * k / max(1, samples - 1)
        seg = 0
        while seg < len(cum) - 2 and cum[seg + 1] < target:
            seg += 1
        seg_len = cum[seg + 1] - cum[seg]
        t = (target - cum[seg]) / seg_len if seg_len > 0 else 0.0
        a, b = waypoints[seg], waypoints[seg + 1]
        pts.append((
            round(target / 1000.0, 3),
            round(a[0] + (b[0] - a[0]) * t, 5),
            round(a[1] + (b[1] - a[1]) * t, 5),
        ))
    return pts


def get_elevation_profile(waypoints, altitude_m=60.0, samples=22):
    """Return sampled terrain elevation (m) + flight altitude (AGL+terrain) along the route."""
    pts = _sample_route_points(waypoints, samples=samples)
    if not pts:
        return {"source": "none", "points": []}

    elevations = None
    source = "Open-Meteo DEM (live)"
    try:
        lats = ",".join(str(p[1]) for p in pts)
        lngs = ",".join(str(p[2]) for p in pts)
        url = f"https://api.open-meteo.com/v1/elevation?latitude={lats}&longitude={lngs}"
        data = _fetch_json(url, timeout=min(4, settings.WEATHER_TIMEOUT_SECONDS))
        if isinstance(data.get("elevation"), list) and len(data["elevation"]) == len(pts):
            elevations = [round(float(e), 1) for e in data["elevation"]]
    except Exception:
        elevations = None

    if elevations is None:
        source = "synthetic terrain model (offline)"
        # Smooth deterministic terrain around Ranchi plateau (~620-660m ASL)
        elevations = [
            round(625.0 + 18.0 * math.sin(lat * 80.0) + 12.0 * math.cos(lng * 90.0), 1)
            for _, lat, lng in pts
        ]

    base_elev = elevations[0]
    flight_asl = round(max(elevations) + float(altitude_m), 1)
    # Keep drone smoothly climbing from launch ASL + cruise AGL
    profile = []
    n = len(pts)
    for idx, ((dist_km, lat, lng), ground_m) in enumerate(zip(pts, elevations)):
        frac = idx / max(1, n - 1)
        ramp = min(frac / 0.1, (1.0 - frac) / 0.1, 1.0)
        cruise_asl = max(ground_m + float(altitude_m) * ramp, base_elev + float(altitude_m) * ramp)
        if idx == 0 or idx == n - 1:
            cruise_asl = ground_m
        else:
            cruise_asl = max(ground_m + 15.0, flight_asl if frac > 0.1 and frac < 0.9 else cruise_asl)
        profile.append({
            "dist_km": dist_km,
            "lat": lat,
            "lng": lng,
            "ground_m": ground_m,
            "drone_asl_m": round(cruise_asl, 1),
            "clearance_m": round(max(0.0, cruise_asl - ground_m), 1),
        })

    return {
        "source": source,
        "min_ground_m": round(min(elevations), 1),
        "max_ground_m": round(max(elevations), 1),
        "cruise_asl_m": flight_asl,
        "points": profile,
    }


def geocode_search(query, limit=5, near_lat=None, near_lng=None):
    q = (query or "").strip()
    if not q:
        return []
    q_low = q.lower()
    local_hits = []
    for lm in LOCAL_LANDMARKS:
        if q_low in lm["name"].lower():
            dist_km = None
            if near_lat is not None and near_lng is not None:
                dist_km = round(haversine_m(near_lat, near_lng, lm["lat"], lm["lng"]) / 1000.0, 2)
            local_hits.append({
                "name": lm["name"], "lat": lm["lat"], "lng": lm["lng"],
                "distance_km": dist_km, "source": "local",
            })

    remote_hits = []
    try:
        params_dict = {"q": q, "format": "json", "limit": limit}
        if near_lat is not None and near_lng is not None:
            params_dict["viewbox"] = f"{near_lng - 0.5},{near_lat + 0.5},{near_lng + 0.5},{near_lat - 0.5}"
            params_dict["bounded"] = 0
        url = "https://nominatim.openstreetmap.org/search?" + urllib.parse.urlencode(params_dict)
        data = _fetch_json(url, timeout=4)
        for item in data:
            rlat, rlng = round(float(item["lat"]), 6), round(float(item["lon"]), 6)
            dist_km = None
            if near_lat is not None and near_lng is not None:
                dist_km = round(haversine_m(near_lat, near_lng, rlat, rlng) / 1000.0, 2)
            parts = item.get("display_name", q).split(",")
            remote_hits.append({
                "name": ", ".join(parts[:3]).strip() or q,
                "lat": rlat,
                "lng": rlng,
                "distance_km": dist_km,
                "source": "OpenStreetMap",
            })
    except Exception:
        remote_hits = []

    merged = local_hits + remote_hits
    if near_lat is not None and near_lng is not None:
        merged.sort(key=lambda item: item["distance_km"] if item["distance_km"] is not None else 1e9)
    return merged[:limit]


def reverse_geocode(lat, lng):
    # First check if very close (< 600m) to a known local landmark
    nearest_lm = None
    best_d = float("inf")
    for lm in LOCAL_LANDMARKS:
        d = haversine_m(lat, lng, lm["lat"], lm["lng"])
        if d < best_d:
            best_d = d
            nearest_lm = lm
    try:
        params = urllib.parse.urlencode({"lat": lat, "lon": lng, "format": "json", "zoom": 15})
        url = "https://nominatim.openstreetmap.org/reverse?" + params
        data = _fetch_json(url, timeout=3)
        addr = data.get("address") or {}
        parts = [
            addr.get("suburb") or addr.get("neighbourhood") or addr.get("village") or addr.get("town") or addr.get("road"),
            addr.get("city") or addr.get("state_district") or addr.get("county"),
        ]
        label = ", ".join(p for p in parts if p)
        if not label and data.get("display_name"):
            label = ", ".join(data["display_name"].split(",")[:2]).strip()
        if label:
            return {"name": label, "source": "OpenStreetMap"}
    except Exception:
        pass

    if nearest_lm and best_d < 1800:
        return {"name": f"Near {nearest_lm['name']}", "source": "local"}
    return {"name": f"Point ({lat:.4f}, {lng:.4f})", "source": "coordinates"}
