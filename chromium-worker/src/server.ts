import http from "node:http";
import puppeteer from "puppeteer-core";
import { checkBrowserReady } from "./readiness.mjs";
import { waitForPrintAssets } from "./print-assets.mjs";

const PORT = Number(process.env.PORT ?? 8090);
const EXECUTABLE_PATH =
  process.env.PUPPETEER_EXECUTABLE_PATH ??
  process.env.CHROME_EXECUTABLE_PATH ??
  undefined;
const IDLE_TIMEOUT_MS = Number(process.env.CHROMIUM_IDLE_TIMEOUT_MS ?? 60_000);
// Quotations allow up to 6 MiB of HTML before JSON escaping (api-server), so
// default to 8 MiB to leave headroom while keeping the request body bounded.
const MAX_PDF_BYTES = Number(process.env.MAX_PDF_BYTES ?? 8 * 1024 * 1024);
const PRIVATE_MAX_PDF_BYTES = 512 * 1024;
const PDF_PATH = "/v1/render/pdf";
const PRIVATE_PDF_PATH = "/v1/render/private-pdf";

if (!Number.isFinite(IDLE_TIMEOUT_MS) || IDLE_TIMEOUT_MS < 0) {
  throw new Error("CHROMIUM_IDLE_TIMEOUT_MS must be a non-negative number");
}
if (!Number.isInteger(MAX_PDF_BYTES) || MAX_PDF_BYTES <= 0) {
  throw new Error("MAX_PDF_BYTES must be a positive integer");
}

/** @type {Promise<import("puppeteer-core").Browser> | undefined} */
let browserPromise: Promise<import("puppeteer-core").Browser> | undefined;
let activeBrowserUsers = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

async function launchBrowser() {
  if (!EXECUTABLE_PATH) {
    throw new Error(
      "PUPPETEER_EXECUTABLE_PATH is required (install Chromium in the container image)",
    );
  }
  return puppeteer.launch({
    executablePath: EXECUTABLE_PATH,
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--font-render-hinting=none",
    ],
  });
}

async function getBrowser() {
  if (!browserPromise) {
    const pending = launchBrowser();
    browserPromise = pending;
    pending
      .then((browser) => {
        browser.once("disconnected", () => {
          if (browserPromise === pending) browserPromise = undefined;
        });
      })
      .catch(() => {
        if (browserPromise === pending) browserPromise = undefined;
      });
  }
  return browserPromise;
}

async function closeIdleBrowser() {
  if (activeBrowserUsers !== 0 || !browserPromise) return;
  const pending = browserPromise;
  browserPromise = undefined;
  try {
    const browser = await pending;
    await browser.close();
  } catch (error) {
    console.error("chromium-worker failed to close idle browser", error);
  }
}

function scheduleIdleBrowserClose() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = undefined;
    void closeIdleBrowser();
  }, IDLE_TIMEOUT_MS);
  idleTimer.unref();
}

async function withBrowserLease<T>(operation: () => Promise<T>) {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  }
  activeBrowserUsers += 1;
  try {
    return await operation();
  } finally {
    activeBrowserUsers -= 1;
    if (activeBrowserUsers === 0) scheduleIdleBrowserClose();
  }
}

async function withBrowser<T>(operation: (browser: import("puppeteer-core").Browser) => Promise<T>) {
  return withBrowserLease(async () => operation(await getBrowser()));
}

/**
 * @param {import("node:http").IncomingMessage} req
 * @returns {Promise<any>}
 */
async function readJsonBody(req: http.IncomingMessage, maxBytes?: number) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (maxBytes !== undefined && bytes > maxBytes) {
      throw new Error("render request exceeds the byte limit");
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) {
    return {};
  }
  return JSON.parse(raw);
}

/**
 * @param {{ html?: string; filename?: string; media?: string }} body
 * @returns {Promise<Buffer>}
 */
type Body = { html?: string; filename?: string; media?: string }

function safeFilename(value: string | undefined): string {
  const cleaned = (value?.trim() || "report.pdf").replace(/[^A-Za-z0-9._-]/g, "_")
  return cleaned.endsWith(".pdf") ? cleaned : `${cleaned}.pdf`
}

async function renderPdf(body: Body, privateDocument: boolean) {
  const html = body.html?.trim();
  if (!html) {
    throw new Error("html is required");
  }
  return withBrowser(async (browser) => {
    const context = privateDocument
      ? await browser.createBrowserContext()
      : browser.defaultBrowserContext();
    let page: import("puppeteer-core").Page | undefined;
    try {
      page = await context.newPage();
      if (privateDocument) {
        await page.setJavaScriptEnabled(false);
        await page.setOfflineMode(true);
        page.on("request", (request) => {
          if (!request.isInterceptResolutionHandled()) {
            void request.abort("blockedbyclient").catch(() => undefined);
          }
        });
        await page.setRequestInterception(true);
      }
      await page.emulateMediaType(body.media === "screen" ? "screen" : "print");
      await page.setContent(html, { waitUntil: "domcontentloaded" });
      if (!privateDocument) await waitForPrintAssets(page);
      const pdf = await page.pdf({
        format: "A4",
        printBackground: true,
        preferCSSPageSize: true,
        waitForFonts: !privateDocument,
        margin: { top: "16mm", right: "12mm", bottom: "16mm", left: "12mm" },
      });
      return Buffer.from(pdf);
    } finally {
      if (privateDocument) {
        await context.close();
      } else {
        await page?.close();
      }
    }
  });
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "chromium-worker-v1" }));
      return;
    }

    if (req.method === "GET" && req.url === "/health/ready") {
      try {
        await withBrowserLease(() => checkBrowserReady(() => getBrowser()));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, service: "chromium-worker-v1", ready: true }));
      } catch {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "not ready" }));
      }
      return;
    }

    if (req.method === "POST" && (req.url === PDF_PATH || req.url === PRIVATE_PDF_PATH)) {
      const privateDocument = req.url === PRIVATE_PDF_PATH;
      const body = await readJsonBody(
        req,
        privateDocument ? PRIVATE_MAX_PDF_BYTES : MAX_PDF_BYTES,
      );
      const pdf = await renderPdf(body, privateDocument);
      const filename = safeFilename(body.filename);
      res.writeHead(200, {
        "content-type": "application/pdf",
        "content-disposition": `inline; filename="${filename}"`,
        "cache-control": "no-store",
      });
      res.end(pdf);
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  } catch (error) {
    const message = req.url === PRIVATE_PDF_PATH
      ? "private PDF rendering failed"
      : error instanceof Error ? error.message : String(error);
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: message }));
  }
});

server.listen(PORT, () => {
  console.log(`chromium-worker listening on ${PORT}`);
});

process.on("SIGTERM", async () => {
  if (idleTimer) clearTimeout(idleTimer);
  activeBrowserUsers = 0;
  await closeIdleBrowser();
  server.close(() => process.exit(0));
});
