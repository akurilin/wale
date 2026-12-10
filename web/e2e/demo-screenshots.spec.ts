import { updateHugoMeta } from "../lib/document/hugo-meta";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { Browser, BrowserContext, Locator } from "@playwright/test";
import { expect, test, type Page } from "./helpers/test";
import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  type UIMessage,
} from "ai";
import type { PersistedChatSessions } from "../lib/assistant/chat-session";
import {
  DEFAULT_DEEP_MODEL_ID,
  DEFAULT_FAST_MODEL_ID,
} from "../lib/assistant/model-ids";
import {
  appendCommentMessage,
  createComment,
} from "../lib/document/comments";
import type { PlateValue } from "../lib/document/plate-doc";
import {
  createDocument,
  updateDocumentMeta,
  writeDocument,
  writeDocumentChatSessions,
} from "../lib/document/storage";
import { replyToFeedbackAsOwner } from "../lib/share/storage";
import { E2E_APP_URL } from "./helpers/env";
import { selectReadOnlyText } from "./helpers/reviewer";
import { resetTestDatabase } from "./helpers/storage";
import { waitForUiSettled } from "./helpers/ui";

/*
 * Regenerates every README screenshot (`make screenshots`) from seeded demo
 * data in the isolated `wale_test` database. Three independent tests:
 *
 *   essay flow ──► wale-reviewer-share, wale-workspace, wale-spend-cache,
 *                  wale-diff-review, wale-feedback-review
 *   Hugo export ─► wale-hugo-export
 *   Settings ────► wale-api-token
 *
 * Each test starts from an empty database and a fresh browser context, and
 * sets the panels it needs explicitly, so one shot can be rerun alone with
 * `-g` and a UI default changing can't silently reframe a later shot.
 */

const SCREENSHOT_DIR = path.resolve(__dirname, "../../docs/screenshots");
const VIEWPORT = { width: 1520, height: 920 };
const DEVICE_SCALE_FACTOR = 2;

const USER_COMMENT_ID = "c_demo_tighten";
const AI_COMMENT_ID = "c_demo_citation";

// Placeholder origin shown in the Settings shot instead of the random
// localhost:<port> the test server runs on.
const README_APP_ORIGIN = "https://wale.example.com";

const SPEND_CLIP_PADDING = 16;
const SECTION_CLIP_PADDING = 40;

const DOCUMENTS_PANEL = "Toggle documents panel";
const ASSISTANT_PANEL = "Toggle assistant panel";

/**
 * The essay goes through three versions: the author's draft, Wale's proposed
 * copyedit (shown as a diff), and the author's later revision (left pane of
 * the side-by-side feedback view). Only these passages differ, so the diff
 * review always shows exactly three hunks (intro, Timon lead, Kinbote).
 */
type EssayVersion = "draft" | "aiProposal" | "revision";
type EssayPassages = {
  introOpening: string;
  introFraming: string;
  timonTail: string;
  kinboteTail: string;
  windowpaneClose: string;
};

const DRAFT_PASSAGES: EssayPassages = {
  introOpening:
    "Few novels rearrange the architecture of reading as playfully as Vladimir Nabokov’s ",
  introFraming:
    ". Presented as a 999-line poem accompanied by an eccentric scholar’s commentary, the book turns ",
  timonTail:
    ", where Timon observes that even celestial bodies live by reflection and theft:",
  kinboteTail:
    ", Charles Kinbote’s commentary borrows the brilliance of John Shade’s poem to project his own imagined kingdom of Zembla onto every stanza.",
  windowpaneClose:
    ". Every pane of glass is a threshold between what we see outside and what we project back onto the world.",
};

const AI_PROPOSAL_PASSAGES: EssayPassages = {
  ...DRAFT_PASSAGES,
  introOpening:
    "Few novels rearrange the architecture of reading as inventively as Vladimir Nabokov’s ",
  introFraming:
    ". Framed as a 999-line poem shadowed by an obsessive neighbor’s commentary, the book turns ",
  timonTail:
    " (Act IV, Scene 3), where Timon observes that even the heavens run on reflection and theft:",
  kinboteTail:
    ", Charles Kinbote’s commentary hijacks the brilliance of John Shade’s poem, projecting his imagined kingdom of Zembla onto every stanza.",
};

const ESSAY_PASSAGES: Record<EssayVersion, EssayPassages> = {
  draft: DRAFT_PASSAGES,
  aiProposal: AI_PROPOSAL_PASSAGES,
  // After keeping Wale's intro edit, the author reworks the rest by hand
  // using Maya's and Phil's feedback.
  revision: {
    ...AI_PROPOSAL_PASSAGES,
    timonTail:
      " (Act IV, Scene 3), where Timon observes that even celestial bodies live by reflection and theft:",
    kinboteTail:
      ", Charles Kinbote’s commentary hijacks John Shade’s poem—turning even a passing reference to a northern pine into a twenty-page detour through his imagined kingdom of Zembla.",
    windowpaneClose:
      ". In Pale Fire, every reflection is both a window and a mirror—offering passage and obstruction in equal measure.",
  },
};

/**
 * Builds one version of the demo essay. Block ids, the hyperlink, and both
 * comment anchors (a user comment and a Wale comment, so both margin thread
 * styles show) are shared by every version.
 */
function buildEssayDoc(version: EssayVersion): PlateValue {
  const text = ESSAY_PASSAGES[version];
  return [
    {
      id: "h1_title",
      type: "h1",
      children: [
        { text: "Reading Pale Fire: Mirrors, Footnotes, and Unreliable Light" },
      ],
    },
    {
      id: "p_intro",
      type: "p",
      children: [
        { text: text.introOpening },
        { text: "Pale Fire", italic: true },
        { text: text.introFraming },
        {
          text: "the margin itself into the true stage of the drama",
          comment: true,
          [`comment_${USER_COMMENT_ID}`]: true,
        },
        {
          text: ", where annotation gradually overtakes the verse it claims to illuminate.",
        },
      ],
    },
    {
      id: "h2_timon",
      type: "h2",
      children: [{ text: "Borrowed Light from Timon of Athens" }],
    },
    {
      id: "p_timon_lead",
      type: "p",
      children: [
        { text: "The title reaches back to Shakespeare’s " },
        {
          type: "a",
          url: "https://www.folger.edu/explore/shakespeares-works/timon-of-athens/",
          children: [{ text: "Timon of Athens", italic: true }],
        },
        { text: text.timonTail },
      ],
    },
    {
      id: "bq_moon",
      type: "blockquote",
      children: [
        {
          type: "p",
          children: [
            {
              text: "The moon’s an arrant thief, and her pale fire she snatches from the sun.",
              italic: true,
              comment: true,
              [`comment_${AI_COMMENT_ID}`]: true,
            },
          ],
        },
      ],
    },
    {
      id: "p_kinbote",
      type: "p",
      children: [
        {
          text: "That single metaphor governs the entire book. Just as the moon shines only with ",
        },
        { text: "borrowed sunlight", bold: true },
        { text: text.kinboteTail },
      ],
    },
    {
      id: "h2_windowpane",
      type: "h2",
      children: [{ text: "The Windowpane Illusion" }],
    },
    {
      id: "p_windowpane",
      type: "p",
      children: [
        {
          text: "From its famous opening image of a bird mistaking reflected sky for open air, the poem meditates on how grief and art both depend on ",
        },
        { text: "glass that simultaneously reveals and deceives", italic: true },
        { text: text.windowpaneClose },
      ],
    },
  ];
}

function buildSeededChatSessions(): PersistedChatSessions {
  const now = "2026-12-07T02:00:00.000Z";

  const userMsg1: UIMessage = {
    id: "demo-u1",
    role: "user",
    parts: [
      {
        type: "text",
        text: "Does the windowpane section pay off the borrowed-light argument? Suggest a crisp closing sentence (no edits yet).",
      },
    ],
  };

  const assistantMsg1: UIMessage = {
    id: "demo-a1",
    role: "assistant",
    parts: [
      {
        type: "tool-read_document",
        toolCallId: "demo-tc-read-1",
        state: "output-available",
        input: {},
        output: { ok: true },
      } as UIMessage["parts"][number],
      {
        type: "text",
        text:
          // `#passage:` links render as clickable quotes that jump the editor
          // to that block, as the real assistant is prompted to cite them.
          "The windowpane metaphor works on two levels: it recalls the opening [bird mistaking reflected sky for open air](#passage:p_windowpane), and it mirrors how Kinbote turns Shade’s verse into a surface for self-projection.\n\n" +
          "A crisp closing line to tie both sections together:\n\n" +
          "**“In *Pale Fire*, every reflection is both a window and a mirror—offering passage and obstruction in equal measure.”**\n\n" +
          "Want me to propose a quick copyedit pass as a diff?",
      },
    ],
  };

  const structureUserMsg: UIMessage = {
    id: "demo-s-u1",
    role: "user",
    parts: [
      {
        type: "text",
        text: "Should the Timon of Athens section come before or after introducing Kinbote?",
      },
    ],
  };

  const structureAssistantMsg: UIMessage = {
    id: "demo-s-a1",
    role: "assistant",
    parts: [
      {
        type: "text",
        text: "Keep *Timon of Athens* right where it is—the moon/sun image gives readers an instant mental model before you unpack Kinbote’s footnotes.",
      },
    ],
  };

  return {
    version: 2,
    activeSessionId: "s_closing",
    sessions: [
      {
        id: "s_closing",
        title: "Closing metaphor",
        customTitle: true,
        createdAt: now,
        updatedAt: now,
        session: {
          headId: assistantMsg1.id,
          messages: [
            { parentId: null, message: userMsg1 },
            { parentId: userMsg1.id, message: assistantMsg1 },
          ],
        },
      },
      {
        id: "s_structure",
        title: "Section order",
        customTitle: true,
        createdAt: now,
        updatedAt: now,
        session: {
          headId: structureAssistantMsg.id,
          messages: [
            { parentId: null, message: structureUserMsg },
            { parentId: structureUserMsg.id, message: structureAssistantMsg },
          ],
        },
      },
    ],
  };
}

/**
 * Bounding box around several elements plus padding, for cropped shots of a
 * small piece of UI (e.g. the spend popover above the Fast / Deep toggle).
 */
async function unionClip(locators: Locator[], padding: number) {
  const boxes = await Promise.all(locators.map((l) => l.boundingBox()));
  const present = boxes.filter((b): b is NonNullable<typeof b> => b !== null);
  expect(present).toHaveLength(locators.length);
  const left = Math.min(...present.map((b) => b.x)) - padding;
  const top = Math.min(...present.map((b) => b.y)) - padding;
  const right = Math.max(...present.map((b) => b.x + b.width)) + padding;
  const bottom = Math.max(...present.map((b) => b.y + b.height)) + padding;
  return {
    x: Math.max(0, left),
    y: Math.max(0, top),
    width: Math.min(VIEWPORT.width, right) - Math.max(0, left),
    height: Math.min(VIEWPORT.height, bottom) - Math.max(0, top),
  };
}

/**
 * Renders a small original illustration for the Hugo article: a four-pane
 * window reflecting a dusk sky and a pale moon. Generated in code so the
 * README never depends on a stock photo.
 */
async function buildWindowpaneIllustration(): Promise<Buffer> {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="1600" height="840" viewBox="0 0 1600 840">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#2E4A7A"/>
          <stop offset="0.55" stop-color="#7FA6CF"/>
          <stop offset="1" stop-color="#F2C9A8"/>
        </linearGradient>
        <radialGradient id="moon" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stop-color="#FFF8E7"/>
          <stop offset="0.7" stop-color="#F6EBCF"/>
          <stop offset="1" stop-color="#F6EBCF" stop-opacity="0"/>
        </radialGradient>
        <linearGradient id="glare" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.28"/>
          <stop offset="0.5" stop-color="#FFFFFF" stop-opacity="0"/>
        </linearGradient>
      </defs>
      <rect width="1600" height="840" fill="#E9E3D8"/>
      <rect x="260" y="70" width="1080" height="700" rx="10" fill="url(#sky)"/>
      <circle cx="1040" cy="250" r="120" fill="url(#moon)"/>
      <circle cx="1040" cy="250" r="70" fill="#FBF3DE"/>
      <g fill="#FFFFFF" fill-opacity="0.35">
        <ellipse cx="520" cy="430" rx="190" ry="26"/>
        <ellipse cx="640" cy="465" rx="150" ry="18"/>
        <ellipse cx="1080" cy="560" rx="210" ry="22"/>
      </g>
      <polygon points="260,70 760,70 260,600" fill="url(#glare)"/>
      <g fill="none" stroke="#5B4636" stroke-width="26">
        <rect x="260" y="70" width="1080" height="700" rx="10"/>
        <line x1="800" y1="70" x2="800" y2="770"/>
        <line x1="260" y1="420" x2="1340" y2="420"/>
      </g>
      <rect x="220" y="770" width="1160" height="34" rx="6" fill="#6B5444"/>
    </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/**
 * Second article for the Hugo publishing shot: an uploaded image with a
 * caption, a hyperlink, and a footnote, which all export into the bundle.
 */
function buildHugoArticleDoc(assetId: string): PlateValue {
  return [
    {
      id: "hugo_h1",
      type: "h1",
      children: [{ text: "The Waxwing and the Windowpane" }],
    },
    {
      id: "hugo_lead",
      type: "p",
      children: [
        {
          text: "Shade’s poem begins with a small death: a bird flying into a window that shows it nothing but sky. Read alongside ",
        },
        {
          type: "a",
          url: "https://www.folger.edu/explore/shakespeares-works/timon-of-athens/",
          children: [{ text: "Timon’s thieving moon", italic: true }],
        },
        {
          text: ", the image becomes a thesis about borrowed light.[^1]",
        },
      ],
    },
    {
      id: "hugo_img",
      type: "img",
      assetId,
      alt: "A four-pane window reflecting a dusk sky and a pale moon",
      caption: "The false azure: sky that is only a reflection.",
      width: 1600,
      height: 840,
      children: [{ text: "" }],
    },
    {
      id: "hugo_body",
      type: "p",
      children: [
        {
          text: "Every pane in the book works this way. Kinbote looks at Shade’s verse and sees Zembla; the reader looks at Kinbote and sees the poem bending around him.",
        },
      ],
    },
    {
      id: "hugo_fn",
      type: "p",
      children: [
        {
          text: "[^1]: Nabokov took the title from Act IV, Scene 3 of Timon of Athens.",
        },
      ],
    },
  ];
}

/**
 * Hides the Next.js dev-mode floating badge in every page of a context, so
 * screenshots match the production UI. Call once per browser context.
 */
async function hideNextDevToolsBadge(context: BrowserContext) {
  await context.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = "nextjs-portal { display: none !important; }";
      document.head.append(style);
    });
  });
}

/** Opens or closes a top-bar panel toggle, whatever its remembered state. */
async function setPanelOpen(page: Page, label: string, open: boolean) {
  const toggle = page.getByLabel(label);
  if ((await toggle.getAttribute("aria-pressed")) !== String(open)) {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-pressed", String(open));
}

/** Opens a document in the editor and waits until Plate is ready. */
async function openDocument(page: Page, docId: string) {
  await page.goto(`/d/${docId}`);
  await page.waitForFunction(() => !!window.waleEditor);
}

/** Opens a fresh anonymous reviewer browser on the share link. */
async function openReviewerPage(
  browser: Browser,
  sharePath: string,
  name: string,
) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: DEVICE_SCALE_FACTOR,
    storageState: { cookies: [], origins: [] },
  });
  await hideNextDevToolsBadge(context);
  const page = await context.newPage();
  await page.goto(sharePath);
  await expect(page.getByTestId("readonly-plate-editor")).toContainText(
    "Reading Pale Fire",
  );
  await identifyReviewer(page, name);
  return { context, page };
}

/** Highlights a passage in the reviewer view and leaves a margin comment. */
async function leaveReviewerComment(page: Page, passage: string, body: string) {
  const bubbles = page.locator('[data-testid^="feedback-bubble-"]');
  const before = await bubbles.count();
  await selectReadOnlyText(page, passage);
  await page.getByTestId("reviewer-comment-pill").click();
  await page.getByTestId("feedback-draft-bubble").locator("textarea").fill(body);
  await page.getByTestId("feedback-draft-submit").click();
  await expect(bubbles).toHaveCount(before + 1);
}

async function capture(page: Page, name: string) {
  await waitForUiSettled(page);
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, name) });
}

/**
 * Fills the reviewer identity dialog resiliently across SSR -> React hydration
 * on cold Next.js dev compiles.
 */
async function identifyReviewer(page: Page, name: string) {
  await expect(page.getByTestId("reviewer-identity-modal")).toBeVisible();
  await expect(async () => {
    await page.getByTestId("reviewer-name-input").fill(name);
    await expect(page.getByTestId("reviewer-identity-submit")).toBeEnabled({
      timeout: 500,
    });
  }).toPass({ timeout: 15_000 });
  await page.getByTestId("reviewer-identity-submit").click();
  await expect(page.getByTestId("reviewer-identity-chip")).toContainText(
    `Reviewing as ${name}`,
  );
}

/**
 * Builds a real AI SDK UI message SSE response for the diff-review screenshot
 * so the app runs its genuine `ProposalReviewPaper` + `ProposalReviewRail` +
 * `ProposalReviewBar` pipeline with rich multi-hunk prose edits.
 */
async function buildDiffReviewSseResponse() {
  const stream = createUIMessageStream({
    execute: ({ writer }) => {
      writer.write({ type: "start" });
      writer.write({ type: "start-step" });
      writer.write({
        type: "tool-input-available",
        toolCallId: "demo-review-read",
        toolName: "read_document",
        input: {},
      });
      writer.write({
        type: "tool-output-available",
        toolCallId: "demo-review-read",
        output: { ok: true },
      });
      writer.write({ type: "finish-step" });

      writer.write({ type: "start-step" });
      writer.write({
        type: "tool-input-available",
        toolCallId: "demo-review-edit",
        toolName: "edit_document",
        input: { review: true },
      });
      writer.write({
        type: "tool-output-available",
        toolCallId: "demo-review-edit",
        output: { ok: true, review: true },
      });
      writer.write({ type: "finish-step" });

      writer.write({ type: "start-step" });
      writer.write({ type: "text-start", id: "demo-review-text" });
      writer.write({
        type: "text-delta",
        id: "demo-review-text",
        delta:
          "I’ve proposed three focused edits across the opening and *Timon of Athens* sections:\n\n" +
          "1. Sharpened the opening sentence to underscore Kinbote’s obsession.\n" +
          "2. Added the *(Act IV, Scene 3)* citation and tightened the phrasing.\n" +
          "3. Replaced the repeated *borrows* with *hijacks* for stronger contrast.\n\n" +
          "Step through each change in the margin to keep or reject it individually.",
      });
      writer.write({ type: "text-end", id: "demo-review-text" });
      writer.write({ type: "finish-step" });
      writer.write({ type: "finish", finishReason: "stop" });
    },
  });

  const response = createUIMessageStreamResponse({ stream });
  const body = await response.text();
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  return { status: response.status, headers, body };
}

test.describe("README Demo Screenshots", () => {
  test.use({
    viewport: VIEWPORT,
    deviceScaleFactor: DEVICE_SCALE_FACTOR,
  });

  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test.beforeEach(async ({ context }) => {
    await resetTestDatabase();
    await hideNextDevToolsBadge(context);
  });

  test.afterAll(async () => {
    await resetTestDatabase();
  });

  test("essay workspace, diff review, reviewer share, and feedback view", async ({
    page,
    browser,
  }) => {
    // Five shots, two reviewer browsers, and cold dev-server compiles of the
    // editor, share, and feedback routes in one flow.
    test.setTimeout(90_000);

    const mainDoc = await test.step("Seed the essay workspace", async () => {
      const doc = await createDocument({
        title: "Reading Pale Fire",
        content: buildEssayDoc("draft"),
      });
      // Sibling articles so the documents sidebar looks lived-in.
      for (const [title, note] of [
        ["Notes on Unreliable Narrators", "Draft notes on Kinbote, Stevens, and Humbert."],
        ["Canto I — Imagery & Mirrors", "Lines 1–16: waxwing, azure, reflected sky."],
        ["Essay Outline & Citations", "Timon of Athens, Act IV, Scene 3."],
      ]) {
        await createDocument({
          title,
          content: [{ id: "n1", type: "p", children: [{ text: note }] }],
        });
      }

      // A user comment answered by an Ask Wale edit (with Undo) and a comment
      // Wale left on its own, so both margin thread origins show.
      await createComment({
        id: USER_COMMENT_ID,
        docId: doc.id,
        quotedText: "the margin itself into the true stage of the drama",
        initialMessage: "Tighten this phrase so it feels punchier.",
        role: "user",
      });
      await appendCommentMessage(USER_COMMENT_ID, {
        role: "assistant",
        content:
          "Updated the phrasing to sharpen the contrast between the poem and the commentary’s takeover.",
        edit: {
          previousText:
            "the margins around the poem into the main theater of the story",
          newText: "the margin itself into the true stage of the drama",
          summary: "Tightened phrasing",
        },
      });
      await createComment({
        id: AI_COMMENT_ID,
        docId: doc.id,
        quotedText:
          "The moon’s an arrant thief, and her pale fire she snatches from the sun.",
        initialMessage:
          "Consider adding the Act IV, Scene 3 citation right before this quote so readers can place the allusion immediately.",
        role: "assistant",
      });

      await writeDocumentChatSessions(doc.id, buildSeededChatSessions());
      await updateDocumentMeta(doc.id, (meta) => {
        meta.selectedModelTier = "fast";
        meta.selectedModel = DEFAULT_FAST_MODEL_ID;
        // Example cache telemetry (not a measurement) so the spend popover's
        // Cached / Written / Fresh breakdown has something to show.
        meta.usage = {
          [DEFAULT_FAST_MODEL_ID]: {
            inputTokens: 48_200,
            outputTokens: 2_150,
            costUsd: 0.0412,
            cacheReadTokens: 39_800,
            cacheWriteTokens: 6_100,
            cacheTrackedInputTokens: 48_200,
          },
          [DEFAULT_DEEP_MODEL_ID]: {
            inputTokens: 21_400,
            outputTokens: 1_380,
            costUsd: 0.0968,
            cacheReadTokens: 15_900,
            cacheWriteTokens: 5_200,
            cacheTrackedInputTokens: 21_400,
          },
        };
        meta.lastReplyUsage = {
          modelId: DEFAULT_FAST_MODEL_ID,
          inputTokens: 12_640,
          outputTokens: 410,
          costUsd: 0.0061,
          steps: 2,
          cacheTrackedInputTokens: 12_640,
          cacheReadTokens: 11_720,
          cacheWriteTokens: 680,
          recordedAt: "2026-12-07T02:00:00.000Z",
        };
        meta.checklist = {
          tasks: [
            { id: "t1", text: "Verify Timon of Athens Act IV, Scene 3 citation", done: false },
            { id: "t2", text: "Add concrete Zembla footnote example from Maya’s notes", done: false },
            { id: "t3", text: "Tighten opening thesis sentence", done: true },
            { id: "t4", text: "Target ~1,200 words before publishing", done: false },
          ],
        };
      });
      return doc;
    });

    await test.step("Reviewers comment through one share link", async () => {
      // The first visit also warms up the dev server's editor compile.
      await openDocument(page, mainDoc.id);
      const createLinkRes = await page.request.post("/api/share-links", {
        headers: { origin: new URL(page.url()).origin },
        data: { docId: mainDoc.id },
      });
      expect(createLinkRes.status()).toBe(201);
      const { link } = (await createLinkRes.json()) as {
        link: { shareUrl: string };
      };
      const sharePath = new URL(link.shareUrl).pathname;

      // Maya: two comments, then the author's private reply to the first.
      const maya = await openReviewerPage(browser, sharePath, "Maya");
      await leaveReviewerComment(
        maya.page,
        "the margin itself into the true stage of the drama",
        "Love this thesis line—it immediately sets up why the commentary overtakes the poem.",
      );
      const mayaFirstId = (
        await maya.page
          .locator('[data-testid^="feedback-bubble-"]')
          .first()
          .getAttribute("data-testid")
      )?.replace("feedback-bubble-", "");
      expect(mayaFirstId).toBeTruthy();
      await leaveReviewerComment(
        maya.page,
        "borrows the brilliance of John Shade’s poem",
        "A quick concrete example of Kinbote hijacking a footnote here would really ground this for readers new to Nabokov.",
      );
      await replyToFeedbackAsOwner(
        mayaFirstId!,
        "Thanks Maya! Glad that landed—I’ll add a concrete Zembla footnote example in the next pass.",
      );
      await maya.page.reload();
      await expect(maya.page.getByTestId("feedback-rail")).toContainText(
        "Thanks Maya! Glad that landed",
      );
      // Click empty canvas so no thread is focused in the shot.
      await maya.page
        .getByTestId("reviewer-canvas")
        .click({ position: { x: 20, y: 20 } });
      await capture(maya.page, "wale-reviewer-share.png");
      await maya.context.close();

      // Phil opens the same link in his own copy and never sees Maya's notes.
      const phil = await openReviewerPage(browser, sharePath, "Phil");
      await expect(
        phil.page.locator('[data-testid^="feedback-bubble-"]'),
      ).toHaveCount(0);
      await leaveReviewerComment(
        phil.page,
        "even celestial bodies live by reflection and theft",
        "Worth noting Act IV, Scene 3 here—it anchors the Shakespeare allusion before the pivot to Kinbote.",
      );
      await phil.context.close();
    });

    await test.step("Capture the workspace and spend popover", async () => {
      await openDocument(page, mainDoc.id);
      await setPanelOpen(page, DOCUMENTS_PANEL, true);
      await setPanelOpen(page, ASSISTANT_PANEL, true);
      await expect(page.getByTestId("feedback-count-badge")).toHaveText("3");
      await expect(
        page
          .getByTestId("comment-rail")
          .locator('[data-testid^="comment-bubble-"]'),
      ).toHaveCount(2);
      // The seeded reply cites a real passage, so it renders as a jump link.
      await expect(
        page.getByTestId("assistant-panel").locator("[data-passage-link]"),
      ).toHaveCount(1);

      // Open the user comment so its reply box and Ask Wale button show.
      await page.getByTestId(`comment-bubble-${USER_COMMENT_ID}`).click();
      await capture(page, "wale-workspace.png");

      // Cropped to the assistant footer so the numbers stay legible.
      const spendPill = page.getByTestId("token-usage-pill");
      await spendPill.getByRole("button").click();
      const spendDetails = page.getByRole("dialog", {
        name: "Token usage details",
      });
      await expect(spendDetails.getByTestId("last-reply-cache-pct")).toHaveText(
        "93% cached",
      );
      await waitForUiSettled(page);
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, "wale-spend-cache.png"),
        clip: await unionClip(
          [
            page.getByTestId("model-tier-fast"),
            page.getByTestId("assistant-model-settings-button"),
            spendDetails,
          ],
          SPEND_CLIP_PADDING,
        ),
      });
      await page.keyboard.press("Escape");
      await expect(spendDetails).toHaveCount(0);
    });

    await test.step("Capture the AI diff review", async () => {
      // No documents sidebar, so the diff paper, Keep/Reject toolbar and
      // assistant have room.
      await setPanelOpen(page, DOCUMENTS_PANEL, false);

      // Stub the chat stream with a real AI SDK response so the genuine
      // review pipeline renders a deterministic three-hunk proposal.
      const sseResponse = await buildDiffReviewSseResponse();
      await page.route("**/api/chat", async (route) => {
        await writeDocument(mainDoc.id, buildEssayDoc("aiProposal"), {
          revisionReason: "assistant",
        });
        await route.fulfill(sseResponse);
      });

      // A fresh chat tab keeps the request at the top of the thread.
      await page.getByTestId("add-session-tab").click();
      await page
        .getByLabel("Message input")
        .fill(
          "Do a tight copyedit pass on the first two sections and let me review each change as a diff.",
        );
      await page.getByTestId("send-review-button").click();

      await expect(page.getByTestId("proposal-review-paper")).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByTestId("proposal-review-rail")).toBeVisible();
      await expect(page.getByTestId("review-hunk-popover")).toBeVisible();
      await expect(page.getByTestId("proposal-review-bar")).toContainText(
        "3 of 3 changes to review",
      );
      await capture(page, "wale-diff-review.png");

      await page.unroute("**/api/chat");
      await page
        .getByTestId("proposal-review-bar")
        .getByRole("button", { name: "Accept all" })
        .click();
      await expect(page.getByTestId("proposal-review-paper")).toHaveCount(0);
    });

    await test.step("Capture the side-by-side feedback view", async () => {
      // The live draft moves on from what reviewers saw.
      await writeDocument(mainDoc.id, buildEssayDoc("revision"));
      await page.goto(`/d/${mainDoc.id}/feedback`);
      await page.getByTestId("feedback-view-split").click();
      await expect(page.getByTestId("feedback-active-editor-paper")).toBeVisible();
      await expect(
        page.getByTestId("feedback-scroll-sync-toggle"),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(
        page.locator('[data-testid^="feedback-bubble-"]'),
      ).toHaveCount(3);
      await capture(page, "wale-feedback-review.png");
    });
  });

  test("Hugo front matter panel over a rich article", async ({ page }) => {
    const uploadRes = await page.request.post("/api/assets", {
      headers: { origin: E2E_APP_URL },
      multipart: {
        file: {
          name: "windowpane.png",
          mimeType: "image/png",
          buffer: await buildWindowpaneIllustration(),
        },
      },
    });
    expect(uploadRes.status()).toBe(201);
    const { asset } = (await uploadRes.json()) as { asset: { id: string } };
    const doc = await createDocument({
      title: "The Waxwing and the Windowpane",
      content: buildHugoArticleDoc(asset.id),
    });
    // Short enough that every field shows in full in the panel.
    await updateHugoMeta(doc.id, {
      slug: "waxwing-windowpane",
      date: "2026-12-07",
      draft: false,
      description:
        "How Pale Fire’s first image, a bird fooled by reflected sky, sets up the whole novel.",
      subtitle: "A close reading of Pale Fire’s first image.",
      tagline: "One dead bird, a theory of reading",
      tags: ["nabokov", "pale-fire", "close-reading"],
    });

    await openDocument(page, doc.id);
    // A broken image also counts as `complete`; a real one has pixels.
    await expect
      .poll(() =>
        page
          .getByTestId("image-block")
          .locator("img")
          .evaluate((img: HTMLImageElement) => img.naturalWidth),
      )
      .toBeGreaterThan(0);
    // Both side panels hidden so the article sits left of the Hugo panel,
    // which floats over open background.
    await setPanelOpen(page, DOCUMENTS_PANEL, false);
    await setPanelOpen(page, ASSISTANT_PANEL, false);
    await page.getByTestId("export-hugo-button").click();
    await expect(
      page
        .getByRole("dialog", { name: "Hugo" })
        .getByTestId("hugo-export-download"),
    ).toBeVisible();
    await capture(page, "wale-hugo-export.png");
  });

  test("API token section of Settings", async ({ page }) => {
    await page.goto("/settings");
    await page.getByTestId("api-token-generate").click();
    await expect(page.getByTestId("api-token-last-used")).toHaveText(
      "Never used",
    );
    const agentInstructions = page.getByTestId("api-token-agent-instructions");
    await expect(agentInstructions).toContainText(
      `${E2E_APP_URL}/api/openapi.json`,
    );
    // Show a stable placeholder origin instead of the test server's port.
    await agentInstructions.evaluate(
      (el, { from, to }) => {
        el.textContent = (el.textContent ?? "").replaceAll(from, to);
      },
      { from: E2E_APP_URL, to: README_APP_ORIGIN },
    );

    // Crop to the section: heading, token card, AGENTS.md snippet.
    const section = page.locator('section[aria-labelledby="api-token-heading"]');
    await section.scrollIntoViewIfNeeded();
    await waitForUiSettled(page);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "wale-api-token.png"),
      clip: await unionClip([section], SECTION_CLIP_PADDING),
    });
  });
});
