// Map tile configuration for every CareFind map (the tile-provider abstraction).
// Screens never name a tile server: they pass `mapOptions()` to the shared map engine, so moving from the public
// OpenStreetMap tiles to a self-hosted or contracted tile service is a configuration change (VITE_MAP_TILE_URL).
import { geoConfig } from './config.js'

export const TILE_LAYER = geoConfig.tiles

export async function loadLeaflet() {
  const mod = await import('leaflet')
  await import('leaflet/dist/leaflet.css')
  return mod
}

// Options every CareFind map passes to openMap(). No Google key: CareFind maps are Leaflet only.
export function mapOptions(extra = {}) {
  return { loadLeaflet, tiles: { url: TILE_LAYER.url, attribution: TILE_LAYER.attribution, maxZoom: TILE_LAYER.maxZoom, subdomains: TILE_LAYER.subdomains }, ...extra }
}
