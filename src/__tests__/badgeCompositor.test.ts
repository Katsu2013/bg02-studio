import { describe, expect, it, vi } from "vitest";
import {
  clampRelativeScale,
  computeContainRelativeScale,
  computeCoverScale,
  ImageInputLimitError,
  inspectImageHeaderDimensions,
  loadLocalImageFile,
  MAX_INPUT_IMAGE_BYTES,
  MAX_INPUT_IMAGE_DIMENSION_PX,
  normalizeRotationDeg,
  validateInputImageDimensions,
  validateInputImageFileSize,
} from "../imaging/badgeCompositor";
import { resolveTargetGeometry } from "../main";
import type { ClockDialInfo } from "../ble/types";

describe("badgeCompositor transform & geometry math", () => {
  it("normalizes arbitrary angles symmetrically into [-180, 180]", () => {
    expect(normalizeRotationDeg(0)).toBe(0);
    expect(normalizeRotationDeg(360)).toBe(0);
    expect(normalizeRotationDeg(270)).toBe(-90);
    expect(normalizeRotationDeg(-270)).toBe(90);
    expect(normalizeRotationDeg(180)).toBe(180);
  });

  it("computes accurate Cover and Contain relative scales", () => {
    // 800x400 image into 240x240: Cover = max(240/800=0.3, 240/400=0.6) = 0.6
    expect(computeCoverScale(800, 400, 240, 240)).toBeCloseTo(0.6);
    // Contain = min(0.3, 0.6) = 0.3 => relative to Cover = 0.5
    expect(computeContainRelativeScale(800, 400, 240, 240)).toBeCloseTo(0.5);

    // Square image has Cover == Contain => relative scale 1.0
    expect(computeContainRelativeScale(500, 500, 240, 240)).toBeCloseTo(1.0);
  });

  it("clamps relative zoom values safely", () => {
    expect(clampRelativeScale(0.01)).toBe(0.25);
    expect(clampRelativeScale(20)).toBe(5.0);
    expect(clampRelativeScale(Number.NaN)).toBe(1.0);
  });

  it("defaults target geometry to 240x240 round when dial info is absent", () => {
    expect(resolveTargetGeometry(null)).toEqual({ width: 240, height: 240, shape: "round" });

    const squareMock: ClockDialInfo = {
      screenType: 0,
      shape: "square",
      grade: 0,
      width: 320,
      height: 320,
      mchModel: "K66",
      mainModel: "LJ733",
      config: 7,
      algorithm: 4,
      algorithmName: "JPEG (4)",
      versionCode: 0,
      customer: "TEST",
      pictureNums: 0,
      watchThemeVersion: 9,
      watchThemeShortPkgLength: 5000,
      thumbWidth: null,
      thumbHeight: null,
    };
    expect(resolveTargetGeometry(squareMock)).toEqual({
      width: 320,
      height: 320,
      shape: "square",
    });

    // Out-of-range malicious or corrupted dimensions must fall back safely to 240x240
    expect(
      resolveTargetGeometry({ ...squareMock, width: 32767, height: 32767 })
    ).toEqual({ width: 240, height: 240, shape: "round" });
    expect(
      resolveTargetGeometry({ ...squareMock, width: 8, height: 8 })
    ).toEqual({ width: 240, height: 240, shape: "round" });
  });

  it("enforces input image byte size and pixel dimension bounds", async () => {
    expect(() => validateInputImageFileSize(1024)).not.toThrow();
    expect(() => validateInputImageFileSize(MAX_INPUT_IMAGE_BYTES)).not.toThrow();
    expect(() => validateInputImageFileSize(0)).toThrow(ImageInputLimitError);
    expect(() => validateInputImageFileSize(MAX_INPUT_IMAGE_BYTES + 1)).toThrow(ImageInputLimitError);

    expect(() => validateInputImageDimensions(4032, 3024)).not.toThrow();
    expect(() => validateInputImageDimensions(MAX_INPUT_IMAGE_DIMENSION_PX, 4000)).not.toThrow();
    expect(() => validateInputImageDimensions(0, 240)).toThrow(ImageInputLimitError);
    expect(() => validateInputImageDimensions(MAX_INPUT_IMAGE_DIMENSION_PX + 1, 240)).toThrow(
      ImageInputLimitError
    );
    // 8000x8000 = 64MP exceeds MAX_INPUT_IMAGE_PIXELS (40MP)
    expect(() => validateInputImageDimensions(8000, 8000)).toThrow(ImageInputLimitError);

    const oversizedFile = { size: MAX_INPUT_IMAGE_BYTES + 1, name: "huge.jpg" } as File;
    await expect(loadLocalImageFile(oversizedFile)).rejects.toMatchObject({
      name: "ImageInputLimitError",
      code: "file_too_large",
    });
  });

  it("parses PNG, GIF, BMP, WebP, and JPEG headers and rejects image bombs before decoding", async () => {
    // PNG IHDR (20000x20000 in only 24 bytes)
    const pngBomb = new Uint8Array(24);
    pngBomb.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    pngBomb.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
    new DataView(pngBomb.buffer).setUint32(16, 20000, false);
    new DataView(pngBomb.buffer).setUint32(20, 20000, false);
    expect(inspectImageHeaderDimensions(pngBomb)).toEqual({ width: 20000, height: 20000 });

    // GIF89a (640x480)
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x80, 0x02, 0xe0, 0x01]);
    expect(inspectImageHeaderDimensions(gif)).toEqual({ width: 640, height: 480 });

    // BMP top-down (negative height -320 => 320)
    const bmp = new Uint8Array(26);
    bmp[0] = 0x42;
    bmp[1] = 0x4d;
    const bmpDv = new DataView(bmp.buffer);
    bmpDv.setUint32(14, 40, true);
    bmpDv.setInt32(18, 512, true);
    bmpDv.setInt32(22, -320, true);
    expect(inspectImageHeaderDimensions(bmp)).toEqual({ width: 512, height: 320 });

    // WebP VP8X (10000x10000)
    const webpX = new Uint8Array(30);
    webpX.set([0x52, 0x49, 0x46, 0x46], 0);
    webpX.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58], 8);
    const wMinus1 = 10000 - 1;
    const hMinus1 = 10000 - 1;
    webpX[24] = wMinus1 & 0xff;
    webpX[25] = (wMinus1 >> 8) & 0xff;
    webpX[26] = (wMinus1 >> 16) & 0xff;
    webpX[27] = hMinus1 & 0xff;
    webpX[28] = (hMinus1 >> 8) & 0xff;
    webpX[29] = (hMinus1 >> 16) & 0xff;
    expect(inspectImageHeaderDimensions(webpX)).toEqual({ width: 10000, height: 10000 });

    // WebP VP8L (300x200)
    const webpL = new Uint8Array(30);
    webpL.set([0x52, 0x49, 0x46, 0x46], 0);
    webpL.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c], 8);
    webpL[20] = 0x2f;
    new DataView(webpL.buffer).setUint32(21, (300 - 1) | ((200 - 1) << 14), true);
    expect(inspectImageHeaderDimensions(webpL)).toEqual({ width: 300, height: 200 });

    // WebP VP8 lossy (800x600)
    const webpLossy = new Uint8Array(30);
    webpLossy.set([0x52, 0x49, 0x46, 0x46], 0);
    webpLossy.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20], 8);
    webpLossy.set([0x9d, 0x01, 0x2a], 23);
    new DataView(webpLossy.buffer).setUint16(26, 800, true);
    new DataView(webpLossy.buffer).setUint16(28, 600, true);
    expect(inspectImageHeaderDimensions(webpLossy)).toEqual({ width: 800, height: 600 });

    // JPEG SOF2 (Progressive 9000x9000)
    const jpegBomb = new Uint8Array([
      0xff, 0xd8,
      0xff, 0xc2, 0x00, 0x0b, 0x08,
      (9000 >> 8) & 0xff, 9000 & 0xff,
      (9000 >> 8) & 0xff, 9000 & 0xff,
      0x03,
      0xff, 0xd9,
    ]);
    expect(inspectImageHeaderDimensions(jpegBomb)).toEqual({ width: 9000, height: 9000 });

    // Verify loadLocalImageFile rejects the tiny-byte PNG image bomb BEFORE calling URL.createObjectURL
    const createUrlSpy = vi.spyOn(URL, "createObjectURL");
    try {
      const bombFile = new File([pngBomb], "bomb.png", { type: "image/png" });
      await expect(loadLocalImageFile(bombFile)).rejects.toMatchObject({
        name: "ImageInputLimitError",
        code: "dimensions_too_large",
      });
      expect(createUrlSpy).not.toHaveBeenCalled();
    } finally {
      createUrlSpy.mockRestore();
    }
  });
});
