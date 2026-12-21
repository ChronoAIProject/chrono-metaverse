import { existsSync, readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type { BuildBase, EntityBody, Kit } from '@chrono-metaverse/sdk';
import { placeExterior, type Placement } from './placement.ts';
import { waterfront } from './waterfront.ts';
import { placeParkModels, riverValleyRelief } from './riverValleyRelief.ts';
import { editScene } from './edit.ts';

/** Keep the saved tile source and suppress the footprints replaced by the quay model. */
export function withBoatQuay(surroundings: EntityBody): EntityBody {
  const content = surroundings.props?.externalContent;
  if (!content || typeof content !== 'object' || !('extrusion' in content)) return surroundings;
  const style = content.extrusion;
  if (!style || typeof style !== 'object') return surroundings;
  const existing = 'excludeBounds' in style && Array.isArray(style.excludeBounds) ? style.excludeBounds : [];
  const masks: number[][] = JSON.parse(readFileSync(new URL('./boat-quay-exclusions.json', import.meta.url), 'utf8'));
  const saved = new Set(existing.map((bounds) => JSON.stringify(bounds)));
  const combined = [...existing, ...masks.filter((bounds) => !saved.has(JSON.stringify(bounds)))];
  // The saved city entity is near its props limit. Each listed rectangle is fully inside
  // the union of its two neighbours. Keep it on older bases missing either neighbour.
  const overlaps: { bounds: number[]; coveredBy: number[][] }[] = JSON.parse(
    readFileSync(new URL('../references/civic-building-mask-overlaps.json', import.meta.url), 'utf8'),
  );
  const redundant = new Set(overlaps.filter(row => row.coveredBy.every(b => saved.has(JSON.stringify(b))))
    .map(row => JSON.stringify(row.bounds)));
  const excludeBounds = combined.filter(b => !redundant.has(JSON.stringify(b)));
  const survey: { tileSource: string; features: { featureId: number }[] } = JSON.parse(
    readFileSync(new URL('../references/pedestrian-asphalt.json', import.meta.url), 'utf8'),
  );
  const ground: { groundLayers?: unknown[]; paverGrain?: number } = {};
  if ('sources' in content && Array.isArray(content.sources) && content.sources.length === 1 &&
      content.sources[0]?.url === survey.tileSource &&
      'groundLayers' in content && Array.isArray(content.groundLayers)) {
    // OpenMapTiles groups asphalt and stone areas under the same pedestrian subclass.
    const paving: { featureId: number; slabMeters: number; grain: number } = JSON.parse(
      readFileSync(new URL('../references/esplanade-paving.json', import.meta.url), 'utf8'),
    );
    ground.groundLayers = content.groundLayers.map((layer) => {
      if (layer?.layer !== 'transportation' || layer.property !== 'subclass' ||
          layer.material !== 'pavers' || !Array.isArray(layer.values) || !layer.values.includes('pedestrian') ||
          (layer.excludeFeatureIds !== undefined && !Array.isArray(layer.excludeFeatureIds))) return layer;
      const ids = new Set<number>(layer.excludeFeatureIds);
      for (const { featureId } of survey.features) ids.add(featureId);
      if (!('paverGrain' in content)) ground.paverGrain = paving.grain;
      return { ...layer, excludeFeatureIds: [...ids],
        paverPitchMeters: { ...layer.paverPitchMeters, [paving.featureId]: paving.slabMeters } };
    });
  }
  const shoreSurveys = ['ns-square-waterfront', 'bay-landings'].map(name =>
    JSON.parse(readFileSync(new URL(`../references/${name}.json`, import.meta.url), 'utf8')).waterlineEdit,
  );
  const sources = 'sources' in content && Array.isArray(content.sources) ? content.sources : [];
  const buildingSurveys = ['marina-centre-towers', 'garden-conservatories'].map(name =>
    JSON.parse(readFileSync(new URL(`../references/${name}.json`, import.meta.url), 'utf8')) as {
      tileSource: string; layer: string; reference: unknown; excludeBuildingParts: unknown[]; supersededBuildingParts?: unknown[];
    },
  );
  const previousParts = 'excludeBuildingParts' in style ? style.excludeBuildingParts : [];
  let towerParts = {};
  if (sources.length === 1 && 'layer' in style && 'reference' in content && Array.isArray(previousParts)) {
    const applicable = buildingSurveys.filter(survey => sources[0]?.url === survey.tileSource &&
      style.layer === survey.layer && isDeepStrictEqual(content.reference, survey.reference));
    const superseded = applicable.flatMap(survey => survey.supersededBuildingParts ?? []);
    const retained = previousParts.filter(saved => !superseded.some(part => isDeepStrictEqual(saved, part)));
    const additions = applicable.flatMap(survey => survey.excludeBuildingParts).filter(part =>
      !retained.some(saved => isDeepStrictEqual(saved, part)));
    if (retained.length + additions.length <= 256 && (additions.length || retained.length !== previousParts.length)) {
      towerParts = { excludeBuildingParts: [...retained, ...additions] };
    }
  }
  const waterLayer = 'waterLayer' in content && content.waterLayer === 'water';
  let water = {};
  if (waterLayer) {
    const previous = 'waterlineEdits' in content ? content.waterlineEdits : [];
    if (Array.isArray(previous)) {
      // Keep manually edited segments when their source, tile and original line match.
      const stored = sources.flatMap(source => Array.isArray(source?.waterlineEdits)
        ? source.waterlineEdits.map((edit: object) => ({ ...edit, source: source.url })) : []);
      const saved = [...previous, ...stored];
      const additions = shoreSurveys.filter(survey =>
        sources.some(s => s?.url === survey.source) &&
        !saved.some(edit => edit?.source === survey.source && edit.featureId === survey.featureId &&
          isDeepStrictEqual(edit.tile, survey.tile) && isDeepStrictEqual(edit.from, survey.from)),
      );
      const edits = [...previous, ...additions.slice(0, Math.max(0, 16 - saved.length))];
      if (edits.length > previous.length) water = { waterlineEdits: edits };
    }
  }
  const { waterSample, daylightWaveSlopes, rippleWind, multiDateReflectance, daylightColorimetry } = JSON.parse(readFileSync(new URL('../references/marina-reservoir-water.json', import.meta.url), 'utf8'));
  const exposedWaterSample = { ...waterSample, rmsRippleSlope: 0.207 };
  const { gravityWaveFrom: _bearing, ...previousWaterSample } = exposedWaterSample;
  const sensorSample = { ...previousWaterSample, reflectance: daylightColorimetry.sourceBandReflectance };
  const previousDisplaySample = { ...previousWaterSample, reflectance: [0.018754, 0.029575, 0.012333] };
  const breezySample = { ...sensorSample, rmsRippleSlope: 0.1725 };
  const centralSample = { ...breezySample, radius: 440 };
  const multiDateSample = { ...centralSample, reflectance: multiDateReflectance };
  const { rmsRippleSlope: _ripple, ...gravitySample } = multiDateSample;
  const { rmsGravitySlope: _slope, ...previousSample } = gravitySample;
  const originalRippleSample = { ...gravitySample, rmsRippleSlope: 0.115 };
  if (waterLayer && sources.some(s => s?.url === waterSample.source) &&
      (!('waterSample' in content) || isDeepStrictEqual(content.waterSample, waterSample) ||
       isDeepStrictEqual(content.waterSample, exposedWaterSample) ||
       isDeepStrictEqual(content.waterSample, previousWaterSample) ||
       isDeepStrictEqual(content.waterSample, sensorSample) ||
       isDeepStrictEqual(content.waterSample, previousDisplaySample) ||
       isDeepStrictEqual(content.waterSample, breezySample) ||
       isDeepStrictEqual(content.waterSample, centralSample) ||
       isDeepStrictEqual(content.waterSample, multiDateSample) ||
       isDeepStrictEqual(content.waterSample, originalRippleSample) ||
       isDeepStrictEqual(content.waterSample, gravitySample) ||
       isDeepStrictEqual(content.waterSample, previousSample))) {
    water = { ...water, waterSample: { ...waterSample, ...daylightWaveSlopes } };
  }
  if (waterLayer && sources.some(s => s?.url === waterSample.source) && !('rippleWindFrom' in content)) {
    water = { ...water, rippleWindFrom: rippleWind.fromDegrees };
  }
  const { facadeReflections, capture } = JSON.parse(readFileSync(new URL('../references/district-window-reflections.json', import.meta.url), 'utf8'));
  const oldAtlas = capture.previousTexture as string;
  const previousReflections = { ...facadeReflections, texture: oldAtlas };
  const migrateReflections = 'facadeReflections' in content &&
    isDeepStrictEqual(content.facadeReflections, previousReflections);
  const addReflections = (!('facadeReflections' in content) || migrateReflections) &&
    'facade' in style && style.facade === 'urban' && sources.some(source => source?.url === facadeReflections.source);
  const existingTextures = surroundings.textures ?? [];
  const textures = addReflections ? { textures: [...new Set([
    ...existingTextures.map(hash => migrateReflections && hash === oldAtlas ? facadeReflections.texture as string : hash),
    facadeReflections.texture as string,
  ])] } : {};
  // Keep the authored description within the size budget of the city's 16 KiB record.
  const description = surroundings.props?.['说明'];
  const compactDescription = '实测楼优先，轮廓取图高，窗材估算。';
  const credit = (description === '按现有精细模型的局部范围保护原楼体，其余位置按开放轮廓和高度绘制远近建筑；窗格与材质为程序化外观。' && 'excludeBuildingParts' in towerParts) ||
    (description === '实测楼体优先，轮廓楼按地图高度绘制，窗面材质为估算。' && 'waterSample' in water)
    ? { '说明': compactDescription } : {};
  return { ...surroundings, ...textures, props: { ...surroundings.props, ...credit, externalContent: {
    ...content, ...ground, ...water, ...(addReflections ? { facadeReflections } : {}), extrusion: { ...style, excludeBounds, ...towerParts },
  } } };
}

/** Fit surveyed water and shoreline selectors into the saved city record. */
function withEastParkWater(city: EntityBody): EntityBody {
  const content = city.props?.externalContent;
  if (!content || typeof content !== 'object' || !('format' in content) || content.format !== 'mvt' ||
      !('sources' in content) || !Array.isArray(content.sources)) return city;
  const survey: {
    tileSource: string;
    layer: string;
    features: { featureId: number }[];
    terrainPonds: { featureIds: number[] };
  } = JSON.parse(readFileSync(new URL('../references/east-park-water.json', import.meta.url), 'utf8'));
  if (!('waterLayer' in content) || content.waterLayer !== survey.layer) return city;
  const edits = 'waterlineEdits' in content ? content.waterlineEdits : [];
  if (!Array.isArray(edits)) return city;
  const source = content.sources.find(s => s?.url === survey.tileSource);
  if (!source || (source.excludeWaterFeatureIds !== undefined && !Array.isArray(source.excludeWaterFeatureIds)) ||
      (source.waterlineEdits !== undefined && !Array.isArray(source.waterlineEdits))) return city;
  // A repeated endpoint cannot unambiguously own the legacy source-qualified edits.
  if (content.sources.filter(s => s?.url === survey.tileSource).length > 1) return city;
  const ids = new Set<number>(source.excludeWaterFeatureIds);
  for (const feature of survey.features) ids.add(feature.featureId);
  for (const id of survey.terrainPonds.featureIds) ids.add(id);
  const localEdits = edits.filter(edit => edit?.source === survey.tileSource)
    .map(({ source: _source, ...edit }) => edit);
  const segments = [...(source.waterlineEdits ?? []), ...localEdits];
  const updated = { ...source, excludeWaterFeatureIds: [...ids],
    ...(segments.length ? { waterlineEdits: segments } : {}) };
  const props = { ...city.props };
  // Keep the provider names in the visible source credit and fit the 16 KiB city record.
  if (props['数据来源'] === 'OpenFreeMap/OpenMapTiles/OSM' &&
      source.attribution === '© OpenMapTiles · Data from OpenStreetMap') {
    updated.attribution = 'OpenFreeMap · © OpenMapTiles · © OpenStreetMap';
    delete props['数据来源'];
  }
  const next = { ...content, sources: content.sources.map(s => s === source ? updated : s) };
  if ('waterlineEdits' in next) {
    const remaining = edits.filter(edit => edit?.source !== survey.tileSource);
    if (remaining.length) next.waterlineEdits = remaining;
    else delete next.waterlineEdits;
  }
  props.externalContent = next;
  return Buffer.byteLength(JSON.stringify(props), 'utf8') <= 16_384 ? { ...city, props } : city;
}

/** Apply the photographic paving study only to the matching mapped stone surface. */
function withSurveyedPavingTone(city: EntityBody): EntityBody {
  const content = city.props?.externalContent;
  if (!content || typeof content !== 'object' || !('format' in content) || content.format !== 'mvt' ||
      !('sources' in content) || !Array.isArray(content.sources) ||
      content.sources.length !== 1 || !('groundLayers' in content) || !Array.isArray(content.groundLayers)) return city;
  const study = JSON.parse(readFileSync(new URL('../references/esplanade-paving.json', import.meta.url), 'utf8'));
  if (content.sources[0]?.url !== study.tileSource || !('paverGrain' in content) ||
      content.paverGrain !== study.grain || !content.groundLayers.some(layer =>
        layer?.layer === 'transportation' && layer.material === 'pavers' &&
        layer.paverPitchMeters?.[study.featureId] === study.slabMeters)) return city;
  if ('paverWeatheringStops' in content && content.paverWeatheringStops !== study.weatheringStops) return city;
  const props = { ...city.props, externalContent: { ...content, paverWeatheringStops: study.waterfrontWeatheringStops } };
  return Buffer.byteLength(JSON.stringify(props), 'utf8') <= 16_384 ? { ...city, props } : city;
}

/** Facade cladding is surveyed against one source in final member coordinates. */
function withSkylineFacades(surroundings: EntityBody): EntityBody[] {
  const content = surroundings.props?.externalContent;
  if (!content || typeof content !== 'object' || !('extrusion' in content)) return [surroundings];
  const style = content.extrusion;
  const survey = JSON.parse(readFileSync(new URL('../references/skyline-finishes/footprints.json', import.meta.url), 'utf8'));
  if (!style || typeof style !== 'object' || !('layer' in style) || style.layer !== survey.layer ||
      !('heightProperty' in style) || style.heightProperty !== 'render_height' ||
      !('minHeightProperty' in style) || style.minHeightProperty !== 'render_min_height' ||
      !('sources' in content) || !Array.isArray(content.sources) || content.sources.length !== 1 ||
      content.sources[0]?.url !== survey.source ||
      !('reference' in content) || !isDeepStrictEqual(content.reference, survey.reference)) return [surroundings];
  const models: EntityBody[] = JSON.parse(readFileSync(new URL('./skyline-facades.json', import.meta.url), 'utf8'));
  const site: { tileSource: string; mapReference: unknown; excludeBounds: number[][]; entity: EntityBody } =
    JSON.parse(readFileSync(new URL('../references/tanjong-rhu-parc-front.json', import.meta.url), 'utf8'));
  if (content.sources[0]?.url !== site.tileSource || !isDeepStrictEqual(content.reference, site.mapReference) || !('excludeBounds' in style) || !Array.isArray(style.excludeBounds)) {
    return [surroundings, ...models];
  }
  const east = JSON.parse(readFileSync(new URL('../references/east-roof-profiles/sources.json', import.meta.url), 'utf8'));
  const eastRoof: EntityBody = JSON.parse(readFileSync(new URL('./east-surveyed-roofs.json', import.meta.url), 'utf8'));
  const barrage = JSON.parse(readFileSync(new URL('../references/marina-barrage/sources.json', import.meta.url), 'utf8'));
  const barrageRoof: EntityBody = JSON.parse(readFileSync(new URL('./marina-barrage-roof.json', import.meta.url), 'utf8'));
  const replacements: { entity: EntityBody; excludeBounds: number[][]; redundantBounds?: number[]; coveredBy?: number[][] }[] = [
    site, { entity: eastRoof, excludeBounds: east.excludeBounds, redundantBounds: east.redundantBounds, coveredBy: east.coveredBy },
    { entity: barrageRoof, excludeBounds: barrage.excludeBounds },
  ];
  let existing: unknown[] = style.excludeBounds;
  let city = surroundings;
  for (const replacement of replacements) {
    const props = { ...city.props };
    if (replacement.entity === barrageRoof && props['数据来源'] === 'OpenFreeMap / OpenMapTiles / OpenStreetMap') {
      // Leave room for the footprint selector in the 16 KiB city record.
      props['数据来源'] = 'OpenFreeMap/OpenMapTiles/OSM';
    }
    const note = replacement.entity.props?.['周边矢量底图说明'];
    if (note !== undefined && props['说明'] === note) delete props['说明'];
    const additions = replacement.excludeBounds.filter(b => !existing.some(saved => isDeepStrictEqual(saved, b)));
    // Replace a redundant rectangle in place only while all of its covering rectangles exist.
    const redundant = replacement.redundantBounds && replacement.coveredBy?.every(
      b => existing.some(saved => isDeepStrictEqual(saved, b)),
    ) ? existing.findIndex(b => isDeepStrictEqual(b, replacement.redundantBounds)) : -1;
    const bounds = [...existing];
    if (redundant >= 0) bounds.splice(redundant, 1, ...additions);
    else bounds.push(...additions);
    props.externalContent = { ...content, extrusion: { ...style, excludeBounds: bounds } };
    if (Buffer.byteLength(JSON.stringify(props), 'utf8') <= 16_384) {
      existing = bounds;
      city = { ...city, props };
      models.push(replacement.entity);
    }
  }
  return [city, ...models];
}

const promontoryFinishes: { surfaces: { entityId: string; source: string; output: string }[] } = JSON.parse(
  readFileSync(new URL('../references/promontory-surface-finish.json', import.meta.url), 'utf8'),
);

function finishPromontorySurface(authored: EntityBody, saved?: EntityBody): EntityBody {
  const surface = saved ?? authored;
  const finish = promontoryFinishes.surfaces.find(row => row.entityId === authored.entityId);
  if (!finish || !isDeepStrictEqual(surface.material, authored.material)) return surface;
  return surface.assetHash === finish.source ? { ...surface, assetHash: finish.output } : surface;
}

/** Replace the four registered vector lawns and their shared survey mesh together. */
function withPromontoryLawns(surroundings: EntityBody, environment: EntityBody | null, saved?: EntityBody): EntityBody[] {
  const content = surroundings.props?.externalContent;
  const map = (environment?.props?.environment as { map?: {
    origin?: unknown; longitude?: number; latitude?: number; heading?: number;
    sources?: { urlTemplate?: string; bounds?: [number, number, number, number] }[]; surfaceDetail?: string;
  } } | undefined)?.map;
  if (!map || map.surfaceDetail !== 'urban' || !content || typeof content !== 'object' ||
      !('groundLayers' in content) || !Array.isArray(content.groundLayers)) return [surroundings];
  const survey = JSON.parse(readFileSync(new URL('../references/promontory-turf.json', import.meta.url), 'utf8'));
  const ref = survey.reference;
  const footprint: number[][] = survey.features.flatMap((feature: { rings: number[][][] }) => feature.rings.flat());
  const longitude = footprint.map(point => point[0]!);
  const latitude = footprint.map(point => point[1]!);
  const west = Math.min(...longitude), east = Math.max(...longitude);
  const south = Math.min(...latitude), north = Math.max(...latitude);
  const image = map.sources?.find(({ bounds }) => !bounds ||
    (bounds[0] <= east && bounds[2] >= west && bounds[1] <= north && bounds[3] >= south));
  if (image?.urlTemplate !== survey.imagery || !isDeepStrictEqual(map.origin, ref.origin) ||
      map.heading !== ref.heading || Math.abs((map.longitude ?? Infinity) - ref.longitude) > 1e-9 ||
      Math.abs((map.latitude ?? Infinity) - ref.latitude) > 1e-9 ||
      !('sources' in content) || !Array.isArray(content.sources) || content.sources.length !== 1 ||
      content.sources[0]?.url !== survey.tileSource || !('reference' in content) ||
      !isDeepStrictEqual(content.reference, ref)) return [surroundings];
  const eligible = content.groundLayers.find(layer => layer?.material === 'turf' &&
    layer.layer === survey.layer && layer.property === survey.property &&
    isDeepStrictEqual(layer.values, survey.values) &&
    (layer.excludeFeatureIds === undefined || Array.isArray(layer.excludeFeatureIds)));
  if (!eligible) return [surroundings];
  const ids = new Set<number>(eligible.excludeFeatureIds);
  for (const row of survey.features) ids.add(row.featureId);
  const groundLayers = content.groundLayers.map(layer =>
    layer === eligible ? { ...layer, excludeFeatureIds: [...ids] } : layer);
  const mesh: EntityBody = JSON.parse(readFileSync(new URL('./promontory-turf.json', import.meta.url), 'utf8'));
  return [{ ...surroundings, props: { ...surroundings.props, externalContent: { ...content, groundLayers } } }, finishPromontorySurface(mesh, saved)];
}

/** Only migrate skies previously distributed with the scene. */
function bayDaylight(saved: EntityBody | undefined, configured: EntityBody | null): EntityBody | null {
  if (!saved || !configured) return saved ?? configured;
  const environment = saved.props?.environment as { sky?: Record<string, unknown> } | undefined;
  const target = configured.props?.environment as { sky?: { texture: string; cloudDriftRate?: number; radiance?: { texture: string; waterTexture?: string } } } | undefined;
  if (!environment?.sky || !target?.sky) return saved;
  // Some saved copies carry the fair-weather texture with the preceding stock credit.
  if (isDeepStrictEqual(environment.sky, target.sky)) {
    const previousSource = {
      library: 'polyhaven', id: 'qwantani_mid_morning_puresky', license: 'CC0-1.0',
      author: 'Greg Zaal, Jarod Guest', title: 'Qwantani Mid Morning (Pure Sky)',
      page: 'https://polyhaven.com/a/qwantani_mid_morning_puresky',
    };
    if (isDeepStrictEqual(saved.props?.source, previousSource) &&
        saved.props?.版权 === 'Poly Haven CC0 · Greg Zaal、Jarod Guest。https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky https://polyhaven.com/a/kloofendal_38d_partly_cloudy_puresky') {
      return { ...saved, props: { ...saved.props, source: configured.props?.source, 版权: configured.props?.版权 } };
    }
    return saved;
  }
  const previous = JSON.parse(readFileSync(new URL('../references/partly-cloudy-sky.json', import.meta.url), 'utf8'));
  const base = { texture: previous.texture, yaw: previous.yaw };
  const { diffuseProbe: _probe, ...daylight } = previous.daylight;
  const northFacing = JSON.parse(readFileSync(new URL('../references/north-facing-clear-sky.json', import.meta.url), 'utf8'));
  const { radiance: _oldRadiance, ...previousDisplaySky } = northFacing;
  const morningClear = JSON.parse(readFileSync(new URL('../references/morning-clear-sky.json', import.meta.url), 'utf8'));
  const { radiance: _clearRadiance, ...morningDisplaySky } = morningClear;
  const cloudyMorning = JSON.parse(readFileSync(new URL('../references/sunflowers-morning-sky.json', import.meta.url), 'utf8'));
  const { radiance: _cloudRadiance, ...cloudyDisplaySky } = cloudyMorning;
  const clearQwantani = JSON.parse(readFileSync(new URL('../references/qwantani-clear-sky.json', import.meta.url), 'utf8'));
  const { radiance: _qwantaniRadiance, ...clearQwantaniDisplay } = clearQwantani;
  const balancedQwantani = JSON.parse(readFileSync(new URL('../references/qwantani-balanced-sky.json', import.meta.url), 'utf8'));
  const { radiance: _balancedRadiance, ...balancedDisplaySky } = balancedQwantani;
  const scatteredMorning = JSON.parse(readFileSync(new URL('../references/qwantani-scattered-sky.json', import.meta.url), 'utf8'));
  const { radiance: _scatteredRadiance, ...scatteredDisplaySky } = scatteredMorning;
  const midMorning = JSON.parse(readFileSync(new URL('../references/qwantani-mid-morning-sky.json', import.meta.url), 'utf8'));
  const { radiance: _midMorningRadiance, ...midMorningDisplay } = midMorning;
  const diffuseMorning = JSON.parse(readFileSync(new URL('../references/qwantani-diffuse-morning-sky.json', import.meta.url), 'utf8'));
  const { radiance: _diffuseRadiance, ...diffuseDisplaySky } = diffuseMorning;
  const exposedMorning = JSON.parse(readFileSync(new URL('../references/qwantani-exposed-morning-sky.json', import.meta.url), 'utf8'));
  const { radiance: _exposedRadiance, ...exposedDisplay } = exposedMorning;
  const cloudHighlightSky = JSON.parse(readFileSync(new URL('../references/qwantani-cloud-highlight-sky.json', import.meta.url), 'utf8'));
  const { radiance: _highlightRadiance, ...cloudHighlightDisplay } = cloudHighlightSky;
  // Several historical presets derive from the pre-gradient waterfront palette.
  const waterfrontSky = JSON.parse(readFileSync(new URL('../references/qwantani-waterfront-sky.json', import.meta.url), 'utf8'));
  const { radiance, ...configuredDisplay } = waterfrontSky;
  // Earlier waterfront presets shared the daylight calibration of the cloud-highlight panorama.
  const previousDisplay = { ...configuredDisplay, airHalfDistance: 14400 };
  const displaySky = { ...previousDisplay, daylight: cloudHighlightSky.daylight };
  const { waterTexture: _priorWater, ...originalRadiance } = radiance ?? {};
  const previousSky = { ...displaySky, radiance: originalRadiance };
  const waterfrontDisplay = { ...displaySky, texture: 'e4ee82e447316f4b5a69aea43e4fe2040ff1c8e5d20c459800e2dd16cdcd8bf5' };
  const waterfrontRadiance = { ...originalRadiance, waterTexture: 'a3d3eb8d6094691dcb07aba96e76f4d238651b2e8b7edb3048910bc24c6e9321' };
  const previousTexture = '506f87975ad3d06492299504354bc8e432b74bad800e13d825aea79f3bbcf9bc';
  const previousAir = { ...previousSky, texture: previousTexture, airHalfDistance: 28800 };
  const { radiance: _previousProbe, ...previousAirDisplay } = previousAir;
  const previousTextures = [
    previousAir.texture,
    'd7538511f26c40e4a32424cf8d9eca1f1c9e151daca1e3b607444b837a333419',
    'ed15daa79ace156cf0db282fbeddbff900882d7253580f6e1705e57fd8822400',
  ];
  const riverfrontSky = JSON.parse(readFileSync(
    new URL('../references/waterfront-before-riverfront-skylight.json', import.meta.url), 'utf8',
  ));
  const { cloudDriftRate: _drift, ...staticClearSky } = target.sky;
  const presets = [
    staticClearSky,
    riverfrontSky,
    { ...riverfrontSky, daylight: { ...riverfrontSky.daylight, directFraction: 0.66 } },
    JSON.parse(readFileSync(new URL('../references/waterfront-before-city-bounce.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../references/waterfront-before-city-fill.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../references/waterfront-before-sunlit-facades.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../references/waterfront-before-aligned-reflections.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../references/waterfront-before-cloud-highlights.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../references/waterfront-before-fair-cumulus.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../references/waterfront-before-clear-inner-bay.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../references/waterfront-before-open-marine-horizon.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../references/waterfront-before-bright-strait.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../references/waterfront-before-cloud-body-grade.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../references/waterfront-before-directional-sky.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../references/waterfront-before-sunlit-ground.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../references/waterfront-before-inner-bay-cumulus.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../references/waterfront-before-open-cumulus.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../references/waterfront-before-strait-clearing.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../references/waterfront-before-scattered-cumulus.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../references/waterfront-before-clear-horizon.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../references/waterfront-before-sunny.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../references/waterfront-before-low-clouds.json', import.meta.url), 'utf8')),
    waterfrontSky,
    { ...waterfrontSky, airHalfDistance: 21600 },
    { ...configuredDisplay, airHalfDistance: 21600 },
    configuredDisplay,
    previousDisplay,
    { ...previousDisplay, radiance },
    { ...displaySky, radiance },
    { ...waterfrontDisplay, radiance: waterfrontRadiance },
    { ...waterfrontDisplay, radiance: originalRadiance },
    waterfrontDisplay,
    previousSky,
    { ...previousSky, texture: previousTexture },
    { ...displaySky, texture: previousTexture },
    ...previousTextures.flatMap(texture => [
      { ...previousAir, texture },
      { ...previousAirDisplay, texture },
    ]),
    cloudHighlightSky,
    cloudHighlightDisplay,
    exposedMorning,
    exposedDisplay,
    diffuseMorning,
    diffuseDisplaySky,
    midMorning,
    midMorningDisplay,
    scatteredMorning,
    scatteredDisplaySky,
    balancedQwantani,
    balancedDisplaySky,
    clearQwantani,
    clearQwantaniDisplay,
    cloudyMorning,
    cloudyDisplaySky,
    morningClear,
    morningDisplaySky,
    displaySky,
    previousDisplaySky,
    northFacing,
    base,
    { ...base, daylight: { ...daylight, directFraction: 0.58 } },
    { ...previous, daylight },
    previous,
    JSON.parse(readFileSync(new URL('../references/first-clear-sky.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../references/integrated-clear-sky.json', import.meta.url), 'utf8')),
  ];
  if (!presets.some((preset) => isDeepStrictEqual(preset, environment.sky))) return saved;
  const textures = new Set(saved.textures);
  textures.delete(String(environment.sky.texture));
  const oldRadiance = environment.sky.radiance as { texture?: string; waterTexture?: string } | undefined;
  if (oldRadiance?.texture) textures.delete(oldRadiance.texture);
  if (oldRadiance?.waterTexture) textures.delete(oldRadiance.waterTexture);
  textures.add(target.sky.texture);
  if (target.sky.radiance) textures.add(target.sky.radiance.texture);
  if (target.sky.radiance?.waterTexture) textures.add(target.sky.radiance.waterTexture);
  return {
    ...saved,
    textures: [...textures],
    props: {
      ...saved.props,
      ...(environment.sky.texture !== target.sky.texture && {
        source: configured.props?.source,
        版权: configured.props?.版权,
      }),
      日间照明: configured.props?.日间照明,
      environment: { ...environment, sky: target.sky },
    },
  };
}

/** Use the surveyed paving and cut playing fields to bound the map's taller wild grass. */
function surveyedGrassCoverage(environment: EntityBody | null, hasSurveyedCover: boolean): EntityBody | null {
  const settings = environment?.props?.environment as { map?: { surfaceDetail?: string; grassExclusions?: unknown[]; mownLawns?: unknown[]; mownLawnSurfaceOffset?: number } } | undefined;
  if (!environment || settings?.map?.surfaceDetail !== 'urban') return environment;
  const survey = JSON.parse(readFileSync(new URL('../references/marina-promenade-ground.json', import.meta.url), 'utf8'));
  const padang = JSON.parse(readFileSync(new URL('../references/padang-playing-fields.json', import.meta.url), 'utf8')) as {
    zoom: number;
    tilePixelOrigin: [number, number];
    fields: { corners: [number, number][] }[];
  };
  const geographicRing = (pixels: number[][], origin: number[], zoom: number) => {
    const worldPixels = 256 * 2 ** zoom;
    return pixels.map(([x, y]) => {
      const longitude = (origin[0] + x) * 360 / worldPixels - 180;
      const latitude = Math.atan(Math.sinh(Math.PI * (1 - 2 * (origin[1] + y) / worldPixels))) * 180 / Math.PI;
      // Nine decimal places keep sub-millimetre precision and bound the serialized map size.
      return [Number(longitude.toFixed(9)), Number(latitude.toFixed(9))];
    });
  };
  const playingFields = padang.fields.map(({ corners }) => [geographicRing(corners, padang.tilePixelOrigin, padang.zoom)]);
  const museum = JSON.parse(readFileSync(new URL('../references/artscience-promenade.json', import.meta.url), 'utf8')) as {
    zoom: number; pixelOrigin: number[]; palmCourt: number[][];
    segments: { bayEdge: number[][]; museumEdge: number[][] }[];
  };
  const museumPaving = [museum.palmCourt, ...museum.segments.map(({ bayEdge, museumEdge }) =>
    [...bayEdge, ...[...museumEdge].reverse()])].map(ring => [geographicRing(ring, museum.pixelOrigin, museum.zoom)]);
  const verges = JSON.parse(readFileSync(new URL('../references/marina-centre-roads/verges.json', import.meta.url), 'utf8')) as {
    surfaces: { surface: string; ring: number[][] }[];
  };
  const streetPaving = verges.surfaces.filter(row => row.surface === 'paving').map(row => [row.ring]);
  const beachRoad = JSON.parse(readFileSync(new URL('../references/beach-road-carriageways.json', import.meta.url), 'utf8')) as {
    grassExclusions: number[][][][];
  };
  const civicPaving = JSON.parse(readFileSync(new URL('../references/civic-path-paving.json', import.meta.url), 'utf8')) as {
    paths: { footprint: number[][][]; previousFootprint?: number[][][] }[];
  };
  const existing = settings.map.grassExclusions ?? [];
  // Equivalent longitude/latitude coordinates can differ at double precision after a draft roundtrip.
  const ringKey = (rings: unknown) => JSON.stringify(rings, (_, item: unknown) =>
    typeof item === 'number' ? Number(item.toFixed(9)) : item);
  const conservatoryPath: number[][][] = JSON.parse(
    readFileSync(new URL('./conservatory-path-footprint.json', import.meta.url), 'utf8'),
  );
  const polygons: number[][][][] = [
    conservatoryPath,
    ...survey.concrete, ...playingFields, ...museumPaving, ...streetPaving,
    ...beachRoad.grassExclusions, ...civicPaving.paths.map(path => path.footprint),
  ];
  // GrassFootprints closes each ring. Seven decimal places locate its edge within a centimetre.
  // Match only the published survey shapes so independent edits can coexist with later surveys.
  const replacements = new Map<string, number[][][]>();
  const openRings = (polygon: number[][][]) => polygon.map(ring =>
    ring.length > 3 && ringKey(ring[0]) === ringKey(ring[ring.length - 1]) ? ring.slice(0, -1) : ring,
  );
  // This surveyed promenade has long straight runs. Its mask omits intermediate vertices
  // within 1.5 cm of the measured edge so a full rebuild fits the environment props budget.
  const straight = survey.grassMaskSimplifications as { polygon: number; ring: number; vertices: number[] }[];
  const compact = polygons.map(polygon => {
    const open = openRings(polygon);
    const reduced = open.map(ring => ring.map(([lon, lat]) => [
      Number(lon!.toFixed(7)), Number(lat!.toFixed(7)),
    ]));
    const simplification = straight.find(entry => polygon === survey.concrete[entry.polygon]);
    if (simplification) {
      replacements.set(ringKey(reduced), reduced);
      const source = reduced[simplification.ring]!;
      reduced[simplification.ring] = simplification.vertices.map(index => source[index]!);
    }
    replacements.set(ringKey(polygon), reduced);
    replacements.set(ringKey(open), reduced);
    return reduced;
  });
  for (const path of civicPaving.paths) {
    if (path.previousFootprint) {
      replacements.set(ringKey(path.previousFootprint), replacements.get(ringKey(path.footprint))!);
    }
  }
  const compactExisting = existing.map(polygon => replacements.get(ringKey(polygon)) ?? polygon);
  const known = new Set(compactExisting.map(ringKey));
  const additional = compact.filter(polygon => !known.has(ringKey(polygon)));
  const updatedFootprint = JSON.stringify(existing) !== JSON.stringify(compactExisting);
  const turf = JSON.parse(readFileSync(new URL('../references/promontory-turf.json', import.meta.url), 'utf8')) as {
    features: { rings: number[][][] }[]; surfaceOffset: number;
  };
  const lawns = settings.map.mownLawns ?? [];
  const surveyedLawns = new Map(turf.features.map(({ rings }) => [
    ringKey(rings), openRings(rings).map(ring => ring.map(point => point.map(value => Number(value.toFixed(9))))),
  ]));
  const compactLawns = lawns.map(rings => surveyedLawns.get(ringKey(rings)) ?? rings);
  const knownLawns = new Set(compactLawns.map(ringKey));
  const newLawns = [...surveyedLawns.values()].filter(rings => !knownLawns.has(ringKey(rings)));
  const surveyedRings = new Set([...surveyedLawns.keys(), ...[...surveyedLawns.values()].map(ringKey)]);
  const addSurfaceOffset = hasSurveyedCover && settings.map.mownLawnSurfaceOffset === undefined &&
    lawns.every(rings => surveyedRings.has(ringKey(rings)));
  if (!updatedFootprint && JSON.stringify(compactLawns) === JSON.stringify(lawns) && !additional.length && !newLawns.length && !addSurfaceOffset) return environment;
  return { ...environment, props: { ...environment.props, environment: {
    ...settings, map: { ...settings.map, grassExclusions: [...compactExisting, ...additional], mownLawns: [...compactLawns, ...newLawns],
      ...(addSurfaceOffset && { mownLawnSurfaceOffset: turf.surfaceOffset }) },
  } } };
}

/** 滨海湾扩展引用 OneMap 转换结果，室内沿用已有的重建物件。 */
// Unstructured grains can be sampled in any direction. The Fullerton paint follows separate road geometry.
const localSunMaterials: Record<string, string[]> = {
  'bay.esplanade-road-bridge': ['Esplanade concrete box girders', 'Esplanade pier caps and parapet edge', 'Esplanade rounded waterline plinths'],
  'bay.jubilee-bridge': ['Jubilee variable-depth concrete girder'],
};

const groundScanMaterials: Record<string, string[]> = {
  'bay.bayfront-bridge': [
    'Bayfront asphalt',
    'Walkway kerbs and median',
    'Deck and pier concrete',
    'Bridge footway aggregate',
  ],
  'bay.empress-lawn-obelisk-court': ['Empress Lawn turf'],
  'bay.esplanade-road-bridge': ['Esplanade carriageways', 'Esplanade footways'],
  'bay.fullerton-carriageways': ['Fullerton verge grass', 'Asphalt', 'Lane paint', 'Bus lane paint'],
  'bay.fullerton-courtyard-trees': ['Courtyard paving', 'Dark planter edging'],
  'bay.fullerton-dining-terraces': ['Recessed shop cladding'],
  'bay.fullerton-entrance-trees': ['Fullerton planted soil', 'Dark planter edging'],
  'bay.gallery-landing': ['Exposed deck edge', 'Deck soffit and piles', 'Landing wearing course'],
  'bay.helix-bridge': ['Asphalt wearing course', 'Pier concrete'],
  'bay.jubilee-bridge': ['Jubilee deck aggregate'],
  'bay.marina-centre-carriageways': [
    'Marina Centre planted verges',
    'Flyover parapets, box girders and piers',
    'Marina Centre road paint',
  ],
  'bay.marina-centre-worksite': ['Compacted gravel', 'Graded soil'],
  'bay.marina-promenade-park-ground': [
    'Marina Promenade ground cover',
    'Marina Promenade compacted gravel',
    'Marina Promenade concrete',
  ],
  'bay.merlion-lookout': ['Exposed deck edge', 'Deck soffit and piles', 'Landing wearing course'],
  'bay.merlion-park-steps': ['Merlion Park granite'],
  'bay.padang-playing-fields': ['Padang playing turf'],
  'bay.sands-skypark-gardens': ['Garden soil'],
  'bay.south-bay-landing': ['Exposed deck edge', 'Deck soffit and piles', 'Landing wearing course'],
  'bay.south-service-court': ['South court asphalt', 'South court faded guides'],
  'bay.straits-boulevard': ['Compacted gravel', 'Graded soil'],
  'bay.waterfront-skyline-facades.bayfront': ['ConcreteRoof'],
  'bay.waterfront-skyline-facades.beach-road': ['ConcreteRoof'],
  'bay.waterfront-skyline-facades.downtown': ['ConcreteRoof'],
  'bay.waterfront-skyline-facades.north': ['ConcreteRoof'],
  'bay.waterfront-skyline-facades.service-centre': ['ConcreteRoof'],
  'bay.west-bay-boat-landing': ['Exposed deck edge', 'Deck soffit and piles', 'Landing wearing course'],
};

const skyReflectionMaterials: Record<string, string[]> = JSON.parse(
  readFileSync(new URL('./waterfront-reflectors.json', import.meta.url), 'utf8'),
);

// Bind the charts independently of baked tree shade on the second UV channel.
const squareGranite = { grid: [5, 5], bond: 'stack', originU: .0955 };
const pavedSurfaces: Record<string, Record<string, number[] | typeof squareGranite>> = {
  'bay.empress-lawn-obelisk-court': { 'Dalhousie court granite': [4, 6] },
  'bay.padang-playing-fields': { 'Padang crossing': [4, 6] },
  'bay.artscience-promenade': { 'Museum promenade granite': [4, 6] },
  'bay.marina-centre-carriageways': { 'Marina Centre granite paving': [4, 6] },
  'bay.straits-boulevard': { 'Straits Boulevard footway': [4, 6] },
  'bay.esplanade-east-quay': { 'Esplanade promenade paving': [2, 4], 'Esplanade landing deck': [2, 4] },
  'bay.queen-elizabeth-walk-paving': { 'Queen Elizabeth Walk paving stones': squareGranite },
  'bay.fullerton-road-sidewalk': { 'Coursed granite': squareGranite },
  'bay.sands-skypark-gardens': { 'SkyPark garden pavers': squareGranite },
};

function readFacadeFinishes(name: string) {
  const survey: { buildings: { entityId: string; source: string; output: string; previousOutputs?: string[] }[] } = JSON.parse(
    readFileSync(new URL(`../references/${name}.json`, import.meta.url), 'utf8'),
  );
  return new Map(survey.buildings.map((row) => [row.entityId, row]));
}

export default function build(base: BuildBase, kit: Kit, edit = JSON.parse(
  readFileSync(new URL('./exterior.edit.json', import.meta.url), 'utf8'),
)) {
  // 已有外景只提交显式编辑。离线存档不能取代线上已经修订的模型和人工新增的物件。
  const config = JSON.parse(readFileSync(new URL('../context.json', import.meta.url), 'utf8'));
  if (base.entities.some(x => x.entityId.startsWith(config.entityPrefix)) || Object.keys(edit).some(k => k !== 'version')) {
    const { catalog, ...recipe } = edit;
    const changes = editScene(base, kit, 'exterior', recipe);
    if (catalog === undefined) return changes;
    // 旧清单只能按编号逐条采纳，带上编辑前的完整记录，新增条目须明确写 null。
    if (!Array.isArray(catalog)) throw new Error('更新清单应为数组');
    const saved = new Map(base.entities.map(x => [x.entityId, x]));
    const proposed = new Map(buildCatalog(base, kit).ops.map(op => [op.entity.entityId, op]));
    const seen = new Set(changes.ops.map(op => op.op === 'placeEntity' ? op.entity.entityId : op.entityId));
    for (const entry of catalog) {
      const op = proposed.get(entry?.id);
      if (!op || seen.has(entry.id)) throw new Error('清单编号缺失或重复');
      seen.add(entry.id);
      const current = saved.get(entry.id) ?? null;
      if (isDeepStrictEqual(current, op.entity)) continue;
      if (!isDeepStrictEqual(current, entry.before)) throw new Error('清单冲突 ' + entry.id);
      changes.ops.push(op);
    }
    return changes;
  }
  if (edit.version !== 1) throw new Error('未知的编辑版本');
  return buildCatalog(base, kit);
}

/** 生成首次导入清单，既有空间仅用于离线对照。 */
export function buildCatalog(base: BuildBase, kit: Kit) {
  const buildings: EntityBody[] = JSON.parse(
    readFileSync(new URL('./onemap-entities.json', import.meta.url), 'utf8'),
  );
  const environmentFile = new URL('./environment.json', import.meta.url);
  const configured: EntityBody | null = existsSync(environmentFile)
    ? JSON.parse(readFileSync(environmentFile, 'utf8'))
    : null;
  // 已保存的物件是权威状态；重新构建不能恢复已被用户替换的有限地板或天空壳。
  const daylight = bayDaylight(
    base.entities.find((entity) => entity.entityId === configured?.entityId), configured,
  );
  const config = JSON.parse(readFileSync(new URL('../context.json', import.meta.url), 'utf8'));
  const surroundings = base.entities.find((entity) => entity.entityId === 'bay.city-surroundings');
  const registered = surroundings && config.quay
    ? withPromontoryLawns(withBoatQuay(surroundings), daylight, base.entities.find(entity => entity.entityId === 'bay.promontory-lawns'))
    : [];
  let currentEnvironment = surveyedGrassCoverage(daylight, registered.length > 1);
  type SurfaceMap = { paverFaceDampness?: number; sources?: unknown[]; origin?: number[]; heading?: number; waterReflectanceStation?: Record<string, unknown>; waterBodyColor?: { source: string; layer: string; featureId: number; ripples?: { patchMeters: number; rmsSlope: number } }; longitude?: number; latitude?: number; offshore?: { texture: string; photoChannel?: 'green' }; marineAir?: { texture: string }; turfColorSurvey?: { texture: string; reflectanceScale?: readonly number[] }; vegetationExposure?: { texture: string }; turfDetailCoverage?: { texture: string; lawnChannel?: 'green'; reflectanceScale?: readonly number[] }; rippleShelter?: { texture: string }; groundSkyOcclusion?: { texture: string } };
  const authoredMap = (configured?.props?.environment as { map?: SurfaceMap } | undefined)?.map;
  const savedEnvironment = currentEnvironment?.props?.environment as { map?: SurfaceMap } | undefined;
  // Published coordinates can differ by a few floating-point units after a JSON round trip.
  const sameCoordinate = (a?: number, b?: number) =>
    a !== undefined && b !== undefined && Math.abs(a - b) < 1e-9;
  if (currentEnvironment && authoredMap && savedEnvironment?.map &&
      sameCoordinate(savedEnvironment.map.longitude, authoredMap.longitude) &&
      sameCoordinate(savedEnvironment.map.latitude, authoredMap.latitude)) {
    const map = { ...savedEnvironment.map };
    if (map.paverFaceDampness === undefined && authoredMap.paverFaceDampness !== undefined) {
      map.paverFaceDampness = authoredMap.paverFaceDampness;
    }
    // The bounded reservoir mosaic precedes the original two sources.
    // Upgrade that exact source list so spaces with their own imagery keep their ordering and credits.
    const previousImagery = JSON.parse(readFileSync(new URL('../references/before-reservoir-imagery.json', import.meta.url), 'utf8'));
    if (authoredMap.sources && (isDeepStrictEqual(map.sources, authoredMap.sources.slice(1)) ||
        isDeepStrictEqual(map.sources, previousImagery))) {
      map.sources = authoredMap.sources;
    }
    if (map.waterBodyColor === undefined && authoredMap.waterBodyColor !== undefined) {
      map.waterBodyColor = authoredMap.waterBodyColor;
    } else if (map.waterBodyColor && !map.waterBodyColor.ripples && authoredMap.waterBodyColor?.ripples &&
        map.waterBodyColor.source === authoredMap.waterBodyColor.source &&
        map.waterBodyColor.layer === authoredMap.waterBodyColor.layer &&
        map.waterBodyColor.featureId === authoredMap.waterBodyColor.featureId) {
      map.waterBodyColor = { ...map.waterBodyColor, ripples: authoredMap.waterBodyColor.ripples };
    }
    const station = authoredMap.waterReflectanceStation;
    if (station) {
      const singleStation = { ...station };
      delete singleStation.additionalSamples;
      const sampledStation = { ...singleStation, reflectance: [0.022933, 0.054399, 0.038646] };
      const previousDisplayStation = { ...singleStation, reflectance: [0.033412, 0.051943, 0.026718] };
      const originalFootprint = { ...sampledStation, center: [103.8686293, 1.2852784], radius: 640 };
      if (map.waterReflectanceStation === undefined ||
          isDeepStrictEqual(map.waterReflectanceStation, singleStation) ||
          isDeepStrictEqual(map.waterReflectanceStation, sampledStation) ||
          isDeepStrictEqual(map.waterReflectanceStation, previousDisplayStation) ||
          isDeepStrictEqual(map.waterReflectanceStation, originalFootprint)) {
        map.waterReflectanceStation = station;
      }
    }
    const textures = new Set(currentEnvironment.textures);
    const oldSeaMask = 'b4d282645f0852dcb4360a215e623c7289fb0c942151463b27e6f4c843000e1d';
    const anchorageMask = '4958bb6b1a339a04d7060e8a067b5442b21a97f550a2472c486bf49eb94926aa';
    if (authoredMap.offshore?.photoChannel === 'green' && map.offshore) {
      const { photoChannel, ...coverage } = authoredMap.offshore;
      const previous = map.offshore;
      if (isDeepStrictEqual(previous, { ...coverage, texture: oldSeaMask }) ||
          isDeepStrictEqual(previous, { ...coverage, photoChannel, texture: anchorageMask })) {
        map.offshore = authoredMap.offshore;
        textures.delete(previous.texture);
        textures.add(authoredMap.offshore.texture);
      }
    }
    const oldTurfColor = '8db5c83ef94f65039b1528b6d55c5980c4aaaf2060c72e89d26b3adc82edabcb';
    if (authoredMap.turfColorSurvey?.texture && map.turfColorSurvey) {
      const { reflectanceScale, ...currentSurvey } = authoredMap.turfColorSurvey;
      if (reflectanceScale && isDeepStrictEqual(map.turfColorSurvey, { ...currentSurvey, texture: oldTurfColor })) {
        map.turfColorSurvey = authoredMap.turfColorSurvey;
        textures.delete(oldTurfColor);
        textures.add(authoredMap.turfColorSurvey.texture);
      }
    }
    const gardenExposure = authoredMap.vegetationExposure;
    const originalGardenBounds = [0.7884980458201676, 0.4964270008638193, 0.7885291874166837, 0.4964557469529111];
    const formerGarden = { rect: originalGardenBounds, texture: '4c838144dd96db7606ae10bb178a1b950eea59ca1f3d880145d382018c2dd9cf' };
    const previousExposure = map.vegetationExposure;
    if (gardenExposure && previousExposure && [
      { ...formerGarden, stops: -0.75, saturation: 1.5 },
      { ...formerGarden, stops: -1.95, saturation: 1.5 },
      { ...formerGarden, stops: -1.95, saturation: 2 },
      { rect: originalGardenBounds, texture: '752b581fc2d5a071e8036d8b1a6ec8eacf3883e17a18239459e0fdc41c09b6b2', stops: -2.75, saturation: 2.4102564 },
      { rect: [0.7884979959137629, 0.4963984544003462, 0.7885704600133484, 0.4964557968593158], texture: 'df7f424fcb7beddb79a39ef8706e2abd02b28735fb1ec662cef609735201763d', stops: -2.75, saturation: 2.4102564, exposureChannel: 'green' },
      { rect: [0.7884979959137629, 0.4963984544003462, 0.7885704600133484, 0.4964557968593158], texture: '4798bac63e9a00df913bfcf64fce5a9d8e4505ebc9cd620f4f12d40a4ff6e780', stops: -2.75, saturation: 2.4102564, exposureChannel: 'green', chromaScale: [0.707, 1, 1.169] },
      { rect: [0.7884979959137629, 0.4963984544003462, 0.7885704600133484, 0.4964557968593158], texture: '4798bac63e9a00df913bfcf64fce5a9d8e4505ebc9cd620f4f12d40a4ff6e780', stops: -2.75, saturation: 2.4102564, exposureChannel: 'green', chromaScale: [0.707, 1, 1.169], shadeBlueGain: 0.4665165 },
    ].some(previous => isDeepStrictEqual(previousExposure, previous))) {
      map.vegetationExposure = gardenExposure;
      textures.delete(previousExposure.texture);
      textures.add(gardenExposure.texture);
    }
    if (!map.marineAir && authoredMap.marineAir && isDeepStrictEqual(map.offshore, authoredMap.offshore) &&
        isDeepStrictEqual(map.origin, authoredMap.origin) && map.heading === authoredMap.heading) {
      map.marineAir = authoredMap.marineAir;
      textures.add(map.marineAir.texture);
    }
    const savedShelter = map.rippleShelter?.texture;
    const previousShelters = [
      'ba8ef4fc904bc4727126ba831b17f4fbc3b910342decf404d4f65bbdc17540a6',
      '871468e4b10288854dedd2c5c80d69966541424a93fbda2f6312726fec467944',
    ];
    if (authoredMap.rippleShelter?.texture && savedShelter && previousShelters.includes(savedShelter) &&
        isDeepStrictEqual(map.rippleShelter, { ...authoredMap.rippleShelter, texture: savedShelter })) {
      map.rippleShelter = authoredMap.rippleShelter;
      textures.delete(savedShelter);
      textures.add(authoredMap.rippleShelter.texture);
    }
    const authoredTurf = authoredMap.turfDetailCoverage;
    const previousTurf = { ...authoredTurf, texture: 'b8c53dd4a59bbbffd65698ad0477e5e59f3be72dc3eba9b89d8c7219213c41e7' };
    delete previousTurf.lawnChannel;
    delete previousTurf.reflectanceScale;
    const mappedLawns = { ...authoredTurf, texture: '389773948e03dcddc68be08c100085c713c77adfdac1781b8b85d4973ba9a05d' };
    const originalParcels = { ...mappedLawns };
    delete originalParcels.reflectanceScale;
    const openPark = { ...authoredTurf, texture: '8a284c9d56914f876842d0f066455c1bed2ba84385231c7c8570c84076dc5366' };
    if (authoredTurf?.lawnChannel === 'green' &&
        [previousTurf, originalParcels, mappedLawns, openPark].some(previous => isDeepStrictEqual(map.turfDetailCoverage, previous))) {
      if (map.turfDetailCoverage?.texture) textures.delete(map.turfDetailCoverage.texture);
      map.turfDetailCoverage = authoredTurf;
      textures.add(authoredTurf.texture);
    }
    for (const key of ['offshore', 'turfColorSurvey', 'vegetationExposure', 'turfDetailCoverage', 'rippleShelter', 'groundSkyOcclusion'] as const) {
      if (!map[key] && authoredMap[key]) {
        map[key] = authoredMap[key];
        textures.add(authoredMap[key].texture);
      }
    }
    const previousCredits = new Set([
      '天空使用 Poly Haven 的三幅 CC0 全景。Qwantani Mid Morning、Kloofendal 48d Partly Cloudy 和 Kloofendal 38d Partly Cloudy 的拍摄与处理来自 Greg Zaal、Jarod Guest。https://polyhaven.com/a/qwantani_mid_morning_puresky https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky https://polyhaven.com/a/kloofendal_38d_partly_cloudy_puresky 。地图来源在查看器常驻署名。',
      'Poly Haven 三幅天空全景，CC0。Greg Zaal、Jarod Guest。Qwantani Mid Morning 见来源字段。https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky https://polyhaven.com/a/kloofendal_38d_partly_cloudy_puresky',
    ]);
    const previousDaylightNotes = new Set([
      '太阳仰角 40.15°，真北顺时针 88°，水平直射光占 50%。天空、水面反射与漫射光照使用同一组晨间辐射数据。',
      '太阳仰角40.15°，真北顺时针88°，水平直射占50%。天空、倒影与漫射共用晨间辐射。',
    ]);
    currentEnvironment = { ...currentEnvironment, textures: [...textures],
      props: {
        ...currentEnvironment.props,
        ...(previousCredits.has(String(currentEnvironment.props?.版权)) && configured?.props?.版权
          ? { 版权: configured.props.版权 } : {}),
        ...(previousDaylightNotes.has(String(currentEnvironment.props?.日间照明)) &&
          configured?.props?.日间照明 ? { 日间照明: configured.props.日间照明 } : {}),
        ...(currentEnvironment.props?.说明 === '按地理参考持续加载海陆影像，天空采用渲染器背景，无球壳边界' &&
          map.waterBodyColor?.ripples ? { 说明: configured?.props?.说明 } : {}),
        environment: { ...savedEnvironment, map },
      }
    };
  }
  const authoredSettings = configured?.props?.environment as Record<string, unknown> | undefined;
  const currentSettings = currentEnvironment?.props?.environment as Record<string, unknown> | undefined;
  let environment = currentEnvironment;
  if (currentEnvironment && currentSettings && authoredSettings) {
    const settings = { ...currentSettings };
    if (settings.adaptiveSupersampling === undefined && authoredSettings.adaptiveSupersampling === true &&
        settings.multisampleCutouts === true && isDeepStrictEqual(settings.sky, authoredSettings.sky))
      settings.adaptiveSupersampling = true;
    environment = { ...currentEnvironment, props: { ...currentEnvironment.props, environment: settings } };
  }
  const ground: EntityBody[] = environment
    ? []
    : JSON.parse(readFileSync(new URL('./ground.json', import.meta.url), 'utf8'));
  const placement: Placement & { headingDegrees: number } = JSON.parse(
    readFileSync(new URL('./placement.json', import.meta.url), 'utf8'),
  );
  // Landmark positions and framing bounds use the final member coordinates.
  const overview = config.overview;
  const savedLandmark = overview && base.entities.find(
    (entity) => entity.entityId === overview.entityId,
  )?.props?.landmark;
  // Give surveyed exteriors the same daylight and cast shadows as the urban
  // ground and water. Preserve the looks supplied by individual asset authors.
  const cityBuildings = buildings.map((entity): EntityBody =>
    config.quay && entity.assetHash && !entity.material
      ? { ...entity, material: { shading: 'albedo' } }
      : entity,
  );
  const entities = [...cityBuildings, ...ground]
    .map((entity) => placeExterior(entity, placement))
    .concat(placement.hostEntities, environment ? [environment] : []);
  if (config.quay) {
    const anchorage = JSON.parse(readFileSync(new URL('./eastern-anchorage.json', import.meta.url), 'utf8'));
    const savedAnchorage = base.entities.find(entity => entity.entityId === anchorage.entityId);
    const content = savedAnchorage?.props?.externalContent;
    const tileUrl: string = anchorage.props.externalContent.sources[0].url;
    const previousTileUrls = new Set([
      '7c744d2f449f32495b61752b57639ae03fffcb49',
      'b8c5a8e4a8323f6869d8970cbbc0b8536688d0bf',
      'df4a1e6e084213d7d81966450b1300fc29af622a',
    ].map(revision => `https://raw.githubusercontent.com/ChronoAIProject/chrono-metaverse/${revision}/scenes/marina-bay/references/eastern-anchorage/tiles/tileset.json`));
    if (savedAnchorage && content && typeof content === 'object' && 'sources' in content &&
        Array.isArray(content.sources) && content.sources.some(source => previousTileUrls.has(source?.url))) {
      const sources = content.sources.map(source => previousTileUrls.has(source?.url) ? { ...source, url: tileUrl } : source);
      entities.push({ ...savedAnchorage, props: { ...savedAnchorage.props, externalContent: { ...content, sources } } });
    } else {
      entities.push(savedAnchorage ?? anchorage);
    }
    entities.push(JSON.parse(
      readFileSync(new URL('./port-quays.json', import.meta.url), 'utf8'),
    ));
    for (const file of ['tanjong-pagar-quay', 'south-bay-promenade-edge', 'esplanade-west-promenade-edge', 'east-peninsula-low-canopy', 'fort-canning-hillside-canopy']) {
      const addition: EntityBody = JSON.parse(
        readFileSync(new URL('./' + file + '.json', import.meta.url), 'utf8'),
      );
      entities.push(finishPromontorySurface(addition, base.entities.find(entity => entity.entityId === addition.entityId)));
    }
    entities.push(JSON.parse(
      readFileSync(new URL('./east-coast-canopy.json', import.meta.url), 'utf8'),
    ));
    const finishes = JSON.parse(readFileSync(new URL('../references/waterfront-finishes.json', import.meta.url), 'utf8'));
    entities.push(...waterfront(kit, config.quay, placement, finishes, buildings[0]?.regionId));
    const streetscape: EntityBody[] = JSON.parse(
      readFileSync(new URL('./streetscape.json', import.meta.url), 'utf8'),
    );
    entities.push(...streetscape.map((entity) => placeExterior(entity, placement)));
    // The inherited census tiles already use final member coordinates.
    const streetTrees: EntityBody[] = JSON.parse(
      readFileSync(new URL('./city-street-trees.json', import.meta.url), 'utf8'),
    );
    entities.push(...streetTrees);
    entities.push(...JSON.parse(
      readFileSync(new URL('./inland-public-trees.json', import.meta.url), 'utf8'),
    ));
    // The coastal survey is already projected into the final member coordinate system.
    const coastalPath: EntityBody[] = JSON.parse(
      readFileSync(new URL('./conservatory-waterfront-path.json', import.meta.url), 'utf8'),
    );
    entities.push(...coastalPath);
    entities.push(JSON.parse(
      readFileSync(new URL('./sheares-bridge.json', import.meta.url), 'utf8'),
    ));
    entities.push(JSON.parse(
      readFileSync(new URL('./reservoir-crossing.json', import.meta.url), 'utf8'),
    ));
    entities.push(...JSON.parse(
      readFileSync(new URL('./east-reservoir-canopy.json', import.meta.url), 'utf8'),
    ));
    entities.push(JSON.parse(
      readFileSync(new URL('./east-reservoir-bank.json', import.meta.url), 'utf8'),
    ));
    entities.push(JSON.parse(
      readFileSync(new URL('./conservatory-bank-turf.json', import.meta.url), 'utf8'),
    ));
    entities.push(JSON.parse(
      readFileSync(new URL('./conservatory-planted-shore.json', import.meta.url), 'utf8'),
    ));
    entities.push(JSON.parse(
      readFileSync(new URL('./conservatory-promenade-palms.json', import.meta.url), 'utf8'),
    ));
    entities.push(JSON.parse(
      readFileSync(new URL('./esplanade-promenade-trees.json', import.meta.url), 'utf8'),
    ));
    entities.push(JSON.parse(
      readFileSync(new URL('./esplanade-east-quay.json', import.meta.url), 'utf8'),
    ));
    // These surveyed towers are already aligned to the same final member coordinates as the census tiles.
    const marinaCentre: EntityBody[] = JSON.parse(
      readFileSync(new URL('./marina-centre-towers.json', import.meta.url), 'utf8'),
    );
    entities.push(...marinaCentre);
    for (const file of ['esplanade-lower-crowns', 'esplanade-middle-crowns']) {
      entities.push(JSON.parse(readFileSync(new URL('./' + file + '.json', import.meta.url), 'utf8')));
    }
    entities.push(JSON.parse(
      readFileSync(new URL('./connaught-lawn-edge.json', import.meta.url), 'utf8'),
    ));
    entities.push(JSON.parse(
      readFileSync(new URL('./connaught-access-lanes.json', import.meta.url), 'utf8'),
    ));
    entities.push(JSON.parse(
      readFileSync(new URL('./queen-elizabeth-park-path.json', import.meta.url), 'utf8'),
    ));
    entities.push(JSON.parse(
      readFileSync(new URL('./esplanade-park-river-court.json', import.meta.url), 'utf8'),
    ));
    entities.push(JSON.parse(
      readFileSync(new URL('./garden-conservatories.json', import.meta.url), 'utf8'),
    ));
    const gardenCanopy: EntityBody[] = JSON.parse(
      readFileSync(new URL('./garden-lake-canopy.json', import.meta.url), 'utf8'),
    );
    // These surveyed stands contain only ground-rooted vegetation. The member-space
    // heading follows the same geographic convention as the reservoir's ripples.
    const { rippleWind } = JSON.parse(readFileSync(new URL('../references/marina-reservoir-water.json', import.meta.url), 'utf8'));
    const windHeading = 180 - rippleWind.fromDegrees + placement.headingDegrees;
    for (const file of ['dragonfly-lake-understorey', 'dragonfly-palms', 'promontory-canopy']) {
      gardenCanopy.push(JSON.parse(readFileSync(new URL(`./${file}.json`, import.meta.url), 'utf8')));
    }
    entities.push(...gardenCanopy.map(entity => ({
      ...entity, props: { ...entity.props, canopyWindHeading: windHeading },
    })));
    entities.push(JSON.parse(
      readFileSync(new URL('./dragonfly-bridge.json', import.meta.url), 'utf8'),
    ));
  }
  // 线上按视野流式加载的周边楼群独立于离线模型包，由空间保存其图层和保护范围。
  const [city, ...lawns] = registered;
  if (city) {
    const [skyline, ...models] = withSkylineFacades(city);
    entities.push(withSurveyedPavingTone(withEastParkWater(skyline!)), ...models, ...lawns);
  } else if (surroundings) {
    entities.push(surroundings);
  } else if (config.quay) {
    for (const file of ['east-surveyed-roofs', 'marina-barrage-roof']) {
      entities.push(JSON.parse(readFileSync(new URL('./' + file + '.json', import.meta.url), 'utf8')));
    }
  }
  if (environment && config.quay) {
    const layer: EntityBody = JSON.parse(readFileSync(new URL('./regional-cloud-light.json', import.meta.url), 'utf8'));
    const saved = base.entities.find(entity => entity.entityId === layer.entityId);
    const sky = (environment.props?.environment as { sky?: { texture?: string } } | undefined)?.sky;
    const next = layer.props?.cloudLayer as { skyTexture: string; texture: string };
    const prior = saved?.props?.cloudLayer as { skyTexture?: string; texture?: string } | undefined;
    const knownClouds = [
      ['1436aa3963971951fd86b3d0e6fcb610ef8d8393ad74b9fd198d6abb4a33157b', 'e68a3e8e540ca601c1f4aa0900d439f4f18f9df63cb1312fb0c77448e3cd8d47'],
      ['6fbd593cb294da7be0951e7e4b91d44fa0f139cb8d3c48918a26d20884eedca3', 'd1f19bb23220435b0c1952499583e1a46f04bdf944a0850a5ad4a1ef4cd04496'],
      ['f47cee1cb06d7a416532fd183cbe56bc28ef3c48888d60ad75ac18761d0257d1', '9c415630eccda31dbb25c4175f8a262e565a0b02337f57d81c0c8d55307a91c9'],
      ['846ad889bbcf9e9a6efa814b93835bd0480fafc920ee3157252e33a74d0a8169', '9e91868aff931a2fae020270fa90d825ec4caee90c9c8459d754582ccd9d1919'],
      ['99d1e9b150f613172c201c4c96f83544a3d9a277b56dfbf8d2e92822253f3ad4', '4394d96c8f6bcb89c10b32cf6a45754ca885eea4ec783e7c95f00d8917e8074c'],
      ['ae8a181aa683b2fc2df32f89f8b3d1a94893027b4c084e995d3be329aef79897', '453595d51fb2d7bca1c8018245969d46133d7175c10a1b966aab45c81003648e'],
      ['31ef7b62bb658a628e8f717e0f29fea53451bd01f06187efb5cc7bd42e3d38dd', '89133382dd29c4b04a0961d8e41b2dab9dd6a49c7ca865f36ef8b185aee3a1e1'],
      ['76b0661a13b9c2a904991b4fed2213fb3c48fcff4ad87d8dfc3df270e251cb77', '8fddd1d5df699fd6b7b8b946c72ef978edd17b402eb5324a56c27ab4fd6ab525'],
      ['3cfc96665693b757a8f92519a701c5f711d8ee82cba92ac91430d9cc34d243f9', 'bfaa235da0f87bb69fb42a83357515dc80ad1a67054e0b6ddfff92464633942f'],
      ['025368288f70026af2bc2b8bd09f73ce6652cbccc96a2612d1e75053aecedfe3', '30252ade65f9ee8a302488cfd52c903db252c4760b498c92781e5a1084561ac5'],
      ['373dccefb5e4e0ec32247ee47ea2363f05e52e2cf277d3ef9937aad8f33bb7ab', 'de40390637bf9aa6ab88c7daaf9e456653d862aa7ffb8d65439c2d0cca7668c7'],
      ['790b4c57c2b7f9e1ae58e6bd293f71a763b103af72e9b50366aac8fdea074a29', 'd0abe7c673cc78ddfb358bafecfb91abfdc065a464bce070a17c0090c993d421'],
      ['52899efee2cc15901f5647dcc80970b50273fae2c8cbbd86ffef5e6a435e2a9c', 'ebf1b9896f18744097f3982ecf3ced86172573e599c0458628f267949eb09d74'],
    ];
    if (saved && prior && sky?.texture === next.skyTexture &&
        knownClouds.some(([display, mask]) => prior.skyTexture === display && prior.texture === mask)) {
      entities.push({
        ...saved,
        textures: saved.textures?.map(hash => hash === prior.texture ? next.texture : hash),
        props: { ...saved.props, cloudLayer: { ...prior, skyTexture: next.skyTexture, texture: next.texture } },
      });
    } else if (saved) entities.push(saved);
    else if (sky?.texture === next.skyTexture) entities.push(layer);
  }
  const podiumFinishes = readFacadeFinishes('financial-district-podiums');
  const facadeFinishes = ['district-skylight/survey', 'financial-facade-exposure', 'waterfront-facade-daylight', 'sands-daylight/survey', 'sands-daylight/garden-balconies', 'sands-daylight/skypark-coping', 'financial-skyline-tones', 'waterfront-daylight-contrast', 'bayfront-daylight-materials', 'west-bay-daylight-atlas'].map(readFacadeFinishes);
  const waterfrontShade = readFacadeFinishes('west-waterfront-shade');
  const financialGlass = readFacadeFinishes('financial-glass-tints');
  facadeFinishes.push(podiumFinishes, waterfrontShade, financialGlass,
    readFacadeFinishes('financial-centre-waterfront-daylight'), readFacadeFinishes('financial-centre-glass-coatings'),
    readFacadeFinishes('north-shore-glazing'), readFacadeFinishes('raffles-place-side-walls'));
  const capture: { sky: unknown; compatibleSkies?: unknown[]; buildings: { entityId: string; source: string; output: string }[] } = JSON.parse(
    readFileSync(new URL('../references/west-waterfront-reflections/capture.json', import.meta.url), 'utf8'),
  );
  const reflections = new Map(capture.buildings.map(row => {
    const finish = waterfrontShade.get(row.entityId);
    // The new albedo keeps the captured reflection atlas and its sky/pose constraints.
    const output = finish?.source === row.output ? finish.output : row.output;
    return [row.entityId, { ...row, output, capturedAsset: row.output }] as const;
  }));
  const sceneSky = (environment?.props?.environment as { sky?: unknown } | undefined)?.sky;
  const useCapturedSky = [capture.sky, ...(capture.compatibleSkies ?? [])].some(sky => isDeepStrictEqual(sky, sceneSky));
  const savedReflections = new Map(base.entities
    .filter(entity => reflections.has(entity.entityId))
    .map(entity => [entity.entityId, entity]));
  const savedFinishAssets = new Map(base.entities
    .filter(entity => podiumFinishes.has(entity.entityId) || waterfrontShade.has(entity.entityId) || financialGlass.has(entity.entityId))
    .map(entity => [entity.entityId, entity.assetHash]));
  if (environment && surroundings) {
    const saved = base.entities.find(entity => entity.entityId === 'bay.southern-coastal-relief');
    const terrain = riverValleyRelief(saved);
    entities.push(terrain.entity);
    if (terrain.parks && config.quay) placeParkModels(entities, base.entities, environment);
  }
  if (surroundings) {
    const existing = base.entities.find(entity => entity.entityId === 'bay.distant-district-heights');
    entities.push(existing ?? JSON.parse(readFileSync(new URL('./distant-district-heights.json', import.meta.url), 'utf8')));
  }
  return {
    message: config.message,
    ops: [
      ...entities.map((entity) => {
        const placed = entity;
        const reflection = config.quay ? reflections.get(entity.entityId) : undefined;
        const saved = reflection && savedReflections.get(entity.entityId);
        if (saved) entity = saved;
        let assetHash = entity.assetHash;
        if (config.quay && assetHash) {
          assetHash = saved?.assetHash ?? savedFinishAssets.get(entity.entityId) ?? assetHash;
          for (const finishes of facadeFinishes) {
            const finish = finishes.get(entity.entityId);
            if (finish && (finish.source === assetHash || finish.previousOutputs?.includes(assetHash))) {
              assetHash = finish.output;
            }
          }
        }
        if (reflection) {
          const compatible = useCapturedSky && isDeepStrictEqual(entity.material, placed.material) &&
            isDeepStrictEqual(entity.transform, placed.transform) && entity.bounds.min.every((n, i) => Math.abs(n - placed.bounds.min[i]!) < 1e-6) &&
            entity.bounds.max.every((n, i) => Math.abs(n - placed.bounds.max[i]!) < 1e-6);
          if (assetHash === reflection.source && compatible) assetHash = reflection.output;
          if (assetHash === reflection.output && !compatible) assetHash = reflection.source;
          const occlusion = entity.props?.modelOcclusion as { sourceAsset?: string } | undefined;
          if (occlusion?.sourceAsset && ([reflection.source, reflection.capturedAsset, reflection.output].includes(occlusion.sourceAsset)) &&
              (assetHash === reflection.source || assetHash === reflection.output)) {
            entity = { ...entity, props: { ...entity.props, modelOcclusion: { ...occlusion, sourceAsset: assetHash } } };
          }
        }
        const reflectors = config.quay && skyReflectionMaterials[entity.entityId];
        const scans = config.quay && groundScanMaterials[entity.entityId];
        const pavers = config.quay && pavedSurfaces[entity.entityId];
        return kit.placeEntity({
          ...entity,
          ...(assetHash && { assetHash }),
          props: {
            ...entity.props,
            background: true,
            ...(overview && entity.entityId === overview.entityId && {
              landmark: savedLandmark ?? entity.props?.landmark ?? overview.landmark,
            }),
            ...(scans && { groundScanMaterials: scans }),
            ...(config.quay && localSunMaterials[entity.entityId] && { localSunMaterials: localSunMaterials[entity.entityId] }),
            ...(reflectors && { skyReflectionMaterials: reflectors }),
            ...(pavers && { pavingCourseAtlas: pavers }),
          },
        });
      }),
    ],
  };
}
