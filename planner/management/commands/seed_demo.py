from django.core.management.base import BaseCommand

from planner.models import DroneProfile, LandingPoint, NoFlyZone

DRONES = [
    dict(name="AgriQuad X4", drone_type="Quadcopter", cruise_speed_kmh=35,
         battery_capacity_wh=600, energy_per_km_wh=15, reserve_percent=20,
         max_payload_kg=2.5, max_wind_kmh=42, battery_voltage=22.2),
    dict(name="Survey Quad S2", drone_type="Mapping Quad", cruise_speed_kmh=50,
         battery_capacity_wh=900, energy_per_km_wh=11, reserve_percent=20,
         max_payload_kg=1.5, max_wind_kmh=50, battery_voltage=25.2),
    dict(name="HeavyCargo H6", drone_type="Hexacopter", cruise_speed_kmh=32,
         battery_capacity_wh=1400, energy_per_km_wh=22, reserve_percent=20,
         max_payload_kg=6.0, max_wind_kmh=48, battery_voltage=44.4),
    dict(name="LongRange VTOL V1", drone_type="Fixed-Wing VTOL", cruise_speed_kmh=72,
         battery_capacity_wh=1150, energy_per_km_wh=8.5, reserve_percent=15,
         max_payload_kg=2.0, max_wind_kmh=60, battery_voltage=29.6),
]

ZONES = [
    dict(name="Biju Patnaik International Airport (NFZ)", center_lat=20.2444, center_lng=85.8178,
         radius_m=3000, zone_type="Airport", active=True),
    dict(name="Odisha Secretariat & Assembly (Restricted)", center_lat=20.2689, center_lng=85.8337,
         radius_m=800, zone_type="Government", active=True),
    dict(name="Lingaraj Temple Heritage Zone", center_lat=20.2382, center_lng=85.8338,
         radius_m=600, zone_type="Heritage", active=True),
    dict(name="Chandaka Grid Substation (High Voltage)", center_lat=20.3380, center_lng=85.8050,
         radius_m=700, zone_type="Power Grid", active=True),
]

LANDINGS = [
    dict(name="Kalinga Stadium Ground (Landing Pad)", lat=20.2908, lng=85.8244),
    dict(name="KIIT University Open Ground", lat=20.3533, lng=85.8194),
    dict(name="Khandagiri Reserve Field", lat=20.2569, lng=85.7792),
    dict(name="Rasulgarh Open Ground", lat=20.2915, lng=85.8645),
]

LEGACY_RANCHI_ZONES = [
    "Birsa Munda Airport (restricted)",
    "Restricted government area (demo)",
    "Power substation (demo)",
]

LEGACY_RANCHI_LANDINGS = [
    "Open field A (demo)",
    "Sports ground B (demo)",
    "Farm field C (demo)",
    "Helipad Reserve D (demo)",
]


class Command(BaseCommand):
    help = "Load demo drones, no-fly zones and emergency landing points (Bhubaneswar area)."

    def handle(self, *args, **options):
        NoFlyZone.objects.filter(name__in=LEGACY_RANCHI_ZONES).delete()
        LandingPoint.objects.filter(name__in=LEGACY_RANCHI_LANDINGS).delete()

        for d in DRONES:
            DroneProfile.objects.update_or_create(name=d["name"], defaults=d)
        for z in ZONES:
            NoFlyZone.objects.update_or_create(name=z["name"], defaults=z)
        for p in LANDINGS:
            LandingPoint.objects.update_or_create(name=p["name"], defaults=p)
        self.stdout.write(self.style.SUCCESS(
            f"Loaded {len(DRONES)} drones, {len(ZONES)} Bhubaneswar no-fly zones, {len(LANDINGS)} landing points."))
