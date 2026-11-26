const { getAll, getOne, runQuery } = require('../config/database');

const AVG_SPEED_KMH = 15;      // collection vehicle in city traffic
const MINUTES_PER_STOP = 2;
const FUEL_COST_PER_KM = 8;    // ₹

const toRad = (d) => (d * Math.PI) / 180;

// Great-circle distance in km
function haversine(a, b) {
    const R = 6371;
    const dLat = toRad(b.latitude - a.latitude);
    const dLng = toRad(b.longitude - a.longitude);
    const h = Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
}

class RouteOptimizer {
    haversine(a, b) { return haversine(a, b); }

    // Closed tour distance: depot -> stops in order -> depot
    calculateRouteDistance(stops, depot = null) {
        if (!stops.length) return 0;
        let d = 0;
        for (let i = 0; i < stops.length - 1; i++) d += haversine(stops[i], stops[i + 1]);
        if (depot) d += haversine(depot, stops[0]) + haversine(stops[stops.length - 1], depot);
        return d;
    }

    centroid(points) {
        return {
            latitude: points.reduce((s, p) => s + p.latitude, 0) / points.length,
            longitude: points.reduce((s, p) => s + p.longitude, 0) / points.length
        };
    }

    // K-means with deterministic farthest-point initialisation
    kMeansClustering(points, k = 4, maxIter = 50) {
        k = Math.max(1, Math.min(k, points.length));
        if (!points.length) return [];
        const centers = [points[0]];
        while (centers.length < k) {
            let best = null, bestD = -1;
            for (const p of points) {
                const d = Math.min(...centers.map(c => haversine(p, c)));
                if (d > bestD) { bestD = d; best = p; }
            }
            centers.push(best);
        }
        let assign = new Array(points.length).fill(-1);
        for (let iter = 0; iter < maxIter; iter++) {
            let changed = false;
            points.forEach((p, i) => {
                let bi = 0, bd = Infinity;
                centers.forEach((c, ci) => { const d = haversine(p, c); if (d < bd) { bd = d; bi = ci; } });
                if (assign[i] !== bi) { assign[i] = bi; changed = true; }
            });
            for (let ci = 0; ci < k; ci++) {
                const members = points.filter((_, i) => assign[i] === ci);
                if (members.length) centers[ci] = this.centroid(members);
            }
            if (!changed) break;
        }
        return centers.map((_, ci) => points.filter((_, i) => assign[i] === ci)).filter(c => c.length);
    }

    // Greedy nearest-neighbour ordering starting from `start`
    nearestNeighborTSP(stops, start) {
        const left = [...stops];
        const order = [];
        let cur = start;
        while (left.length) {
            let bi = 0, bd = Infinity;
            left.forEach((p, i) => { const d = haversine(cur, p); if (d < bd) { bd = d; bi = i; } });
            cur = left.splice(bi, 1)[0];
            order.push(cur);
        }
        return order;
    }

    // 2-opt improvement on a closed tour through the depot
    twoOpt(order, depot) {
        const route = [depot, ...order, depot];
        let improved = true;
        while (improved) {
            improved = false;
            for (let i = 1; i < route.length - 2; i++) {
                for (let j = i + 1; j < route.length - 1; j++) {
                    const delta =
                        haversine(route[i - 1], route[j]) + haversine(route[i], route[j + 1]) -
                        haversine(route[i - 1], route[i]) - haversine(route[j], route[j + 1]);
                    if (delta < -1e-9) {
                        route.splice(i, j - i + 1, ...route.slice(i, j + 1).reverse());
                        improved = true;
                    }
                }
            }
        }
        return route.slice(1, -1);
    }

    // Cluster, order clusters by proximity, solve each with NN, then 2-opt the full tour
    solve(stops, depot) {
        const k = Math.max(1, Math.round(Math.sqrt(stops.length / 2)));
        const clusters = this.kMeansClustering(stops, k);
        const ordered = [];
        let cur = depot;
        const remaining = clusters.map(c => ({ stops: c, center: this.centroid(c) }));
        while (remaining.length) {
            let bi = 0, bd = Infinity;
            remaining.forEach((c, i) => { const d = haversine(cur, c.center); if (d < bd) { bd = d; bi = i; } });
            const c = remaining.splice(bi, 1)[0];
            const seq = this.nearestNeighborTSP(c.stops, cur);
            ordered.push(...seq);
            cur = seq[seq.length - 1];
        }
        return { order: this.twoOpt(ordered, depot), clusterCount: clusters.length };
    }

    estimateMinutes(km, stops) {
        return Math.round((km / AVG_SPEED_KMH) * 60 + stops * MINUTES_PER_STOP);
    }

    async optimizeRoute(routeId, depotOverride = null) {
        const route = await this.getRouteById(routeId);
        if (!route) throw Object.assign(new Error('Route not found'), { status: 404 });

        const households = await getAll('SELECT * FROM households WHERE area = ? ORDER BY id', [route.area]);
        const stops = households
            .filter(h => h.latitude != null && h.longitude != null)
            .map(h => ({ ...h, latitude: Number(h.latitude), longitude: Number(h.longitude) }));
        const skipped = households.length - stops.length;
        if (stops.length < 2) {
            throw Object.assign(new Error('Need at least 2 households with coordinates in this area to optimize'), { status: 400 });
        }

        const depot = depotOverride || this.centroid(stops);

        // Current = existing saved sequence, else registration order
        let current = stops;
        if (route.route_sequence) {
            const seq = JSON.parse(route.route_sequence);
            const byId = new Map(stops.map(s => [s.household_id, s]));
            current = [...seq.map(id => byId.get(id)).filter(Boolean), ...stops.filter(s => !seq.includes(s.household_id))];
        }
        const currentKm = this.calculateRouteDistance(current, depot);

        const { order, clusterCount } = this.solve(stops, depot);
        let optimizedKm = this.calculateRouteDistance(order, depot);
        let finalOrder = order;
        if (optimizedKm > currentKm) { finalOrder = current; optimizedKm = currentKm; } // never worse

        const currentMin = this.estimateMinutes(currentKm, stops.length);
        const optimizedMin = this.estimateMinutes(optimizedKm, stops.length);

        await runQuery(
            `UPDATE routes SET route_sequence = ?, distance_km = ?, estimated_time_minutes = ?,
             household_count = ?, status = 'optimized' WHERE route_id = ?`,
            [JSON.stringify(finalOrder.map(s => s.household_id)), optimizedKm.toFixed(2), optimizedMin, stops.length, routeId]
        );

        const saved = currentKm - optimizedKm;
        return {
            routeId: route.route_id,
            stops: stops.length,
            skippedWithoutCoordinates: skipped,
            clusters: clusterCount,
            depot,
            currentDistance: currentKm.toFixed(2),
            optimizedDistance: optimizedKm.toFixed(2),
            distanceSaved: saved.toFixed(2),
            percentSaved: currentKm ? ((saved / currentKm) * 100).toFixed(1) : '0.0',
            currentTime: currentMin,
            optimizedTime: optimizedMin,
            timeSaved: currentMin - optimizedMin,
            fuelCostSaved: (saved * FUEL_COST_PER_KM).toFixed(2),
            optimizedSequence: finalOrder.map((s, i) => ({
                stop: i + 1, householdId: s.household_id, address: s.address,
                latitude: s.latitude, longitude: s.longitude
            }))
        };
    }

    async getRouteById(routeId) {
        return await getOne('SELECT * FROM routes WHERE route_id = ?', [routeId]);
    }

    async getAllRoutes() {
        const routes = await getAll(`SELECT r.*, u.name AS collector_name,
            (SELECT COUNT(*) FROM households h WHERE h.area = r.area) AS live_households
            FROM routes r LEFT JOIN users u ON u.id = r.collector_id
            WHERE r.status IN ('active', 'optimized') ORDER BY r.id`);
        return routes.map(r => ({
            routeId: r.route_id,
            name: r.route_name,
            area: r.area,
            households: r.live_households,
            collectorId: r.collector_id,
            collectorName: r.collector_name,
            distance: r.distance_km,
            estimatedTime: r.estimated_time_minutes,
            status: r.status
        }));
    }
}

module.exports = new RouteOptimizer();
