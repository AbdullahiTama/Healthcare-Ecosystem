# Self-hosting OSRM for CareFind (Nigeria extract)

How to run CareFind's own road-routing server so that **Show travel time** on a facility page returns real figures.
Design and policies: [CareFind-Geospatial-Services.md](../architecture/CareFind-Geospatial-Services.md) (§6, §8, §9).
For motorcycle times, or walking without a second server, use Valhalla instead:
[VALHALLA_SELF_HOSTING.md](VALHALLA_SELF_HOSTING.md) (its §1 compares the two).
Audit: CODE_AUDIT A159.

**Status (2026-12-20): OSRM steps written, not yet run; nginx configuration tested.** The OSRM commands follow OSRM's
documented Docker workflow. They have not been run from the development environment, because its network cannot
download the OSRM image layers or the Geofabrik extract. The nginx configuration in §7, exactly as written here, was
run with a stand-in for OSRM: `nginx -t` passed, `/health` answered without a key, routes answered only with the key
(401 without it or with a wrong one), the key was not passed on to OSRM, other paths and POST were refused, and the
log held no coordinates. CareFind's real router was run against it too. Run §10 ("Check it works") before pointing
CareFind at the real server, and confirm the `osrm-routed` options in §6 against `--help` for the image tag you pin.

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
- Each request carries the header `X-Routing-Key: <ROUTING_SECRET>`, a shared secret between CareFind's server and
  nginx on this server. nginx refuses any request without it (§7), so only CareFind can use the routing server.
  CareFind sends the key only over HTTPS, never follows a redirect with it, and never logs it.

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

nginx terminates HTTPS, accepts only requests carrying CareFind's key, exposes only the `route` service, rate-limits,
and keeps patient positions out of its logs.

**The shared key.** Generate it once, on any machine:

```bash
openssl rand -hex 32
```

It gives 64 characters. CareFind accepts 32 to 256 letters, digits and `._~+/=-`. Store it in your password manager.
It goes in two places only: the file below on this server, and `ROUTING_SECRET` in Vercel (§9). Never put it in the
repository, a ticket or a chat.

Create `/etc/nginx/osrm-keys.conf`, readable by root only:

```nginx
# CareFind's routing key (X-Routing-Key). During a rotation (§11) list the new key and the old one.
# A 64-character key does not fit nginx's default map bucket ("could not build map_hash" at nginx -t); 128 fits keys
# up to about 100 characters. Use the 64-character key from openssl, or raise this for a longer one.
map_hash_bucket_size 128;
map $http_x_routing_key $routing_key_ok {
    default 0;
    "PASTE-THE-KEY-HERE" 1;
}
```

```bash
sudo chown root:root /etc/nginx/osrm-keys.conf && sudo chmod 600 /etc/nginx/osrm-keys.conf
```

nginx reads its configuration as root, so 600 is enough. The key is never written to nginx's logs, because the log
format below does not include request headers.

**Privacy:** each request URL contains the patient's starting point (rounded to about 100 m). CareFind's rule is that
positions are never logged, so the default access log, which records the full URL, must stay **off** for route
requests. The `routing_noquery` format below records the time, status and duration only.

Create `/etc/nginx/conf.d/osrm.conf`:

```nginx
include /etc/nginx/osrm-keys.conf;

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

    # Health check for an uptime monitor: one fixed Lagos trip, no key needed, no caller-chosen coordinates.
    location = /health {
        limit_req zone=osrm burst=5 nodelay;
        # Quoted: an unquoted ";" would end the directive.
        proxy_pass "http://127.0.0.1:5000/route/v1/driving/3.3792,6.4550;3.3515,6.6018?overview=false";
        proxy_read_timeout 10s;
    }

    # Every other location checks CareFind's key first. (The check sits inside each location: an `if` at server level
    # would run before nginx chooses a location, and would block /health too.)

    # Car: /route/v1/driving/<lng>,<lat>;<lng>,<lat>
    location ~ "^/route/v1/driving/[-0-9.,;]+$" {
        if ($routing_key_ok = 0) { return 401; }
        limit_req zone=osrm burst=40 nodelay;
        limit_except GET { deny all; }
        proxy_set_header X-Routing-Key "";   # the key stops here; OSRM never sees it
        proxy_pass http://127.0.0.1:5000;
        proxy_read_timeout 10s;
        proxy_connect_timeout 2s;
    }

    # Walking: uncomment only once the foot server (§8) is running.
    # location ~ "^/route/v1/foot/[-0-9.,;]+$" {
    #     if ($routing_key_ok = 0) { return 401; }
    #     limit_req zone=osrm burst=40 nodelay;
    #     limit_except GET { deny all; }
    #     proxy_set_header X-Routing-Key "";
    #     proxy_pass http://127.0.0.1:5001;
    #     proxy_read_timeout 10s;
    #     proxy_connect_timeout 2s;
    # }

    # Everything else (other profiles, table, trip, match, nearest, tile) is refused: 401 without the key, so an
    # outside caller learns nothing about which paths exist; 404 with it.
    location / {
        if ($routing_key_ok = 0) { return 401; }
        return 404;
    }
}
```

The patterns are quoted because they contain `;`, which would otherwise end the directive. The location pattern
matches the path only (nginx does not match the query string), and admits only digits, signs,
dots, commas and semicolons. A request for an unlisted profile such as `/route/v1/bike/...` gets 404 instead of a car
route. That is what keeps the labels honest (§1).

Then:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

```bash
sudo certbot --nginx -d routing.example.org
```

certbot adds the HTTPS server block and renews the certificate on its own. When it asks, choose to **redirect** HTTP
to HTTPS. Then check:

- The HTTPS block still has the `access_log ... routing_noquery` line and the same `location` blocks, each with its key
  check (`if ($routing_key_ok = 0)`). certbot copies them from the port 80 block, but confirm.
- The port 80 block now only redirects. CareFind refuses a plain `http://` routing URL when a key is set, and never
  follows a redirect with the key, so the key does not travel unencrypted. Port 80 should still not serve routes.

The key is compared as a plain string. Over the network, with a 64-character random key and the rate limit, this is
not a practical way to guess it.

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
| `ROUTING_SECRET` | The key from §7. Mark it **Sensitive** in Vercel. Never give it a `VITE_` prefix |

The first three values are not secret. `ROUTING_SECRET` is. All four are read by the server function only, so
changing them needs a redeployment, not a code change. Preview deployments can point at the same server (they then
need the key too), or at a separate test server.

In production CareFind refuses to route without `ROUTING_SECRET`, and also when the key is malformed, when the URL is
not `https://`, or when the URL is a public demonstration server. It then says travel time is not available yet. The
function log says which setting is wrong, without the key:

```
[maps/route] routing is off: ROUTING_SECRET is not set; routing stays off in production until it is
```

## 10. Check it works

From your own machine, with the key in a shell variable (it stays out of your shell history if you type it at the
prompt):

```bash
read -rs ROUTING_KEY
```

```bash
curl -s -H "X-Routing-Key: $ROUTING_KEY" "https://routing.example.org/route/v1/driving/3.3792,6.4550;3.3515,6.6018?overview=false" | head -c 300
```

Expect `"code":"Ok"` with a distance and duration that look plausible for the trip (compare with a navigation app).

```bash
curl -s -o /dev/null -w "%{http_code}\n" "https://routing.example.org/route/v1/driving/3.3792,6.4550;3.3515,6.6018"
```

Expect `401` (no key, no route).

```bash
curl -s "https://routing.example.org/health" | head -c 120
```

Expect `"code":"Ok"` without a key (the fixed health trip).

```bash
curl -s -o /dev/null -w "%{http_code}\n" -H "X-Routing-Key: $ROUTING_KEY" "https://routing.example.org/table/v1/driving/3.3792,6.4550;3.3515,6.6018"
```

Expect `404` (unused services are blocked).

```bash
curl -s -o /dev/null -w "%{http_code}\n" -H "X-Routing-Key: $ROUTING_KEY" "https://routing.example.org/route/v1/bike/3.3792,6.4550;3.3515,6.6018"
```

Expect `404` (no car route under another profile's name).

With walking switched on, the same trip under `foot` must give a **longer duration** than under `driving`. If the
two are identical, nginx is sending walking requests to the car server: fix §7 before setting `WALK`.

```bash
curl -s -H "X-Routing-Key: $ROUTING_KEY" "https://routing.example.org/route/v1/foot/3.3792,6.4550;3.3515,6.6018?overview=false" | head -c 300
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

### Rotating the key

Rotate it once a year, when someone who knew it leaves, or at once if it may have leaked. No request fails:

1. Generate a new key (§7). Add it as a second line in `/etc/nginx/osrm-keys.conf`, keeping the old one, then
   `sudo nginx -t && sudo systemctl reload nginx`.
2. Set the new `ROUTING_SECRET` in Vercel and redeploy CareFind. Check a travel time on a facility page.
3. Remove the old line from `osrm-keys.conf` and reload nginx. Run the §10 checks: the old key now gets `401`.

If CareFind and nginx disagree (a typo, or step 3 done before step 2), patients see "Route unavailable" and the
function log shows `routing failed: unauthorized`.

## 12. Monitoring and upkeep

- **Uptime:** an external check every 5 minutes on `https://routing.example.org/health`, alerting when it is not
  `"code":"Ok"`. It needs no key, so the key never goes to a monitoring service. When
  the server is down, CareFind keeps working: patients see "Route unavailable" and the Google Maps handoff link.
- **Disk and memory:** alert at 80% disk. Watch memory after each data update.
- **Logs:** `/var/log/nginx/osrm.log` (no coordinates). `docker logs osrm-car` shows OSRM's warnings and errors only
  (§6), with no request lines. Check this again after every OSRM upgrade.
- **OS updates:** enable `unattended-upgrades`, and reboot monthly in the update window. The containers restart on
  their own (`--restart unless-stopped`).
- **Owner:** name one person responsible for updates, alerts and certificate renewal (certbot renews automatically,
  but someone should notice if it fails).

## 13. Security notes

- The only secret is the routing key (`/etc/nginx/osrm-keys.conf`, root only, and `ROUTING_SECRET` in Vercel). The
  server holds no patient data. Positions pass through in request URLs. The nginx log format (§7) and OSRM's log level
  (§6) keep them out of the logs.
- Only requests carrying the key are routed, so only CareFind can use the server; everyone else gets `401`, apart from
  the fixed `/health` trip. Behind the key, exposure is one read-only service with request-size and rate limits.
- CareFind sends the key only over HTTPS to the configured host, refuses redirects, and never puts it in a URL, a
  response or a log. It refuses to send it to a public demonstration server.
- The key protects the server's capacity, not secret data. If it leaks, the worst case is someone else using the
  routing server until you rotate it (§11).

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
