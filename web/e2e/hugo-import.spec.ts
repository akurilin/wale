import { unzipSync, zipSync } from "fflate";
import sharp from "sharp";
import { expect, test } from "./helpers/test";
import { E2E_APP_URL } from "./global-setup";
import { resetTestDatabase } from "./helpers/storage";
import { createApiToken, setImportAccess } from "../lib/auth/api-token";
import { updateHugoMeta } from "../lib/document/hugo-meta";

const CREATED = 201;
const FORBIDDEN = 403;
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
  const { token } = await createApiToken();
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
    await test.step("require opt-in and reject lossy conversions before writing", async () => {
      expect((await upload(original)).status()).toBe(FORBIDDEN);
      await setImportAccess(true);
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
      await updateHugoMeta(id, { tags: ["revised"] });
      expect(await (await upload(original)).json()).toEqual({
        status: "skipped",
        documentId: id,
      });
      expect((await upload(original + " Changed.")).status()).toBe(CONFLICT);
      const exported = await agent.get(
        "/api/export/hugo/" + id + "?format=markdown",
      );
      expect(await exported.text()).toBe(
        original.replace("tags = []", 'tags = ["revised"]'),
      );
    });
  } finally {
    await agent.dispose();
  }
});

test("YAML leaf bundle preserves Markdown and ships its image", async ({
  request,
}) => {
  const { token } = await createApiToken();
  await setImportAccess(true);
  const source = Buffer.from(`---
title: "A picture"
date: 2025-02-03
draft: true
categories: ["illustration"]
---

![A diagram](diagram.png)
`);
  const image = await sharp({
    create: { width: 32, height: 16, channels: 3, background: "red" },
  })
    .png()
    .toBuffer();
  const bundle = zipSync({
    "picture/index.md": source,
    "picture/diagram.png": image,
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
  expect(await sharp(files["picture/diagram.png"]).metadata()).toMatchObject({
    width: 32,
    height: 16,
  });
});
