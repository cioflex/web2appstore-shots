import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { chromium, devices } from "playwright";
import sharp from "sharp";

const OUTPUT_PROFILES = [
  { folder: "iphone_6_5_1290x2796", width: 1290, height: 2796 },
  { folder: "iphone_6_9_1320x2868", width: 1320, height: 2868 },
  { folder: "iphone17_6_3_1206x2622", width: 1206, height: 2622 },
];
const BASE_PROFILE = OUTPUT_PROFILES[0];
const TARGET_WIDTH = BASE_PROFILE.width;
const TARGET_HEIGHT = BASE_PROFILE.height;
const DEFAULT_COUNT = 6;
const DEFAULT_MODE = "auto";
const DEFAULT_OUT = "./out";
const DEFAULT_GAP = 0;
const NAV_TIMEOUT_MS = 60_000;
const DEFAULT_EXPORT_SELECTOR = "#export";
const PRESET_APPSTORE_SELECTOR = ".flex.flex-col.items-center";

function helpText() {
  return `
Usage:
  node exporter.mjs --url https://example.com [--count 6] [--out ./out] [--mode auto|grid] [--selector ".block"] [--gap 0]

Environment variables:
  URL, COUNT, OUT, MODE, SELECTOR, GAP

Examples:
  URL="https://xxxx.lovable.app" node exporter.mjs
  URL="https://xxxx.lovable.app" COUNT=6 MODE=grid GAP=40 OUT=out node exporter.mjs
  URL="https://xxxx.lovable.app" MODE=auto COUNT=6 node exporter.mjs
  URL="https://xxxx.lovable.app" MODE=auto SELECTOR=".screenshot-block" node exporter.mjs
  URL="https://xxxx.lovable.app" MODE=auto SELECTOR="#export" COUNT=6 node exporter.mjs
`;
}

function parseCli(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;

    const eq = token.indexOf("=");
    if (eq !== -1) {
      out[token.slice(2, eq)] = token.slice(eq + 1);
      continue;
    }

    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      out[key] = "true";
      continue;
    }
    out[key] = next;
    i += 1;
  }
  return out;
}

function pick(args, argName, envName, fallback = undefined) {
  if (args[argName] !== undefined) return args[argName];
  if (process.env[envName] !== undefined) return process.env[envName];
  return fallback;
}

function assertOptionValue(args, key) {
  if (args[key] === "true") {
    throw new Error(`Missing value for --${key}. Example: --${key} <value>`);
  }
}

function toPositiveInt(v, label) {
  const n = Number.parseInt(String(v), 10);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`${label} must be a positive integer. Received: ${v}`);
  }
  return n;
}

function toNonNegativeInt(v, label) {
  const n = Number.parseInt(String(v), 10);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`${label} must be a non-negative integer. Received: ${v}`);
  }
  return n;
}

function validateUrl(raw) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid URL: ${raw}`);
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error(`URL protocol must be http or https. Received: ${parsed.protocol}`);
  }
  return parsed.toString();
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

async function ensureOutDir(outDir) {
  await fs.mkdir(outDir, { recursive: true });
}

async function clearPngFilesInDir(dir) {
  let files = [];
  try {
    files = await fs.readdir(dir);
  } catch {
    files = [];
  }
  const toDelete = files.filter((f) => f === "full.png" || /^\d{2}\.png$/i.test(f) || /^\.raw-\d{2}\.png$/i.test(f));
  await Promise.all(
    toDelete.map(async (f) => {
      try {
        await fs.unlink(path.join(dir, f));
      } catch {
        // ignore
      }
    })
  );
}

function profileDir(outDir, profile) {
  return path.join(outDir, profile.folder);
}

async function prepareOutputFolders(outDir) {
  await clearPngFilesInDir(outDir);
  for (const profile of OUTPUT_PROFILES) {
    const dir = profileDir(outDir, profile);
    await fs.mkdir(dir, { recursive: true });
    await clearPngFilesInDir(dir);
  }
}

async function disableAnimations(page) {
  await page.addStyleTag({
    content: `
      *,
      *::before,
      *::after {
        animation: none !important;
        transition: none !important;
        caret-color: transparent !important;
      }
      html { scroll-behavior: auto !important; }
    `,
  });
}

async function triggerLazyLoad(page) {
  await page.evaluate(async () => {
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const pageHeight = () =>
      Math.max(document.documentElement?.scrollHeight || 0, document.body?.scrollHeight || 0);

    let prevHeight = 0;
    for (let round = 0; round < 6; round += 1) {
      const total = pageHeight();
      const step = Math.max(Math.floor((window.innerHeight || 900) * 0.72), 240);
      for (let y = 0; y < total; y += step) {
        window.scrollTo(0, y);
        await wait(220);
      }
      window.scrollTo(0, total);
      await wait(520);
      const now = pageHeight();
      if (Math.abs(now - prevHeight) < 4) break;
      prevHeight = now;
    }

    const totalBack = pageHeight();
    const stepBack = Math.max(Math.floor((window.innerHeight || 900) * 0.72), 240);
    for (let y = totalBack; y > 0; y -= stepBack) {
      window.scrollTo(0, y);
      await wait(150);
    }
    window.scrollTo(0, 0);
    await wait(350);
  });
}

async function captureSelectorElementRawShots(page, selector, count, outDir) {
  const locator = page.locator(selector);
  const total = await locator.count();
  if (total === 0) {
    throw new Error(`Selector matched zero elements: ${selector}`);
  }
  if (total < count) {
    throw new Error(`Selector matched ${total} elements but COUNT=${count}.`);
  }

  const rawPaths = [];
  for (let i = 0; i < count; i += 1) {
    const item = locator.nth(i);
    await item.waitFor({ state: "attached", timeout: 8_000 });

    // Bring element to center, including horizontally scrollable containers.
    await page.evaluate(
      ({ sel, idx }) => {
        const nodes = document.querySelectorAll(sel);
        const el = nodes[idx];
        if (!el) return;

        const centerInScrollableAncestors = (target) => {
          let p = target.parentElement;
          while (p) {
            const canScrollY = p.scrollHeight > p.clientHeight + 1;
            const canScrollX = p.scrollWidth > p.clientWidth + 1;
            if (canScrollX || canScrollY) {
              const tr = target.getBoundingClientRect();
              const pr = p.getBoundingClientRect();
              if (canScrollX) {
                p.scrollLeft += tr.left + tr.width / 2 - (pr.left + pr.width / 2);
              }
              if (canScrollY) {
                p.scrollTop += tr.top + tr.height / 2 - (pr.top + pr.height / 2);
              }
            }
            p = p.parentElement;
          }
        };

        centerInScrollableAncestors(el);
        el.scrollIntoView({ behavior: "instant", block: "center", inline: "center" });
      },
      { sel: selector, idx: i }
    );

    await page.waitForTimeout(220);
    const rawPath = path.join(outDir, `.raw-${pad2(i + 1)}.png`);
    await item.screenshot({
      path: rawPath,
      type: "png",
      animations: "disabled",
      omitBackground: false,
    });
    rawPaths.push(rawPath);
  }

  return rawPaths;
}

async function resizeToProfile(inputPathOrBuffer, outPath, profile) {
  await sharp(inputPathOrBuffer, { limitInputPixels: false })
    .resize({
      width: profile.width,
      height: profile.height,
      fit: "cover",
      position: "centre",
      kernel: sharp.kernel.lanczos3,
    })
    .png({ compressionLevel: 9, adaptiveFiltering: false })
    .toFile(outPath);

  const outMeta = await sharp(outPath).metadata();
  if (outMeta.width !== profile.width || outMeta.height !== profile.height) {
    throw new Error(
      `${path.basename(outPath)} has wrong size: ${outMeta.width}x${outMeta.height}, expected ${profile.width}x${profile.height}`
    );
  }
}

async function writeFromRawElement(rawPath, outPath, profile) {
  const input = sharp(rawPath, { limitInputPixels: false });
  const meta = await input.metadata();
  if (!meta.width || !meta.height || meta.width < 2 || meta.height < 2) {
    throw new Error(`Invalid raw selector screenshot: ${path.basename(rawPath)}`);
  }

  await resizeToProfile(rawPath, outPath, profile);
}

async function cleanupRawElementShots(rawPaths) {
  await Promise.all(
    rawPaths.map(async (p) => {
      try {
        await fs.unlink(p);
      } catch {
        // ignore
      }
    })
  );
}

async function writeProfileSetFromRawShots(outDir, rawPaths) {
  for (let i = 0; i < rawPaths.length; i += 1) {
    for (const profile of OUTPUT_PROFILES) {
      const outPath = path.join(profileDir(outDir, profile), `${pad2(i + 1)}.png`);
      await writeFromRawElement(rawPaths[i], outPath, profile);
    }
  }
}

async function detectAutoRects(page, selector, count) {
  return page.evaluate(
    ({ selectorArg, presetSelector, countArg }) => {
      const toRect = (el) => {
        const r = el.getBoundingClientRect();
        return {
          top: r.top + window.scrollY,
          left: r.left + window.scrollX,
          width: r.width,
          height: r.height,
        };
      };

      const validRect = (r) => r.width > 1 && r.height > 1;
      const sortTop = (a, b) => a.top - b.top;

      const dedupeByTop = (rects, minDelta) => {
        const sorted = rects.slice().sort(sortTop);
        const out = [];
        for (const r of sorted) {
          const prev = out[out.length - 1];
          if (!prev || Math.abs(r.top - prev.top) >= minDelta) out.push(r);
        }
        return out;
      };

      const buildScopeFromRects = (rects) => {
        if (!rects.length) return null;
        let left = rects[0].left;
        let top = rects[0].top;
        let right = rects[0].left + rects[0].width;
        let bottom = rects[0].top + rects[0].height;
        for (const r of rects.slice(1)) {
          left = Math.min(left, r.left);
          top = Math.min(top, r.top);
          right = Math.max(right, r.left + r.width);
          bottom = Math.max(bottom, r.top + r.height);
        }
        return { left, top, width: right - left, height: bottom - top };
      };

      const detectBySelector = (sel, sourceTag) => {
        const nodes = Array.from(document.querySelectorAll(sel));
        if (!nodes.length) return null;

        const directRects = nodes.map(toRect).filter(validRect).sort(sortTop);
        if (!directRects.length) return null;

        // If a single container is selected, try to extract screenshot blocks from its children.
        if (nodes.length === 1) {
          const root = nodes[0];
          const rootRect = toRect(root);
          const viewportH = window.innerHeight || 932;
          const minChildHeight = Math.max(160, viewportH * 0.24);
          const minChildWidth = Math.max(160, rootRect.width * 0.55);
          const rootBottom = rootRect.top + rootRect.height + 2;

          const withinRoot = (r) => r.top >= rootRect.top - 2 && r.top + r.height <= rootBottom;

          const childRects = Array.from(root.children)
            .map(toRect)
            .filter((r) => validRect(r) && r.width >= minChildWidth && r.height >= minChildHeight && withinRoot(r));
          const dedupedChildren = dedupeByTop(childRects, viewportH * 0.12);
          if (dedupedChildren.length >= Math.min(2, countArg)) {
            return { rects: dedupedChildren, scopeRect: rootRect, source: `${sourceTag}:children` };
          }

          const deepRects = Array.from(root.querySelectorAll("*"))
            .map(toRect)
            .filter((r) => validRect(r) && r.width >= minChildWidth && r.height >= minChildHeight && withinRoot(r));
          const dedupedDeep = dedupeByTop(deepRects, viewportH * 0.12);
          if (dedupedDeep.length >= Math.min(2, countArg)) {
            return { rects: dedupedDeep, scopeRect: rootRect, source: `${sourceTag}:descendants` };
          }

          return { rects: directRects, scopeRect: rootRect, source: `${sourceTag}:single` };
        }

        return {
          rects: dedupeByTop(directRects, (window.innerHeight || 932) * 0.12),
          scopeRect: buildScopeFromRects(directRects),
          source: `${sourceTag}:matches`,
        };
      };

      if (selectorArg) {
        const explicit = detectBySelector(selectorArg, "selector");
        if (!explicit) return { rects: [], scopeRect: null, source: "selector:none" };
        return explicit;
      }

      const preset = detectBySelector(presetSelector, "preset");
      if (preset && preset.rects.length >= 2) return preset;

      const viewportW = window.innerWidth || 430;
      const viewportH = window.innerHeight || 932;
      const candidates = new Set();
      const guessSelectors = [
        "section",
        "article",
        "main > div",
        "main > section",
        "[class*='screen']",
        "[id*='screen']",
        "[class*='shot']",
        "[data-testid*='screen']",
        "body > div",
      ];
      for (const sel of guessSelectors) {
        for (const el of document.querySelectorAll(sel)) candidates.add(el);
      }
      const rects = Array.from(candidates)
        .map(toRect)
        .filter((r) => r.width >= viewportW * 0.72 && r.height >= viewportH * 0.45)
        .sort(sortTop);
      const deduped = dedupeByTop(rects, viewportH * 0.14);
      return { rects: deduped, scopeRect: null, source: "heuristic" };
    },
    { selectorArg: selector || "", presetSelector: PRESET_APPSTORE_SELECTOR, countArg: count }
  );
}

async function capture({ url, outDir, mode, selector, count }) {
  const base = devices["iPhone 14 Pro Max"];
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    ...base,
    viewport: { width: 430, height: 932 },
    deviceScaleFactor: 3,
  });
  const page = await context.newPage();
  const fullPath = path.join(outDir, "full.png");

  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});

    await disableAnimations(page);
    await triggerLazyLoad(page);
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(400);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(120);

    const empty = await page.evaluate(() => {
      const h = Math.max(document.documentElement?.scrollHeight || 0, document.body?.scrollHeight || 0);
      const children = document.body?.children?.length || 0;
      const txt = document.body?.innerText?.trim() || "";
      return h < 10 || (children === 0 && txt.length === 0);
    });
    if (empty) throw new Error("Page appears empty. Check URL or access restrictions.");

    let autoRectsCss = [];
    let autoScopeCss = null;
    let autoSource = "";
    let selectorRawShots = [];
    if (mode === "auto") {
      if (selector) {
        selectorRawShots = await captureSelectorElementRawShots(page, selector, count, outDir);
      } else {
        const detected = await detectAutoRects(page, selector, count);
        autoRectsCss = detected.rects || [];
        autoScopeCss = detected.scopeRect || null;
        autoSource = detected.source || "";
      }
    }

    await page.screenshot({
      path: fullPath,
      fullPage: true,
      type: "png",
      animations: "disabled",
    });

    return {
      fullPath,
      viewportCssWidth: 430,
      autoRectsCss,
      autoScopeCss,
      autoSource,
      selectorRawShots,
    };
  } finally {
    await context.close();
    await browser.close();
  }
}

function cssRectToRawPx(rectCss, pxPerCss) {
  return {
    left: Math.round(rectCss.left * pxPerCss),
    top: Math.round(rectCss.top * pxPerCss),
    width: Math.round(rectCss.width * pxPerCss),
    height: Math.round(rectCss.height * pxPerCss),
  };
}

function mapRawRectToNormalized(rawRect, transform) {
  let { left, top, width, height } = rawRect;
  if (transform.kind === "crop") {
    left -= transform.cropLeft;
  } else if (transform.kind === "scale") {
    left = Math.round(left * transform.scale);
    top = Math.round(top * transform.scale);
    width = Math.round(width * transform.scale);
    height = Math.round(height * transform.scale);
  }
  return { left, top, width, height };
}

async function normalizeFull(fullPath) {
  const src = sharp(fullPath, { limitInputPixels: false });
  const meta = await src.metadata();
  if (!meta.width || !meta.height) throw new Error("full.png metadata is unavailable.");
  if (meta.width < 20 || meta.height < 20) throw new Error(`full.png too small: ${meta.width}x${meta.height}`);

  let pipeline = sharp(fullPath, { limitInputPixels: false });
  let transform = { kind: "none", scale: 1, cropLeft: 0 };

  if (meta.width > TARGET_WIDTH) {
    const cropLeft = Math.floor((meta.width - TARGET_WIDTH) / 2);
    pipeline = pipeline.extract({ left: cropLeft, top: 0, width: TARGET_WIDTH, height: meta.height });
    transform = { kind: "crop", scale: 1, cropLeft };
  } else if (meta.width < TARGET_WIDTH) {
    const scale = TARGET_WIDTH / meta.width;
    const newHeight = Math.round(meta.height * scale);
    pipeline = pipeline.resize({
      width: TARGET_WIDTH,
      height: newHeight,
      fit: "fill",
      kernel: sharp.kernel.lanczos3,
    });
    transform = { kind: "scale", scale, cropLeft: 0 };
  }

  const normalizedBuffer = await pipeline.png({ compressionLevel: 9, adaptiveFiltering: false }).toBuffer();
  const normalizedMeta = await sharp(normalizedBuffer).metadata();
  if (normalizedMeta.width !== TARGET_WIDTH) {
    throw new Error(`Width normalization failed. Expected ${TARGET_WIDTH}, got ${normalizedMeta.width}`);
  }
  if (!normalizedMeta.height || normalizedMeta.height < TARGET_HEIGHT) {
    throw new Error(`Image height is not enough for slicing: ${normalizedMeta.height}`);
  }

  return { rawMeta: meta, normalizedMeta, normalizedBuffer, transform };
}

function computeGridTops(imageHeight, count, gap) {
  if (count === 1) {
    return [clamp(Math.round((imageHeight - TARGET_HEIGHT) / 2), 0, Math.max(0, imageHeight - TARGET_HEIGHT))];
  }
  if (imageHeight <= TARGET_HEIGHT) return Array.from({ length: count }, () => 0);

  const required = count * TARGET_HEIGHT + (count - 1) * gap;
  if (imageHeight >= required) {
    return Array.from({ length: count }, (_, i) => i * (TARGET_HEIGHT + gap));
  }
  const step = (imageHeight - TARGET_HEIGHT) / (count - 1);
  return Array.from({ length: count }, (_, i) => Math.round(i * step));
}

function scopeTopRange({
  scopeRectCss,
  rawWidth,
  viewportCssWidth,
  transform,
  normalizedHeight,
}) {
  const maxBaseTop = Math.max(0, normalizedHeight - TARGET_HEIGHT);
  if (!scopeRectCss) return { minTop: 0, maxTop: maxBaseTop };

  const pxPerCss = rawWidth / viewportCssWidth;
  const rawScope = cssRectToRawPx(scopeRectCss, pxPerCss);
  const nScope = mapRawRectToNormalized(rawScope, transform);
  const scopeTop = clamp(Math.round(nScope.top), 0, maxBaseTop);
  const scopeBottom = clamp(Math.round(nScope.top + nScope.height), TARGET_HEIGHT, normalizedHeight);
  const scopeMaxTop = Math.max(scopeTop, clamp(scopeBottom - TARGET_HEIGHT, 0, maxBaseTop));
  return { minTop: scopeTop, maxTop: scopeMaxTop };
}

function computeScopedGridTops({
  scopeRectCss,
  count,
  gap,
  rawWidth,
  viewportCssWidth,
  transform,
  normalizedHeight,
}) {
  const { minTop, maxTop } = scopeTopRange({
    scopeRectCss,
    rawWidth,
    viewportCssWidth,
    transform,
    normalizedHeight,
  });
  if (maxTop === minTop) return Array.from({ length: count }, () => minTop);
  const localHeight = maxTop - minTop + TARGET_HEIGHT;
  const local = computeGridTops(localHeight, count, gap);
  return local.map((t) => clamp(minTop + t, minTop, maxTop));
}

function computeAutoTops({
  rectsCss,
  count,
  rawWidth,
  viewportCssWidth,
  transform,
  normalizedHeight,
  scopeRectCss,
}) {
  const pxPerCss = rawWidth / viewportCssWidth;
  const { minTop, maxTop } = scopeTopRange({
    scopeRectCss,
    rawWidth,
    viewportCssWidth,
    transform,
    normalizedHeight,
  });

  const tops = [];
  for (const rectCss of rectsCss.slice(0, count)) {
    const rawRect = cssRectToRawPx(rectCss, pxPerCss);
    const nRect = mapRawRectToNormalized(rawRect, transform);
    const centerY = nRect.top + nRect.height / 2;
    const wantedTop = Math.round(centerY - TARGET_HEIGHT / 2);
    tops.push(clamp(wantedTop, minTop, maxTop));
  }
  return tops;
}

async function extractBaseSlice(normalizedBuffer, normalizedHeight, top) {
  const safeTop = clamp(Math.round(top), 0, Math.max(0, normalizedHeight - TARGET_HEIGHT));
  return sharp(normalizedBuffer)
    .extract({ left: 0, top: safeTop, width: TARGET_WIDTH, height: TARGET_HEIGHT })
    .png({ compressionLevel: 9, adaptiveFiltering: false })
    .toBuffer();
}

async function writeProfileSlicesFromTops(outDir, normalizedBuffer, normalizedHeight, tops) {
  for (let i = 0; i < tops.length; i += 1) {
    const sliceBuffer = await extractBaseSlice(normalizedBuffer, normalizedHeight, tops[i]);
    for (const profile of OUTPUT_PROFILES) {
      const outPath = path.join(profileDir(outDir, profile), `${pad2(i + 1)}.png`);
      if (profile.width === TARGET_WIDTH && profile.height === TARGET_HEIGHT) {
        await sharp(sliceBuffer).png({ compressionLevel: 9, adaptiveFiltering: false }).toFile(outPath);
        const meta = await sharp(outPath).metadata();
        if (meta.width !== profile.width || meta.height !== profile.height) {
          throw new Error(`${path.basename(outPath)} has wrong size: ${meta.width}x${meta.height}`);
        }
      } else {
        await resizeToProfile(sliceBuffer, outPath, profile);
      }
    }
  }
}

async function run() {
  const args = parseCli(process.argv.slice(2));
  if (args.help === "true" || args.h === "true") {
    console.log(helpText());
    return;
  }

  assertOptionValue(args, "url");
  assertOptionValue(args, "count");
  assertOptionValue(args, "out");
  assertOptionValue(args, "mode");
  assertOptionValue(args, "selector");
  assertOptionValue(args, "gap");

  const rawUrl = pick(args, "url", "URL");
  if (!rawUrl) {
    console.log(helpText());
    throw new Error("URL is required. Use --url or URL env.");
  }

  const mode = String(pick(args, "mode", "MODE", DEFAULT_MODE)).toLowerCase();
  if (!["auto", "grid"].includes(mode)) {
    throw new Error(`MODE must be "auto" or "grid". Received: ${mode}`);
  }

  const count = toPositiveInt(pick(args, "count", "COUNT", DEFAULT_COUNT), "COUNT");
  const gap = toNonNegativeInt(pick(args, "gap", "GAP", DEFAULT_GAP), "GAP");
  const outDir = path.resolve(String(pick(args, "out", "OUT", DEFAULT_OUT)));
  const selectorInput = String(pick(args, "selector", "SELECTOR", "") || "");
  const selector =
    mode === "auto" ? (selectorInput || DEFAULT_EXPORT_SELECTOR) : selectorInput;
  const url = validateUrl(String(rawUrl));

  await ensureOutDir(outDir);
  await prepareOutputFolders(outDir);

  console.log("[1/4] Opening page and capturing full screenshot...");
  const cap = await capture({ url, outDir, mode, selector, count });

  if (mode === "auto" && selector) {
    const rawShots = cap.selectorRawShots || [];
    if (rawShots.length !== count) {
      throw new Error(
        `Selector capture produced ${rawShots.length} raw screenshots, expected ${count}.`
      );
    }

    console.log("[2/4] Exporting selector elements into device folders...");
    try {
      await writeProfileSetFromRawShots(outDir, rawShots);
    } finally {
      await cleanupRawElementShots(rawShots);
    }

    console.log("[3/4] Validation complete.");
    console.log(`\nDone: ${outDir}`);
    console.log(`- ${path.join(outDir, "full.png")}`);
    for (const profile of OUTPUT_PROFILES) {
      console.log(`- ${profileDir(outDir, profile)}`);
    }
    console.log("\nInfo: selector mode used element-by-element capture (no repeated vertical slicing).");
    console.log(`Info: focused selector = ${selector}`);
    return;
  }

  console.log("[2/4] Normalizing full.png for exact slicing width...");
  const norm = await normalizeFull(cap.fullPath);
  const { rawMeta, normalizedMeta, normalizedBuffer, transform } = norm;

  let sliceTops = [];
  let strategy = mode;

  if (mode === "auto") {
    const rects = cap.autoRectsCss || [];
    if (selector && rects.length === 0) {
      throw new Error(`Selector matched zero elements: ${selector}`);
    }

    if (rects.length >= count) {
      sliceTops = computeAutoTops({
        rectsCss: rects,
        count,
        rawWidth: rawMeta.width,
        viewportCssWidth: cap.viewportCssWidth,
        transform,
        normalizedHeight: normalizedMeta.height,
        scopeRectCss: cap.autoScopeCss,
      });
    } else if (cap.autoScopeCss) {
      strategy = "grid-scoped";
      sliceTops = computeScopedGridTops({
        scopeRectCss: cap.autoScopeCss,
        count,
        gap,
        rawWidth: rawMeta.width,
        viewportCssWidth: cap.viewportCssWidth,
        transform,
        normalizedHeight: normalizedMeta.height,
      });
      console.warn(
        `[WARN] Auto found ${rects.length} blocks; used scoped grid fallback inside selector/preset area (${cap.autoSource || "auto"}).`
      );
    } else {
      strategy = "grid";
      sliceTops = computeGridTops(normalizedMeta.height, count, gap);
      console.warn(`[WARN] Auto found ${rects.length} blocks; used full-page grid fallback.`);
    }
  } else {
    sliceTops = computeGridTops(normalizedMeta.height, count, gap);
  }

  if (sliceTops.length !== count) {
    throw new Error(`Slicing produced ${sliceTops.length} outputs, expected ${count}.`);
  }

  console.log(`[3/4] Writing ${count} PNG files (${strategy}) into device folders...`);
  await writeProfileSlicesFromTops(outDir, normalizedBuffer, normalizedMeta.height, sliceTops);

  console.log("[4/4] Validation complete.");
  console.log(`\nDone: ${outDir}`);
  console.log(`- ${path.join(outDir, "full.png")}`);
  for (const profile of OUTPUT_PROFILES) {
    console.log(`- ${profileDir(outDir, profile)}`);
  }
  console.log(
    `\nInfo: full.png raw=${rawMeta.width}x${rawMeta.height}, slicing-base=${normalizedMeta.width}x${normalizedMeta.height}`
  );
}

run().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`ERROR: ${msg}`);
  process.exitCode = 1;
});
