/**
 * @module __tests__/seoMetadata.test
 * Guards SEO, OGP, Twitter Card, JSON-LD, and bilingual `<noscript>` metadata in `index.html`.
 */

import { describe, expect, it } from "vitest";

const INDEX_HTML_URL = new URL("../../index.html", import.meta.url);
const PUBLIC_URL = "https://katsu2013.github.io/bg02-studio/";
const EXPECTED_TITLE = "BG02 Studio｜電子缶バッジBG02に写真を送る無料Webアプリ";
const EXPECTED_DESCRIPTION =
  "電子缶バッジBG02（E-BADGE）へ、ブラウザから写真を円形に整えてBluetooth転送できる無料PWA。画像は端末内だけで処理し、外部サーバーへ送信しません。Chrome／Edge対応、公式アプリ不要。";
const EXPECTED_IMAGE_URL = "https://katsu2013.github.io/bg02-studio/icons/icon-512.png";

/** Minimal `node:fs` shape avoiding `@types/node` while `tsconfig.json` targets `vite/client`. */
interface NodeFsModule {
  /** Reads a UTF-8 file synchronously from disk. */
  readonly readFileSync: (path: URL, encoding: "utf8") => string;
}

/** Loads `index.html` via Node's built-in `node:fs` module. */
async function readIndexHtml(): Promise<string> {
  const fsSpecifier: string = "node:fs";
  const fs = (await import(fsSpecifier)) as NodeFsModule;
  return fs.readFileSync(INDEX_HTML_URL, "utf8");
}

/**
 * Extracts a single attribute value from an HTML `<meta>` or `<link>` tag matching `attrName="attrValue"`.
 *
 * @param html - Raw HTML document string.
 * @param tag - Element name (`meta` or `link`).
 * @param keyAttr - Identifying attribute name (`name`, `property`, or `rel`).
 * @param keyValue - Expected value of `keyAttr`.
 * @param valueAttr - Attribute name whose value should be extracted (`content` or `href`).
 * @returns Extracted attribute value, or `null` when not found.
 */
function extractTagAttr(
  html: string,
  tag: "meta" | "link",
  keyAttr: string,
  keyValue: string,
  valueAttr: string
): string | null {
  const tagPattern = new RegExp(`<${tag}\\b[^>]*>`, "gi");
  const keyPattern = new RegExp(`${keyAttr}\\s*=\\s*"([^"]*)"`, "i");
  const valuePattern = new RegExp(`${valueAttr}\\s*=\\s*"([^"]*)"`, "i");

  for (const match of html.matchAll(tagPattern)) {
    const snippet = match[0];
    const keyMatch = snippet.match(keyPattern);
    if (keyMatch?.[1] === keyValue) {
      return snippet.match(valuePattern)?.[1] ?? null;
    }
  }
  return null;
}

const html = await readIndexHtml();

describe("index.html SEO & sharing metadata", () => {

  it("defines the expected page title and Japanese meta description", () => {
    const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
    expect(titleMatch?.[1]).toBe(EXPECTED_TITLE);

    expect(extractTagAttr(html, "meta", "name", "description", "content")).toBe(
      EXPECTED_DESCRIPTION
    );
  });

  it("sets canonical and og:url to the public GitHub Pages URL", () => {
    expect(extractTagAttr(html, "link", "rel", "canonical", "href")).toBe(PUBLIC_URL);
    expect(extractTagAttr(html, "meta", "property", "og:url", "content")).toBe(PUBLIC_URL);
  });

  it("sets OGP and Twitter Card metadata with absolute image URLs", () => {
    const ogImage = extractTagAttr(html, "meta", "property", "og:image", "content");
    const twitterImage = extractTagAttr(html, "meta", "name", "twitter:image", "content");

    expect(ogImage).toBe(EXPECTED_IMAGE_URL);
    expect(twitterImage).toBe(EXPECTED_IMAGE_URL);
    expect(ogImage).toMatch(/^https:\/\//);
    expect(twitterImage).toMatch(/^https:\/\//);

    expect(extractTagAttr(html, "meta", "property", "og:type", "content")).toBe("website");
    expect(extractTagAttr(html, "meta", "property", "og:site_name", "content")).toBe("BG02 Studio");
    expect(extractTagAttr(html, "meta", "property", "og:title", "content")).toBe(EXPECTED_TITLE);
    expect(extractTagAttr(html, "meta", "property", "og:description", "content")).toBe(
      EXPECTED_DESCRIPTION
    );
    expect(extractTagAttr(html, "meta", "property", "og:image:width", "content")).toBe("512");
    expect(extractTagAttr(html, "meta", "property", "og:image:height", "content")).toBe("512");
    expect(extractTagAttr(html, "meta", "property", "og:locale", "content")).toBe("ja_JP");

    expect(extractTagAttr(html, "meta", "name", "twitter:card", "content")).toBe("summary");
    expect(extractTagAttr(html, "meta", "name", "twitter:title", "content")).toBe(EXPECTED_TITLE);
    expect(extractTagAttr(html, "meta", "name", "twitter:description", "content")).toBe(
      EXPECTED_DESCRIPTION
    );
  });

  it("embeds valid WebApplication JSON-LD structured data", () => {
    const ldMatch = html.match(
      /<script\b[^>]*type\s*=\s*"application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/i
    );
    expect(ldMatch?.[1]).toBeTruthy();

    const parsed = JSON.parse(ldMatch![1]) as Record<string, unknown>;
    expect(parsed["@context"]).toBe("https://schema.org");
    expect(parsed["@type"]).toBe("WebApplication");
    expect(parsed.name).toBe("BG02 Studio");
    expect(parsed.url).toBe(PUBLIC_URL);
    expect(parsed.description).toBe(EXPECTED_DESCRIPTION);
    expect(parsed.applicationCategory).toBe("UtilitiesApplication");
    expect(parsed.operatingSystem).toBe("Windows, macOS, Linux, Android");
    expect(parsed.browserRequirements).toBe("Chrome or Edge with Web Bluetooth API");
    expect(parsed.inLanguage).toEqual(["ja", "en"]);
    expect(parsed.isAccessibleForFree).toBe(true);
    expect(parsed.offers).toEqual({
      "@type": "Offer",
      price: "0",
      priceCurrency: "JPY",
    });
  });

  it("provides both Japanese and English guidance inside <noscript>", () => {
    const noscriptMatch = html.match(/<noscript>([\s\S]*?)<\/noscript>/i);
    expect(noscriptMatch?.[1]).toBeTruthy();
    expect(noscriptMatch![1]).toContain("電子缶バッジBG02");
    expect(noscriptMatch![1]).toContain("BG02 electronic badge");
  });
});
