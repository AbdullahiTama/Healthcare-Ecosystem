# Self-hosting Valhalla for CareFind (Nigeria extract)

How to run CareFind's own routing server with **Valhalla**, the alternative to OSRM. Steps that are the same for both
engines (the server, firewall, extract download, HTTPS, the shared key, monitoring) are in
[OSRM_SELF_HOSTING.md](OSRM_SELF_HOSTING.md) and are referred to here by section, not repeated. Design and policies:
[CareFind-Geospatial-Services.md](../architecture/CareFind-Geospatial-Services.md). Audit: CODE_AUDIT A159.

**Status (2026-12-20): Valhalla steps written, not yet run; nginx configuration tested.** The build commands are
Valhalla's documented ones. They have not been run from the development environment, because its network cannot
download the Valhalla image layers or the Geofabrik extract. The nginx configuration in §6, exactly as written here,
was run with a stand-in for Valhalla, together with CareFind's real Valhalla router (results in §6), and the `jq`
edit in §4.1 was run on a sample configuration. Run §9 ("Check it works") before pointing CareFind at the real
server.

## 1. OSRM or Valhalla?

| | OSRM | Valhalla |
|---|---|---|
| Ways of travelling in CareFind | Car; walking with a second process and the proxy rule (OSRM guide §8) | **Car, motorcycle and walking from one process** |
| Motorcycle | Not available | Yes (`motorcycle` costing) |
| How the mode is chosen | The process's build profile. The URL's profile name is ignored, so the proxy must send each mode to its own process | The `costing` field in each request; one tile set serves them all |
| Speed | Very fast | Fast enough for one route per patient press |
| Memory when serving | The routing graph in memory, per profile | Tiles read from one file on disk, with a cache |

Choose Valhalla if patients need **motorcycle** times or walking without running two servers. Choose OSRM for the
simplest car-only setup. Run one or the other, not both: CareFind uses one `ROUTING_PROVIDER` at a time.

## 2. What CareFind needs from the server

For each patient press, CareFind's server function (`POST /api/maps/route`, `apps/carefind/api/_handlers/maps.js`)
sends:

```
POST {ROUTING_URL}/route
X-Routing-Key: <ROUTING_SECRET>
Content-Type: application/json

{"locations":[{"lat":…,"lon":…},{"lat":…,"lon":…}],"costing":"auto"|"motorcycle"|"pedestrian","units":"kilometers","directions_type":"none"}
```

- Car → `auto`, Motorcycle → `motorcycle`, Walking → `pedestrian` (`src/services/geo/routing.js`).
- CareFind reads `trip.summary.length` (km, converted to metres), `trip.summary.time` (seconds) and the line in
  `trip.legs[0].shape` (6-digit polyline). Error codes 442, 171 and 170 mean no route; anything else is shown as
  "could not be calculated right now". Nothing is estimated.
- Only `/route` is used, by `POST`. The patient's starting point is in the request **body**, not the URL.
- The function waits 12 seconds, refuses redirects, and sends the key only over HTTPS.

## 3. The server

As OSRM guide §3 (Ubuntu with Docker, nginx and certbot; firewall with 22, 80 and 443 only; a DNS name), with these
differences:

| Item | Suggestion | Notes |
|---|---|---|
| CPU | 4 vCPU | The tile build uses all cores |
| Memory | 8 GB for the first build | A starting estimate, not a measured figure. Measure the first build (§4) and resize. Serving needs much less |
| Disk | 40 GB SSD | Extract, tiles and tile archive, and a second build during updates |

Also install `jq`, used below to edit Valhalla's configuration:

```bash
sudo apt-get install -y jq
```

## 4. Build the tiles

Download and check the Nigeria extract as in OSRM guide §4, into a dated `BUILD` directory, then:

```bash
mkdir -p "$BUILD/valhalla" && cp "$BUILD/nigeria-latest.osm.pbf" "$BUILD/valhalla/nigeria.osm.pbf" && cd "$BUILD/valhalla"
```

Pin one release of the official image and use it for every step and for serving. At the time of writing the newest
was `3.9.3`. Check `https://github.com/valhalla/valhalla/releases` and choose a release, not `latest`.

```bash
export VALHALLA_IMAGE=ghcr.io/valhalla/valhalla:3.9.3
```

```bash
alias valhalla='docker run --rm -t -u "$(id -u):$(id -g)" -v "$BUILD/valhalla:/data" -w /data "$VALHALLA_IMAGE"'
```

**4.1 Configuration.** Generate the default configuration, pointing at paths inside the container:

```bash
mkdir -p tiles && valhalla valhalla_build_config --mjolnir-tile-dir /data/tiles --mjolnir-tile-extract /data/tiles.tar --mjolnir-admin /data/tiles/admins.sqlite > valhalla.json
```

Then narrow it to what CareFind uses (§5 explains each setting):

```bash
jq '.loki.actions = ["route", "status"]
  | .service_limits.auto.max_locations = 2
  | .service_limits.motorcycle.max_locations = 2
  | .service_limits.pedestrian.max_locations = 2
  | .service_limits.max_alternates = 0
  | (.. | objects | select(has("long_request")) | .long_request) = 3600000' valhalla.json > valhalla.tmp && mv valhalla.tmp valhalla.json
```

Check the result: the first command should print `["route","status"]`, the second `2` three times.

```bash
jq -c '.loki.actions' valhalla.json
```

```bash
jq '.service_limits | .auto.max_locations, .motorcycle.max_locations, .pedestrian.max_locations' valhalla.json
```

If a key prints `null`, the option has a different name in your release: look it up in that release's
`valhalla_build_config --help` and set it the same way.

**4.2 Administrative areas** (country and state boundaries, used for border and driving-side rules). Optional, but
cheap and recommended:

```bash
valhalla valhalla_build_admins --config valhalla.json nigeria.osm.pbf
```

**4.3 Routing tiles.** `/usr/bin/time -v` records peak memory ("Maximum resident set size") to size the server:

```bash
/usr/bin/time -v docker run --rm -t -u "$(id -u):$(id -g)" -v "$BUILD/valhalla:/data" -w /data "$VALHALLA_IMAGE" valhalla_build_tiles -c valhalla.json nigeria.osm.pbf
```

**4.4 One-file archive** (faster to serve and to move):

```bash
valhalla valhalla_build_extract -c valhalla.json -v
```

Each step must end without an error. If `valhalla_build_tiles` is killed with no message, it ran out of memory: add
RAM or swap and run it again. Time zones (`valhalla_build_timezones`) are not needed: CareFind asks for travel time
now, not at a set departure time.

If the image's default entry point does not run the command given (an error such as "unknown command"), add
`--entrypoint ""` after `docker run`.

## 5. What the configuration changes do

| Setting | Why |
|---|---|
| `loki.actions = ["route", "status"]` | The server answers only route requests (and its own status). Matrix, isochrone, map-matching and the rest are switched off, as well as blocked in nginx |
| `max_locations = 2` for `auto`, `motorcycle`, `pedestrian` | CareFind sends two points. A larger request is refused before any work is done |
| `max_alternates = 0` | CareFind never asks for alternative routes |
| every `long_request` = 3,600,000 ms | Valhalla logs the **whole request** (which holds the patient's starting point) when it takes longer than this. One hour means it never does. See §7 |

Valhalla's default `max_distance` limits stay in place: Car and Motorcycle allow far more than CareFind's own
1,500 km limit, but **Walking is limited to 250 km** by default. A longer walk is answered "could not be calculated",
never estimated. That is the intended behaviour.

## 6. Serve it, behind nginx

```bash
docker run -d --name valhalla --restart unless-stopped -p 127.0.0.1:8002:8002 -v "$BUILD/valhalla:/data" -w /data "$VALHALLA_IMAGE" valhalla_service /data/valhalla.json 2
```

- `127.0.0.1:8002`: reachable from this machine only. Valhalla listens on port 8002 by default (`httpd.service.listen`
  in `valhalla.json`).
- The last argument is the number of worker threads. Use the number of cores.

Local check (a trip from central Lagos to Ikeja):

```bash
curl -s -X POST http://127.0.0.1:8002/route -H 'Content-Type: application/json' -d '{"locations":[{"lat":6.455,"lon":3.3792},{"lat":6.6018,"lon":3.3515}],"costing":"auto","directions_type":"none"}' | jq '.trip.summary | {length, time}'
```

It should print a `length` in kilometres and a `time` in seconds. Repeat with `"costing":"motorcycle"` and
`"costing":"pedestrian"`: walking must take much longer.

**nginx.** Create the shared key and the root-only key file exactly as in OSRM guide §7 (`openssl rand -hex 32`,
`/etc/nginx/osrm-keys.conf` with `map_hash_bucket_size 128;` and the `map`). The file name says OSRM, but it is the
same key file for Valhalla. Then create `/etc/nginx/conf.d/valhalla.conf`:

```nginx
include /etc/nginx/osrm-keys.conf;

# Time, status and durations only. The request body holds the patient's starting point and is never logged; the URL
# (/route) holds nothing personal.
log_format routing_nobody '$time_iso8601 $status $request_time $upstream_response_time';

# A generous ceiling against abuse; CareFind itself limits each patient to 20 route requests a minute.
limit_req_zone $binary_remote_addr zone=valhalla:10m rate=20r/s;

server {
    listen 80;
    server_name routing.example.org;   # your DNS name

    access_log /var/log/nginx/valhalla.log routing_nobody;

    # Health check for an uptime monitor: one fixed Lagos car trip, no key needed, no caller-chosen coordinates.
    location = /health {
        limit_req zone=valhalla burst=5 nodelay;
        proxy_method GET;
        proxy_pass_request_body off;
        proxy_set_header Content-Length "";
        proxy_pass "http://127.0.0.1:8002/route?json=%7B%22locations%22%3A%5B%7B%22lat%22%3A6.455%2C%22lon%22%3A3.3792%7D%2C%7B%22lat%22%3A6.6018%2C%22lon%22%3A3.3515%7D%5D%2C%22costing%22%3A%22auto%22%2C%22directions_type%22%3A%22none%22%7D";
        proxy_read_timeout 10s;
    }

    # The route service: POST only, a small body, CareFind's key required. The key stops here.
    location = /route {
        if ($routing_key_ok = 0) { return 401; }
        limit_req zone=valhalla burst=40 nodelay;
        limit_except POST { deny all; }
        client_max_body_size 2k;
        proxy_set_header X-Routing-Key "";
        proxy_pass http://127.0.0.1:8002;
        proxy_read_timeout 10s;
        proxy_connect_timeout 2s;
    }

    # Everything else (status, locate, matrix, isochrone, trace, …) is refused: 401 without the key, 404 with it.
    location / {
        if ($routing_key_ok = 0) { return 401; }
        return 404;
    }
}
```

Then `sudo nginx -t && sudo systemctl reload nginx` and `sudo certbot --nginx -d routing.example.org`, choosing to
redirect HTTP to HTTPS, and check the HTTPS block as in OSRM guide §7.

If OSRM was set up on this server before, remove `/etc/nginx/conf.d/osrm.conf` first: both files define the
`routing_key_ok` map through the same include, and two servers cannot share one name.

**Tested (2026-12-20).** This configuration, as written above, was run with nginx 1.24 and a stand-in for Valhalla:
`nginx -t` passed; `/health` answered without a key and reached Valhalla as a `GET /route?json=…` with the fixed
trip; `POST /route` answered only with the key (401 without it or with a wrong one) and the key was not passed on;
`GET /route` and other paths were refused; a body over 2 KB was refused (413); the log held no coordinates.
CareFind's real Valhalla router, run against it, got a route with the right key and "unauthorized" otherwise.

## 7. Logs and privacy

The patient's starting point travels in the request body. It must not be kept:

- **nginx** logs only time, status and durations (`routing_nobody` above).
- **Valhalla** writes a request to its log only when it is slower than `long_request`, which §4.1 sets to an hour.
  After the §6 check, run `docker logs valhalla | tail -n 20` and confirm no `"locations"` or coordinates appear. If
  they do, your release logs requests in another way: stop Docker keeping the container's log (add
  `--log-driver none` to the `docker run` in §6) and keep only nginx's log for monitoring. Check again after every
  upgrade.

## 8. Connect CareFind

In the CareFind Vercel project (Settings › Environment Variables, **Production**):

| Variable | Value |
|---|---|
| `ROUTING_PROVIDER` | `valhalla` |
| `ROUTING_URL` | `https://routing.example.org` (no trailing path) |
| `ROUTING_MODES` | Leave unset for all three (`DRIVE,TWO_WHEELER,WALK`), or list fewer |
| `ROUTING_SECRET` | The key from OSRM guide §7. Mark it **Sensitive** |

Redeploy. The same rules as for OSRM apply: in production CareFind refuses to route without the key, with a malformed
key, without `https://`, or to a public demonstration server, and its function log says which setting is wrong.

## 9. Check it works

From your own machine, with the key in a shell variable:

```bash
read -rs ROUTING_KEY
```

```bash
curl -s -X POST "https://routing.example.org/route" -H "X-Routing-Key: $ROUTING_KEY" -H 'Content-Type: application/json' -d '{"locations":[{"lat":6.455,"lon":3.3792},{"lat":6.6018,"lon":3.3515}],"costing":"auto","directions_type":"none"}' | jq '.trip.summary | {length, time}'
```

Expect a plausible distance and time (compare with a navigation app). Then `motorcycle` and `pedestrian`: walking
must take much longer than driving.

```bash
curl -s -o /dev/null -w "%{http_code}\n" -X POST "https://routing.example.org/route" -H 'Content-Type: application/json' -d '{}'
```

Expect `401` (no key).

```bash
curl -s -o /dev/null -w "%{http_code}\n" -H "X-Routing-Key: $ROUTING_KEY" "https://routing.example.org/isochrone"
```

Expect `404` (other services are blocked).

```bash
curl -s "https://routing.example.org/health" | jq '.trip.summary.length'
```

Expect a number, without a key.

Then in CareFind (production), on a facility with a saved location: choose a starting point, then **Show travel
time** for Car, Motorcycle and Walking. Expect "About … · … km by road" with "Calculated by Valhalla from
OpenStreetMap road data", and the route drawn on the map. Finally:

```bash
sudo tail -n 3 /var/log/nginx/valhalla.log
```

It should show the requests with no coordinates.

## 10. Keeping the data current, rotating the key, monitoring

As OSRM guide §11 and §12, with these names:

- **Monthly rebuild:** run §4 into a new dated `BUILD` directory. Start it on a spare port (`-p 127.0.0.1:8003:8002
  --name valhalla-new`), run the §6 local check against 8003, change `proxy_pass` in `location = /route` **and**
  `location = /health` to port 8003, reload nginx, run §9, then stop and remove the old container.
- **Upgrading Valhalla:** change `VALHALLA_IMAGE` and rebuild the tiles from the extract. Tiles are tied to the
  version that built them. Regenerate `valhalla.json` too (§4.1), since new releases add settings, and re-apply the
  `jq` edits.
- **Key rotation:** OSRM guide §11, "Rotating the key". Same key file, same steps.
- **Uptime:** an external check every 5 minutes on `https://routing.example.org/health`, alerting when
  `.trip.summary` is missing. When the server is down, patients see "Route unavailable" and the Google Maps link.

## 11. Security notes

As OSRM guide §13: the only secret is the shared key; only requests with it are routed; the key is stripped before
Valhalla; the starting point is kept out of the logs (§7). Valhalla-specific: the server runs only the `route` and
`status` actions (§5), and nginx admits only `POST /route` with a body of at most 2 KB, so a caller with the key
still cannot ask for heavy work such as large matrices or isochrones.

## 12. Known limits

- **Borders:** the Nigeria extract only; a starting point across a border is matched to the nearest Nigerian road.
  For cross-border trips, build from Geofabrik's West Africa extract (more memory and disk).
- **Accuracy follows OpenStreetMap.** Missing or wrong roads give a wrong route or "No route was found", never a
  guess. Fixes reach CareFind at the next monthly rebuild.
- **No traffic.** Times come from the costing's road speeds. CareFind says so next to every figure.
- **Motorcycle rules:** the motorcycle costing respects only restrictions mapped in OpenStreetMap (for example
  `motorcycle=no` on roads where commercial motorcycles are banned). Where a ban is not mapped, the route may use the
  road. Patients see the usual "check the route as you go" wording.
- **Walking:** limited to 250 km by default (§5), and may miss safe pedestrian paths; CareFind shows a caution with
  every walking route.

## 13. Costs

There are no per-request fees. The costs are one server, its bandwidth (route answers are a few KB), and time for
monthly updates and alerts. Running costs are listed separately from API costs in §8 of
[CareFind-Geospatial-Services.md](../architecture/CareFind-Geospatial-Services.md).
