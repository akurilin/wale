import { readHugoMeta } from "../lib/document/hugo-meta";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, test } from "./helpers/test";
import sharp from "sharp";
import { E2E_APP_URL } from "./global-setup";
import {
  createParagraphDocument,
  readStoredDocument,
  resetTestDatabase,
  seedDocument,
} from "./helpers/storage";
import { MOCK_HUGO_FILL } from "../lib/assistant/mock-model";
import { renameDocument } from "../lib/document/storage";

/** Unzips a Hugo export into a fresh temp dir and returns its single bundle folder and index.md. */
function unzipHugoBundle(zipBytes: Buffer): { slug: string; indexMd: string } {
  fs.mkdirSync("/tmp/wale", { recursive: true });
  const dir = fs.mkdtempSync("/tmp/wale/hugo-meta-e2e-");
  const zipPath = path.join(dir, "bundle.zip");
  fs.writeFileSync(zipPath, zipBytes);
  execFileSync("unzip", ["-q", zipPath, "-d", path.join(dir, "out")]);
  const [slug] = fs.readdirSync(path.join(dir, "out"));
  const indexMd = fs.readFileSync(path.join(dir, "out", slug, "index.md"), "utf8");
  fs.rmSync(dir, { recursive: true, force: true });
  return { slug, indexMd };
}

async function makeTestPng(
  width: number,
  height: number,
  color: { r: number; g: number; b: number },
): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { ...color, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

async function makeTestJpegWithExif(): Promise<Buffer> {
  return sharp({
    create: {
      width: 64,
      height: 40,
      channels: 3,
      background: { r: 20, g: 120, b: 180 },
    },
  })
    .withExif({
      IFD0: {
        ImageDescription: "Sensitive GPS Camera Note",
        Software: "TestCamera",
      },
    })
    .jpeg({ quality: 90 })
    .toBuffer();
}

test.describe("Images & Hugo Export", () => {
  test.afterEach(async () => {
    await resetTestDatabase();
  });

  test("drag-and-drop upload, EXIF wipe, alt/caption persistence, security guards, and revision recovery", async ({
    page,
    request,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument("Opening paragraph before image."),
      "Image Smoke Article",
    );

    // 1. Security guards: SVG rejected (415), EXIF stripped on JPEG upload
    const svgRes = await request.post("/api/assets", {
      headers: { origin: E2E_APP_URL },
      multipart: {
        file: {
          name: "xss.svg",
          mimeType: "image/svg+xml",
          buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
        },
      },
    });
    expect(svgRes.status()).toBe(415);

    const exifJpeg = await makeTestJpegWithExif();
    expect((await sharp(exifJpeg).metadata()).exif).toBeTruthy();
    const jpegRes = await request.post("/api/assets", {
      headers: { origin: E2E_APP_URL },
      multipart: {
        file: {
          name: "Camera Photo.JPEG",
          mimeType: "image/jpeg",
          buffer: exifJpeg,
        },
      },
    });
    expect(jpegRes.status()).toBe(201);
    const jpegBody = (await jpegRes.json()) as {
      asset: { id: string; filename: string; width: number; height: number };
    };
    expect(jpegBody.asset.filename).toBe("camera-photo.jpg");
    expect(jpegBody.asset.width).toBe(64);
    expect(jpegBody.asset.height).toBe(40);

    const fetchedJpeg = await request.get(`/api/assets/${jpegBody.asset.id}`);
    expect(fetchedJpeg.status()).toBe(200);
    expect(fetchedJpeg.headers()["x-content-type-options"]).toBe("nosniff");
    expect(fetchedJpeg.headers()["cache-control"]).toContain("immutable");
    const strippedMeta = await sharp(await fetchedJpeg.body()).metadata();
    expect(strippedMeta.exif).toBeUndefined();

    // Malformed `url: "blob:..."` on an img block must be rejected by PUT validator
    const badPut = await request.put(`/api/document?id=${doc.id}`, {
      headers: { origin: E2E_APP_URL },
      data: {
        content: [
          {
            id: "badimg1",
            type: "img",
            assetId: jpegBody.asset.id,
            url: "blob:http://localhost/fake",
            children: [{ text: "" }],
          },
        ],
      },
    });
    expect(badPut.status()).toBe(400);

    // 2. Drag-and-drop PNG into the live editor
    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    const pngBytes = await makeTestPng(120, 80, { r: 18, g: 148, b: 114 });
    const pngBase64 = pngBytes.toString("base64");

    await page.evaluate(
      ({ b64, name }) => {
        const paper = document.querySelector('[data-testid="editor-paper"]');
        if (!paper) throw new Error("Missing editor paper");
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const file = new File([bytes], name, { type: "image/png" });
        const dt = new DataTransfer();
        dt.items.add(file);
        paper.dispatchEvent(
          new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }),
        );
      },
      { b64: pngBase64, name: "Architecture Diagram.png" },
    );

    const imageBlock = page.getByTestId("image-block").first();
    await expect(imageBlock).toBeVisible({ timeout: 5000 });
    const imgEl = imageBlock.locator("img");
    await expect(imgEl).toHaveAttribute("width", "120");
    await expect(imgEl).toHaveAttribute("height", "80");

    // Edit alt text and caption
    await imageBlock.hover();
    await imageBlock.getByTestId("image-alt-toggle").click();
    await imageBlock.getByTestId("image-alt-input").fill("System diagram");
    await imageBlock.getByTestId("image-alt-input").press("Enter");
    await imageBlock.getByTestId("image-caption-input").fill("Figure 1: Flow");

    await expect(page.getByTestId("save-status")).toHaveText("Saved", {
      timeout: 5000,
    });

    // Reload and confirm image + alt + caption persisted in Postgres
    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);
    const reloadedBlock = page.getByTestId("image-block").first();
    await expect(reloadedBlock).toBeVisible();
    await expect(reloadedBlock.locator("img")).toHaveAttribute(
      "alt",
      "System diagram",
    );
    await expect(reloadedBlock.getByTestId("image-caption-input")).toHaveValue(
      "Figure 1: Flow",
    );

    const storedAfterReload = await readStoredDocument(doc.id);
    expect(storedAfterReload.some((b) => b.type === "img")).toBe(true);

    // 3. Delete the image -> triggers a safety snapshot -> restore brings it back
    await reloadedBlock.hover();
    await reloadedBlock.getByTestId("image-delete-button").click();
    await expect(page.getByTestId("image-block")).toHaveCount(0);
    await expect(page.getByTestId("save-status")).toHaveText("Saved", {
      timeout: 5000,
    });

    await page.getByTestId("history-button").click();
    const historyModal = page.getByTestId("history-modal");
    await expect(historyModal).toBeVisible();
    const shrinkItem = historyModal
      .locator('[data-revision-reason="shrink"]')
      .first();
    await expect(shrinkItem).toBeVisible();
    await shrinkItem.click();
    await expect(page.getByTestId("history-preview")).toContainText(
      "System diagram",
    );
    await page.getByTestId("restore-revision-button").click();
    await expect(historyModal).not.toBeVisible();
    await expect(page.getByTestId("image-block")).toHaveCount(1);
  });

  test("frozen share link serves snapshot images, blocks unreferenced assets, and cuts off access on revoke", async ({
    browser,
    request,
  }) => {
    const pngA = await makeTestPng(80, 60, { r: 200, g: 50, b: 80 });
    const pngB = await makeTestPng(80, 60, { r: 40, g: 80, b: 200 });

    const upA = await request.post("/api/assets", {
      headers: { origin: E2E_APP_URL },
      multipart: {
        file: { name: "shared.png", mimeType: "image/png", buffer: pngA },
      },
    });
    expect(upA.status()).toBe(201);
    const assetA = ((await upA.json()) as { asset: { id: string } }).asset;

    const upB = await request.post("/api/assets", {
      headers: { origin: E2E_APP_URL },
      multipart: {
        file: { name: "private.png", mimeType: "image/png", buffer: pngB },
      },
    });
    expect(upB.status()).toBe(201);
    const assetB = ((await upB.json()) as { asset: { id: string } }).asset;

    const doc = await seedDocument(
      [
        { id: "p1", type: "p", children: [{ text: "Review this figure:" }] },
        {
          id: "img1",
          type: "img",
          assetId: assetA.id,
          alt: "Shared figure",
          caption: "Visible to reviewer",
          width: 80,
          height: 60,
          children: [{ text: "" }],
        },
      ],
      "Shared With Images",
    );

    // Create a share link
    const createLinkRes = await request.post("/api/share-links", {
      headers: { origin: E2E_APP_URL },
      data: { docId: doc.id },
    });
    expect(createLinkRes.status()).toBe(201);
    const { link } = (await createLinkRes.json()) as {
      link: { id: string; shareUrl: string };
    };
    const token = link.shareUrl.split("/s/")[1];
    expect(token).toBeTruthy();

    // Unauthenticated reviewer context (zero cookies!)
    const anonContext = await browser.newContext({
      baseURL: E2E_APP_URL,
      storageState: { cookies: [], origins: [] },
    });
    try {
      const anonPage = await anonContext.newPage();
      await anonPage.goto(`/s/${token}`);

      const sharedImg = anonPage.getByTestId("image-block").locator("img");
      await expect(sharedImg).toBeVisible({ timeout: 5000 });
      await expect(anonPage.getByTestId("image-caption")).toHaveText(
        "Visible to reviewer",
      );
      await expect(async () => {
        const loaded = await sharedImg.evaluate(
          (el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth === 80,
        );
        expect(loaded).toBe(true);
      }).toPass({ timeout: 5000 });

      // Direct check: snapshot asset returns 200 with no-store; unrelated asset returns 404
      const okAsset = await anonContext.request.get(
        `/api/share/${token}/assets/${assetA.id}`,
      );
      expect(okAsset.status()).toBe(200);
      expect(okAsset.headers()["cache-control"]).toContain("no-store");

      const forbiddenAsset = await anonContext.request.get(
        `/api/share/${token}/assets/${assetB.id}`,
      );
      expect(forbiddenAsset.status()).toBe(404);

      // Revoke the share link -> image access must immediately return 404
      const revokeRes = await request.patch(`/api/share-links/${link.id}`, {
        headers: { origin: E2E_APP_URL },
        data: { revoke: true },
      });
      expect(revokeRes.status()).toBe(200);

      const afterRevoke = await anonContext.request.get(
        `/api/share/${token}/assets/${assetA.id}`,
      );
      expect(afterRevoke.status()).toBe(404);
    } finally {
      await anonContext.close();
    }
  });

  test("exports a Hugo Leaf Bundle ZIP (deduplicated filenames, TOML front matter) and full backup with assets", async ({
    page,
    request,
  }) => {
    const png1 = await makeTestPng(100, 60, { r: 230, g: 90, b: 90 });
    const png2 = await makeTestPng(100, 60, { r: 70, g: 130, b: 220 });

    const up1 = await request.post("/api/assets", {
      headers: { origin: E2E_APP_URL },
      multipart: {
        file: { name: "screenshot.png", mimeType: "image/png", buffer: png1 },
      },
    });
    const asset1 = ((await up1.json()) as {
      asset: { id: string; sha256: string };
    }).asset;

    const up2 = await request.post("/api/assets", {
      headers: { origin: E2E_APP_URL },
      multipart: {
        file: { name: "screenshot.png", mimeType: "image/png", buffer: png2 },
      },
    });
    const asset2 = ((await up2.json()) as {
      asset: { id: string; sha256: string };
    }).asset;

    const title = "Shipping Images to Hugo";
    const doc = await seedDocument(
      [
        // Duplicate leading H1 matching title -> should be stripped from Hugo body
        { id: "h1", type: "h1", children: [{ text: title }] },
        { id: "p1", type: "p", children: [{ text: "First section prose." }] },
        {
          id: "i1",
          type: "img",
          assetId: asset1.id,
          alt: "First screen",
          caption: 'Figure 1: "Live" view',
          width: 100,
          height: 60,
          children: [{ text: "" }],
        },
        {
          id: "i2",
          type: "img",
          assetId: asset2.id,
          alt: "Second screen",
          caption: "",
          width: 100,
          height: 60,
          children: [{ text: "" }],
        },
        { id: "break", type: "hr", children: [{ text: "" }] },
        { id: "prose", type: "p", children: [{ text: "Earlier.¹ Later.[^1]" }] },
        { id: "divider", type: "hr", children: [{ text: "" }] },
        { id: "notes", type: "h2", children: [{ text: "Notes" }] },
        { id: "legacy", type: "p", children: [{ text: "¹ Older source." }] },
        { id: "heading", type: "h2", children: [{ text: "Footnotes" }] },
        { id: "modern", type: "p", children: [{ text: "[^1]: New source." }] },
        { id: "more", type: "p", indent: 1, children: [{ text: "Second paragraph." }] },
      ],
      title,
    );

    // Top bar Export for Hugo button is visible
    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(page.getByTestId("export-hugo-button")).toBeVisible();

    // Download Hugo bundle ZIP
    const hugoRes = await request.get(`/api/export/hugo/${doc.id}`);
    expect(hugoRes.status()).toBe(200);
    expect(hugoRes.headers()["content-type"]).toContain("application/zip");
    const zipBytes = await hugoRes.body();

    fs.mkdirSync("/tmp/wale", { recursive: true });
    const tmpRoot = fs.mkdtempSync("/tmp/wale/hugo-e2e-");
    try {
      const zipPath = path.join(tmpRoot, "bundle.zip");
      fs.writeFileSync(zipPath, zipBytes);

      const siteDir = path.join(tmpRoot, "site");
      const blogDir = path.join(siteDir, "content", "blog");
      fs.mkdirSync(blogDir, { recursive: true });
      execFileSync("unzip", ["-q", zipPath, "-d", blogDir]);

      const bundleDir = path.join(blogDir, "shipping-images-to-hugo");
      const indexMd = fs.readFileSync(path.join(bundleDir, "index.md"), "utf8");

      // TOML front matter matching ~/code/hugosite/archetypes/blog.md
      expect(indexMd.startsWith("+++\n")).toBe(true);
      expect(indexMd).toContain(`title = "${title}"`);
      expect(indexMd).toContain("draft = true");
      expect(indexMd).toContain('subtitle = ""');
      expect(indexMd).toContain("tags = []");
      // Leading duplicate `# Title` H1 stripped
      expect(indexMd).not.toContain(`# ${title}`);

      expect(indexMd).toContain("---\n\nEarlier.[^2] Later.[^1]");
      expect(indexMd.match(/^---$/gm)).toHaveLength(1);
      expect(indexMd).not.toMatch(/^#+ (?:Footnotes|Notes)$/im);
      expect(indexMd).toContain("[^2]: Older source.");
      expect(indexMd).toContain("[^1]: New source.\n\n    Second paragraph.");

      const expectedFile1 = `screenshot-${asset1.sha256.slice(0, 8)}.png`;
      const expectedFile2 = `screenshot-${asset2.sha256.slice(0, 8)}.png`;
      expect(indexMd).toContain(
        `![First screen](${expectedFile1} "Figure 1: \\"Live\\" view")`,
      );
      expect(indexMd).toContain(`![Second screen](${expectedFile2})`);

      // Both co-located images exist and decode cleanly
      const meta1 = await sharp(path.join(bundleDir, expectedFile1)).metadata();
      const meta2 = await sharp(path.join(bundleDir, expectedFile2)).metadata();
      expect(meta1.width).toBe(100);
      expect(meta2.width).toBe(100);

      // Verify Hugo actually builds the exported Leaf Bundle cleanly when `hugo` is available
      let hasHugo = false;
      try {
        execFileSync("hugo", ["version"], { stdio: "pipe" });
        hasHugo = true;
      } catch {
        hasHugo = false;
      }
      if (hasHugo) {
        fs.writeFileSync(
          path.join(siteDir, "hugo.toml"),
          'baseURL = "https://example.com/"\ntitle = "Test"\n',
        );
        fs.mkdirSync(path.join(siteDir, "layouts", "_default"), {
          recursive: true,
        });
        fs.writeFileSync(
          path.join(siteDir, "layouts", "_default", "single.html"),
          "<html><body><h1>{{ .Title }}</h1>{{ .Content }}</body></html>",
        );
        fs.writeFileSync(
          path.join(siteDir, "layouts", "index.html"),
          "<html><body>Home</body></html>",
        );

        execFileSync("hugo", ["-D", "-s", siteDir], { stdio: "pipe" });
        const builtDir = path.join(
          siteDir,
          "public",
          "blog",
          "shipping-images-to-hugo",
        );
        const builtHtml = fs.readFileSync(
          path.join(builtDir, "index.html"),
          "utf8",
        );
        expect(builtHtml).toContain(expectedFile1);
        expect(builtHtml).toContain(expectedFile2);
        // One body rule and one Hugo-generated footnote rule.
        expect(builtHtml.match(/<hr\b/g)).toHaveLength(2);
        expect(builtHtml).toMatch(/role="doc-endnotes">\s*<hr\b/);
        expect(builtHtml).not.toMatch(/<h\d[^>]*>(?:Footnotes|Notes)<\/h\d>/i);
        for (const number of [1, 2]) {
          expect(builtHtml).toContain(`id="fnref:${number}"`);
          expect(builtHtml).toContain(`href="#fn:${number}"`);
          expect(builtHtml).toContain(`id="fn:${number}"`);
          expect(builtHtml).toContain(`href="#fnref:${number}"`);
        }
        expect(builtHtml).toMatch(/Older source\.[\s\S]*New source\.[\s\S]*Second paragraph\./);
        expect(fs.existsSync(path.join(builtDir, expectedFile1))).toBe(true);
        expect(fs.existsSync(path.join(builtDir, expectedFile2))).toBe(true);
      }

      // Also verify full workspace backup ZIP includes assets/ and manifest mapping
      const backupRes = await request.get("/api/export");
      expect(backupRes.status()).toBe(200);
      const backupZipPath = path.join(tmpRoot, "backup.zip");
      const backupExtractDir = path.join(tmpRoot, "backup");
      fs.writeFileSync(backupZipPath, await backupRes.body());
      fs.mkdirSync(backupExtractDir, { recursive: true });
      execFileSync("unzip", ["-q", backupZipPath, "-d", backupExtractDir]);

      const manifest = JSON.parse(
        fs.readFileSync(path.join(backupExtractDir, "manifest.json"), "utf8"),
      ) as {
        assetCount: number;
        assets: Array<{ id: string; archivePath: string; sha256: string }>;
      };
      expect(manifest.assetCount).toBe(2);
      for (const entry of manifest.assets) {
        expect(fs.existsSync(path.join(backupExtractDir, entry.archivePath))).toBe(
          true,
        );
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test("Hugo front matter is edited by hand and by the assistant, and the slug and date stay pinned across exports", async ({
    page,
    request,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument("Body text for the post."),
      "Hugo Front Matter",
    );
    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    const openPanel = page.getByTestId("export-hugo-button");
    const panel = page.getByRole("dialog", { name: "Hugo" });
    const chat = page.getByTestId("assistant-panel");

    await test.step("the writer fills in the subtitle by hand", async () => {
      await openPanel.click();
      await expect(panel.getByLabel("Slug")).toHaveAttribute("placeholder", "hugo-front-matter");
      await panel.getByLabel("Subtitle").fill("Written by hand.");
      await panel.getByLabel("Subtitle").press("Enter");
      await expect
        .poll(async () => (await readHugoMeta(doc.id)).subtitle)
        .toBe("Written by hand.");
    });

    await test.step("the assistant fills in the rest without touching the subtitle", async () => {
      await page.getByLabel("Message input").fill("fill in the hugo metadata");
      await page.getByLabel("Send message").click();
      await expect(chat.getByText("Filled in the Hugo front matter.")).toBeVisible();
      await openPanel.click();
      await expect(panel.getByLabel("Description")).toHaveValue(MOCK_HUGO_FILL.description);
      await expect(panel.getByLabel("Tagline")).toHaveValue(MOCK_HUGO_FILL.tagline);
      await expect(panel.getByLabel("Tags")).toHaveValue("writing, hugo");
      await expect(panel.getByLabel("Subtitle")).toHaveValue("Written by hand.");
    });

    let firstDateLine = "";
    await test.step("the first export writes the front matter and pins slug and date", async () => {
      const downloadPromise = page.waitForEvent("download");
      await panel.getByTestId("hugo-export-download").click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toBe("hugo-front-matter-hugo.zip");
      const { slug, indexMd } = unzipHugoBundle(fs.readFileSync(await download.path()));
      expect(slug).toBe("hugo-front-matter");
      expect(indexMd).toContain(`description = "${MOCK_HUGO_FILL.description}"`);
      expect(indexMd).toContain('subtitle = "Written by hand."');
      expect(indexMd).toContain(`tagline = "${MOCK_HUGO_FILL.tagline}"`);
      expect(indexMd).toContain('tags = ["writing", "hugo"]');
      expect(indexMd).toContain("draft = true");
      // Local time with an offset, like the existing posts.
      firstDateLine = indexMd.match(/^date = "\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}"$/m)?.[0] ?? "";
      expect(firstDateLine).not.toBe("");
      await expect(panel.getByLabel("Slug")).toHaveValue("hugo-front-matter");
      await expect(panel.getByLabel("Date")).not.toHaveValue("");
    });

    await test.step("renaming the article and exporting again keeps the folder and date", async () => {
      await renameDocument(doc.id, "A Better Title");
      const res = await request.get(`/api/export/hugo/${doc.id}`);
      expect(res.status()).toBe(200);
      const { slug, indexMd } = unzipHugoBundle(await res.body());
      expect(slug).toBe("hugo-front-matter");
      expect(indexMd).toContain('title = "A Better Title"');
      expect(indexMd).toContain(firstDateLine);
    });
  });
});
