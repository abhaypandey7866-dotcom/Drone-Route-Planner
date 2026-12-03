# SkyRoute GCS v2.0 — Advanced Drone Route Planner & Flight Simulator

A software-only Ground Control Station (GCS) & mission simulation web application built with Django and Leaflet. It requires **no physical drone hardware**.

## Core & Advanced Features

1. **Instant From &rarr; To Route & Battery Summary (Auto-Plan)**:
   - Drag launch/destination pins, click the map, search places (OpenStreetMap Nominatim + local landmarks), or pick Demo Presets.
   - Automatically displays **From location**, **To location**, **Route Distance**, **Detour %**, **Battery Consumption (`%` & `Wh`)**, **Remaining Battery**, **Flight Time**, and **Round-Trip Feasibility**.
2. **A\* Safe Pathfinding & Multi-Stop Waypoints**:
   - Plans collision-free routes around restricted No-Fly Zones (NFZs) using an 8-connected A\* grid with line-of-sight smoothing.
   - Supports **intermediate waypoint stops** (`A -> Stop 1 -> Stop 2 -> B`).
3. **3D Terrain Elevation & Flight Profile Chart**:
   - Fetches terrain elevation (Open-Meteo DEM with deterministic offline fallback) and renders a live SVG terrain clearance & altitude profile synced to the simulated flight cursor.
4. **Aircraft Physics (Altitude, Payload & Speed Modes)**:
   - Configure **Cruise Altitude (20–150 m)**, **Payload Weight (0–6 kg)**, and **Flight Mode (`Eco` / `Normal` / `Sport`)**, dynamically recalculating climb energy, drag, power draw (W), and max range.
5. **Dynamic Wind & Weather Simulator + Compass**:
   - Pulls live wind & temperature from Open-Meteo or lets you override wind speed & direction with a live SVG wind compass to demonstrate headwind/tailwind impact.
6. **Multi-Drone Fleet Comparison Matrix**:
   - Compares the exact route across all drone profiles (`AgriQuad X4`, `Survey Quad S2`, `HeavyCargo H6`, `LongRange VTOL V1`) and highlights the best pick.
7. **Interactive No-Fly Zone Geofence Editor & Map Layers**:
   - Place, toggle, or delete No-Fly Zones directly on the map and switch between **Dark Tactical**, **Street**, and **Satellite** imagery.
8. **Live GCS Flight Simulation, Auto-RTL & Mission Export**:
   - Simulates flight (`15x–120x` speed) with rotating drone heading, compass HUD, obstacle detection & hovering, **Auto-RTL on low battery**, **Mission Event Log**, **History & Analytics**, and export to **`.waypoints` (QGC/MAVLink)**, **`.geojson`**, and **`.csv`**.

## Setup & Run (VS Code / Windows)

```bash
venv\Scripts\activate
python manage.py migrate
python manage.py seed_demo
python manage.py runserver
```

Open `http://127.0.0.1:8000` in your browser (and `http://127.0.0.1:8000/admin` for Django Admin).

## Run Tests

```bash
python manage.py test planner
```
