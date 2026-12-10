import { NextResponse } from "next/server";
import { withReadAuth } from "@/lib/auth/server";
import { getAppUrl } from "@/lib/auth/session";

/**
 * Hand-written OpenAPI 3.1 description of everything the personal API token
 * can reach, so an agent in another repo (say, the Hugo site) reads one spec
 * instead of guessing or digging through Wale's source.
 *
 * Keep this in step with the bearer routes in the proxy.
 */
function buildSpec(appUrl: string) {
  const errorResponse = (description: string) => ({
    description,
    content: {
      "application/json": { schema: { $ref: "#/components/schemas/Error" } },
    },
  });

  const importResponse = {
    "application/json": {
      schema: {
        type: "object",
        required: ["status", "documentId"],
        properties: {
          status: { enum: ["would_create", "created", "skipped", "conflict"] },
          documentId: { type: ["string", "null"] },
        },
      },
    },
  };

  return {
    openapi: "3.1.0",
    info: {
      title: "Wale article API",
      version: "1",
      description:
        "List, download, or soft-delete articles. Import new Hugo articles without overwriting existing ones. " +
        "For imports, run a dry run per source file first. Fix validation failures in the source repo.",
    },
    servers: [{ url: appUrl }],
    security: [{ apiToken: [] }],
    paths: {
      "/api/import/hugo": {
        post: {
          operationId: "importHugo",
          summary: "Create one article from Markdown or a Hugo leaf bundle",
          description:
            "Use TOML or YAML with an explicit title, date and draft. " +
            "Provide the path of the Markdown file even for ZIP uploads. A ZIP contains <slug>/index.md " +
            "and its referenced images. Imports must reproduce the Markdown byte for byte. " +
            "An identical retry skips the file. A changed source or existing slug returns a conflict.",
          requestBody: {
            required: true,
            content: {
              "multipart/form-data": {
                schema: {
                  type: "object",
                  required: ["file", "sourcePath"],
                  properties: {
                    file: { type: "string", format: "binary" },
                    sourcePath: {
                      type: "string",
                      description:
                        "content/blog/<slug>.md or content/blog/<slug>/index.md",
                    },
                    modifiedAt: {
                      type: "string",
                      format: "date-time",
                      description: "Last Git modification time",
                    },
                    dryRun: { type: "boolean", default: false },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "would_create or skipped",
              content: importResponse,
            },
            "201": { description: "created", content: importResponse },
            "400": errorResponse("Malformed upload"),
            "401": errorResponse("Invalid token"),
            "403": errorResponse("Missing bearer on a cross-origin request"),
            "409": {
              description: "Source or slug conflict",
              content: importResponse,
            },
            "422": errorResponse("Invalid source or non-identical round trip"),
          },
        },
      },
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
      "/api/articles/{id}": {
        delete: {
          operationId: "deleteArticle",
          summary: "Soft-delete one Wale article",
          description:
            "Use the ID from listArticles. The article disappears from listings, downloads and shared links. " +
            "Wale retains its content, revisions and comments. There is no restore API. " +
            "Files in your Hugo repository are unaffected.",
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
          responses: {
            "204": { description: "Article soft-deleted" },
            "400": errorResponse("Malformed article id"),
            "401": errorResponse("Missing or invalid token"),
            "403": errorResponse("Missing bearer on a cross-origin request"),
            "404": errorResponse("Article missing or already deleted"),
          },
        },
      },
      "/api/export/hugo/{id}": {
        get: {
          operationId: "downloadHugoBundle",
          summary: "Download the latest Hugo bundle or Markdown file",
          description:
            "Returns a ZIP containing `<slug>/index.md` (front matter " +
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
              name: "format",
              in: "query",
              description:
                "Use markdown for a standalone file, bundle for articles with images.",
              schema: {
                type: "string",
                enum: ["bundle", "markdown"],
                default: "bundle",
              },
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
              content: { "application/zip": {}, "text/markdown": {} },
            },
            "400": errorResponse("Malformed article id"),
            "401": errorResponse("Missing or invalid token"),
            "404": errorResponse("No such article"),
            "409": errorResponse("Images require a bundle"),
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

export const GET = withReadAuth(async () =>
  NextResponse.json(buildSpec(getAppUrl())),
);
