# Licensing Scope & Asset Notices

This file clarifies which assets in the `bg02-studio` repository are covered by the [MIT License](./LICENSE) and which files contain third-party materials excluded from the MIT License.

本ファイルは、`bg02-studio` リポジトリに含まれる各ファイル・画像アセットについて、[MIT License](./LICENSE) の適用範囲と、第三者権利物として MIT ライセンスの適用対象外となる資産を切り分けて明記するものです。

---

## 1. Covered by the MIT License / MIT ライセンス適用対象

Unless noted otherwise below, the following repository contents are Copyright (c) 2026 Katsu Yamazawa and licensed under the [MIT License](./LICENSE):

- Source code, tests, build configuration, and web manifests (`src/`, `tests/`, `index.html`, `vite.config.ts`, `tsconfig.json`, `typedoc.json`, `package.json`, `public/manifest.webmanifest`, `.github/`)
- Project documentation text (`README.md`, `README.en.md`, `docs/*.md`)
- Project-created app icons (`public/icons/icon-192.png`, `public/icons/icon-512.png`, `public/icons/studio.svg`)
- Author-captured hardware teardown photographs of the PCB and enclosure interior (EXIF metadata stripped, background cropped/blurred):
  - `docs/hardware-assets/01-interior-pcb-front.jpg`
  - `docs/hardware-assets/02-display-fpc-and-pcb.jpg`
  - `docs/hardware-assets/03-pcb-back-and-charging-pins.jpg`
- Bundled demo sample image included with the application (`public/sample-fuji.jpg`) — provided as a project sample asset for local preview/testing inside BG02 Studio.

---

## 2. Excluded from the MIT License (Third-Party Materials) / MIT ライセンス適用対象外（第三者権利物）

The following files are photographs of the printed manufacturer manual (`E-BADGE MANUAL`) included with the physical BG02 hardware, kept strictly for technical documentation and regulatory/specification reference in [docs/HARDWARE.md](./docs/HARDWARE.md):

- `docs/hardware-assets/04-manual-overview.jpg`
- `docs/hardware-assets/05-manual-ota.jpg`
- `docs/hardware-assets/06-manual-fcc-regulatory.jpg`

All text, diagrams, layout, logos, and trademarks appearing in the photographed manufacturer manual remain the property of their respective copyright holders and trademark owners. **These three files are NOT licensed under the MIT License** and may not be redistributed or reused under MIT terms without permission from the respective rights holders.

上記 3 点は、実機 BG02 に付属するメーカー製取扱説明書（`E-BADGE MANUAL`）を仕様・認証表記の記録および参照目的で撮影したものです。紙面に記載された文章・図版・商標・ロゴ等の権利は各原権利者に帰属しており、**本リポジトリの MIT ライセンスの適用対象外**です。

---

## 3. Trademarks & Non-Affiliation / 商標および非公式表記

- Product, chip, and software names mentioned in documentation (such as `BG02`, `E-BADGE`, `SuperBand`, `JieLi`, `Hynitron`, and `Bluetooth`) are trademarks or product designations of their respective owners.
- `BG02 Studio` is an independent, unofficial open-source project and is not affiliated with, endorsed by, or sponsored by the device manufacturer.
- No vendor APK binaries, firmware images, or proprietary SDK binaries are included in this repository.
