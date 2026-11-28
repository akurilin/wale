import { afterEach, describe, expect, it } from "vitest";
import { DocumentAlreadyExistsError, DocumentNotFoundError } from "./errors";
import {
  clearTemporaryDocuments,
  deleteDocument,
  documentExists,
  listDocuments,
  readDocument,
  readDocumentMessages,
  readDocumentMeta,
  renameDocument,
  updateDocumentMeta,
  writeDocument,
  writeDocumentMessages,
} from "./storage";

/**
 * Integration tests against the real Postgres database in DATABASE_URL.
 * Everything runs in the scratch namespace, which is wiped after each test, so
 * real documents are never touched.
 */
const TEMP = { temporary: true } as const;

const HELLO_DOC = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      attrs: { textAlign: null },
      content: [{ type: "text", text: "Hello" }],
    },
  ],
};

afterEach(async () => {
  await clearTemporaryDocuments();
});

describe("document lifecycle", () => {
  it("creates an empty document on first read", async () => {
    expect(await documentExists("fresh.json", TEMP)).toBe(false);

    const doc = JSON.parse(await readDocument("fresh.json", TEMP));

    expect(doc).toEqual({ type: "doc", content: [{ type: "paragraph" }] });
    expect(await documentExists("fresh.json", TEMP)).toBe(true);
    expect(await readDocumentMeta("fresh.json", TEMP)).toEqual({ usage: {} });
    expect(await readDocumentMessages("fresh.json", TEMP)).toEqual([]);
  });

  it("round-trips content and keeps meta and messages across writes", async () => {
    await writeDocument("doc.json", HELLO_DOC, TEMP);
    await updateDocumentMeta("doc.json", TEMP, (meta) => {
      meta.selectedModel = "claude-sonnet-5-5";
    });
    await writeDocumentMessages("doc.json", [{ id: "m1" }], TEMP);

    const updated = { type: "doc", content: [{ type: "heading" }] };
    await writeDocument("doc.json", updated, TEMP);

    expect(JSON.parse(await readDocument("doc.json", TEMP))).toEqual(updated);
    expect(await readDocumentMeta("doc.json", TEMP)).toEqual({
      usage: {},
      selectedModel: "claude-sonnet-5-5",
    });
    expect(await readDocumentMessages("doc.json", TEMP)).toEqual([
      { id: "m1" },
    ]);
  });

  it("writing messages leaves the document content alone", async () => {
    await writeDocument("doc.json", HELLO_DOC, TEMP);
    await writeDocumentMessages("doc.json", [{ id: "m1" }, { id: "m2" }], TEMP);

    expect(JSON.parse(await readDocument("doc.json", TEMP))).toEqual(HELLO_DOC);
  });

  it("lists documents alphabetically within the namespace", async () => {
    await writeDocument("b.json", HELLO_DOC, TEMP);
    await writeDocument("a.json", HELLO_DOC, TEMP);

    expect(await listDocuments(TEMP)).toEqual(["a.json", "b.json"]);
  });
});

describe("updateDocumentMeta", () => {
  it("does not lose updates when several run at once", async () => {
    const MODEL = "claude-sonnet-5-5";
    const CONCURRENT_UPDATES = 10;
    await writeDocument("usage.json", HELLO_DOC, TEMP);

    // Mirrors several assistant replies finishing together and each adding its
    // token usage. Without the row lock, some increments would be lost.
    await Promise.all(
      Array.from({ length: CONCURRENT_UPDATES }, () =>
        updateDocumentMeta("usage.json", TEMP, (meta) => {
          const usage = meta.usage[MODEL] ?? {
            inputTokens: 0,
            outputTokens: 0,
          };
          meta.usage[MODEL] = {
            inputTokens: usage.inputTokens + 1,
            outputTokens: usage.outputTokens + 2,
          };
        }),
      ),
    );

    expect((await readDocumentMeta("usage.json", TEMP)).usage[MODEL]).toEqual({
      inputTokens: CONCURRENT_UPDATES,
      outputTokens: CONCURRENT_UPDATES * 2,
    });
  });
});

describe("renameDocument", () => {
  it("moves content, meta, and messages to the new name", async () => {
    await writeDocument("old.json", HELLO_DOC, TEMP);
    await writeDocumentMessages("old.json", [{ id: "m1" }], TEMP);

    await renameDocument("old.json", "new.json", TEMP);

    expect(await documentExists("old.json", TEMP)).toBe(false);
    expect(JSON.parse(await readDocument("new.json", TEMP))).toEqual(HELLO_DOC);
    expect(await readDocumentMessages("new.json", TEMP)).toEqual([
      { id: "m1" },
    ]);
  });

  it("refuses to overwrite an existing document", async () => {
    await writeDocument("a.json", HELLO_DOC, TEMP);
    await writeDocument("b.json", HELLO_DOC, TEMP);

    await expect(renameDocument("a.json", "b.json", TEMP)).rejects.toThrow(
      DocumentAlreadyExistsError,
    );
  });

  it("throws when the source does not exist", async () => {
    await expect(
      renameDocument("missing.json", "new.json", TEMP),
    ).rejects.toThrow(DocumentNotFoundError);
  });
});

describe("deleteDocument", () => {
  it("removes the document", async () => {
    await writeDocument("doomed.json", HELLO_DOC, TEMP);

    await deleteDocument("doomed.json", TEMP);

    expect(await documentExists("doomed.json", TEMP)).toBe(false);
  });

  it("throws when the document does not exist", async () => {
    await expect(deleteDocument("missing.json", TEMP)).rejects.toThrow(
      DocumentNotFoundError,
    );
  });
});
