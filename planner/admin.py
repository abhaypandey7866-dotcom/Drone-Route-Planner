from django.contrib import admin

from .models import DroneProfile, FlightLog, LandingPoint, NoFlyZone


@admin.register(DroneProfile)
class DroneProfileAdmin(admin.ModelAdmin):
    list_display = ("name", "drone_type", "cruise_speed_kmh", "battery_capacity_wh",
                    "energy_per_km_wh", "max_payload_kg", "max_wind_kmh", "reserve_percent")
    list_editable = ("cruise_speed_kmh", "battery_capacity_wh", "max_payload_kg")


@admin.register(NoFlyZone)
class NoFlyZoneAdmin(admin.ModelAdmin):
    list_display = ("name", "zone_type", "center_lat", "center_lng", "radius_m", "active")
    list_editable = ("radius_m", "active")
    search_fields = ("name",)


@admin.register(LandingPoint)
class LandingPointAdmin(admin.ModelAdmin):
    list_display = ("name", "lat", "lng")
    search_fields = ("name",)


@admin.register(FlightLog)
class FlightLogAdmin(admin.ModelAdmin):
    list_display = ("created_at", "mission_type", "drone", "distance_km",
                    "flight_minutes", "battery_used_percent", "feasible")
    list_filter = ("mission_type", "feasible")
    readonly_fields = [f.name for f in FlightLog._meta.fields]
