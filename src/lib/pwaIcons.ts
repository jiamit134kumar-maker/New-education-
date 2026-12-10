/**
 * Built-In Flagship HD Vector & Offscreen Canvas App Icons (Option A — Zero Upload, 100% Offline)
 * - Student App Icon: Obsidian-Navy (#0B0D12) + 3D-lit Royal-Blue & Cyan glowing open book
 *   transforming upward into a radiant Golden Diamond Spark of Knowledge. Zero text.
 * - Admin App Icon: Matching Obsidian-Navy (#0B0D12) + 3D-lit Metallic Gold & Electric-Indigo
 *   protective shield containing a minimalist crown & glowing control star. Zero text.
 * - Both icons strictly respect Android Adaptive Maskable Icon safe-zone (content inside inner 72% circle).
 */

export type PwaIconMode = 'student' | 'admin';

export const STUDENT_APP_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <radialGradient id="stuBg" cx="50%" cy="42%" r="65%">
      <stop offset="0%" stop-color="#141C2E"/>
      <stop offset="58%" stop-color="#0D111A"/>
      <stop offset="100%" stop-color="#0B0D12"/>
    </radialGradient>
    <radialGradient id="stuAura" cx="50%" cy="36%" r="36%">
      <stop offset="0%" stop-color="#38BDF8" stop-opacity="0.34"/>
      <stop offset="55%" stop-color="#2563EB" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="#0B0D12" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="bookLeft" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#38BDF8"/>
      <stop offset="55%" stop-color="#2563EB"/>
      <stop offset="100%" stop-color="#1D4ED8"/>
    </linearGradient>
    <linearGradient id="bookRight" x1="100%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#60A5FA"/>
      <stop offset="55%" stop-color="#2563EB"/>
      <stop offset="100%" stop-color="#1E40AF"/>
    </linearGradient>
    <linearGradient id="bookPage" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#E0F2FE"/>
      <stop offset="100%" stop-color="#7DD3FC"/>
    </linearGradient>
    <linearGradient id="goldSpark" x1="50%" y1="0%" x2="50%" y2="100%">
      <stop offset="0%" stop-color="#FEF3C7"/>
      <stop offset="45%" stop-color="#FBBF24"/>
      <stop offset="100%" stop-color="#D97706"/>
    </linearGradient>
    <linearGradient id="beamUp" x1="50%" y1="100%" x2="50%" y2="0%">
      <stop offset="0%" stop-color="#38BDF8" stop-opacity="0.45"/>
      <stop offset="55%" stop-color="#FBBF24" stop-opacity="0.24"/>
      <stop offset="100%" stop-color="#FEF3C7" stop-opacity="0"/>
    </linearGradient>
  </defs>

  <!-- Full-bleed dark obsidian background for maskable icons -->
  <rect width="512" height="512" fill="url(#stuBg)"/>
  <circle cx="256" cy="240" r="196" fill="url(#stuAura)"/>

  <!-- Content strictly inside inner 72% safe circle (x: 84..428, y: 84..428) -->
  <!-- Soft upward transformation glow from book spine to diamond spark -->
  <path d="M190 278 L256 138 L322 278 Z" fill="url(#beamUp)"/>

  <!-- 3D Book Base Shadow Rim -->
  <path d="M126 322 C164 300 218 302 256 328 C294 302 348 300 386 322 L374 342 C338 324 290 326 256 350 C222 326 174 324 138 342 Z" fill="#0F172A" opacity="0.88"/>

  <!-- Left Wing of 3D Open Book -->
  <path d="M122 238 C166 220 218 232 252 264 L252 338 C216 308 164 300 122 316 Z" fill="url(#bookLeft)"/>
  <!-- Left Inner Glowing Page Layer -->
  <path d="M138 224 C178 210 222 224 252 254 L252 320 C220 292 178 282 138 296 Z" fill="url(#bookPage)" opacity="0.92"/>
  <path d="M156 244 C186 236 218 245 238 262" fill="none" stroke="#2563EB" stroke-width="5" stroke-linecap="round" opacity="0.45"/>
  <path d="M156 268 C186 260 218 268 238 284" fill="none" stroke="#2563EB" stroke-width="5" stroke-linecap="round" opacity="0.35"/>

  <!-- Right Wing of 3D Open Book -->
  <path d="M390 238 C346 220 294 232 260 264 L260 338 C296 308 348 300 390 316 Z" fill="url(#bookRight)"/>
  <!-- Right Inner Glowing Page Layer -->
  <path d="M374 224 C334 210 290 224 260 254 L260 320 C292 292 334 282 374 296 Z" fill="url(#bookPage)" opacity="0.96"/>
  <path d="M356 244 C326 236 294 245 274 262" fill="none" stroke="#1D4ED8" stroke-width="5" stroke-linecap="round" opacity="0.45"/>
  <path d="M356 268 C326 260 294 268 274 284" fill="none" stroke="#1D4ED8" stroke-width="5" stroke-linecap="round" opacity="0.35"/>

  <!-- Center Spine Crest -->
  <rect x="250" y="254" width="12" height="88" rx="6" fill="#38BDF8"/>

  <!-- Radiant Golden Diamond Spark of Knowledge rising from the Book -->
  <path d="M256 108 C264 152 280 168 324 176 C280 184 264 200 256 244 C248 200 232 184 188 176 C232 168 248 152 256 108 Z" fill="url(#goldSpark)"/>
  <!-- Inner White-Gold Facet Highlight -->
  <path d="M256 134 C260 158 270 168 294 176 C270 184 260 194 256 218 C252 194 242 184 218 176 C242 168 252 158 256 134 Z" fill="#FFFBEB" opacity="0.88"/>

  <!-- Subtle Floating Knowledge Glints (inside safe zone) -->
  <circle cx="176" cy="158" r="6" fill="#38BDF8" opacity="0.85"/>
  <circle cx="338" cy="154" r="5" fill="#FDE68A" opacity="0.9"/>
  <circle cx="348" cy="198" r="3.5" fill="#7DD3FC" opacity="0.75"/>
</svg>`;

export const ADMIN_APP_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <radialGradient id="admBg" cx="50%" cy="40%" r="65%">
      <stop offset="0%" stop-color="#19162D"/>
      <stop offset="58%" stop-color="#0E0F19"/>
      <stop offset="100%" stop-color="#0B0D12"/>
    </radialGradient>
    <radialGradient id="admAura" cx="50%" cy="46%" r="38%">
      <stop offset="0%" stop-color="#6366F1" stop-opacity="0.34"/>
      <stop offset="55%" stop-color="#F59E0B" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="#0B0D12" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="shieldRim" x1="15%" y1="0%" x2="85%" y2="100%">
      <stop offset="0%" stop-color="#FEF08A"/>
      <stop offset="38%" stop-color="#F59E0B"/>
      <stop offset="75%" stop-color="#B45309"/>
      <stop offset="100%" stop-color="#FDE047"/>
    </linearGradient>
    <linearGradient id="shieldCore" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#4F46E5"/>
      <stop offset="55%" stop-color="#312E81"/>
      <stop offset="100%" stop-color="#1E1B4B"/>
    </linearGradient>
    <linearGradient id="shieldSheen" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#818CF8" stop-opacity="0.38"/>
      <stop offset="100%" stop-color="#312E81" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="crownGold" x1="50%" y1="0%" x2="50%" y2="100%">
      <stop offset="0%" stop-color="#FFFBEB"/>
      <stop offset="45%" stop-color="#FBBF24"/>
      <stop offset="100%" stop-color="#D97706"/>
    </linearGradient>
  </defs>

  <!-- Full-bleed dark obsidian background for maskable icons -->
  <rect width="512" height="512" fill="url(#admBg)"/>
  <circle cx="256" cy="248" r="196" fill="url(#admAura)"/>

  <!-- Content strictly inside inner 72% safe circle (x: 112..400, y: 100..412) -->
  <!-- Outer 3D Metallic Gold Shield Rim -->
  <path d="M256 104 L384 152 L384 248 C384 328 326 382 256 410 C186 382 128 328 128 248 L128 152 Z" fill="url(#shieldRim)"/>

  <!-- Inner Electric-Indigo Armored Core -->
  <path d="M256 122 L366 164 L366 246 C366 316 316 364 256 390 C196 364 146 316 146 246 L146 164 Z" fill="url(#shieldCore)"/>

  <!-- 3D Left-Facet Bevel Lighting -->
  <path d="M256 122 L256 390 C196 364 146 316 146 246 L146 164 Z" fill="url(#shieldSheen)"/>

  <!-- Inner Gold Hairline Accent -->
  <path d="M256 138 L352 174 L352 246 C352 306 308 349 256 373 C204 349 160 306 160 246 L160 174 Z" fill="none" stroke="#FDE68A" stroke-width="3" opacity="0.4"/>

  <!-- Minimalist Sovereign Crown -->
  <path d="M188 238 L200 184 L232 212 L256 172 L280 212 L312 184 L324 238 Z" fill="url(#crownGold)"/>
  <rect x="190" y="246" width="132" height="14" rx="7" fill="url(#crownGold)"/>
  <circle cx="200" cy="176" r="7" fill="#FEF3C7"/>
  <circle cx="256" cy="162" r="8.5" fill="#FFFBEB"/>
  <circle cx="312" cy="176" r="7" fill="#FEF3C7"/>

  <!-- Glowing Control Star beneath Crown -->
  <path d="M256 274 C261 296 270 305 292 310 C270 315 261 324 256 346 C251 324 242 315 220 310 C242 305 251 296 256 274 Z" fill="#A5B4FC"/>
  <circle cx="256" cy="310" r="8" fill="#FFFFFF"/>
</svg>`;

const pngCache = new Map<string, string>();
const pngPending = new Map<string, Promise<string>>();

export function getAppIconSvg(type: PwaIconMode): string {
  return type === 'admin' ? ADMIN_APP_ICON_SVG : STUDENT_APP_ICON_SVG;
}

export function getAppIconSvgDataUrl(type: PwaIconMode): string {
  const svg = getAppIconSvg(type);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function getStaticIconPath(type: PwaIconMode): string {
  return type === 'admin' ? '/icon-admin.svg' : '/icon-student.svg';
}

/**
 * Renders the flagship vector Student/Admin icon onto an offscreen HTML5 Canvas
 * and returns a crisp raster `image/png` Data URL (180 / 192 / 512 px) so Android Chrome
 * and iOS Safari ALWAYS show our custom HD logo on the Home Screen.
 */
export async function renderIconToPngDataUrl(
  type: PwaIconMode,
  size: 180 | 192 | 512
): Promise<string> {
  const cacheKey = `${type}_${size}`;
  const cached = pngCache.get(cacheKey);
  if (cached) return cached;

  const existingPromise = pngPending.get(cacheKey);
  if (existingPromise) return existingPromise;

  const task = new Promise<string>((resolve) => {
    if (typeof document === 'undefined' || typeof Image === 'undefined') {
      resolve(getAppIconSvgDataUrl(type));
      return;
    }

    const svgDataUrl = getAppIconSvgDataUrl(type);
    const img = new Image();
    img.decoding = 'async';

    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(svgDataUrl);
          return;
        }
        ctx.fillStyle = '#0B0D12';
        ctx.fillRect(0, 0, size, size);
        ctx.drawImage(img, 0, 0, size, size);
        const pngUrl = canvas.toDataURL('image/png');
        if (pngUrl && pngUrl.startsWith('data:image/png')) {
          pngCache.set(cacheKey, pngUrl);
          resolve(pngUrl);
          return;
        }
      } catch {
        // Fallback to SVG data URL if canvas is blocked
      }
      resolve(svgDataUrl);
    };

    img.onerror = () => {
      resolve(svgDataUrl);
    };

    img.src = svgDataUrl;
  }).finally(() => {
    pngPending.delete(cacheKey);
  });

  pngPending.set(cacheKey, task);
  return task;
}
