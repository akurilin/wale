import { unzipSync, zipSync } from "fflate";
import sharp from "sharp";
import { expect, test } from "./helpers/test";
import { E2E_APP_URL } from "./global-setup";
import { resetTestDatabase } from "./helpers/storage";
import { createApiToken, rotateApiToken } from "../lib/auth/api-token";
import { readHugoMeta, updateHugoMeta } from "../lib/document/hugo-meta";

const CREATED = 201;
const UNAUTHORIZED = 401;
const CONFLICT = 409;
const INVALID = 422;
const endpoint = "/api/import/hugo";

test.beforeEach(async () => {
  await resetTestDatabase();
});
test.afterEach(async () => {
  await resetTestDatabase();
});

test("agent imports editable Markdown once and exports identical bytes", async ({
  playwright,
}) => {
  const { token: oldToken } = await createApiToken();
  const { token } = await rotateApiToken();
  const agent = await playwright.request.newContext({
    baseURL: E2E_APP_URL,
    extraHTTPHeaders: { Authorization: "Bearer " + token },
  });
  const original = `+++
title = "A new post"
date = "2026-03-26T09:00:00-08:00"
draft = false
# Keep this comment and custom fields.
tags = []
popular = false
categories = ["essays"]
+++

> Words.
>
> —Author

Read **this** [link](https://example.com/) and [previous post]({{< relref "blog/earlier.md#notes" >}}).`;
  const upload = (source: string, dryRun = false) =>
    agent.post(endpoint, {
      multipart: {
        sourcePath: "content/blog/stable-path.md",
        modifiedAt: "2026-04-01T12:00:00Z",
        dryRun: String(dryRun),
        file: {
          name: "stable-path.md",
          mimeType: "text/markdown",
          buffer: Buffer.from(source),
        },
      },
    });
  try {
    await test.step("reject invalid tokens and lossy conversions before writing", async () => {
      const invalid = await agent.post(endpoint, {
        headers: { Authorization: "Bearer " + oldToken },
      });
      expect(invalid.status()).toBe(UNAUTHORIZED);
      expect(
        (await upload(original.replace("draft = false", ""))).status(),
      ).toBe(INVALID);
      const lossy = await upload(original + "\n\n![Missing](missing.png)");
      expect(lossy.status()).toBe(INVALID);
      expect((await lossy.json()).error).toContain("line");
      expect(await (await upload(original, true)).json()).toMatchObject({
        status: "would_create",
      });
      expect(
        (await (await agent.get("/api/articles")).json()).articles,
      ).toHaveLength(0);
    });
    const id =
      await test.step("compare the stored article byte for byte", async () => {
        const imported = await upload(original);
        expect(imported.status()).toBe(CREATED);
        const { documentId } = await imported.json();
        const exported = await agent.get(
          "/api/export/hugo/" + documentId + "?format=markdown",
        );
        expect(exported.headers()["content-type"]).toContain("text/markdown");
        expect(await exported.body()).toEqual(Buffer.from(original));
        return documentId;
      });
    await test.step("retain local edits on retry and reject changed sources", async () => {
      expect(await readHugoMeta(id)).toMatchObject({
        description: null,
        tags: [],
        draft: false,
        popular: false,
        categories: ["essays"],
      });
      await updateHugoMeta(id, { tags: ["revised"], categories: [], popular: null });
      expect(await (await upload(original)).json()).toEqual({
        status: "skipped",
        documentId: id,
      });
      expect((await upload(original + " Changed.")).status()).toBe(CONFLICT);
      const exported = await agent.get(
        "/api/export/hugo/" + id + "?format=markdown",
      );
      expect(await exported.text()).toBe(
        original
          .replace("tags = []", 'tags = ["revised"]')
          .replace("popular = false\n", "")
          .replace('categories = ["essays"]', "categories = []"),
      );
    });
  } finally {
    await agent.dispose();
  }
});

test("preserve imported Markdown through an editor save and metadata change", async ({
  page,
  request,
}) => {
  const { token } = await createApiToken();
  const source = [
    "+++",
    'title = """',
    'An "example" article',
    '"""',
    'description = """',
    'Old "description"',
    '"""',
    'date = "2025-02-03"',
    "draft = false",
    "+++",
    "",
    "*Keep **nested** emphasis* and **two [linked](https://example.org/) [words](https://example.org/two)**.  ",
    '_Tip_ 2025\\. See https://example.org/ and [more](https://example.org/ "Link title").',
    "",
    "  * First",
    "  * Second",
    "",
    "1. One",
    "2. Two",
    "",
    "Code example",
    "",
    "    values = [1, 2]",
    "",
    "<!-- comment -->Keep **this**.<!-- end -->",
    "",
    "| Role | Count |",
    "| :---- | :---- |",
    "| **Editor** | 45 |",
    "",
    "A note.[^1]",
    "",
    "## Notes",
    "",
    "[^1]: Footnote.",
    "",
    "",
  ].join("\n");
  const id =
    await test.step("import the article with its original syntax", async () => {
      const response = await request.post(endpoint, {
        headers: { Authorization: "Bearer " + token },
        multipart: {
          sourcePath: "content/blog/formats.md",
          file: {
            name: "formats.md",
            mimeType: "text/markdown",
            buffer: Buffer.from(source),
          },
        },
      });
      expect(response.status(), await response.text()).toBe(CREATED);
      return (await response.json()).documentId;
    });
  await test.step("edit a table cell and a multiline field", async () => {
    await updateHugoMeta(id, { description: 'New "description"' });
    await page.goto("/d/" + id);
    const table = page.getByTestId("plate-editor").getByText(/Role \| Count/);
    await expect(table).toBeVisible();
    await table.evaluate((el) => {
      const text = el.firstChild!;
      const start = text.textContent!.indexOf("45");
      window.getSelection()!.setBaseAndExtent(text, start, text, start + 2);
    });
    const save = page.waitForResponse(
      (r) =>
        r.request().method() === "PUT" && r.url().includes("/api/document"),
    );
    await page.keyboard.type("6");
    expect((await save).ok()).toBeTruthy();
  });
  const exported = await request.get(
    "/api/export/hugo/" + id + "?format=markdown",
  );
  expect(await exported.text()).toBe(
    source.replace('Old "description"', 'New "description"').replace("45", "6"),
  );
});

test("YAML leaf bundle preserves Markdown and ships its image", async ({
  request,
}) => {
  const { token } = await createApiToken();
  const source = Buffer.from(`---
title: "A picture"
date: 2025-02-03
draft: true
categories: ["illustration"]
---

![A diagram](diagram.jpg)
`);
  const image = await sharp({
    create: { width: 32, height: 16, channels: 3, background: "red" },
  })
    .withMetadata({ orientation: 6 })
    .jpeg({ quality: 98 })
    .toBuffer();
  const bundle = zipSync({
    "picture/index.md": source,
    "picture/diagram.jpg": image,
  });
  const response = await request.post(endpoint, {
    headers: { Authorization: "Bearer " + token },
    multipart: {
      sourcePath: "content/blog/picture/index.md",
      file: {
        name: "picture.zip",
        mimeType: "application/zip",
        buffer: Buffer.from(bundle),
      },
    },
  });
  expect(response.status(), await response.text()).toBe(CREATED);
  const path = "/api/export/hugo/" + (await response.json()).documentId;
  expect((await request.get(path + "?format=markdown")).status()).toBe(
    CONFLICT,
  );
  const files = unzipSync(await (await request.get(path)).body());
  expect(Buffer.from(files["picture/index.md"])).toEqual(source);
  expect(Buffer.from(files["picture/diagram.jpg"]).equals(image)).toBe(true);
  expect(await sharp(files["picture/diagram.jpg"]).metadata()).toMatchObject({
    orientation: 6,
    width: 32,
    height: 16,
  });
});

test("missing Hugo references remain exportable and resolve when the target arrives", async ({
  page,
  request,
}) => {
  const { token } = await createApiToken();
  const upload = async (slug: string, title: string, body: string) => {
    const markdown = `+++
title = "${title}"
date = "2026-03-26"
draft = true
+++

${body}
`;
    const response = await request.post(endpoint, {
      headers: { Authorization: "Bearer " + token },
      multipart: {
        sourcePath: "content/blog/" + slug + ".md",
        file: {
          name: slug + ".md",
          mimeType: "text/markdown",
          buffer: Buffer.from(markdown),
        },
      },
    });
    expect(response.status(), await response.text()).toBe(CREATED);
    return { id: (await response.json()).documentId, markdown };
  };
  const source = await upload(
    "writing",
    "Writing with links",
    'Read [the earlier essay]({{< relref "blog/earlier.md#notes" >}}) and [this website](https://example.org/).',
  );
  const editor = page.getByTestId("plate-editor");
  const link = editor.getByRole("link", { name: "the earlier essay" });
  const preview = page.getByTestId("link-preview-bar");
  const verifyExport = async () => {
    const response = await request.get(
      "/api/export/hugo/" + source.id + "?format=markdown",
    );
    expect(await response.text()).toBe(source.markdown);
  };
  await test.step("warn only for a missing internal reference", async () => {
    await page.goto("/d/" + source.id);
    await expect(link).toHaveCSS("text-decoration-style", "wavy");
    await expect(link).toHaveAttribute("title", /may still exist on your blog/);
    await expect(link).toHaveAttribute(
      "href",
      "https://www.kuril.in/blog/earlier/#notes",
    );
    await expect(editor.getByRole("link", { name: "this website" })).toHaveCSS(
      "text-decoration-style",
      "solid",
    );
    await link.click();
    await expect(preview).toContainText("Missing in Wale");
    await verifyExport();
  });
  await test.step("resolve a later import on focus without rewriting the source", async () => {
    const target = await upload("earlier", "An earlier essay", "## Notes");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(link).toHaveAttribute("href", "/d/" + target.id + "#notes");
    await expect(link).toHaveCSS("text-decoration-style", "solid");
    await expect(preview.locator("a")).toHaveAttribute(
      "href",
      "/d/" + target.id + "#notes",
    );
    await verifyExport();
  });
  await test.step("allow a missing target entered in the link editor", async () => {
    await preview.getByRole("button", { name: "Edit link" }).click();
    const input = page.getByTestId("link-url-input");
    await expect(input).toHaveValue('{{< relref "blog/earlier.md#notes" >}}');
    await input.fill('{{< ref "future-post" >}}');
    const save = page.waitForResponse(
      (r) =>
        r.request().method() === "PUT" && r.url().includes("/api/document"),
    );
    await page.getByTestId("link-apply-button").click();
    await expect(link).toHaveCSS("text-decoration-style", "wavy");
    await save;
    const response = await request.get(
      "/api/export/hugo/" + source.id + "?format=markdown",
    );
    expect(await response.text()).toContain(
      '[the earlier essay]({{< ref "future-post" >}})',
    );
  });
});
