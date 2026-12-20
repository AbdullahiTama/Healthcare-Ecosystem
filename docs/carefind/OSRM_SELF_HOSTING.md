# Self-hosting OSRM for CareFind (Nigeria extract)

How to run CareFind's own road-routing server so that **Show travel time** on a facility page returns real figures.
Design and policies: [CareFind-Geospatial-Services.md](../architecture/CareFind-Geospatial-Services.md) (§6, §8, §9).
Audit: CODE_AUDIT A159.

**Status (2026-12-20): written, not yet run.** The commands follow OSRM's documented Docker workflow. They have not been
run from the development environment, because its network cannot download the OSRM image layers or the Geofabrik
extract. Run §10 ("Check it works") before pointing CareFind at the server, and confirm the `osrm-routed` options in
§6 against `--help` for the image tag you pin.

## 1. What CareFind needs from the server

CareFind's server function (`POST /api/maps/route`, `apps/carefind/api/_handlers/maps.js`) makes one request per
patient press:

```
GET {ROUTING_URL}/route/v1/{profile}/{lng},{lat};{lng},{lat}?overview=simplified&geometries=geojson&alternatives=false&steps=false
```

- `profile` is `driving` for Car and `foot` for Walking (`src/services/geo/routing.js`). OSRM has no motorcycle
  profile, so Motorcycle answers "cannot calculate this way of travelling" unless you run Valhalla instead.
- Only the `route` service is used. Nothing calls `table`, `trip`, `match`, `nearest` or `tile`.
- The function waits 12 seconds, then reports the route as unavailable. A healthy Nigeria server answers in well
  under a second.
- No API key or other header is sent. The server is a public, read-only service over OpenStreetMap data.

**Important: OSRM ignores the profile name in the URL.** One `osrm-routed` process serves the one profile it was built
with, whatever the URL says. If walking is switched on (`ROUTING_MODES=DRIVE,WALK`) while only a car server is running,
walking requests silently get **car routes labelled as walking**. Walking therefore needs a second OSRM process and
the reverse proxy in §7, which sends `/route/v1/foot/` to it. Until both exist, keep `ROUTING_MODES=DRIVE` (the
default for OSRM).

## 2. Recommended first step

Car routing only: one OSRM process (car profile) behind nginx with HTTPS, on one small Linux server. Add walking
later (§8) if patients need it. Motorcycle needs Valhalla, which is a separate project.

## 3. The server

| Item | Suggestion | Notes |
|---|---|---|
| OS | Ubuntu 24.04 LTS (or any current Linux with Docker) | |
| CPU | 4 vCPU | Preprocessing uses all cores. Serving needs little |
| Memory | 8 GB for the first build | A starting estimate, not a measured figure. Measure the first run (§5) and resize. Serving needs less than preprocessing. Add 4 GB of swap as a safety margin |
| Disk | 40 GB SSD | Source extract, one or two built datasets kept side by side during updates, logs |
| Region | Close to where CareFind's functions run | `apps/carefind/vercel.json` sets no region, so the functions run in Vercel's default region for the project (check Project Settings › Functions). The browser never calls OSRM. Only the function does, so that is the distance that matters |
| Name | A DNS record such as `routing.<your-domain>` | Needed for HTTPS |

Firewall: allow 22 (SSH, preferably from your own address only), 80 and 443. Do **not** open 5000 or 5001. OSRM
listens on localhost only, and nginx is the only way in.

```bash
sudo ufw allow OpenSSH
```

```bash
sudo ufw allow 80,443/tcp
```

```bash
sudo ufw enable
```

Install Docker Engine from Docker's own repository (docs.docker.com/engine/install/ubuntu), then nginx and certbot:

```bash
sudo apt-get update && sudo apt-get install -y nginx certbot python3-certbot-nginx
```

## 4. Get the Nigeria extract

Geofabrik publishes a daily Nigeria extract of OpenStreetMap: `https://download.geofabrik.de/africa/nigeria.html`.
The data is under the ODbL. CareFind already shows "© OpenStreetMap contributors" wherever OSM data is used, and
route figures say they come from OpenStreetMap road data.

Use one directory per build date, so an update never touches the dataset being served:

```bash
sudo mkdir -p /srv/osrm && sudo chown "$USER" /srv/osrm
```

```bash
BUILD=/srv/osrm/$(date +%Y-%m-%d) && mkdir -p "$BUILD/car" && cd "$BUILD"
```

```bash
wget https://download.geofabrik.de/africa/nigeria-latest.osm.pbf https://download.geofabrik.de/africa/nigeria-latest.osm.pbf.md5
```

```bash
md5sum -c nigeria-latest.osm.pbf.md5
```

Download once per update, not on a loop. Geofabrik is a free service and asks users not to download excessively.

## 5. Build the car dataset

Pin one image tag and use it for every step and for serving. Mixing versions makes the files unreadable. At the time
of writing, the newest tag published in the GitHub Container Registry was `v26.11.0-debian`. Recent releases are
published as `-debian` images. Check `https://github.com/Project-OSRM/osrm-backend/releases` and choose a release,
not `latest`.

```bash
export OSRM_IMAGE=ghcr.io/project-osrm/osrm-backend:v26.11.0-debian
```

```bash
cp "$BUILD/nigeria-latest.osm.pbf" "$BUILD/car/nigeria.osm.pbf"
```

The three steps below use the Multi-Level Dijkstra pipeline (`extract` → `partition` → `customize`), which is OSRM's
recommended one. `/usr/bin/time -v` records the peak memory ("Maximum resident set size"), so you can size the
server from a real figure:

```bash
/usr/bin/time -v docker run --rm -t -v "$BUILD/car:/data" "$OSRM_IMAGE" osrm-extract -p /opt/car.lua /data/nigeria.osm.pbf
```

```bash
docker run --rm -t -v "$BUILD/car:/data" "$OSRM_IMAGE" osrm-partition /data/nigeria.osrm
```

```bash
docker run --rm -t -v "$BUILD/car:/data" "$OSRM_IMAGE" osrm-customize /data/nigeria.osrm
```

Each step must end without an error. `$BUILD/car/` then holds many `nigeria.osrm.*` files. If `osrm-extract` is
killed with no message, it ran out of memory: add RAM or swap and run it again.

## 6. Serve it

```bash
docker run -d --name osrm-car --restart unless-stopped -p 127.0.0.1:5000:5000 -v "$BUILD/car:/data" "$OSRM_IMAGE" osrm-routed --algorithm mld --max-viaroute-size 2 --max-trip-size 2 --max-table-size 2 --max-matching-size 2 --max-nearest-size 1 --max-alternatives 0 --verbosity WARNING /data/nigeria.osrm
```

- `-p 127.0.0.1:5000:5000`: reachable from this machine only (nginx), never directly from the internet.
- `--algorithm mld` matches the build in §5.
- The `--max-*` limits cap each service at the size CareFind uses (two points, no alternatives), so one request
  cannot ask for heavy work. These option names are from OSRM's documentation. Confirm them for your tag with
  `docker run --rm "$OSRM_IMAGE" osrm-routed --help`, and drop any that the version rejects. nginx (§7) blocks the
  unused services as well.
- `--verbosity WARNING`: `osrm-routed` writes a line for every request, with its full URL, at its normal (INFO) log
  level. That URL holds the patient's starting point, so request lines must not be kept. After the §6 check, run
  `docker logs osrm-car | tail -n 5` and confirm no `/route/v1/` line appears. If one does, the version logs requests
  at another level: lower the verbosity further (`ERROR`), or stop Docker keeping the log (`--log-driver none`).

Quick local check (a trip from central Lagos to Ikeja; note the order is longitude, latitude):

```bash
curl -s "http://127.0.0.1:5000/route/v1/driving/3.3792,6.4550;3.3515,6.6018?overview=false" | head -c 300
```

It should start with `{"code":"Ok"` and give a `distance` in metres and a `duration` in seconds.

## 7. HTTPS and the reverse proxy (nginx)

nginx terminates HTTPS, exposes only the `route` service, rate-limits, and keeps patient positions out of its logs.

**Privacy:** each request URL contains the patient's starting point (rounded to about 100 m). CareFind's rule is that
positions are never logged, so the default access log, which records the full URL, must stay **off** for route
requests. The `routing_noquery` format below records the time, status and duration only.

Create `/etc/nginx/conf.d/osrm.conf`:

```nginx
log_format routing_noquery '$time_iso8601 $status $request_time $upstream_response_time';

# CareFind's own server function is the only intended caller, and Vercel sends its requests from a small, shared set
# of addresses. So this limit is a generous ceiling against abuse, not a per-patient limit. CareFind already limits
# each patient to 20 route requests a minute.
limit_req_zone $binary_remote_addr zone=osrm:10m rate=20r/s;

server {
    listen 80;
    server_name routing.example.org;   # your DNS name

    access_log /var/log/nginx/osrm.log routing_noquery;
    large_client_header_buffers 4 8k;

    # Car: /route/v1/driving/<lng>,<lat>;<lng>,<lat>
    location ~ ^/route/v1/driving/[-0-9.,;]+$ {
        limit_req zone=osrm burst=40 nodelay;
        limit_except GET { deny all; }
        proxy_pass http://127.0.0.1:5000;
        proxy_read_timeout 10s;
        proxy_connect_timeout 2s;
    }

    # Walking: uncomment only once the foot server (§8) is running.
    # location ~ ^/route/v1/foot/[-0-9.,;]+$ {
    #     limit_req zone=osrm burst=40 nodelay;
    #     limit_except GET { deny all; }
    #     proxy_pass http://127.0.0.1:5001;
    #     proxy_read_timeout 10s;
    #     proxy_connect_timeout 2s;
    # }

    # Everything else (other profiles, table, trip, match, nearest, tile) is refused.
    location / { return 404; }
}
```

The location pattern matches the path only (nginx does not match the query string), and admits only digits, signs,
dots, commas and semicolons. A request for an unlisted profile such as `/route/v1/bike/...` gets 404 instead of a car
route. That is what keeps the labels honest (§1).

Then:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

```bash
sudo certbot --nginx -d routing.example.org
```

certbot adds the HTTPS server block and renews the certificate on its own. Check that the HTTPS block it wrote still
uses `access_log /var/log/nginx/osrm.log routing_noquery;` and the same `location` blocks. It copies them from the
port 80 block, but confirm.

## 8. Optional: walking

Build a second dataset with the foot profile, in its own directory (the file names would otherwise collide):

```bash
mkdir -p "$BUILD/foot" && cp "$BUILD/nigeria-latest.osm.pbf" "$BUILD/foot/nigeria.osm.pbf"
```

```bash
docker run --rm -t -v "$BUILD/foot:/data" "$OSRM_IMAGE" osrm-extract -p /opt/foot.lua /data/nigeria.osm.pbf
```

```bash
docker run --rm -t -v "$BUILD/foot:/data" "$OSRM_IMAGE" osrm-partition /data/nigeria.osrm
```

```bash
docker run --rm -t -v "$BUILD/foot:/data" "$OSRM_IMAGE" osrm-customize /data/nigeria.osrm
```

```bash
docker run -d --name osrm-foot --restart unless-stopped -p 127.0.0.1:5001:5000 -v "$BUILD/foot:/data" "$OSRM_IMAGE" osrm-routed --algorithm mld --max-viaroute-size 2 --max-trip-size 2 --max-table-size 2 --max-matching-size 2 --max-nearest-size 1 --max-alternatives 0 --verbosity WARNING /data/nigeria.osrm
```

Uncomment the `foot` location in §7, reload nginx, and run the walking checks in §10. Only then set
`ROUTING_MODES=DRIVE,WALK` in CareFind. A second process roughly doubles the memory needed for serving.

## 9. Connect CareFind

In the CareFind Vercel project (Settings › Environment Variables, **Production**):

| Variable | Value |
|---|---|
| `ROUTING_PROVIDER` | `osrm` |
| `ROUTING_URL` | `https://routing.example.org` (no trailing path) |
| `ROUTING_MODES` | `DRIVE`, or `DRIVE,WALK` once §8 is done |

These values are not secret. They are read by the server function only, so changing them needs a redeployment, not
a code change. Preview deployments can point at the same server, or at a separate test server.

## 10. Check it works

From any machine:

```bash
curl -s "https://routing.example.org/route/v1/driving/3.3792,6.4550;3.3515,6.6018?overview=false" | head -c 300
```

Expect `"code":"Ok"` with a distance and duration that look plausible for the trip (compare with a navigation app).

```bash
curl -s -o /dev/null -w "%{http_code}\n" "https://routing.example.org/table/v1/driving/3.3792,6.4550;3.3515,6.6018"
```

Expect `404` (unused services are blocked).

```bash
curl -s -o /dev/null -w "%{http_code}\n" "https://routing.example.org/route/v1/bike/3.3792,6.4550;3.3515,6.6018"
```

Expect `404` (no car route under another profile's name).

With walking switched on, the same trip under `foot` must give a **longer duration** than under `driving`. If the
two are identical, nginx is sending walking requests to the car server: fix §7 before setting `WALK`.

```bash
curl -s "https://routing.example.org/route/v1/foot/3.3792,6.4550;3.3515,6.6018?overview=false" | head -c 300
```

Then in CareFind (production): open a facility with a saved location, press **Use my location** or **Choose a
place**, press **Show travel time**. Expect "About … · … km by road" with "Calculated by OSRM from OpenStreetMap road
data", and the route drawn on the map. Finally, confirm the server's log shows the request with no coordinates in it:

```bash
sudo tail -n 3 /var/log/nginx/osrm.log
```

## 11. Keeping the data current

Roads change. Rebuild **monthly** (more often if local road data is improving fast) without interrupting the service:

1. Run §4 and §5 (and §8 if walking is on) into a new dated `BUILD` directory.
2. Start the new dataset on a spare port, for example `-p 127.0.0.1:5002:5000 --name osrm-car-new`, and run the §6
   local check against port 5002.
3. Change the car `proxy_pass` in §7 to port 5002, then `sudo nginx -t && sudo systemctl reload nginx`. Reloading
   nginx does not drop requests.
4. Run §10 again. Stop and remove the old container. Rename or record the new one so the next update knows which port
   is live.
5. Delete build directories older than the previous one to free disk.

To upgrade OSRM itself, change `OSRM_IMAGE` and rebuild from the extract. Built files are tied to the version that
made them.

## 12. Monitoring and upkeep

- **Uptime:** an external check every 5 minutes on the §10 car request, alerting when it is not `"code":"Ok"`. When
  the server is down, CareFind keeps working: patients see "Route unavailable" and the Google Maps handoff link.
- **Disk and memory:** alert at 80% disk. Watch memory after each data update.
- **Logs:** `/var/log/nginx/osrm.log` (no coordinates). `docker logs osrm-car` shows OSRM's warnings and errors only
  (§6), with no request lines. Check this again after every OSRM upgrade.
- **OS updates:** enable `unattended-upgrades`, and reboot monthly in the update window. The containers restart on
  their own (`--restart unless-stopped`).
- **Owner:** name one person responsible for updates, alerts and certificate renewal (certbot renews automatically,
  but someone should notice if it fails).

## 13. Security notes

- Nothing on this server is secret, and it holds no patient data. Positions pass through in request URLs. The nginx
  log format (§7) and OSRM's log level (§6) keep them out of the logs.
- Exposure is limited to one read-only service, behind HTTPS, with request-size and rate limits. Abuse can cost CPU,
  not data.
- CareFind does not authenticate to the server, and its address is visible in the deployment settings. If abuse
  becomes a problem, a shared-secret header between CareFind's function and nginx would stop outside callers. That
  needs a small code change in `routing.js` and a secret in Vercel. It is not built.

## 14. Known limits

- **Borders:** the extract covers Nigeria only. OSRM snaps a starting point to the nearest road in its data however
  far away it is, so a patient just across a border gets a route that starts at the nearest Nigerian road. CareFind
  refuses trips over 1,500 km. If cross-border trips matter, build from Geofabrik's larger West Africa or Africa
  extract instead (more memory and disk).
- **Accuracy follows OpenStreetMap.** Missing or wrong roads give wrong or no routes ("No route was found"), never a
  guess. Mapping improvements reach CareFind at the next monthly rebuild.
- **No traffic.** Durations come from the profile's road speeds. CareFind says so next to every figure.
- **No motorcycle routing** with OSRM's standard profiles. Use Valhalla if that is needed.

## 15. Costs

There are no per-request fees: the costs are one server, its bandwidth (small, since route answers are a few KB),
and someone's time for monthly updates and alerts. Running costs are listed separately from API subscription costs
in §8 of [CareFind-Geospatial-Services.md](../architecture/CareFind-Geospatial-Services.md).
