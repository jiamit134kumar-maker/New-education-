import { offlineDb } from './offlineDb';

/**
 * Free Iconify HD Vector Cache (200,000+ vectors via https://api.iconify.design/{prefix}/{name}.svg)
 * - Fetches each SVG icon ONCE, sanitizes safely, caches in memory AND IndexedDB (`iconify_svg_cache`)
 *   so subsequent plays and offline reads render at 0ms with zero network requests!
 * - Auto-resolves smart Science, Biology, Physics, Chemistry, Geography, SST & Hindi keywords to
 *   crisp Iconify vectors whenever a blueprint node omits `iconifyIcon`.
 */

const memoryIconSvgMap = new Map<string, string>();
const inflightIconFetches = new Map<string, Promise<string | null>>();

const KEYWORD_TO_ICONIFY: Array<{ pattern: RegExp; icon: string }> = [
  // Science / Biology / Physics / Chemistry
  { pattern: /सूर्य|प्रकाश|sun|light|solar|photosynth|प्रकाश संश्लेषण/i, icon: 'twemoji:sun' },
  { pattern: /पत्ती|पौध|क्लोरोफिल|leaf|plant|chlorophyll|पादप|वनस्पति/i, icon: 'twemoji:leaf-fluttering-in-wind' },
  { pattern: /जल|पानी|वर्षा|वाष्प|water|rain|cloud|h2o|नदी|समुद्र/i, icon: 'twemoji:droplet' },
  { pattern: /बादल|संघनन|condens|cloud/i, icon: 'twemoji:cloud' },
  { pattern: /ऑक्सीजन|वायु|गैस|श्वसन|oxygen|air|co2|respir|फेफड़|lung/i, icon: 'twemoji:wind-face' },
  { pattern: /हृदय|रक्त|heart|blood|circul|धमनी|शिरा/i, icon: 'twemoji:anatomical-heart' },
  { pattern: /मस्तिष्क|तंत्रिका|brain|neuron|nervous/i, icon: 'twemoji:brain' },
  { pattern: /कोशिका|डीएनए|जीन|cell|dna|gene|micro|सूक्ष्म/i, icon: 'twemoji:dna' },
  { pattern: /पाचन|आमाशय|भोजन|digest|stomach|food|ग्लूकोज़|glucose/i, icon: 'twemoji:green-apple' },
  { pattern: /परमाणु|इलेक्ट्रॉन|प्रोटॉन|atom|electron|nucleus|रसायन|chem|अम्ल|acid/i, icon: 'twemoji:atom-symbol' },
  { pattern: /प्रयोग|परखनली|experiment|lab|reaction|अभिक्रिया/i, icon: 'twemoji:test-tube' },
  { pattern: /विद्युत|धारा|बैटरी|चुंबक|electric|current|motor|circuit|battery|magnet/i, icon: 'twemoji:high-voltage' },
  { pattern: /चुंबक|magnet/i, icon: 'twemoji:magnet' },
  { pattern: /बल्ब|ऊर्जा|energy|bulb|power|उष्मा|heat/i, icon: 'twemoji:light-bulb' },
  { pattern: /ताप|ऊष्मा|आग|fire|temp|heat|थर्मो/i, icon: 'twemoji:fire' },
  { pattern: /पृथ्वी|भूगोल|मिट्टी|earth|globe|world|soil|ग्रह|planet/i, icon: 'twemoji:globe-showing-asia-australia' },
  { pattern: /पर्वत|ज्वालामुखी|mountain|volcano|चट्टान|rock/i, icon: 'twemoji:mountain' },
  // SST / History / Civics / Economics
  { pattern: /संविधान|कानून|न्याय|court|law|constitution|संसद|parliament|सरकार|govt/i, icon: 'twemoji:classical-building' },
  { pattern: /इतिहास|क्रांति|विद्रोह|स्वतंत्रता|युद्ध|history|revolt|1857|आंदोलन|freedom/i, icon: 'twemoji:scroll' },
  { pattern: /अर्थव्यवस्था|मुद्रा|बैंक|व्यापार|money|bank|trade|economy|कृषि/i, icon: 'twemoji:bank' },
  { pattern: /किताब|अध्याय|व्याकरण|साहित्य|book|grammar|भाषा|समास|संधि/i, icon: 'twemoji:open-book' },
  // Maths / Geometry
  { pattern: /त्रिभुज|हीरोन|triangle|heron|कोण|angle/i, icon: 'mdi:triangle-outline' },
  { pattern: /वृत्त|circle|त्रिज्या|radius/i, icon: 'mdi:circle-outline' },
  { pattern: /सूत्र|formula|समीकरण|equation|गणित|math/i, icon: 'mdi:function-variant' },
];

export function isValidIconifyName(name?: string | null): boolean {
  if (!name || typeof name !== 'string') return false;
  return /^[a-z0-9-]+:[a-z0-9-]+$/i.test(name.trim());
}

export function resolveIconifyIconForNode(
  explicitIcon?: string | null,
  label?: string,
  sublabel?: string
): string | null {
  if (isValidIconifyName(explicitIcon)) {
    return explicitIcon!.trim().toLowerCase();
  }
  const combined = `${label || ''} ${sublabel || ''}`.trim();
  if (!combined) return null;
  for (const rule of KEYWORD_TO_ICONIFY) {
    if (rule.pattern.test(combined)) {
      return rule.icon;
    }
  }
  return null;
}

/**
 * Strips any script/foreignObject/event-handler tags from fetched Iconify SVG
 * and returns a clean, safe inner-SVG or data-URI suitable for inline `<image>` rendering.
 */
function sanitizeIconifySvgToDataUri(rawSvg: string): string | null {
  if (!rawSvg || !rawSvg.includes('<svg')) return null;
  const cleaned = rawSvg
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '')
    .trim();
  if (!cleaned.startsWith('<svg')) return null;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cleaned)}`;
}

export function getCachedIconifyDataUriSync(iconName: string | null | undefined): string | null {
  if (!isValidIconifyName(iconName)) return null;
  return memoryIconSvgMap.get(iconName!.trim().toLowerCase()) || null;
}

/**
 * Fetches an Iconify HD vector icon once, caches in IndexedDB (`iconify_svg_cache`)
 * and in-memory map for 0ms instant rendering on subsequent opens & offline viewing.
 */
export async function prefetchIconifyIcon(iconName: string): Promise<string | null> {
  if (!isValidIconifyName(iconName)) return null;
  const key = iconName.trim().toLowerCase();

  const inMem = memoryIconSvgMap.get(key);
  if (inMem) return inMem;

  const existingFetch = inflightIconFetches.get(key);
  if (existingFetch) return existingFetch;

  const promise = (async () => {
    try {
      // 1. Try IndexedDB first (0 network requests!)
      const cached = await offlineDb.getCachedIconifySvg(key);
      if (cached?.dataUri) {
        memoryIconSvgMap.set(key, cached.dataUri);
        return cached.dataUri;
      }

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        return null;
      }

      // 2. Fetch from free Iconify CDN
      const [prefix, name] = key.split(':');
      const url = `https://api.iconify.design/${encodeURIComponent(prefix)}/${encodeURIComponent(name)}.svg?width=64&height=64`;
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 6000);
      let resp: Response;
      try {
        resp = await fetch(url, { signal: controller.signal });
      } finally {
        window.clearTimeout(timer);
      }
      if (!resp.ok) return null;
      const svgText = await resp.text();
      const dataUri = sanitizeIconifySvgToDataUri(svgText);
      if (!dataUri) return null;

      memoryIconSvgMap.set(key, dataUri);
      await offlineDb.saveCachedIconifySvg(key, dataUri);
      return dataUri;
    } catch {
      return null;
    } finally {
      inflightIconFetches.delete(key);
    }
  })();

  inflightIconFetches.set(key, promise);
  return promise;
}
