/**
 * @module imaging/badgeCompositor
 * Image alignment math, 240×240 offscreen canvas compositing with optional text overlay,
 * circular preview safe-area masking, and auto-optimizing Baseline JPEG export.
 */

import {
  DEFAULT_DISPLAY_SIZE_PX,
  RECOMMENDED_JPEG_MAX_BYTES,
} from "../constants/ble";
import type { DisplayShape } from "../ble/types";
import { inspectJpeg } from "./jpegInspector";
import type {
  BadgeTargetGeometry,
  CompositedBadgeResult,
  ImageTransform,
  JpegEncodingConfig,
  TextOverlayConfig,
} from "./types";

/** Lowest JPEG quality tested during 15 KiB auto-optimization search. */
export const AUTO_OPTIMIZE_MIN_QUALITY = 0.25;

/** Highest JPEG quality tested first during auto-optimization search. */
export const AUTO_OPTIMIZE_MAX_QUALITY = 0.92;

/** Number of binary-search iterations when converging on target byte budget. */
export const AUTO_OPTIMIZE_SEARCH_STEPS = 8;

/** Minimum allowed user relative zoom multiplier in the editor UI. */
export const MIN_RELATIVE_SCALE = 0.25;

/** Maximum allowed user relative zoom multiplier in the editor UI. */
export const MAX_RELATIVE_SCALE = 5.0;

/**
 * Maximum accepted input image file size in bytes (20 MiB).
 *
 * // 意図: 巨大な画像ファイルの読み込みによるメモリ枯渇・タブクラッシュ（自己 DoS）をデコード前に防ぐ。
 */
export const MAX_INPUT_IMAGE_BYTES = 20 * 1024 * 1024;

/**
 * Maximum accepted source image width or height in pixels (8192 px).
 *
 * // 意図: 高圧縮された極大寸法画像（Image Bomb）による Canvas / デコーダのメモリ消費爆発を防ぐ。
 */
export const MAX_INPUT_IMAGE_DIMENSION_PX = 8192;

/**
 * Maximum accepted total source image pixel area (40 megapixels).
 *
 * // 意図: 8192×8192 (約 67MP) のような極端な正方形高画素画像でも 40MP 上限で安全に制限する。
 */
export const MAX_INPUT_IMAGE_PIXELS = 40_000_000;

/** Initial byte prefix read from a local image file to parse dimensions before browser decoding. */
const IMAGE_HEADER_INITIAL_PEEK_BYTES = 64 * 1024;

/** Extended byte prefix scanned for JPEG SOF markers when large EXIF/ICC profiles precede SOF. */
const JPEG_HEADER_MAX_SCAN_BYTES = 1024 * 1024;

/** Decoded or header-parsed natural pixel dimensions of an image container. */
export interface ImageDimensions {
  /** Image width in pixels. */
  readonly width: number;
  /** Image height in pixels. */
  readonly height: number;
}

/** Machine-readable reason why a user-selected image file was rejected before compositing. */
export type ImageInputLimitErrorCode = "empty_file" | "file_too_large" | "dimensions_too_large";

/**
 * Error thrown when a local image file exceeds safe size or pixel dimension bounds.
 */
export class ImageInputLimitError extends Error {
  /** Machine-readable limit violation category for localized UI messaging. */
  public readonly code: ImageInputLimitErrorCode;

  /**
   * Constructs a new {@link ImageInputLimitError}.
   *
   * @param code - Specific input limit exceeded.
   * @param message - Diagnostic detail string.
   */
  public constructor(code: ImageInputLimitErrorCode, message: string) {
    super(message);
    this.name = "ImageInputLimitError";
    this.code = code;
  }
}

/**
 * Validates that a local image file's byte size is non-empty and within {@link MAX_INPUT_IMAGE_BYTES}.
 *
 * @param byteSize - File byte size reported by `File.size`.
 * @throws {ImageInputLimitError} When `byteSize` is zero, non-finite, or exceeds {@link MAX_INPUT_IMAGE_BYTES}.
 */
export function validateInputImageFileSize(byteSize: number): void {
  if (!Number.isFinite(byteSize) || byteSize <= 0) {
    throw new ImageInputLimitError("empty_file", `Input image file is empty (${byteSize}B)`);
  }
  if (byteSize > MAX_INPUT_IMAGE_BYTES) {
    throw new ImageInputLimitError(
      "file_too_large",
      `Input image file too large: ${byteSize}B (max ${MAX_INPUT_IMAGE_BYTES}B)`
    );
  }
}

/**
 * Validates that decoded source image pixel dimensions are positive and within safe memory limits.
 *
 * @param width - Decoded natural pixel width.
 * @param height - Decoded natural pixel height.
 * @throws {ImageInputLimitError} When either edge exceeds {@link MAX_INPUT_IMAGE_DIMENSION_PX} or total pixels exceed {@link MAX_INPUT_IMAGE_PIXELS}.
 */
export function validateInputImageDimensions(width: number, height: number): void {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_INPUT_IMAGE_DIMENSION_PX ||
    height > MAX_INPUT_IMAGE_DIMENSION_PX ||
    width * height > MAX_INPUT_IMAGE_PIXELS
  ) {
    throw new ImageInputLimitError(
      "dimensions_too_large",
      `Input image dimensions out of supported range: ${width}x${height} (max ${MAX_INPUT_IMAGE_DIMENSION_PX}px, ${MAX_INPUT_IMAGE_PIXELS}px^2)`
    );
  }
}

/** Curated safe font stacks offered in the optional text overlay selector. */
export const AVAILABLE_FONT_FAMILIES: ReadonlyArray<{
  /** CSS font-family value applied to Canvas 2D context. */
  readonly value: string;
  /** Neutral human-readable label displayed in `<select>`. */
  readonly label: string;
}> = [
  { value: "system-ui, sans-serif", label: "System UI" },
  { value: "'Meiryo', 'Yu Gothic', sans-serif", label: "Meiryo / Sans-serif" },
  { value: "'Noto Serif JP', 'Yu Mincho', Georgia, serif", label: "Serif / Mincho" },
  { value: "ui-monospace, Consolas, monospace", label: "Monospace" },
];

/**
 * Returns default image placement transform centered at Cover scale (`1.0`).
 *
 * @returns Immutable initial {@link ImageTransform}.
 */
export function createDefaultTransform(): ImageTransform {
  return {
    offsetX: 0,
    offsetY: 0,
    scale: 1.0,
    rotationDeg: 0,
    backgroundColor: "#0f172a",
  };
}

/**
 * Returns default optional text overlay settings (`enabled: false`, empty text until user enters copy).
 *
 * @returns Immutable initial {@link TextOverlayConfig}.
 */
export function createDefaultTextOverlay(): TextOverlayConfig {
  return {
    enabled: false,
    text: "",
    fontFamily: "system-ui, sans-serif",
    fontSizePx: 28,
    textColor: "#ffffff",
    strokeColor: "#000000",
    strokeWidthPx: 4,
    offsetY: 0,
  };
}

/**
 * Checks whether the current badge draft contains explicit publishable user content
 * (a loaded photo and/or enabled non-whitespace overlay text) rather than a blank canvas.
 *
 * @param hasSourceImage - `true` when a local image file is loaded cleanly.
 * @param textOverlay - Current text overlay settings.
 * @returns `true` if export/upload should be allowed.
 */
export function hasPublishableBadgeContent(
  hasSourceImage: boolean,
  textOverlay: TextOverlayConfig
): boolean {
  return hasSourceImage || (textOverlay.enabled && textOverlay.text.trim().length > 0);
}

/**
 * Returns default JPEG encoding strategy with 15 KiB auto-optimization enabled.
 *
 * @returns Immutable initial {@link JpegEncodingConfig}.
 */
export function createDefaultEncodingConfig(): JpegEncodingConfig {
  return {
    autoOptimize: true,
    targetMaxBytes: RECOMMENDED_JPEG_MAX_BYTES,
    manualQuality: 0.86,
  };
}

/**
 * Normalizes any degree measurement into the symmetric editor range `[-180, 180]`.
 *
 * @param degrees - Arbitrary rotation angle in degrees.
 * @returns Normalized angle within `[-180, 180]`.
 */
export function normalizeRotationDeg(degrees: number): number {
  let normalized = ((degrees % 360) + 360) % 360;
  if (normalized > 180) {
    normalized -= 360;
  }
  // Avoid `-0` from floating-point modulo arithmetic
  return Object.is(normalized, -0) ? 0 : normalized;
}

/**
 * Clamps relative zoom factor into the supported interactive editor bounds.
 *
 * @param scale - Candidate relative zoom scale.
 * @returns Clamped scale in `[MIN_RELATIVE_SCALE, MAX_RELATIVE_SCALE]`.
 */
export function clampRelativeScale(scale: number): number {
  if (!Number.isFinite(scale)) {
    return 1.0;
  }
  return Math.min(MAX_RELATIVE_SCALE, Math.max(MIN_RELATIVE_SCALE, scale));
}

/**
 * Computes the Cover scale multiplier mapping a source image to fill the target frame.
 *
 * @param sourceWidth - Natural source image width in pixels.
 * @param sourceHeight - Natural source image height in pixels.
 * @param targetWidth - Output frame width in pixels.
 * @param targetHeight - Output frame height in pixels.
 * @returns Linear pixel scale factor where both target edges are completely covered.
 */
export function computeCoverScale(
  sourceWidth: number,
  sourceHeight: number,
  targetWidth = DEFAULT_DISPLAY_SIZE_PX,
  targetHeight = DEFAULT_DISPLAY_SIZE_PX
): number {
  if (sourceWidth <= 0 || sourceHeight <= 0 || targetWidth <= 0 || targetHeight <= 0) {
    return 1.0;
  }
  return Math.max(targetWidth / sourceWidth, targetHeight / sourceHeight);
}

/**
 * Computes the relative `ImageTransform.scale` needed to fit the entire image inside the frame ("Contain").
 *
 * @param sourceWidth - Natural source image width in pixels.
 * @param sourceHeight - Natural source image height in pixels.
 * @param targetWidth - Output frame width in pixels.
 * @param targetHeight - Output frame height in pixels.
 * @returns Relative multiplier (`containScale / coverScale`) clamped to valid slider bounds.
 */
export function computeContainRelativeScale(
  sourceWidth: number,
  sourceHeight: number,
  targetWidth = DEFAULT_DISPLAY_SIZE_PX,
  targetHeight = DEFAULT_DISPLAY_SIZE_PX
): number {
  if (sourceWidth <= 0 || sourceHeight <= 0 || targetWidth <= 0 || targetHeight <= 0) {
    return 1.0;
  }
  const cover = computeCoverScale(sourceWidth, sourceHeight, targetWidth, targetHeight);
  const contain = Math.min(targetWidth / sourceWidth, targetHeight / sourceHeight);
  return clampRelativeScale(contain / cover);
}

/**
 * Parses pixel dimensions directly from PNG, GIF, BMP, WebP, or JPEG container headers
 * without invoking the browser's full bitmap decoder.
 *
 * // 意図: 高圧縮された極大寸法画像（Image Bomb）を `new Image()` デコード前に検出し、
 * //       巨大なピクセルバッファ確保によるタブクラッシュを防ぐ。
 *
 * @param bytes - Leading bytes of a local image file.
 * @returns Parsed `{ width, height }`, or `null` when the container format is unknown or truncated.
 */
export function inspectImageHeaderDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 10) {
    return null;
  }

  // PNG: 8-byte signature + IHDR chunk (width @ 16..19 BE, height @ 20..23 BE)
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a &&
    bytes[12] === 0x49 &&
    bytes[13] === 0x48 &&
    bytes[14] === 0x44 &&
    bytes[15] === 0x52
  ) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: dv.getUint32(16, false), height: dv.getUint32(20, false) };
  }

  // GIF: "GIF87a" / "GIF89a" (width @ 6..7 LE, height @ 8..9 LE)
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: dv.getUint16(6, true), height: dv.getUint16(8, true) };
  }

  // BMP: "BM" + DIB header
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const dibSize = dv.getUint32(14, true);
    if (dibSize === 12) {
      return { width: dv.getUint16(18, true), height: dv.getUint16(20, true) };
    }
    if (dibSize >= 40) {
      return { width: dv.getInt32(18, true), height: Math.abs(dv.getInt32(22, true)) };
    }
  }

  // WebP: "RIFF" <len> "WEBP" + VP8X / VP8L / VP8
  if (
    bytes.length >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // VP8X (Extended WebP)
    if (bytes[12] === 0x56 && bytes[13] === 0x50 && bytes[14] === 0x38 && bytes[15] === 0x58) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width, height };
    }
    // VP8L (Lossless WebP)
    if (
      bytes[12] === 0x56 &&
      bytes[13] === 0x50 &&
      bytes[14] === 0x38 &&
      bytes[15] === 0x4c &&
      bytes[20] === 0x2f
    ) {
      const bits = dv.getUint32(21, true);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      return { width, height };
    }
    // VP8  (Lossy WebP)
    if (
      bytes[12] === 0x56 &&
      bytes[13] === 0x50 &&
      bytes[14] === 0x38 &&
      bytes[15] === 0x20 &&
      bytes[23] === 0x9d &&
      bytes[24] === 0x01 &&
      bytes[25] === 0x2a
    ) {
      const width = dv.getUint16(26, true) & 0x3fff;
      const height = dv.getUint16(28, true) & 0x3fff;
      return { width, height };
    }
  }

  // JPEG: SOI (FF D8) + any SOF marker (C0..C3, C5..C7, C9..CB, CD..CF)
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let index = 2;
    while (index + 3 < bytes.length) {
      if (bytes[index] !== 0xff) {
        index += 1;
        continue;
      }
      while (index < bytes.length && bytes[index] === 0xff) {
        index += 1;
      }
      if (index >= bytes.length) {
        break;
      }
      const marker = bytes[index];
      index += 1;
      if (marker === 0xd9 || marker === 0xda) {
        break;
      }
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) {
        continue;
      }
      if (index + 1 >= bytes.length) {
        break;
      }
      const segmentLength = (bytes[index] << 8) | bytes[index + 1];
      const isSofMarker =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSofMarker && index + 6 < bytes.length) {
        const height = (bytes[index + 3] << 8) | bytes[index + 4];
        const width = (bytes[index + 5] << 8) | bytes[index + 6];
        return { width, height };
      }
      index += Math.max(2, segmentLength);
    }
  }

  return null;
}

/**
 * Inspects a `File`'s leading container header bytes before bitmap decoding
 * and validates dimensions early whenever the format header is recognized.
 *
 * @param file - Candidate user-selected image file.
 * @throws {ImageInputLimitError} When header dimensions already exceed safe bounds.
 */
async function preValidateInputImageHeader(file: File): Promise<void> {
  if (typeof file.slice !== "function") {
    return;
  }
  const initialSlice = file.slice(0, Math.min(file.size, IMAGE_HEADER_INITIAL_PEEK_BYTES));
  if (typeof initialSlice.arrayBuffer !== "function") {
    return;
  }
  const initialBytes = new Uint8Array(await initialSlice.arrayBuffer());
  let dims = inspectImageHeaderDimensions(initialBytes);

  // 意図: 大きな EXIF/ICC プロファイルを含む JPEG では SOF が 64KiB より後ろに出現し得るため、JPEG に限り最大 1MiB まで再走査する。
  if (
    !dims &&
    initialBytes.length >= 2 &&
    initialBytes[0] === 0xff &&
    initialBytes[1] === 0xd8 &&
    file.size > IMAGE_HEADER_INITIAL_PEEK_BYTES
  ) {
    const extendedSlice = file.slice(0, Math.min(file.size, JPEG_HEADER_MAX_SCAN_BYTES));
    const extendedBytes = new Uint8Array(await extendedSlice.arrayBuffer());
    dims = inspectImageHeaderDimensions(extendedBytes);
  }

  if (dims) {
    validateInputImageDimensions(dims.width, dims.height);
  }
}

/**
 * Loads a user-selected image `File` locally inside the browser using `URL.createObjectURL`.
 *
 * // 意図: 一切のサーバーアップロードや外部通信を行わず、デコード前にファイルサイズとコンテナヘッダ寸法を検査したうえでブラウザ内のみでデコード・解放する。
 *
 * @param file - Image file selected via `<input type="file">` or drag-and-drop.
 * @returns Loaded `HTMLImageElement` ready for Canvas 2D drawing.
 * @throws {ImageInputLimitError | Error} When the file exceeds size/dimension bounds or cannot be decoded as an image.
 */
export async function loadLocalImageFile(file: File): Promise<HTMLImageElement> {
  validateInputImageFileSize(file.size);
  await preValidateInputImageHeader(file);

  return new Promise<HTMLImageElement>((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      try {
        validateInputImageDimensions(img.naturalWidth, img.naturalHeight);
      } catch (err) {
        reject(err);
        return;
      }
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error(`Failed to decode image file: ${file.name}`));
    };
    img.src = objectUrl;
  });
}

/**
 * Renders the background fill, aligned source image (if loaded), and optional text overlay
 * onto a target offscreen or export canvas at exact device pixel dimensions.
 *
 * @param canvas - Destination canvas resized to `geometry.width x geometry.height`.
 * @param sourceImage - Optional loaded image positioned with `transform` (`null` draws background + text only).
 * @param transform - Pan, relative zoom, rotation, and background fill parameters.
 * @param textOverlay - Optional text overlay settings rendered above the image.
 * @param geometry - Output dimensions matching the BG02 dial display (`240x240`).
 */
export function renderExportComposition(
  canvas: HTMLCanvasElement,
  sourceImage: HTMLImageElement | null,
  transform: ImageTransform,
  textOverlay: TextOverlayConfig,
  geometry: BadgeTargetGeometry
): void {
  const { width, height } = geometry;
  if (canvas.width !== width) {
    canvas.width = width;
  }
  if (canvas.height !== height) {
    canvas.height = height;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("2D canvas context unavailable");
  }

  // 意図: JPEG は透過チャンネルを持たないため、透過 PNG や余白領域が黒潰れしないようユーザー指定の背景色で全面を塗りつぶす。
  ctx.save();
  ctx.fillStyle = transform.backgroundColor;
  ctx.fillRect(0, 0, width, height);

  if (sourceImage && sourceImage.naturalWidth > 0 && sourceImage.naturalHeight > 0) {
    const srcW = sourceImage.naturalWidth;
    const srcH = sourceImage.naturalHeight;
    const effectiveScale = computeCoverScale(srcW, srcH, width, height) * transform.scale;
    const rad = (transform.rotationDeg * Math.PI) / 180;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.translate(width / 2 + transform.offsetX, height / 2 + transform.offsetY);
    ctx.rotate(rad);
    ctx.scale(effectiveScale, effectiveScale);
    ctx.drawImage(sourceImage, -srcW / 2, -srcH / 2, srcW, srcH);
  }
  ctx.restore();

  if (textOverlay.enabled && textOverlay.text.trim().length > 0) {
    drawTextOverlay(ctx, textOverlay, width, height);
  }
}

/**
 * Draws crisp multi-line text with optional high-contrast outline stroke over the badge canvas.
 *
 * @param ctx - Active 2D rendering context.
 * @param overlay - Typography, colors, stroke thickness, and vertical offset configuration.
 * @param width - Canvas width in pixels.
 * @param height - Canvas height in pixels.
 */
function drawTextOverlay(
  ctx: CanvasRenderingContext2D,
  overlay: TextOverlayConfig,
  width: number,
  height: number
): void {
  const lines = overlay.text.split("\n");
  const lineHeight = Math.round(overlay.fontSizePx * 1.18);
  const centerX = width / 2;
  const centerY = height / 2 + overlay.offsetY - ((lines.length - 1) * lineHeight) / 2;

  ctx.save();
  ctx.font = `bold ${overlay.fontSizePx}px ${overlay.fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const y = centerY + i * lineHeight;
    if (overlay.strokeWidthPx > 0) {
      ctx.strokeStyle = overlay.strokeColor;
      ctx.lineWidth = overlay.strokeWidthPx;
      ctx.strokeText(line, centerX, y);
    }
    ctx.fillStyle = overlay.textColor;
    ctx.fillText(line, centerX, y);
  }
  ctx.restore();
}

/**
 * Encodes a rendered 2D canvas into raw JPEG bytes at a fixed quality level.
 *
 * @param canvas - Rendered export canvas (`240x240`).
 * @param quality - Lossy JPEG quality factor in `[0.1, 1.0]`.
 * @returns Encoded JPEG byte array.
 * @throws {Error} When browser `toBlob("image/jpeg")` fails to return a buffer.
 */
export async function encodeCanvasToJpegBytes(
  canvas: HTMLCanvasElement,
  quality: number
): Promise<Uint8Array> {
  const clampedQuality = Math.min(1.0, Math.max(0.1, quality));
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((result) => resolve(result), "image/jpeg", clampedQuality);
  });
  if (!blob) {
    throw new Error("Canvas JPEG encoding returned null blob");
  }
  const buffer = await blob.arrayBuffer();
  return new Uint8Array(buffer);
}

/**
 * Renders the composed badge offscreen, applies either 15 KiB auto-optimization binary search
 * or manual JPEG quality encoding, and validates the generated `SOF0` structure.
 *
 * @param sourceImage - Loaded user image (`null` permitted when intentionally creating a solid/text card).
 * @param transform - Image alignment parameters.
 * @param textOverlay - Optional text overlay settings.
 * @param encoding - Auto-optimize or manual JPEG encoding configuration.
 * @param geometry - Target BG02 display geometry (defaults to `240x240` round).
 * @param reusableExportCanvas - Optional caller-owned isolated offscreen canvas (`undefined` allocates a fresh isolated canvas).
 * @param draftGeneration - Monotonic edit generation stamped onto the encoded result.
 * @returns Verified Baseline JPEG binary, final size/quality telemetry, and clean export canvas.
 */
export async function composeAndEncodeBadge(
  sourceImage: HTMLImageElement | null,
  transform: ImageTransform,
  textOverlay: TextOverlayConfig,
  encoding: JpegEncodingConfig,
  geometry: BadgeTargetGeometry = {
    width: DEFAULT_DISPLAY_SIZE_PX,
    height: DEFAULT_DISPLAY_SIZE_PX,
    shape: "round",
  },
  reusableExportCanvas?: HTMLCanvasElement,
  draftGeneration = 0
): Promise<CompositedBadgeResult> {
  const exportCanvas = reusableExportCanvas ?? document.createElement("canvas");
  renderExportComposition(exportCanvas, sourceImage, transform, textOverlay, geometry);

  let selectedBytes: Uint8Array;
  let usedQuality = encoding.manualQuality;

  if (!encoding.autoOptimize) {
    selectedBytes = await encodeCanvasToJpegBytes(exportCanvas, encoding.manualQuality);
  } else {
    // 意図: まず高品質 (0.92) で試みて目標容量以内なら探索を即終了し、超過した場合のみ二分探索で最高画質点を見つける。
    const highBytes = await encodeCanvasToJpegBytes(exportCanvas, AUTO_OPTIMIZE_MAX_QUALITY);
    if (highBytes.length <= encoding.targetMaxBytes) {
      selectedBytes = highBytes;
      usedQuality = AUTO_OPTIMIZE_MAX_QUALITY;
    } else {
      let low = AUTO_OPTIMIZE_MIN_QUALITY;
      let high = AUTO_OPTIMIZE_MAX_QUALITY;
      let bestFittingBytes: Uint8Array | null = null;
      let bestFittingQuality = AUTO_OPTIMIZE_MIN_QUALITY;

      for (let step = 0; step < AUTO_OPTIMIZE_SEARCH_STEPS; step++) {
        const mid = Number(((low + high) / 2).toFixed(3));
        const candidate = await encodeCanvasToJpegBytes(exportCanvas, mid);
        if (candidate.length <= encoding.targetMaxBytes) {
          bestFittingBytes = candidate;
          bestFittingQuality = mid;
          low = mid;
        } else {
          high = mid;
        }
      }

      if (bestFittingBytes) {
        selectedBytes = bestFittingBytes;
        usedQuality = bestFittingQuality;
      } else {
        // 意図: 情報量が極めて多い画像で最低品質でも予算超過する場合でも、結果を返しつつ exceedsTarget 警告を UI に出す。
        selectedBytes = await encodeCanvasToJpegBytes(exportCanvas, AUTO_OPTIMIZE_MIN_QUALITY);
        usedQuality = AUTO_OPTIMIZE_MIN_QUALITY;
      }
    }
  }

  const inspection = inspectJpeg(selectedBytes);
  return {
    jpegBytes: new Uint8Array(selectedBytes),
    byteLength: selectedBytes.length,
    usedQuality,
    exceedsTarget: selectedBytes.length > encoding.targetMaxBytes,
    inspection,
    exportCanvas,
    draftGeneration,
  };
}

/**
 * Draws the clean export bitmap onto the interactive preview `<canvas>` and overlays circular
 * bezel dimming + safe-area guide lines so the guides never leak into the uploaded JPEG file.
 *
 * @param previewCanvas - Visible UI `<canvas>` element observed by the user.
 * @param exportCanvas - Clean offscreen export bitmap generated by {@link renderExportComposition}.
 * @param shape - Badge display silhouette (`"round"` draws circular mask + safe zone).
 */
export function renderPreviewWithGuides(
  previewCanvas: HTMLCanvasElement,
  exportCanvas: HTMLCanvasElement,
  shape: DisplayShape
): void {
  const width = exportCanvas.width;
  const height = exportCanvas.height;
  if (previewCanvas.width !== width) {
    previewCanvas.width = width;
  }
  if (previewCanvas.height !== height) {
    previewCanvas.height = height;
  }

  const ctx = previewCanvas.getContext("2d");
  if (!ctx) {
    return;
  }

  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(exportCanvas, 0, 0);

  if (shape !== "round") {
    return;
  }

  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.min(width, height) / 2 - 1;

  // 意図: 円形画面の四隅が実機ベゼルで隠れることを直感的に把握できるよう、プレビュー表示のみ外周を半透明減光する。
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.arc(cx, cy, radius, 0, Math.PI * 2, true);
  ctx.fillStyle = "rgba(2, 6, 23, 0.72)";
  ctx.fill();

  // Outer bezel edge highlight
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Inner safe-area guide ring (~88% diameter)
  ctx.beginPath();
  ctx.setLineDash([4, 4]);
  ctx.arc(cx, cy, radius * 0.88, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(248, 250, 252, 0.35)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}
