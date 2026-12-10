import { get, ref, remove, runTransaction, update } from 'firebase/database';
import { CLOUDINARY_CONFIG, HAS_RTDB, IS_DEMO_MODE } from '../config';
import type { CloudinaryCleanItem, CloudinaryUsageStats } from '../types';
import { realtimeDb } from './firebase';
import { getActiveWriteFirebase } from './firebaseManager';
import { offlineDb } from './offlineDb';

const CLOUDINARY_USAGE_LOCAL_KEY = 'sankalp_cloudinary_usage_v1';
const DEMO_STORE_KEY = 'sankalp_demo_state_v1';

// Dynamic runtime Cloudinary config (updated from app_routing/public_runtime or System & API Switch/Save)
let activeCloudName = CLOUDINARY_CONFIG.cloudName || '';
let activeUploadPreset = CLOUDINARY_CONFIG.uploadPreset || '';

export function setActiveCloudinaryConfig(cloudName: string, uploadPreset: string): void {
  activeCloudName = (cloudName || '').trim();
  activeUploadPreset = (uploadPreset || '').trim();
}

export function getActiveCloudinaryConfig(): { cloudName: string; uploadPreset: string } {
  return {
    cloudName: activeCloudName,
    uploadPreset: activeUploadPreset,
  };
}

export function isCloudinaryConfigured(): boolean {
  return (
    Boolean(activeCloudName) &&
    Boolean(activeUploadPreset) &&
    !activeCloudName.startsWith('YOUR_')
  );
}

export interface CompressedImageResult {
  blob: Blob;
  base64: string;
  mimeType: string;
  width: number;
  height: number;
}

/**
 * Compresses any picked/captured image via HTML5 Canvas to target HD size (~150-200 KB).
 */
export async function compressImageFile(
  file: File | Blob,
  maxWidth = 1280,
  quality = 0.78
): Promise<CompressedImageResult> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Failed to decode image'));
      image.src = objectUrl;
    });

    let targetW = img.naturalWidth || img.width;
    let targetH = img.naturalHeight || img.height;

    if (targetW > maxWidth) {
      const ratio = maxWidth / targetW;
      targetW = maxWidth;
      targetH = Math.round(targetH * ratio);
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas context unavailable');

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    // Iteratively adjust quality if still > 220 KB
    let currentQuality = quality;
    let blob: Blob = await canvasToBlob(canvas, currentQuality);
    while (blob.size > 220 * 1024 && currentQuality > 0.45) {
      currentQuality -= 0.1;
      blob = await canvasToBlob(canvas, currentQuality);
    }

    const base64 = canvas.toDataURL('image/jpeg', currentQuality);
    return {
      blob,
      base64,
      mimeType: 'image/jpeg',
      width: targetW,
      height: targetH,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  quality: number,
  mimeType: 'image/jpeg' | 'image/webp' = 'image/jpeg'
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error('Image compression failed'));
      },
      mimeType,
      quality
    );
  });
}

/**
 * Center-crops and compresses a profile avatar to 400x400 square HD WebP (~40-60 KB)
 * with graceful JPEG fallback if WebP encoding is unavailable.
 */
export async function compressSquareAvatarWebP(
  file: File | Blob,
  size = 400,
  quality = 0.82
): Promise<CompressedImageResult> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Failed to decode selected photo'));
      image.src = objectUrl;
    });

    const natW = img.naturalWidth || img.width || size;
    const natH = img.naturalHeight || img.height || size;
    const side = Math.min(natW, natH);
    const sx = Math.max(0, Math.round((natW - side) / 2));
    const sy = Math.max(0, Math.round((natH - side) / 2));

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas context unavailable');

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);

    let targetMime: 'image/webp' | 'image/jpeg' = 'image/webp';
    let currentQuality = quality;
    let blob: Blob;
    try {
      blob = await canvasToBlob(canvas, currentQuality, 'image/webp');
      if (blob.type !== 'image/webp') {
        targetMime = 'image/jpeg';
        blob = await canvasToBlob(canvas, currentQuality, 'image/jpeg');
      }
    } catch {
      targetMime = 'image/jpeg';
      blob = await canvasToBlob(canvas, currentQuality, 'image/jpeg');
    }

    // Target crisp ~40-60 KB avatar size
    while (blob.size > 68 * 1024 && currentQuality > 0.45) {
      currentQuality -= 0.08;
      blob = await canvasToBlob(canvas, currentQuality, targetMime);
    }

    const base64 = canvas.toDataURL(targetMime, currentQuality);
    return {
      blob,
      base64,
      mimeType: targetMime,
      width: size,
      height: size,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export interface CloudinaryUploadResponse {
  secure_url: string;
  public_id: string;
}

// =========================================================================
// LIVE CLOUDINARY STORAGE & BANDWIDTH TRACKER (RTDB system_usage/cloudinary)
// =========================================================================
function readLocalCloudinaryUsage(): CloudinaryUsageStats {
  try {
    const raw = localStorage.getItem(CLOUDINARY_USAGE_LOCAL_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CloudinaryUsageStats>;
      return {
        storage_bytes: Math.max(0, Number(parsed.storage_bytes) || 0),
        bandwidth_bytes: Math.max(0, Number(parsed.bandwidth_bytes) || 0),
        updated_at: Number(parsed.updated_at) || Date.now(),
      };
    }
  } catch {
    // ignore
  }
  return { storage_bytes: 0, bandwidth_bytes: 0, updated_at: Date.now() };
}

function writeLocalCloudinaryUsage(stats: CloudinaryUsageStats): void {
  try {
    localStorage.setItem(CLOUDINARY_USAGE_LOCAL_KEY, JSON.stringify(stats));
  } catch {
    // ignore
  }
}

export async function getCloudinaryUsageStats(): Promise<CloudinaryUsageStats> {
  const active = getActiveWriteFirebase();
  const targetRtdb = active.rtdb || realtimeDb;

  if (IS_DEMO_MODE || !HAS_RTDB || !targetRtdb) {
    return readLocalCloudinaryUsage();
  }

  try {
    const snap = await get(ref(targetRtdb, 'system_usage/cloudinary'));
    if (snap.exists()) {
      const val = snap.val() as Partial<CloudinaryUsageStats>;
      const stats: CloudinaryUsageStats = {
        storage_bytes: Math.max(0, Number(val.storage_bytes) || 0),
        bandwidth_bytes: Math.max(0, Number(val.bandwidth_bytes) || 0),
        updated_at: Number(val.updated_at) || Date.now(),
      };
      writeLocalCloudinaryUsage(stats);
      return stats;
    }
  } catch {
    // fallback
  }
  return readLocalCloudinaryUsage();
}

export async function trackCloudinaryUsage(
  storageDeltaBytes: number,
  bandwidthDeltaBytes = 0
): Promise<void> {
  const local = readLocalCloudinaryUsage();
  const nextLocal: CloudinaryUsageStats = {
    storage_bytes: Math.max(0, Math.round(local.storage_bytes + storageDeltaBytes)),
    bandwidth_bytes: Math.max(0, Math.round(local.bandwidth_bytes + bandwidthDeltaBytes)),
    updated_at: Date.now(),
  };
  writeLocalCloudinaryUsage(nextLocal);

  const active = getActiveWriteFirebase();
  const targetRtdb = active.rtdb || realtimeDb;
  if (IS_DEMO_MODE || !HAS_RTDB || !targetRtdb) return;

  try {
    await runTransaction(
      ref(targetRtdb, 'system_usage/cloudinary'),
      (current: Partial<CloudinaryUsageStats> | null) => {
        const prevStorage = Math.max(0, Number(current?.storage_bytes) || 0);
        const prevBandwidth = Math.max(0, Number(current?.bandwidth_bytes) || 0);
        return {
          storage_bytes: Math.max(0, Math.round(prevStorage + storageDeltaBytes)),
          bandwidth_bytes: Math.max(0, Math.round(prevBandwidth + bandwidthDeltaBytes)),
          updated_at: Date.now(),
        };
      }
    );
  } catch {
    // non-fatal
  }
}

export async function trackCloudinaryBandwidth(estimatedBytes: number): Promise<void> {
  if (estimatedBytes <= 0) return;
  await trackCloudinaryUsage(0, estimatedBytes);
}

/**
 * Uploads compressed image blob to the currently active Cloudinary unsigned preset
 * with smooth live progress events & automatic storage/bandwidth byte tracking.
 * Multi-Cloudinary Continuity: always returns FULL secure_url so older images from
 * previous accounts remain 100% accessible forever.
 */
export function uploadImageToCloudinary(
  blob: Blob,
  onProgress: (percent: number) => void
): Promise<CloudinaryUploadResponse> {
  if (!isCloudinaryConfigured()) {
    // Realistic progressive local upload simulation for Demo Mode / unconfigured Cloudinary
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Failed to read local image'));
      reader.onload = () => {
        const dataUrl = String(reader.result || '');
        let pct = 12;
        onProgress(pct);
        const timer = window.setInterval(() => {
          pct = Math.min(96, pct + Math.floor(18 + Math.random() * 18));
          onProgress(pct);
          if (pct >= 96) {
            window.clearInterval(timer);
            window.setTimeout(() => {
              onProgress(100);
              void trackCloudinaryUsage(blob.size, Math.round(blob.size * 2));
              resolve({
                secure_url: dataUrl,
                public_id: `demo_${Date.now()}`,
              });
            }, 140);
          }
        }, 160);
      };
      reader.readAsDataURL(blob);
    });
  }

  const targetCloud = activeCloudName;
  const targetPreset = activeUploadPreset;

  return new Promise((resolve, reject) => {
    const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(targetCloud)}/image/upload`;
    const formData = new FormData();
    const ext = blob.type === 'image/webp' ? 'webp' : 'jpg';
    formData.append('file', blob, `media_${Date.now()}.${ext}`);
    formData.append('upload_preset', targetPreset);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', endpoint, true);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        const pct = Math.min(99, Math.round((event.loaded / event.total) * 100));
        onProgress(pct);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const data = JSON.parse(xhr.responseText) as CloudinaryUploadResponse;
          onProgress(100);
          void trackCloudinaryUsage(blob.size, Math.round(blob.size * 2));
          resolve({
            secure_url: data.secure_url,
            public_id: data.public_id,
          });
        } catch {
          reject(new Error('Invalid Cloudinary response'));
        }
      } else {
        reject(new Error(`Upload failed (${xhr.status})`));
      }
    };

    xhr.onerror = () => reject(new Error('Network error while uploading image'));
    xhr.send(formData);
  });
}

const DIAGRAM_AUDIO_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Uploads compressed Admin-Once Studio Voice audio blob to Cloudinary (`/video/upload`,
 * which is Cloudinary's endpoint for audio & video assets) and registers metadata in RTDB
 * for 30-day automatic lifecycle cleanup.
 */
export async function uploadAudioToCloudinary(
  blob: Blob,
  onProgress?: (percent: number) => void
): Promise<CloudinaryUploadResponse> {
  const ext = blob.type.includes('webm')
    ? 'webm'
    : blob.type.includes('ogg')
      ? 'ogg'
      : blob.type.includes('mpeg') || blob.type.includes('mp3')
        ? 'mp3'
        : 'wav';

  if (!isCloudinaryConfigured()) {
    // Demo Mode: return inline data URL so preview works 100% locally
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Failed to encode local studio audio'));
      reader.onload = () => resolve(String(reader.result || ''));
      reader.readAsDataURL(blob);
    });
    onProgress?.(100);
    void trackCloudinaryUsage(blob.size, Math.round(blob.size * 2));
    return {
      secure_url: dataUrl,
      public_id: `demo_audio_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    };
  }

  const targetCloud = activeCloudName;
  const targetPreset = activeUploadPreset;

  const tryUpload = (resourceType: 'video' | 'auto'): Promise<CloudinaryUploadResponse> =>
    new Promise((resolve, reject) => {
      const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(targetCloud)}/${resourceType}/upload`;
      const formData = new FormData();
      formData.append('file', blob, `studio_voice_${Date.now()}.${ext}`);
      formData.append('upload_preset', targetPreset);

      const xhr = new XMLHttpRequest();
      xhr.open('POST', endpoint, true);

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && onProgress) {
          onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const data = JSON.parse(xhr.responseText) as CloudinaryUploadResponse;
            onProgress?.(100);
            void trackCloudinaryUsage(blob.size, Math.round(blob.size * 2));
            resolve({
              secure_url: data.secure_url,
              public_id: data.public_id,
            });
          } catch {
            reject(new Error('Invalid Cloudinary audio response'));
          }
        } else {
          reject(new Error(`Audio upload failed (${xhr.status})`));
        }
      };

      xhr.onerror = () => reject(new Error('Network error while uploading studio audio'));
      xhr.send(formData);
    });

  let uploaded: CloudinaryUploadResponse;
  try {
    uploaded = await tryUpload('video');
  } catch {
    uploaded = await tryUpload('auto');
  }

  // Register metadata in RTDB for 30-day automatic cleanup tracking (non-fatal)
  try {
    const active = getActiveWriteFirebase();
    const targetRtdb = active.rtdb || realtimeDb;
    if (!IS_DEMO_MODE && HAS_RTDB && targetRtdb && uploaded.public_id) {
      const safeKey = uploaded.public_id.replace(/[.#$/[\]]/g, '_').slice(0, 120);
      await update(ref(targetRtdb, `diagram_audio_registry/${safeKey}`), {
        public_id: uploaded.public_id,
        secure_url: uploaded.secure_url,
        bytes: blob.size,
        created_at: Date.now(),
      });
    }
  } catch {
    // Non-fatal registry log
  }

  return uploaded;
}

/**
 * 30-Day Server Audio Registry Sweep: clears expired diagram audio entries (>30 days)
 * from RTDB tracking so Cloudinary usage accounting stays lean.
 */
export async function purgeExpiredServerDiagramAudio(
  maxAgeMs = DIAGRAM_AUDIO_MAX_AGE_MS
): Promise<number> {
  const active = getActiveWriteFirebase();
  const targetRtdb = active.rtdb || realtimeDb;
  if (IS_DEMO_MODE || !HAS_RTDB || !targetRtdb) return 0;

  try {
    const snap = await get(ref(targetRtdb, 'diagram_audio_registry'));
    if (!snap.exists()) return 0;
    const map = snap.val() as Record<
      string,
      { public_id?: string; bytes?: number; created_at?: number }
    >;
    const cutoff = Date.now() - maxAgeMs;
    let purgedCount = 0;
    let freedBytes = 0;

    for (const [key, entry] of Object.entries(map || {})) {
      const createdAt = Number(entry?.created_at) || 0;
      if (createdAt > 0 && createdAt < cutoff) {
        await remove(ref(targetRtdb, `diagram_audio_registry/${key}`)).catch(() => {});
        purgedCount += 1;
        freedBytes += Number(entry?.bytes) || 0;
      }
    }

    if (freedBytes > 0) {
      await trackCloudinaryUsage(-freedBytes, 0);
    }
    return purgedCount;
  } catch {
    return 0;
  }
}

// =========================================================================
// 24-HOUR ORPHANED PROFILE PHOTO QUEUE (RTDB orphaned_media/profile_photos)
// =========================================================================
const ORPHANED_PROFILE_LOCAL_KEY = 'sankalp_orphaned_profile_photos_v1';
export const ORPHANED_PROFILE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface OrphanedProfilePhotoEntry {
  id: string;
  url: string;
  publicId: string;
  uid: string;
  replacedAt: number;
  bytes: number;
}

export function extractCloudinaryPublicId(url: string): string {
  const clean = (url || '').trim();
  if (!clean) return '';
  if (clean.startsWith('data:')) return `demo_avatar_${clean.length}`;
  try {
    const parsed = new URL(clean);
    if (!parsed.hostname.includes('cloudinary.com')) return '';
    const match = parsed.pathname.match(/\/upload\/(?:v\d+\/)?(.+?)(?:\.[a-z0-9]+)?$/i);
    return match?.[1] || '';
  } catch {
    return '';
  }
}

function readLocalOrphanedProfilePhotos(): Record<string, OrphanedProfilePhotoEntry> {
  try {
    const raw = localStorage.getItem(ORPHANED_PROFILE_LOCAL_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, OrphanedProfilePhotoEntry>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalOrphanedProfilePhotos(map: Record<string, OrphanedProfilePhotoEntry>): void {
  try {
    localStorage.setItem(ORPHANED_PROFILE_LOCAL_KEY, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

/**
 * Records a replaced Cloudinary profile photo URL into the 24-hour Orphaned Profile Photo Queue
 * (0 Firestore reads — stored in RTDB `orphaned_media/profile_photos` + local mirror).
 */
export async function recordOrphanedProfilePhoto(params: {
  url: string;
  uid: string;
  bytes?: number;
}): Promise<void> {
  const cleanUrl = (params.url || '').trim();
  if (!cleanUrl || !params.uid) return;
  // Ignore Google OAuth photos & built-in SVG data avatars — only track uploaded Cloudinary / local photos
  const isCloudinary = cleanUrl.includes('res.cloudinary.com');
  const isLocalDemoUpload = IS_DEMO_MODE && cleanUrl.startsWith('data:image/') && !cleanUrl.startsWith('data:image/svg');
  if (!isCloudinary && !isLocalDemoUpload) return;

  const publicId = extractCloudinaryPublicId(cleanUrl) || `avatar_${Date.now()}`;
  const id = `${params.uid.slice(0, 12)}_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 6)}`.replace(/[.#$/[\]]/g, '_');

  const entry: OrphanedProfilePhotoEntry = {
    id,
    url: cleanUrl,
    publicId,
    uid: params.uid,
    replacedAt: Date.now(),
    bytes: params.bytes || 52 * 1024,
  };

  // Always mirror locally so garbageCollector can sweep local browser caches after 24h
  const localMap = readLocalOrphanedProfilePhotos();
  localMap[id] = entry;
  writeLocalOrphanedProfilePhotos(localMap);

  const active = getActiveWriteFirebase();
  const targetRtdb = active.rtdb || realtimeDb;
  if (IS_DEMO_MODE || !HAS_RTDB || !targetRtdb) return;

  try {
    await update(ref(targetRtdb, `orphaned_media/profile_photos/${id}`), entry);
  } catch {
    // Non-fatal queue write
  }
}

/**
 * Purges expired local cache entries for replaced profile photos (>24h old)
 * while leaving RTDB Admin Cleaner queue intact until Admin clicks Clean (or cleans >7d stale logs).
 */
export async function purgeLocalExpiredOrphanedProfilePhotos(
  maxAgeMs = ORPHANED_PROFILE_MAX_AGE_MS
): Promise<number> {
  const localMap = readLocalOrphanedProfilePhotos();
  const cutoff = Date.now() - maxAgeMs;
  let removed = 0;

  for (const [id, entry] of Object.entries(localMap)) {
    if ((Number(entry?.replacedAt) || 0) > 0 && entry.replacedAt < cutoff) {
      if (typeof caches !== 'undefined' && entry.url) {
        try {
          const keys = await caches.keys();
          await Promise.all(
            keys.map((name) =>
              caches.open(name).then((c) => c.delete(entry.url).catch(() => false))
            )
          );
        } catch {
          // ignore
        }
      }
      // Keep demo entries visible in Admin Cleaner for up to 30 days, only evict SW cache at 24h
      if (!IS_DEMO_MODE) {
        delete localMap[id];
      }
      removed += 1;
    }
  }

  if (removed > 0 && !IS_DEMO_MODE) {
    writeLocalOrphanedProfilePhotos(localMap);
  }
  return removed;
}

// =========================================================================
// REAL 1x1 TRANSPARENT PIXEL UNSIGNED PRESET TESTER
// =========================================================================
const TINY_1X1_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

export async function testCloudinaryPreset(
  cloudName: string,
  uploadPreset: string
): Promise<{ ok: boolean; line1: string; line2: string }> {
  const cleanCloud = (cloudName || '').trim();
  const cleanPreset = (uploadPreset || '').trim();

  if (!cleanCloud || !cleanPreset) {
    return {
      ok: false,
      line1: 'Connection Failed: Cloud Name and Upload Preset are required.',
      line2: 'Enable an Unsigned Upload Preset in your Cloudinary Settings.',
    };
  }

  // Allow simulated demo verification when in Demo Mode with demo_* credentials
  if (IS_DEMO_MODE && cleanCloud.toLowerCase().startsWith('demo')) {
    await new Promise((r) => window.setTimeout(r, 1100));
    return {
      ok: true,
      line1: 'Connection Successful! Cloudinary unsigned upload preset verified.',
      line2: 'You can safely save and switch future uploads to this account.',
    };
  }

  try {
    const formData = new FormData();
    formData.append('file', TINY_1X1_PNG_DATA_URI);
    formData.append('upload_preset', cleanPreset);

    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 12_000);
    let resp: Response;
    try {
      resp = await fetch(
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(cleanCloud)}/image/upload`,
        {
          method: 'POST',
          body: formData,
          signal: controller.signal,
        }
      );
    } finally {
      window.clearTimeout(timer);
    }

    const body = (await resp.json().catch(() => ({}))) as {
      secure_url?: string;
      error?: { message?: string };
    };

    if (resp.ok && body.secure_url) {
      return {
        ok: true,
        line1: 'Connection Successful! Cloudinary unsigned upload verified.',
        line2: 'You can safely save and use this Cloudinary account.',
      };
    }

    const errMsg = body.error?.message || `HTTP ${resp.status} error from Cloudinary.`;
    return {
      ok: false,
      line1: `Connection Failed: ${errMsg.slice(0, 110)}`,
      line2: 'Verify Cloud Name and ensure the Upload Preset is set to Unsigned.',
    };
  } catch (err) {
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? 'Request timed out after 12 seconds.'
        : err instanceof Error
          ? err.message
          : 'Network error reaching Cloudinary.';
    return {
      ok: false,
      line1: `Connection Failed: ${msg}`,
      line2: 'Check your internet connection and Cloudinary Cloud Name.',
    };
  }
}

// =========================================================================
// FULL-SCREEN "CLEAN CLOUDINARY" MEDIA LISTING & REFERENCE CLEANER
// =========================================================================
function toYMD(ts: number): string {
  const d = new Date(ts || Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function estimateImageBytes(url: string): number {
  if (url.startsWith('data:')) {
    return Math.round((url.length * 3) / 4);
  }
  // Typical compressed HD JPEG upload is ~145 KB
  return 148 * 1024;
}

export async function listCleanableCloudinaryItems(): Promise<CloudinaryCleanItem[]> {
  const items: CloudinaryCleanItem[] = [];

  if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
    try {
      const raw = localStorage.getItem(DEMO_STORE_KEY);
      const demo = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};

      // Promo Banners
      const banners = (demo.promoBanners || []) as Array<{
        id: string;
        image_url: string;
        created_at?: number;
      }>;
      for (const b of banners) {
        if (!b?.image_url) continue;
        const ts = Number(b.created_at) || Date.now();
        items.push({
          id: `banner:${b.id}`,
          mediaType: 'banner',
          title: `Promo Banner (${b.id.slice(-5)})`,
          imageUrl: b.image_url,
          date: toYMD(ts),
          timestamp: ts,
          bytes: estimateImageBytes(b.image_url),
          refPath: `promo_banners/${b.id}`,
          source: 'rtdb',
          meta: { bannerId: b.id },
        });
      }

      // Chat Images
      const messagesMap = (demo.messages || {}) as Record<
        string,
        Array<{ id: string; image_url?: string; sender_name?: string; created_at?: number }>
      >;
      for (const [chatId, msgs] of Object.entries(messagesMap)) {
        if (!Array.isArray(msgs)) continue;
        for (const m of msgs) {
          if (!m?.image_url) continue;
          const ts = Number(m.created_at) || Date.now();
          items.push({
            id: `chatimg:${chatId}:${m.id}`,
            mediaType: 'chat_image',
            title: `${m.sender_name || 'Student'} · Chat Photo`,
            imageUrl: m.image_url,
            date: toYMD(ts),
            timestamp: ts,
            bytes: estimateImageBytes(m.image_url),
            refPath: `chat_messages/${chatId}/${m.id}`,
            source: 'rtdb',
            meta: { chatId, msgId: m.id },
          });
        }
      }
      // Orphaned Replaced Profile Photos (>24h or queued in demo)
      const localOrphans = readLocalOrphanedProfilePhotos();
      for (const [id, entry] of Object.entries(localOrphans)) {
        if (!entry?.url) continue;
        const ts = Number(entry.replacedAt) || Date.now();
        items.push({
          id: `profile:${id}`,
          mediaType: 'profile_photo',
          title: `Replaced Profile Photo (${entry.uid.slice(0, 8)})`,
          imageUrl: entry.url,
          date: toYMD(ts),
          timestamp: ts,
          bytes: Number(entry.bytes) || 52 * 1024,
          refPath: `orphaned_media/profile_photos/${id}`,
          source: 'rtdb',
          meta: { orphanId: id, publicId: entry.publicId || '' },
        });
      }
    } catch {
      // ignore
    }

    return items.sort((a, b) => b.timestamp - a.timestamp);
  }

  const active = getActiveWriteFirebase();
  const targetRtdb = active.rtdb || realtimeDb;
  if (!targetRtdb) return [];

  // 1. Promo Banners
  try {
    const snap = await get(ref(targetRtdb, 'promo_banners'));
    if (snap.exists()) {
      const map = snap.val() as Record<
        string,
        { id?: string; image_url?: string; created_at?: number }
      >;
      for (const [id, b] of Object.entries(map || {})) {
        if (!b?.image_url) continue;
        const ts = Number(b.created_at) || Date.now();
        items.push({
          id: `banner:${id}`,
          mediaType: 'banner',
          title: `Promo Banner (${id.slice(-5)})`,
          imageUrl: b.image_url,
          date: toYMD(ts),
          timestamp: ts,
          bytes: estimateImageBytes(b.image_url),
          refPath: `promo_banners/${id}`,
          source: 'rtdb',
          meta: { bannerId: id },
        });
      }
    }
  } catch {
    // ignore
  }

  // 2. Chat Images
  try {
    const snap = await get(ref(targetRtdb, 'chat_messages'));
    if (snap.exists()) {
      const chats = snap.val() as Record<
        string,
        Record<string, { image_url?: string; sender_name?: string; created_at?: number }>
      >;
      for (const [chatId, msgs] of Object.entries(chats || {})) {
        for (const [msgId, m] of Object.entries(msgs || {})) {
          if (!m?.image_url) continue;
          const ts = Number(m.created_at) || Date.now();
          items.push({
            id: `chatimg:${chatId}:${msgId}`,
            mediaType: 'chat_image',
            title: `${m.sender_name || 'Member'} · Chat Photo`,
            imageUrl: m.image_url,
            date: toYMD(ts),
            timestamp: ts,
            bytes: estimateImageBytes(m.image_url),
            refPath: `chat_messages/${chatId}/${msgId}`,
            source: 'rtdb',
            meta: { chatId, msgId },
          });
        }
      }
    }
  } catch {
    // ignore
  }

  // 3. Orphaned Replaced Profile Photos (24h queue)
  try {
    const snap = await get(ref(targetRtdb, 'orphaned_media/profile_photos'));
    if (snap.exists()) {
      const map = snap.val() as Record<string, Partial<OrphanedProfilePhotoEntry>>;
      for (const [id, entry] of Object.entries(map || {})) {
        if (!entry?.url) continue;
        const ts = Number(entry.replacedAt) || Date.now();
        items.push({
          id: `profile:${id}`,
          mediaType: 'profile_photo',
          title: `Replaced Profile Photo (${(entry.uid || id).slice(0, 8)})`,
          imageUrl: entry.url,
          date: toYMD(ts),
          timestamp: ts,
          bytes: Number(entry.bytes) || 52 * 1024,
          refPath: `orphaned_media/profile_photos/${id}`,
          source: 'rtdb',
          meta: { orphanId: id, publicId: String(entry.publicId || '') },
        });
      }
    }
  } catch {
    // ignore
  }

  // 4. Studio Voice Diagram Audio Registry (30-day lifecycle)
  try {
    const snap = await get(ref(targetRtdb, 'diagram_audio_registry'));
    if (snap.exists()) {
      const map = snap.val() as Record<
        string,
        { public_id?: string; secure_url?: string; bytes?: number; created_at?: number }
      >;
      for (const [id, entry] of Object.entries(map || {})) {
        if (!entry?.secure_url) continue;
        const ts = Number(entry.created_at) || Date.now();
        items.push({
          id: `audio:${id}`,
          mediaType: 'diagram_audio',
          title: `Studio Diagram Audio (${id.slice(-6)})`,
          imageUrl: entry.secure_url,
          date: toYMD(ts),
          timestamp: ts,
          bytes: Number(entry.bytes) || 120 * 1024,
          refPath: `diagram_audio_registry/${id}`,
          source: 'rtdb',
          meta: { audioKey: id, publicId: String(entry.public_id || '') },
        });
      }
    }
  } catch {
    // ignore
  }

  return items.sort((a, b) => b.timestamp - a.timestamp);
}

export async function deleteCleanableCloudinaryItems(
  selectedItems: CloudinaryCleanItem[]
): Promise<CloudinaryUsageStats> {
  if (selectedItems.length === 0) return getCloudinaryUsageStats();

  let freedStorageBytes = 0;

  if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
    try {
      const raw = localStorage.getItem(DEMO_STORE_KEY);
      const demo = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const banners = (demo.promoBanners || []) as Array<{ id: string }>;
      const messagesMap = (demo.messages || {}) as Record<
        string,
        Array<{ id: string; text?: string; image_url?: string; image_public_id?: string }>
      >;

      const deletedBannerIds = new Set<string>();

      const localOrphans = readLocalOrphanedProfilePhotos();
      let orphansChanged = false;

      for (const item of selectedItems) {
        if (item.mediaType === 'banner' && item.meta?.bannerId) {
          deletedBannerIds.add(item.meta.bannerId);
          freedStorageBytes += item.bytes;
        } else if (item.mediaType === 'chat_image' && item.meta?.chatId && item.meta?.msgId) {
          const arr = messagesMap[item.meta.chatId];
          if (Array.isArray(arr)) {
            messagesMap[item.meta.chatId] = arr.map((m) =>
              m.id === item.meta!.msgId
                ? {
                    ...m,
                    image_url: undefined,
                    image_public_id: undefined,
                    text: m.text?.trim() || 'Media removed by Admin',
                  }
                : m
            );
          }
          freedStorageBytes += item.bytes;
        } else if (item.mediaType === 'profile_photo' && item.meta?.orphanId) {
          delete localOrphans[item.meta.orphanId];
          orphansChanged = true;
          freedStorageBytes += item.bytes;
        } else if (item.mediaType === 'diagram_audio') {
          freedStorageBytes += item.bytes;
        }
      }

      if (orphansChanged) {
        writeLocalOrphanedProfilePhotos(localOrphans);
      }

      if (deletedBannerIds.size > 0) {
        const nextBanners = banners.filter((b) => !deletedBannerIds.has(b.id));
        demo.promoBanners = nextBanners;
        await offlineDb.setCachedPromoBanners(nextBanners as never[]);
      }
      demo.messages = messagesMap;
      localStorage.setItem(DEMO_STORE_KEY, JSON.stringify(demo));
    } catch {
      // ignore
    }

    await trackCloudinaryUsage(-freedStorageBytes, -freedStorageBytes);
    return getCloudinaryUsageStats();
  }

  const active = getActiveWriteFirebase();
  const targetRtdb = active.rtdb || realtimeDb;

  if (targetRtdb) {
    const deletedBannerIds = new Set<string>();
    const localOrphans = readLocalOrphanedProfilePhotos();
    let localOrphansChanged = false;

    for (const item of selectedItems) {
      try {
        if (item.mediaType === 'banner' && item.meta?.bannerId) {
          await remove(ref(targetRtdb, `promo_banners/${item.meta.bannerId}`));
          deletedBannerIds.add(item.meta.bannerId);
          freedStorageBytes += item.bytes;
        } else if (item.mediaType === 'chat_image' && item.meta?.chatId && item.meta?.msgId) {
          await update(ref(targetRtdb, `chat_messages/${item.meta.chatId}/${item.meta.msgId}`), {
            image_url: null,
            image_public_id: null,
          });
          freedStorageBytes += item.bytes;
        } else if (item.mediaType === 'profile_photo' && item.meta?.orphanId) {
          await remove(ref(targetRtdb, `orphaned_media/profile_photos/${item.meta.orphanId}`));
          if (localOrphans[item.meta.orphanId]) {
            delete localOrphans[item.meta.orphanId];
            localOrphansChanged = true;
          }
          freedStorageBytes += item.bytes;
        } else if (item.mediaType === 'diagram_audio' && item.meta?.audioKey) {
          await remove(ref(targetRtdb, `diagram_audio_registry/${item.meta.audioKey}`));
          freedStorageBytes += item.bytes;
        }
      } catch {
        // continue
      }
    }

    if (localOrphansChanged) {
      writeLocalOrphanedProfilePhotos(localOrphans);
    }

    if (deletedBannerIds.size > 0) {
      const cached = (await offlineDb.getCachedPromoBanners()) || [];
      await offlineDb.setCachedPromoBanners(
        cached.filter((b) => !deletedBannerIds.has(b.id))
      );
    }
  }

  await trackCloudinaryUsage(-freedStorageBytes, -freedStorageBytes);
  return getCloudinaryUsageStats();
}
