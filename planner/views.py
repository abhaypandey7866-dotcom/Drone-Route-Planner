import json

from django.http import JsonResponse
from django.shortcuts import get_object_or_404, render
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from .astar import plan_multi_route, plan_route
from .flight import analyze_route, nearest_landing, nearest_landings
from .models import DroneProfile, FlightLog, LandingPoint, NoFlyZone
from .weather import geocode_search, get_elevation_profile, get_wind, reverse_geocode


def index(request):
    return render(request, "planner/index.html")


@require_GET
def map_data(request):
    return JsonResponse({
        "drones": [
            {
                "id": d.id,
                "name": d.name,
                "type": d.drone_type,
                "cruise_speed_kmh": d.cruise_speed_kmh,
                "battery_capacity_wh": d.battery_capacity_wh,
                "energy_per_km_wh": d.energy_per_km_wh,
                "reserve_percent": d.reserve_percent,
                "max_payload_kg": d.max_payload_kg,
                "max_wind_kmh": d.max_wind_kmh,
                "battery_voltage": d.battery_voltage,
            }
            for d in DroneProfile.objects.all()
        ],
        "zones": [
            {
                "id": z.id,
                "name": z.name,
                "lat": z.center_lat,
                "lng": z.center_lng,
                "radius_m": z.radius_m,
                "zone_type": z.zone_type,
                "active": z.active,
            }
            for z in NoFlyZone.objects.all()
        ],
        "landings": [
            {"id": p.id, "name": p.name, "lat": p.lat, "lng": p.lng}
            for p in LandingPoint.objects.all()
        ],
    })


def _point(body, key):
    p = body[key]
    return float(p["lat"]), float(p["lng"])


def _collect_zones(body):
    excluded = set(int(x) for x in (body.get("excluded_zone_ids") or []))
    zones = [
        (z.center_lat, z.center_lng, z.radius_m)
        for z in NoFlyZone.objects.filter(active=True)
        if z.id not in excluded
    ]
    for ez in body.get("extra_zones") or []:
        zones.append((float(ez["lat"]), float(ez["lng"]), float(ez.get("radius_m", 400))))
    return zones


def _resolve_wind(start, body):
    override = body.get("wind_override")
    if isinstance(override, dict) and override.get("speed_kmh") is not None:
        return {
            "speed_kmh": float(override["speed_kmh"]),
            "from_deg": float(override.get("from_deg", 270.0)),
            "temperature_c": override.get("temperature_c", 26.0),
            "gusts_kmh": round(float(override["speed_kmh"]) * 1.25, 1),
            "humidity": 55,
            "source": "Simulated weather override",
        }
    return get_wind(start[0], start[1])


def _plan_waypoints(start, end, body, zones):
    via_raw = body.get("via") or []
    via = [(float(p["lat"]), float(p["lng"])) for p in via_raw]
    if via:
        return plan_multi_route([start, *via, end], zones)
    return plan_route(start, end, zones)


def _build_mission(mission_type, start, end, body):
    drone_id = body.get("drone_id")
    drone = DroneProfile.objects.filter(pk=drone_id).first() if drone_id else None
    drone = drone or DroneProfile.objects.first()
    if drone is None:
        raise ValueError("No drone profile exists yet. Add one in the admin panel.")

    altitude_m = float(body.get("altitude_m", 60.0))
    payload_kg = float(body.get("payload_kg", 0.0))
    speed_mode = str(body.get("speed_mode", "normal"))

    zones = _collect_zones(body)
    route = _plan_waypoints(start, end, body, zones)
    wps = route["waypoints"]

    wind = _resolve_wind(start, body)
    result = analyze_route(
        wps, drone, wind,
        altitude_m=altitude_m,
        payload_kg=payload_kg,
        speed_mode=speed_mode,
    )

    mid = wps[len(wps) // 2]
    all_landings = list(LandingPoint.objects.all())
    result["nearest_landing"] = nearest_landing(mid[0], mid[1], all_landings)
    result["recommended_landings"] = nearest_landings(mid[0], mid[1], all_landings, limit=3)
    result["waypoints"] = [[round(lat, 6), round(lng, 6)] for lat, lng in wps]
    result["stop_indices"] = route.get("stop_indices", [0, len(wps) - 1])
    result["grid_cells"] = route["grid_cells"]
    result["cell_size_m"] = route["cell_size_m"]
    result["drone"] = drone.name
    result["drone_id"] = drone.id
    result["mission_type"] = mission_type

    start_name = str(body.get("start_name") or f"{start[0]:.4f}, {start[1]:.4f}")[:160]
    end_name = str(body.get("end_name") or f"{end[0]:.4f}, {end[1]:.4f}")[:160]
    result["start_name"] = start_name
    result["end_name"] = end_name

    if body.get("include_elevation", True):
        result["elevation"] = get_elevation_profile(wps, altitude_m=altitude_m)

    FlightLog.objects.create(
        mission_type=mission_type,
        drone=drone,
        start_name=start_name,
        end_name=end_name,
        start_lat=start[0],
        start_lng=start[1],
        end_lat=end[0],
        end_lng=end[1],
        altitude_m=altitude_m,
        payload_kg=payload_kg,
        distance_km=result["distance_km"],
        flight_minutes=result["flight_minutes"],
        energy_wh=result["energy_wh"],
        battery_used_percent=result["battery_used_percent"],
        feasible=result["feasible"],
    )
    return result


def _handle_mission(request, mission_type, start_key, end_key):
    try:
        body = json.loads(request.body or b"{}")
        start = _point(body, start_key)
        end = _point(body, end_key)
        return JsonResponse({"ok": True, **_build_mission(mission_type, start, end, body)})
    except (ValueError, KeyError, TypeError) as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=400)


@csrf_exempt
@require_POST
def plan(request):
    return _handle_mission(request, "PLAN", "start", "end")


@csrf_exempt
@require_POST
def rtl(request):
    """Return to Launch: fly from the drone's current position back to the launch point."""
    return _handle_mission(request, "RTL", "current", "home")


@csrf_exempt
@require_POST
def compare_drones(request):
    """Evaluate the planned route across all drones in the fleet."""
    try:
        body = json.loads(request.body or b"{}")
        start = _point(body, "start")
        end = _point(body, "end")
        drones = list(DroneProfile.objects.all())
        if not drones:
            raise ValueError("No drone profiles configured.")

        altitude_m = float(body.get("altitude_m", 60.0))
        payload_kg = float(body.get("payload_kg", 0.0))
        speed_mode = str(body.get("speed_mode", "normal"))

        zones = _collect_zones(body)
        route = _plan_waypoints(start, end, body, zones)
        wps = route["waypoints"]
        wind = _resolve_wind(start, body)

        rows = []
        for d in drones:
            metrics = analyze_route(
                wps, d, wind,
                altitude_m=altitude_m,
                payload_kg=payload_kg,
                speed_mode=speed_mode,
            )
            rows.append({
                "id": d.id,
                "name": d.name,
                "type": d.drone_type,
                "cruise_speed_kmh": d.cruise_speed_kmh,
                "battery_capacity_wh": d.battery_capacity_wh,
                "max_payload_kg": d.max_payload_kg,
                "distance_km": metrics["distance_km"],
                "flight_minutes": metrics["flight_minutes"],
                "energy_wh": metrics["energy_wh"],
                "battery_used_percent": metrics["battery_used_percent"],
                "battery_remaining_percent": metrics["battery_remaining_percent"],
                "feasible": metrics["feasible"],
                "round_trip_feasible": metrics["round_trip_feasible"],
                "max_range_km": metrics["max_range_km"],
                "warnings": metrics["warnings"],
            })

        # Sort feasible first, then round_trip_feasible, then lowest battery_used_percent
        rows.sort(key=lambda r: (not r["feasible"], not r["round_trip_feasible"], r["battery_used_percent"]))
        recommended_id = rows[0]["id"] if rows and rows[0]["feasible"] else None

        return JsonResponse({
            "ok": True,
            "distance_km": rows[0]["distance_km"] if rows else 0,
            "wind": wind,
            "recommended_id": recommended_id,
            "comparisons": rows,
        })
    except (ValueError, KeyError, TypeError) as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=400)


@csrf_exempt
@require_POST
def create_zone(request):
    try:
        body = json.loads(request.body or b"{}")
        name = str(body.get("name") or "Custom No-Fly Zone").strip()[:120]
        lat = float(body["lat"])
        lng = float(body["lng"])
        radius_m = max(100.0, min(15000.0, float(body.get("radius_m", 500))))
        zone_type = str(body.get("zone_type") or "Custom")[:30]
        z = NoFlyZone.objects.create(
            name=name, center_lat=lat, center_lng=lng,
            radius_m=radius_m, zone_type=zone_type, active=True,
        )
        return JsonResponse({
            "ok": True,
            "zone": {
                "id": z.id, "name": z.name, "lat": z.center_lat,
                "lng": z.center_lng, "radius_m": z.radius_m,
                "zone_type": z.zone_type, "active": z.active,
            },
        })
    except (ValueError, KeyError, TypeError) as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=400)


@csrf_exempt
@require_POST
def toggle_zone(request, zone_id):
    z = get_object_or_404(NoFlyZone, pk=zone_id)
    z.active = not z.active
    z.save(update_fields=["active"])
    return JsonResponse({"ok": True, "id": z.id, "active": z.active})


@csrf_exempt
@require_http_methods(["POST", "DELETE"])
def delete_zone(request, zone_id):
    z = get_object_or_404(NoFlyZone, pk=zone_id)
    z.delete()
    return JsonResponse({"ok": True, "id": zone_id})


@csrf_exempt
@require_http_methods(["GET", "DELETE"])
def flight_logs(request):
    if request.method == "DELETE":
        FlightLog.objects.all().delete()
        return JsonResponse({"ok": True, "deleted": True})

    logs = list(FlightLog.objects.select_related("drone")[:30])
    all_logs = FlightLog.objects.all()
    total_count = all_logs.count()
    feasible_count = all_logs.filter(feasible=True).count()
    total_km = sum(x.distance_km for x in all_logs)
    avg_bat = (sum(x.battery_used_percent for x in all_logs) / total_count) if total_count else 0.0

    return JsonResponse({
        "ok": True,
        "summary": {
            "total_missions": total_count,
            "feasible_rate": round((feasible_count / total_count) * 100, 1) if total_count else 0.0,
            "total_distance_km": round(total_km, 2),
            "avg_battery_percent": round(avg_bat, 1),
        },
        "logs": [
            {
                "id": l.id,
                "created_at": l.created_at.strftime("%Y-%m-%d %H:%M"),
                "mission_type": l.mission_type,
                "drone_id": l.drone_id,
                "drone_name": l.drone.name if l.drone else "Unknown",
                "start_name": l.start_name or f"{l.start_lat:.4f}, {l.start_lng:.4f}",
                "end_name": l.end_name or f"{l.end_lat:.4f}, {l.end_lng:.4f}",
                "start_lat": l.start_lat,
                "start_lng": l.start_lng,
                "end_lat": l.end_lat,
                "end_lng": l.end_lng,
                "altitude_m": l.altitude_m,
                "payload_kg": l.payload_kg,
                "distance_km": l.distance_km,
                "flight_minutes": l.flight_minutes,
                "energy_wh": l.energy_wh,
                "battery_used_percent": l.battery_used_percent,
                "feasible": l.feasible,
            }
            for l in logs
        ],
    })


@require_GET
def weather(request):
    try:
        lat, lng = float(request.GET["lat"]), float(request.GET["lng"])
    except (KeyError, ValueError):
        return JsonResponse({"ok": False, "error": "lat and lng are required"}, status=400)
    return JsonResponse({"ok": True, **get_wind(lat, lng)})


@require_GET
def geocode(request):
    q = request.GET.get("q", "")
    if not q.strip():
        return JsonResponse({"ok": True, "results": []})
    try:
        near_lat = float(request.GET["lat"]) if "lat" in request.GET else None
        near_lng = float(request.GET["lng"]) if "lng" in request.GET else None
    except ValueError:
        near_lat = near_lng = None
    return JsonResponse({"ok": True, "results": geocode_search(q, near_lat=near_lat, near_lng=near_lng)})


@require_GET
def rev_geocode(request):
    try:
        lat, lng = float(request.GET["lat"]), float(request.GET["lng"])
    except (KeyError, ValueError):
        return JsonResponse({"ok": False, "error": "lat and lng are required"}, status=400)
    return JsonResponse({"ok": True, **reverse_geocode(lat, lng)})
