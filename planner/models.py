from django.db import models


class DroneProfile(models.Model):
    name = models.CharField(max_length=100, unique=True)
    drone_type = models.CharField(max_length=50, default="Quadcopter")
    cruise_speed_kmh = models.FloatField(default=35, help_text="Airspeed in still air (km/h)")
    battery_capacity_wh = models.FloatField(default=600, help_text="Usable battery energy (Wh)")
    energy_per_km_wh = models.FloatField(default=15, help_text="Energy used per km in still air (Wh/km)")
    reserve_percent = models.FloatField(default=20, help_text="Battery kept back for emergencies (%)")
    max_payload_kg = models.FloatField(default=2.0, help_text="Maximum safe payload weight (kg)")
    max_wind_kmh = models.FloatField(default=45.0, help_text="Maximum safe wind resistance (km/h)")
    battery_voltage = models.FloatField(default=22.2, help_text="Nominal battery pack voltage (V)")

    class Meta:
        ordering = ["name"]

    def __str__(self):
        return self.name


class NoFlyZone(models.Model):
    name = models.CharField(max_length=120)
    center_lat = models.FloatField()
    center_lng = models.FloatField()
    radius_m = models.FloatField(default=300)
    zone_type = models.CharField(max_length=30, default="Restricted")
    active = models.BooleanField(default=True)

    class Meta:
        ordering = ["name"]

    def __str__(self):
        return self.name


class LandingPoint(models.Model):
    name = models.CharField(max_length=120)
    lat = models.FloatField()
    lng = models.FloatField()

    class Meta:
        ordering = ["name"]

    def __str__(self):
        return self.name


class FlightLog(models.Model):
    MISSION_CHOICES = [("PLAN", "Planned mission"), ("RTL", "Return to launch")]

    created_at = models.DateTimeField(auto_now_add=True)
    mission_type = models.CharField(max_length=4, choices=MISSION_CHOICES)
    drone = models.ForeignKey(DroneProfile, on_delete=models.SET_NULL, null=True, blank=True)
    start_name = models.CharField(max_length=160, blank=True, default="")
    end_name = models.CharField(max_length=160, blank=True, default="")
    start_lat = models.FloatField()
    start_lng = models.FloatField()
    end_lat = models.FloatField()
    end_lng = models.FloatField()
    altitude_m = models.FloatField(default=60.0)
    payload_kg = models.FloatField(default=0.0)
    distance_km = models.FloatField()
    flight_minutes = models.FloatField()
    energy_wh = models.FloatField(default=0.0)
    battery_used_percent = models.FloatField()
    feasible = models.BooleanField()

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.get_mission_type_display()} @ {self.created_at:%Y-%m-%d %H:%M}"
