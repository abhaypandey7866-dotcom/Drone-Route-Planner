"""A* route planner on a grid. No-fly zones are blocked cells."""
import heapq
import math

from .geo import from_xy, to_xy

SQRT2 = math.sqrt(2.0)
MAX_GRID_SIDE = 220       # cells per side; keeps the search fast
MIN_CELL_M = 25.0         # finest grid resolution in metres
MIN_MARGIN_M = 1000.0     # room around the endpoints to fly around a zone
MARGIN_FRACTION = 0.35

NEIGHBOURS = [
    (1, 0, 1.0), (-1, 0, 1.0), (0, 1, 1.0), (0, -1, 1.0),
    (1, 1, SQRT2), (1, -1, SQRT2), (-1, 1, SQRT2), (-1, -1, SQRT2),
]


class RoutePlanningError(ValueError):
    """Raised when no safe route can be found."""


def plan_route(start, end, zones):
    """Return a no-fly-zone-safe route from start to end.

    start, end: (lat, lng)
    zones: iterable of (lat, lng, radius_m) circles that the drone must avoid
    """
    lat0 = (start[0] + end[0]) / 2
    lng0 = (start[1] + end[1]) / 2
    sx, sy = to_xy(start[0], start[1], lat0, lng0)
    ex, ey = to_xy(end[0], end[1], lat0, lng0)
    zone_xy = [(*to_xy(zl, zg, lat0, lng0), r) for zl, zg, r in zones]

    span = max(abs(sx - ex), abs(sy - ey))
    margin = max(MIN_MARGIN_M, MARGIN_FRACTION * span)
    min_x, max_x = min(sx, ex) - margin, max(sx, ex) + margin
    min_y, max_y = min(sy, ey) - margin, max(sy, ey) + margin
    width, height = max_x - min_x, max_y - min_y

    cell = max(MIN_CELL_M, max(width, height) / MAX_GRID_SIDE)
    nx = int(math.ceil(width / cell)) + 1
    ny = int(math.ceil(height / cell)) + 1

    memo = {}

    def is_free(i, j):
        if not (0 <= i < nx and 0 <= j < ny):
            return False
        key = (i, j)
        if key not in memo:
            x, y = min_x + i * cell, min_y + j * cell
            memo[key] = all(math.hypot(x - zx, y - zy) > r for zx, zy, r in zone_xy)
        return memo[key]

    def to_cell(x, y):
        i = min(nx - 1, max(0, round((x - min_x) / cell)))
        j = min(ny - 1, max(0, round((y - min_y) / cell)))
        return i, j

    si, sj = to_cell(sx, sy)
    gi, gj = to_cell(ex, ey)
    if not is_free(si, sj):
        raise RoutePlanningError("The launch point is inside a no-fly zone.")
    if not is_free(gi, gj):
        raise RoutePlanningError("The destination is inside a no-fly zone.")

    cells = _astar(si, sj, gi, gj, is_free)
    if cells is None:
        raise RoutePlanningError("No safe route exists between these two points.")
    cells = _simplify(cells, is_free)

    waypoints = []
    for i, j in cells:
        waypoints.append(from_xy(min_x + i * cell, min_y + j * cell, lat0, lng0))
    # Use the exact requested endpoints instead of the snapped grid cells.
    waypoints[0] = (start[0], start[1])
    waypoints[-1] = (end[0], end[1])
    return {"waypoints": waypoints, "grid_cells": nx * ny, "cell_size_m": round(cell, 1)}


def plan_multi_route(points, zones):
    """Plan a safe route across 2 or more ordered (lat, lng) points."""
    if len(points) < 2:
        raise RoutePlanningError("At least two points are required to plan a route.")
    all_waypoints = []
    total_cells = 0
    cell_sizes = []
    stop_indices = [0]

    for idx, (a, b) in enumerate(zip(points, points[1:])):
        try:
            seg = plan_route(a, b, zones)
        except RoutePlanningError as exc:
            raise RoutePlanningError(f"Leg {idx + 1}: {exc}") from exc
        wps = seg["waypoints"]
        if not all_waypoints:
            all_waypoints.extend(wps)
        else:
            all_waypoints.extend(wps[1:])
        stop_indices.append(len(all_waypoints) - 1)
        total_cells += seg["grid_cells"]
        cell_sizes.append(seg["cell_size_m"])

    return {
        "waypoints": all_waypoints,
        "stop_indices": stop_indices,
        "grid_cells": total_cells,
        "cell_size_m": round(sum(cell_sizes) / len(cell_sizes), 1),
    }


def _astar(si, sj, gi, gj, is_free):
    """Classic A* with an octile heuristic over an 8-connected grid."""
    def h(i, j):
        dx, dy = abs(i - gi), abs(j - gj)
        return max(dx, dy) + (SQRT2 - 1) * min(dx, dy)

    open_heap = [(h(si, sj), 0.0, si, sj)]
    best_g = {(si, sj): 0.0}
    parent = {(si, sj): None}
    closed = set()

    while open_heap:
        _, g, i, j = heapq.heappop(open_heap)
        if (i, j) in closed:
            continue
        if (i, j) == (gi, gj):
            path, node = [], (i, j)
            while node is not None:
                path.append(node)
                node = parent[node]
            path.reverse()
            return path
        closed.add((i, j))

        for di, dj, cost in NEIGHBOURS:
            ni, nj = i + di, j + dj
            if (ni, nj) in closed or not is_free(ni, nj):
                continue
            # Do not cut diagonally through the corner of a blocked cell.
            if di and dj and (not is_free(i + di, j) or not is_free(i, j + dj)):
                continue
            ng = g + cost
            if ng < best_g.get((ni, nj), float("inf")):
                best_g[(ni, nj)] = ng
                parent[(ni, nj)] = (i, j)
                heapq.heappush(open_heap, (ng + h(ni, nj), ng, ni, nj))
    return None


def _line_clear(a, b, is_free):
    (i0, j0), (i1, j1) = a, b
    steps = max(abs(i1 - i0), abs(j1 - j0))
    for s in range(1, steps):
        t = s / steps
        if not is_free(round(i0 + (i1 - i0) * t), round(j0 + (j1 - j0) * t)):
            return False
    return True


def _simplify(cells, is_free, window=60):
    """Greedy line-of-sight smoothing: keep only the waypoints that change direction."""
    if len(cells) <= 2:
        return cells
    out, idx, n = [cells[0]], 0, len(cells)
    while idx < n - 1:
        best = idx + 1
        for k in range(idx + 2, min(n, idx + window + 1)):
            if _line_clear(cells[idx], cells[k], is_free):
                best = k
        out.append(cells[best])
        idx = best
    return out
