"""Flight metrics: wind-adjusted timing, battery prediction, safety checks, nearest landings."""
import math

from .geo import bearing_deg, haversine_m

SPEED_MODES = {
    "eco": (0.82, 0.85),
    "normal": (1.0, 1.0),
    "sport": (1.22, 1.28),
}


def headwind_kmh(bearing, wind):
    """Wind component along the direction of travel.
    Positive = headwind (slows the drone), negative = tailwind."""
    return wind["speed_kmh"] * math.cos(math.radians(wind["from_deg"] - bearing))


def crosswind_kmh(bearing, wind):
    """Perpendicular wind component (km/h)."""
    return abs(wind["speed_kmh"] * math.sin(math.radians(wind["from_deg"] - bearing)))


def analyze_route(waypoints, drone, wind, altitude_m=60.0, payload_kg=0.0, speed_mode="normal"):
    mode_key = (speed_mode or "normal").lower()
    speed_mult, drag_mult = SPEED_MODES.get(mode_key, SPEED_MODES["normal"])

    altitude_m = max(10.0, min(500.0, float(altitude_m)))
    payload_kg = max(0.0, float(payload_kg))

    cruise = drone.cruise_speed_kmh * speed_mult
    # Higher altitude typically experiences slightly stronger wind shear
    alt_wind_mult = 1.0 + max(0.0, (altitude_m - 10.0) / 350.0)
    eff_wind = {**wind, "speed_kmh": wind["speed_kmh"] * alt_wind_mult}

    payload_factor = 1.0 + 0.14 * payload_kg
    climb_wh = altitude_m * 0.06 * (1.0 + 0.1 * payload_kg)

    legs = []
    total_m = total_s = 0.0
    total_wh = climb_wh
    cap_wh = drone.battery_capacity_wh or 1.0

    for idx, (a, b) in enumerate(zip(waypoints, waypoints[1:])):
        dist_m = haversine_m(a[0], a[1], b[0], b[1])
        brg = bearing_deg(a[0], a[1], b[0], b[1])
        hw = headwind_kmh(brg, eff_wind)
        cw = crosswind_kmh(brg, eff_wind)
        ground = max(0.3 * cruise, cruise - hw)
        time_s = dist_m / 1000.0 / ground * 3600.0
        wind_factor = min(1.6, max(0.7, 1.0 + 0.5 * hw / cruise))
        wh = dist_m / 1000.0 * drone.energy_per_km_wh * wind_factor * payload_factor * drag_mult

        total_m += dist_m
        total_s += time_s
        total_wh += wh
        rem_pct = max(0.0, 100.0 - (total_wh / cap_wh * 100.0))

        legs.append({
            "from": idx,
            "to": idx + 1,
            "start_s": round(total_s - time_s, 1),
            "distance_m": round(dist_m, 1),
            "bearing_deg": round(brg),
            "headwind_kmh": round(hw, 1),
            "crosswind_kmh": round(cw, 1),
            "ground_speed_kmh": round(ground, 1),
            "time_s": round(time_s, 1),
            "energy_wh": round(wh, 2),
            "cumulative_dist_km": round(total_m / 1000.0, 3),
            "cumulative_wh": round(total_wh, 2),
            "battery_remaining_percent": round(rem_pct, 1),
        })

    straight_m = 0.0
    if waypoints:
        straight_m = haversine_m(waypoints[0][0], waypoints[0][1],
                                 waypoints[-1][0], waypoints[-1][1])

    used = total_wh / drone.battery_capacity_wh * 100.0 if drone.battery_capacity_wh else 0.0
    usable_pct = max(0.0, 100.0 - drone.reserve_percent)
    usable_wh = drone.battery_capacity_wh * usable_pct / 100.0
    eff_wh_per_km = ((total_wh - climb_wh) / (total_m / 1000.0)) if total_m > 0 else (
        drone.energy_per_km_wh * payload_factor * drag_mult
    )
    max_range_km = max(0.0, (usable_wh - climb_wh) / eff_wh_per_km) if eff_wh_per_km > 0 else 0.0
    avg_power_w = (total_wh / (total_s / 3600.0)) if total_s > 0 else 0.0

    feasible = used <= usable_pct
    round_trip_used = used * 2.0
    round_trip_feasible = round_trip_used <= usable_pct

    max_payload = getattr(drone, "max_payload_kg", 2.0)
    max_wind = getattr(drone, "max_wind_kmh", 45.0)
    warnings = []
    if payload_kg > max_payload:
        warnings.append(f"Payload ({payload_kg:.1f} kg) exceeds {drone.name} max limit ({max_payload:.1f} kg).")
        feasible = False
    if eff_wind["speed_kmh"] > max_wind:
        warnings.append(f"Effective wind ({eff_wind['speed_kmh']:.1f} km/h) exceeds max rating ({max_wind:.1f} km/h).")
        feasible = False
    if used > usable_pct:
        warnings.append(f"Mission uses {used:.1f}% battery, leaving less than {drone.reserve_percent:.0f}% safety reserve.")
    elif not round_trip_feasible:
        warnings.append("One-way feasible, but insufficient battery for an automatic round-trip without recharge.")

    return {
        "distance_km": round(total_m / 1000.0, 3),
        "straight_line_km": round(straight_m / 1000.0, 3),
        "detour_percent": round((total_m / straight_m - 1) * 100, 1) if straight_m > 0 else 0.0,
        "flight_minutes": round(total_s / 60.0, 2),
        "energy_wh": round(total_wh, 1),
        "climb_energy_wh": round(climb_wh, 1),
        "avg_power_w": round(avg_power_w, 1),
        "battery_capacity_wh": drone.battery_capacity_wh,
        "battery_voltage": getattr(drone, "battery_voltage", 22.2),
        "battery_used_percent": round(used, 2),
        "battery_remaining_percent": round(max(0.0, 100.0 - used), 2),
        "reserve_percent": drone.reserve_percent,
        "feasible": feasible,
        "round_trip_feasible": round_trip_feasible,
        "round_trip_battery_percent": round(min(999.0, round_trip_used), 1),
        "max_range_km": round(max_range_km, 2),
        "altitude_m": round(altitude_m, 1),
        "payload_kg": round(payload_kg, 2),
        "speed_mode": mode_key,
        "warnings": warnings,
        "wind": {**wind, "effective_speed_kmh": round(eff_wind["speed_kmh"], 1)},
        "legs": legs,
    }


def nearest_landing(lat, lng, points):
    """Closest emergency landing point to (lat, lng), or None if there are none."""
    ranked = nearest_landings(lat, lng, points, limit=1)
    return ranked[0] if ranked else None


def nearest_landings(lat, lng, points, limit=3):
    """Top emergency landing points sorted by distance to (lat, lng)."""
    ranked = []
    for p in points:
        d = haversine_m(lat, lng, p.lat, p.lng)
        ranked.append({"id": p.id, "name": p.name, "lat": p.lat, "lng": p.lng, "distance_m": round(d, 1)})
    ranked.sort(key=lambda item: item["distance_m"])
    return ranked[:limit]
