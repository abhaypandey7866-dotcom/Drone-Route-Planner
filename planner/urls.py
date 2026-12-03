from django.urls import path

from . import views

urlpatterns = [
    path("", views.index, name="index"),
    path("api/map-data/", views.map_data, name="map_data"),
    path("api/plan/", views.plan, name="plan"),
    path("api/rtl/", views.rtl, name="rtl"),
    path("api/compare/", views.compare_drones, name="compare_drones"),
    path("api/zones/", views.create_zone, name="create_zone"),
    path("api/zones/<int:zone_id>/toggle/", views.toggle_zone, name="toggle_zone"),
    path("api/zones/<int:zone_id>/delete/", views.delete_zone, name="delete_zone"),
    path("api/logs/", views.flight_logs, name="flight_logs"),
    path("api/weather/", views.weather, name="weather"),
    path("api/geocode/", views.geocode, name="geocode"),
    path("api/reverse-geocode/", views.rev_geocode, name="reverse_geocode"),
]
