import json
from unittest import mock

from django.test import TestCase

from .astar import RoutePlanningError, plan_multi_route, plan_route
from .flight import analyze_route, headwind_kmh
from .geo import haversine_m
from .models import DroneProfile, FlightLog, LandingPoint, NoFlyZone

FAKE_WIND = {"speed_kmh": 10.0, "from_deg": 270.0, "temperature_c": 25, "gusts_kmh": 14.0, "source": "test"}
FAKE_ELEV = {
    "source": "test",
    "min_ground_m": 620.0,
    "max_ground_m": 640.0,
    "cruise_asl_m": 700.0,
    "points": [
        {"dist_km": 0.0, "lat": 23.355, "lng": 85.295, "ground_m": 620.0, "drone_asl_m": 620.0, "clearance_m": 0.0},
        {"dist_km": 5.0, "lat": 23.300, "lng": 85.350, "ground_m": 640.0, "drone_asl_m": 700.0, "clearance_m": 60.0},
    ],
}
START = (23.3550, 85.2950)
VIA = (23.3500, 85.3400)
END = (23.3000, 85.3500)
AIRPORT = (23.3143, 85.3217, 3000)


class GeoTests(TestCase):
    def test_haversine_known_distance(self):
        km = haversine_m(23.3441, 85.3096, 22.8046, 86.2029) / 1000
        self.assertTrue(100 < km < 120, km)

    def test_zero_distance(self):
        self.assertAlmostEqual(haversine_m(23.0, 85.0, 23.0, 85.0), 0.0)

    def test_headwind_sign(self):
        self.assertAlmostEqual(headwind_kmh(0, {"speed_kmh": 10, "from_deg": 0}), 10)
        self.assertAlmostEqual(headwind_kmh(180, {"speed_kmh": 10, "from_deg": 0}), -10)


class AStarTests(TestCase):
    def test_route_avoids_no_fly_zone_and_detours(self):
        route = plan_route(START, END, [AIRPORT])
        pts = route["waypoints"]
        for a, b in zip(pts, pts[1:]):
            for k in range(21):
                t = k / 20
                lat = a[0] + (b[0] - a[0]) * t
                lng = a[1] + (b[1] - a[1]) * t
                self.assertGreater(haversine_m(lat, lng, AIRPORT[0], AIRPORT[1]), AIRPORT[2] * 0.97)
        total = sum(haversine_m(a[0], a[1], b[0], b[1]) for a, b in zip(pts, pts[1:]))
        self.assertGreater(total, haversine_m(*START, *END))

    def test_start_inside_zone_is_rejected(self):
        with self.assertRaises(RoutePlanningError):
            plan_route((AIRPORT[0], AIRPORT[1]), END, [AIRPORT])

    def test_multi_waypoint_route(self):
        route = plan_multi_route([START, VIA, END], [AIRPORT])
        self.assertEqual(len(route["stop_indices"]), 3)
        self.assertEqual(route["waypoints"][0], START)
        self.assertEqual(route["waypoints"][-1], END)


class FlightPhysicsTests(TestCase):
    def test_payload_and_sport_mode_increase_energy(self):
        drone = DroneProfile(
            name="Physics Quad", cruise_speed_kmh=40,
            battery_capacity_wh=800, energy_per_km_wh=14,
            reserve_percent=20, max_payload_kg=5.0, max_wind_kmh=50.0,
        )
        base = analyze_route([START, END], drone, FAKE_WIND, altitude_m=60, payload_kg=0, speed_mode="normal")
        heavy_sport = analyze_route([START, END], drone, FAKE_WIND, altitude_m=100, payload_kg=3.0, speed_mode="sport")
        self.assertGreater(heavy_sport["energy_wh"], base["energy_wh"])
        self.assertGreater(heavy_sport["battery_used_percent"], base["battery_used_percent"])


class ApiTests(TestCase):
    def setUp(self):
        self.d1 = DroneProfile.objects.create(
            name="Test Quad", cruise_speed_kmh=35,
            battery_capacity_wh=600, energy_per_km_wh=15, max_payload_kg=2.0,
        )
        self.d2 = DroneProfile.objects.create(
            name="Long Range", cruise_speed_kmh=60,
            battery_capacity_wh=1100, energy_per_km_wh=9, max_payload_kg=3.0,
        )
        self.zone = NoFlyZone.objects.create(
            name="Airport", center_lat=AIRPORT[0], center_lng=AIRPORT[1], radius_m=AIRPORT[2],
        )
        LandingPoint.objects.create(name="Field A", lat=23.37, lng=85.29)

    @mock.patch("planner.views.get_elevation_profile", return_value=FAKE_ELEV)
    @mock.patch("planner.views.get_wind", return_value=FAKE_WIND)
    def test_plan_endpoint_with_via_and_names(self, _w, _e):
        body = {
            "start": {"lat": START[0], "lng": START[1]},
            "end": {"lat": END[0], "lng": END[1]},
            "via": [{"lat": VIA[0], "lng": VIA[1]}],
            "start_name": "Ranchi West",
            "end_name": "Namkum South",
            "altitude_m": 80,
            "payload_kg": 1.0,
            "speed_mode": "eco",
        }
        resp = self.client.post("/api/plan/", json.dumps(body), content_type="application/json")
        data = resp.json()
        self.assertTrue(data["ok"])
        self.assertGreater(data["distance_km"], 0)
        self.assertGreater(data["flight_minutes"], 0)
        self.assertEqual(data["start_name"], "Ranchi West")
        self.assertEqual(data["end_name"], "Namkum South")
        self.assertEqual(data["nearest_landing"]["name"], "Field A")
        self.assertIn("elevation", data)

    @mock.patch("planner.views.get_elevation_profile", return_value=FAKE_ELEV)
    @mock.patch("planner.views.get_wind", return_value=FAKE_WIND)
    def test_rtl_endpoint(self, _w, _e):
        body = {
            "current": {"lat": END[0], "lng": END[1]},
            "home": {"lat": START[0], "lng": START[1]},
        }
        data = self.client.post("/api/rtl/", json.dumps(body), content_type="application/json").json()
        self.assertTrue(data["ok"])
        self.assertEqual(data["mission_type"], "RTL")
        self.assertAlmostEqual(
            data["legs"][-1]["start_s"] + data["legs"][-1]["time_s"],
            data["flight_minutes"] * 60,
            delta=1,
        )

    @mock.patch("planner.views.get_wind", return_value=FAKE_WIND)
    def test_compare_fleet_endpoint(self, _w):
        body = {
            "start": {"lat": START[0], "lng": START[1]},
            "end": {"lat": END[0], "lng": END[1]},
            "payload_kg": 1.0,
        }
        data = self.client.post("/api/compare/", json.dumps(body), content_type="application/json").json()
        self.assertTrue(data["ok"])
        self.assertEqual(len(data["comparisons"]), 2)
        self.assertEqual(data["recommended_id"], self.d2.id)

    def test_zone_create_toggle_delete(self):
        created = self.client.post(
            "/api/zones/",
            json.dumps({"name": "Temp Zone", "lat": 23.38, "lng": 85.31, "radius_m": 400}),
            content_type="application/json",
        ).json()
        self.assertTrue(created["ok"])
        zid = created["zone"]["id"]

        toggled = self.client.post(f"/api/zones/{zid}/toggle/", "{}", content_type="application/json").json()
        self.assertFalse(toggled["active"])

        deleted = self.client.post(f"/api/zones/{zid}/delete/", "{}", content_type="application/json").json()
        self.assertTrue(deleted["ok"])
        self.assertFalse(NoFlyZone.objects.filter(pk=zid).exists())

    @mock.patch("planner.views.get_elevation_profile", return_value=FAKE_ELEV)
    @mock.patch("planner.views.get_wind", return_value=FAKE_WIND)
    def test_logs_endpoint(self, _w, _e):
        self.client.post(
            "/api/plan/",
            json.dumps({"start": {"lat": START[0], "lng": START[1]}, "end": {"lat": END[0], "lng": END[1]}}),
            content_type="application/json",
        )
        res = self.client.get("/api/logs/").json()
        self.assertTrue(res["ok"])
        self.assertEqual(res["summary"]["total_missions"], 1)
        self.client.delete("/api/logs/")
        self.assertEqual(FlightLog.objects.count(), 0)

    def test_bad_request_returns_400(self):
        resp = self.client.post("/api/plan/", "{}", content_type="application/json")
        self.assertEqual(resp.status_code, 400)
        self.assertFalse(resp.json()["ok"])

    def test_map_data(self):
        data = self.client.get("/api/map-data/").json()
        self.assertEqual(len(data["zones"]), 1)
        self.assertEqual(len(data["landings"]), 1)
        self.assertEqual(len(data["drones"]), 2)

    @mock.patch("planner.weather._fetch_json", side_effect=OSError("offline"))
    def test_geocode_with_near_coordinates(self, _mock_fetch):
        data = self.client.get("/api/geocode/?q=KIIT&lat=20.2965&lng=85.8425").json()
        self.assertTrue(data["ok"])
        self.assertTrue(len(data["results"]) >= 1)
        self.assertIn("KIIT", data["results"][0]["name"])
        self.assertIsNotNone(data["results"][0]["distance_km"])
