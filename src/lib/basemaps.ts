/* ═══════════════════════════════════════════════════════════════════════
   NKOYI — Basemap & Terrain Definitions
   ═══════════════════════════════════════════════════════════════════════

   The map previously ran a single CARTO vector style capped at the style's
   own maximum zoom. That is fine for theatre-level situational awareness
   and useless for the question an analyst actually asks next: *what is
   physically at this grid square?* Vector basemaps in this region carry
   almost no detail below ~z12 — eastern DRC is largely unmapped in OSM
   outside the towns — so zooming in produced an emptier and emptier
   screen.

   Imagery does not have that problem. ESRI World Imagery covers the AOR
   at sub-metre resolution in most places and keeps resolving to z19, which
   is the difference between "an incident near Sake" and "an incident at
   this compound on this track".

   Terrain matters here for a specific operational reason. The Kivus are
   rift terrain: 1 500 m of relief between the lake shore and the Masisi
   highlands over ~30 km. Movement rates, line of sight, ISR feasibility
   and which axis a force can actually use are all terrain-determined, and
   none of that is legible on a flat map. The DEM below is AWS's public
   terrarium tileset — verified CORS-enabled, no key, no cost.

   Every source here is keyless and public. That is a hard requirement:
   this is a static bundle on a CDN, there is nowhere to hide a token.
   ═══════════════════════════════════════════════════════════════════════ */

import type { StyleSpecification } from 'maplibre-gl';

export type BasemapId = 'vector' | 'dark' | 'satellite' | 'hybrid' | 'topo' | 'terrain';

export interface BasemapDef {
  id: BasemapId;
  label: string;
  /** Short operator-facing note on what this basemap is for. */
  hint: string;
  maxZoom: number;
  /** Imagery basemaps need light-on-dark overlays to stay legible. */
  overlayContrast: 'onDark' | 'onLight';
  style: StyleSpecification | string;
  /** Hosted vector style to try first; `style` is then the fallback. */
  styleUrl?: string;
  attribution: string;
  /**
   * A single representative asset used to test whether this basemap's host
   * is reachable from the viewer's network.
   *
   * Inferring reachability from MapLibre's `error` events proved
   * unreliable — the events do not consistently carry a source id and the
   * react wrapper installs its own handler — so the check is made
   * directly and deterministically instead. `image` probes load through
   * an `Image`, matching how raster tiles are actually fetched, so a
   * CORS policy that permits rendering is not misread as an outage.
   */
  probe: { kind: 'image' | 'json'; url: string };
}

/** A tile over the Kivus: z6 covers the whole AOR on every source here. */
const PROBE_Z = 6, PROBE_X = 34, PROBE_Y = 31;

/* ── Shared raster-DEM source ───────────────────────────────────────
   Terrarium encoding: elevation = (R*256 + G + B/256) - 32768 metres.
   MapLibre reads this natively with `encoding: 'terrarium'`. */
export const DEM_SOURCE = {
  type: 'raster-dem' as const,
  tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
  encoding: 'terrarium' as const,
  tileSize: 256,
  maxzoom: 14,
  attribution: 'DEM: Mapzen / AWS Open Data',
};

const ESRI_IMAGERY =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

/* Every tile service here is ESRI's public ArcGIS Online, which needs no
   key. CARTO's raster basemaps were used before and now return tiles
   watermarked "API KEY REQUIRED" — found only once the tiles could be
   seen in a browser, which is the argument for looking. */
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';
const ESRI_DARK = `${ESRI}/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`;
/** Place names and boundaries on a transparent background, for imagery. */
const ESRI_PLACES = `${ESRI}/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`;
const ESRI_TOPO = `${ESRI}/World_Topo_Map/MapServer/tile/{z}/{y}/{x}`;

const ESRI_ATTRIB = 'Imagery © Esri, Maxar, Earthstar Geographics';

/** Builds a raster-only style. Keeps the DEM attached so terrain and
 *  hillshade work identically across every basemap. */
function rasterStyle(
  layers: { id: string; tiles: string[]; maxzoom: number; opacity?: number; tileSize?: number }[],
  attribution: string,
): StyleSpecification {
  const sources: StyleSpecification['sources'] = { dem: DEM_SOURCE };
  const styleLayers: StyleSpecification['layers'] = [
    { id: 'bg', type: 'background', paint: { 'background-color': '#0d1014' } },
  ];

  for (const l of layers) {
    sources[l.id] = {
      type: 'raster',
      tiles: l.tiles,
      tileSize: l.tileSize ?? 256,
      maxzoom: l.maxzoom,
      attribution,
    };
    styleLayers.push({
      id: `${l.id}-layer`,
      type: 'raster',
      source: l.id,
      paint: { 'raster-opacity': l.opacity ?? 1 },
    });
  }

  return { version: 8, sources, layers: styleLayers };
}

export const BASEMAPS: BasemapDef[] = [
  {
    id: 'vector',
    label: 'VECTEUR',
    hint: 'Tuiles vectorielles OpenStreetMap — nettes à tout zoom, routes et hydrographie détaillées',
    maxZoom: 19,
    overlayContrast: 'onDark',
    /* Vector tiles are the sharper, lighter option: geometry is drawn by
       the GPU at whatever zoom is asked for instead of upscaling a
       picture. The hosted style is fetched and checked *before* the map
       is given it (see resolveStyle); if it cannot be had, the raster
       style below is used, so a blocked host costs sharpness and never
       the overlays. */
    styleUrl: 'https://tiles.openfreemap.org/styles/dark',
    style: rasterStyle([{ id: 'esri-dark', tiles: [ESRI_DARK], maxzoom: 16 }], 'Esri, © OpenStreetMap contributors'),
    attribution: 'OpenFreeMap © OpenMapTiles, données © OpenStreetMap contributors',
    probe: { kind: 'json', url: 'https://tiles.openfreemap.org/styles/dark' },
  },
  {
    id: 'dark',
    label: 'SOMBRE',
    hint: 'Fond graphite — les incidents restent la figure, pas le terrain',
    maxZoom: 18,
    overlayContrast: 'onDark',
    /* Raster tiles inside an inline style, not CARTO's hosted vector
       style. A hosted style is a single point of failure for the whole
       map: if that one JSON request is blocked, MapLibre never finishes
       loading and no overlay is drawn at all. With an inline style the
       map always loads; unreachable tiles cost the backdrop and nothing
       else, and the build's own boundaries and place names still frame
       the data. */
    style: rasterStyle(
      [
        /* No label layer: the build draws its own province and settlement
           names, and two sets of labels for the same towns collide. */
        { id: 'esri-dark', tiles: [ESRI_DARK], maxzoom: 16 },
      ],
      'Esri, HERE, Garmin, © OpenStreetMap contributors',
    ),
    attribution: 'Esri, HERE, Garmin, © OpenStreetMap contributors',
    probe: { kind: 'image', url: `${ESRI}/Canvas/World_Dark_Gray_Base/MapServer/tile/${PROBE_Z}/${PROBE_Y}/${PROBE_X}` },
  },
  {
    id: 'satellite',
    label: 'SATELLITE',
    hint: 'Imagerie haute résolution — jusqu\'au niveau du bâti',
    maxZoom: 19,
    overlayContrast: 'onLight',
    style: rasterStyle(
      [{ id: 'esri', tiles: [ESRI_IMAGERY], maxzoom: 19 }],
      ESRI_ATTRIB,
    ),
    attribution: ESRI_ATTRIB,
    probe: { kind: 'image', url: ESRI_IMAGERY.replace('{z}', String(PROBE_Z)).replace('{y}', String(PROBE_Y)).replace('{x}', String(PROBE_X)) },
  },
  {
    id: 'hybrid',
    label: 'HYBRIDE',
    hint: 'Imagerie + toponymes — le défaut recommandé',
    maxZoom: 19,
    overlayContrast: 'onLight',
    style: rasterStyle(
      [
        { id: 'esri', tiles: [ESRI_IMAGERY], maxzoom: 19 },
        { id: 'labels', tiles: [ESRI_PLACES], maxzoom: 18, opacity: 0.9 },
      ],
      ESRI_ATTRIB,
    ),
    attribution: ESRI_ATTRIB,
    probe: { kind: 'image', url: ESRI_IMAGERY.replace('{z}', String(PROBE_Z)).replace('{y}', String(PROBE_Y)).replace('{x}', String(PROBE_X)) },
  },
  {
    id: 'topo',
    label: 'TOPO',
    hint: 'Carte topographique — relief, hydrographie, routes',
    maxZoom: 17,
    overlayContrast: 'onLight',
    style: rasterStyle(
      [{ id: 'esri-topo', tiles: [ESRI_TOPO], maxzoom: 18 }],
      'Esri, HERE, Garmin, FAO, USGS, © OpenStreetMap contributors',
    ),
    attribution: 'Esri, HERE, Garmin, FAO, USGS, © OpenStreetMap contributors',
    probe: { kind: 'image', url: `${ESRI}/World_Topo_Map/MapServer/tile/${PROBE_Z}/${PROBE_Y}/${PROBE_X}` },
  },
  {
    id: 'terrain',
    label: 'RELIEF',
    hint: 'Ombrage du relief seul — lecture du terrain sans distraction',
    maxZoom: 16,
    overlayContrast: 'onDark',
    style: {
      version: 8,
      sources: { dem: DEM_SOURCE },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': '#0a1018' } },
        {
          id: 'hillshade-base',
          type: 'hillshade',
          source: 'dem',
          paint: {
            'hillshade-exaggeration': 0.8,
            'hillshade-shadow-color': '#000000',
            'hillshade-highlight-color': '#4a6a8a',
            'hillshade-accent-color': '#242a34',
          },
        },
      ],
    } as StyleSpecification,
    attribution: 'DEM: Mapzen / AWS Open Data',
    probe: { kind: 'image', url: `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${PROBE_Z}/${PROBE_X}/${PROBE_Y}.png` },
  },
];

/**
 * Is this basemap's host reachable from here?
 *
 * Resolves false on error or timeout rather than rejecting, because the
 * caller only needs a verdict — and a hung probe must not leave the
 * warning permanently undecided.
 */
export function probeBasemap(def: BasemapDef, timeoutMs = 12_000): Promise<boolean> {
  if (def.probe.kind === 'json') {
    return fetch(def.probe.url, { signal: AbortSignal.timeout(timeoutMs) })
      .then((r) => r.ok)
      .catch(() => false);
  }
  return new Promise<boolean>((resolve) => {
    const img = new Image();
    const done = (ok: boolean) => { img.onload = img.onerror = null; resolve(ok); };
    const timer = setTimeout(() => done(false), timeoutMs);
    img.onload  = () => { clearTimeout(timer); done(true); };
    img.onerror = () => { clearTimeout(timer); done(false); };
    img.src = def.probe.url;
  });
}

/* The dark vector style leads: it is the theme the overlays were tuned
   against, and it keeps the incidents — not the terrain — as the figure.
   Imagery is one click away. */
export const DEFAULT_BASEMAP: BasemapId = 'vector';

export function basemapById(id: BasemapId): BasemapDef {
  return BASEMAPS.find((b) => b.id === id) ?? BASEMAPS[0];
}

/* ── Terrain presets ───────────────────────────────────────────────
   Exaggeration is a readability control, not a truth control. At 1.0 the
   Kivu rift reads flat on a screen a few hundred pixels tall; 1.5 makes
   the escarpments legible without distorting slope judgement enough to
   mislead. Labelled so nobody mistakes the rendering for survey data. */
export const TERRAIN_EXAGGERATION = {
  off: 0,
  subtle: 1.0,
  standard: 1.5,
  dramatic: 2.5,
} as const;

export type TerrainMode = keyof typeof TERRAIN_EXAGGERATION;

/* ── Style resolution ─────────────────────────────────────────────── */

/* The build draws its own settlement names from the gazetteer; the
   vector style's town labels would print the same names twice. The same
   goes for provinces, whose names and outlines come from the boundary
   file. Country, water and road labels are kept. */
const DUPLICATE_LABELS = /^(place_(city|town|village|suburb|other)|label_(city|town|village|other)|place_state$|boundary_state$)/;

function tuneVectorStyle(style: StyleSpecification): StyleSpecification {
  return {
    ...style,
    sources: { ...style.sources, dem: DEM_SOURCE },
    layers: style.layers
      .filter((l) => !DUPLICATE_LABELS.test(l.id))
      .map((l) => {
        // French names where OpenStreetMap has them; the default is English.
        if (l.type === 'symbol' && l.layout?.['text-field'] && /^(place|water)/.test(l.id)) {
          return { ...l, layout: { ...l.layout, 'text-field': ['coalesce', ['get', 'name:fr'], ['get', 'name:latin'], ['get', 'name']] } };
        }
        const src = (l as { 'source-layer'?: string })['source-layer'];
        if (l.type === 'background') return { ...l, paint: { ...l.paint, 'background-color': '#0d1014' } };
        /* The stock dark style is tuned for a bare map; under overlays its
           roads and water vanish. Lift them just enough to read as
           context without competing with the data. */
        if (l.type === 'line' && src === 'transportation') return { ...l, paint: { ...l.paint, 'line-color': '#4c596c' } };
        if (l.type === 'fill' && src === 'water') return { ...l, paint: { ...l.paint, 'fill-color': '#182a3c' } };
        if (l.type === 'line' && src === 'waterway') return { ...l, paint: { ...l.paint, 'line-color': '#294560' } };
        if (l.type === 'line' && src === 'boundary') return { ...l, paint: { ...l.paint, 'line-color': '#6b7482' } };
        return l;
      }) as StyleSpecification['layers'],
  };
}

/**
 * The style to hand to the map for a basemap.
 *
 * A hosted vector style is fetched here, with a timeout, and only passed
 * on once it has parsed. Handing MapLibre the URL directly makes that
 * one request a single point of failure: if it is blocked the map never
 * finishes loading and no overlay is drawn at all.
 */
export async function resolveStyle(def: BasemapDef, timeoutMs = 8_000): Promise<{ style: StyleSpecification | string; fellBack: boolean }> {
  if (!def.styleUrl) return { style: def.style, fellBack: false };
  try {
    const res = await fetch(def.styleUrl, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(String(res.status));
    const json = await res.json() as StyleSpecification;
    if (!Array.isArray(json.layers) || !json.sources) throw new Error('style invalide');
    return { style: tuneVectorStyle(json), fellBack: false };
  } catch {
    return { style: def.style, fellBack: true };
  }
}
