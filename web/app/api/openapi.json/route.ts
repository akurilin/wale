import { NextResponse } from "next/server";
import { withReadAuth } from "@/lib/auth/server";
import { getAppUrl } from "@/lib/auth/session";

/**
 * Hand-written OpenAPI 3.1 description of everything the personal API token
 * can reach, so an agent in another repo (say, the Hugo site) reads one spec
 * instead of guessing or digging through Wale's source.
 *
 * Keep it in step with `API_TOKEN_PATH_RE` in `lib/auth/session.ts`: every
 * path there is described here, and nothing else is.
 */
function buildSpec(appUrl: string) {
  const errorResponse = (description: string) => ({
    description,
    content: {
      "application/json": { schema: { $ref: "#/components/schemas/Error" } },
    },
  });

  return {
    openapi: "3.1.0",
    info: {
      title: "Wale article API",
      version: "1",
      description:
        "Download access to articles written in Wale; nothing here edits " +
        "an article. Typical flow: list articles, pick one by title or " +
        "hugoSlug, download its Hugo leaf bundle ZIP, and unzip it into the " +
        "Hugo site's content/blog/ folder (the ZIP's top-level folder is the " +
        "slug, holding index.md and its images). To refresh an article, " +
        "delete content/blog/<slug>/ first, so images removed in Wale don't " +
        "linger. If two articles share a hugoSlug, stop and ask: their " +
        "bundles would overwrite each other.",
    },
    servers: [{ url: appUrl }],
    security: [{ apiToken: [] }],
    paths: {
      "/api/articles": {
        get: {
          operationId: "listArticles",
          summary: "List all articles, most recently changed first",
          responses: {
            "200": {
              description: "Every article",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["articles"],
                    properties: {
                      articles: {
                        type: "array",
                        items: { $ref: "#/components/schemas/Article" },
                      },
                    },
                  },
                },
              },
            },
            "401": errorResponse("Missing or invalid token"),
          },
        },
      },
      "/api/export/hugo/{id}": {
        get: {
          operationId: "downloadHugoBundle",
          summary: "Download an article's latest version as a Hugo leaf bundle",
          description:
            "Returns a ZIP containing `<slug>/index.md` (TOML front matter " +
            "plus Markdown) and the article's images. The first download pins " +
            "the slug and post date, so later downloads keep the same folder " +
            "and date even if the title changes.",
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              description: "Article id from listArticles",
              schema: { type: "string" },
            },
            {
              name: "tz",
              in: "query",
              required: false,
              description:
                "IANA time zone for the post date pinned on first download, " +
                "e.g. America/Los_Angeles. Defaults to UTC, which can pin " +
                "tomorrow's date in the evening, so pass the writer's zone.",
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": {
              description: "Hugo leaf bundle",
              content: { "application/zip": {} },
            },
            "400": errorResponse("Malformed article id"),
            "401": errorResponse("Missing or invalid token"),
            "404": errorResponse("No such article"),
          },
        },
      },
      "/api/openapi.json": {
        get: {
          operationId: "getOpenApiSpec",
          summary: "This document",
          responses: { "200": { description: "OpenAPI spec" } },
        },
      },
    },
    components: {
      securitySchemes: {
        apiToken: {
          type: "http",
          scheme: "bearer",
          description:
            "Personal API token (`wale_pat_…`) from Wale's Settings page.",
        },
      },
      schemas: {
        Article: {
          type: "object",
          required: ["id", "title", "hugoSlug", "updatedAt"],
          properties: {
            id: { type: "string" },
            title: { type: "string" },
            hugoSlug: {
              type: ["string", "null"],
              description:
                "Folder name under content/blog/. Null until it is set in " +
                "Wale or pinned by the first download.",
            },
            updatedAt: {
              type: "string",
              format: "date-time",
              description: "When the article last changed in Wale",
            },
          },
        },
        Error: {
          type: "object",
          required: ["error"],
          properties: { error: { type: "string" } },
        },
      },
    },
  };
}

export const GET = withReadAuth(async () => NextResponse.json(buildSpec(getAppUrl())));
