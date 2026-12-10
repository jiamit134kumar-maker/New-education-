export interface ExtractedUrlMetadata {
  url: string;
  isYouTube: boolean;
  videoId?: string;
  title?: string;
  channelName?: string;
  canonicalUrl: string;
}

const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

/**
 * Extracts a clean 11-character YouTube videoId from any YouTube URL format:
 * - https://www.youtube.com/live/{id}?si=...
 * - https://www.youtube.com/watch?v={id}&t=...
 * - https://youtu.be/{id}?si=...
 * - https://www.youtube.com/shorts/{id}
 * - https://m.youtube.com/embed/{id}
 */
export function extractYouTubeVideoId(rawUrl: string): string | null {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
    const pathParts = parsed.pathname.split('/').filter(Boolean);

    if (host === 'youtu.be') {
      const candidate = pathParts[0] || '';
      return YOUTUBE_ID_REGEX.test(candidate) ? candidate : null;
    }

    if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
      const vParam = parsed.searchParams.get('v') || '';
      if (YOUTUBE_ID_REGEX.test(vParam)) return vParam;

      if (
        pathParts.length >= 2 &&
        ['live', 'shorts', 'embed', 'v'].includes(pathParts[0].toLowerCase())
      ) {
        const candidate = pathParts[1] || '';
        return YOUTUBE_ID_REGEX.test(candidate) ? candidate : null;
      }
    }
  } catch {
    // Fallback regex for raw strings
    const m = trimmed.match(
      /(?:youtu\.be\/|youtube\.com\/(?:watch\?.*?v=|live\/|shorts\/|embed\/))([a-zA-Z0-9_-]{11})/i
    );
    if (m && YOUTUBE_ID_REGEX.test(m[1])) return m[1];
  }
  return null;
}

/**
 * Fetches real public YouTube Video Title & Channel Name using CORS-friendly `noembed.com`
 * with fallback to official YouTube oEmbed. Never throws.
 */
export async function extractUrlMetadata(rawUrl: string): Promise<ExtractedUrlMetadata> {
  const trimmed = (rawUrl || '').trim();
  const videoId = extractYouTubeVideoId(trimmed);

  if (!videoId) {
    return {
      url: trimmed,
      isYouTube: false,
      canonicalUrl: trimmed,
    };
  }

  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;

  const fetchJsonWithTimeout = async (endpoint: string): Promise<{ title?: string; author_name?: string } | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);
    try {
      const resp = await fetch(endpoint, { signal: controller.signal });
      if (!resp.ok) return null;
      const data = (await resp.json().catch(() => null)) as {
        title?: string;
        author_name?: string;
        error?: string;
      } | null;
      if (!data || data.error || !data.title) return null;
      return {
        title: String(data.title).trim(),
        author_name: typeof data.author_name === 'string' ? data.author_name.trim() : undefined,
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  // 1. Primary: CORS-friendly noembed.com
  let meta = await fetchJsonWithTimeout(
    `https://noembed.com/embed?url=${encodeURIComponent(canonicalUrl)}`
  );

  // 2. Fallback: official YouTube oEmbed
  if (!meta) {
    meta = await fetchJsonWithTimeout(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`
    );
  }

  return {
    url: trimmed,
    isYouTube: true,
    videoId,
    title: meta?.title || undefined,
    channelName: meta?.author_name || undefined,
    canonicalUrl,
  };
}

/**
 * Formats extracted YouTube lecture metadata into a Deep Classroom Lecture Research brief
 * so Stage 1 (Groq Compound / Gemini) reconstructs the full chapter/topic instead of a stub.
 */
export function formatLectureContextForPrompt(meta: ExtractedUrlMetadata): string {
  if (!meta.isYouTube || !meta.title) return '';
  const channelPart = meta.channelName ? ` by '${meta.channelName}'` : '';
  return [
    `YouTube Video Title: ${meta.title}`,
    meta.channelName ? `Channel: ${meta.channelName}` : '',
    `Canonical URL: ${meta.canonicalUrl}`,
    `DEEP LECTURE RESEARCH INSTRUCTION: This is a full-length classroom lecture titled '${meta.title}'${channelPart}. Deeply research and reconstruct the COMPLETE chapter/topic taught in this lecture according to Bihar Board / NCERT syllabus: every core concept, all definitions, all formulas, important theorems/rules, 3-4 step-by-step solved numerical/board-exam examples, and 1-2 rich interactive 2.5D animated SVG diagrams.`,
  ]
    .filter(Boolean)
    .join('\n');
}
