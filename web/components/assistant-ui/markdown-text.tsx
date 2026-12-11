"use client";

import "@assistant-ui/react-markdown/styles/dot.css";

import {
  type CodeHeaderProps,
  MarkdownTextPrimitive,
  unstable_memoizeMarkdownComponents as memoizeMarkdownComponents,
  useIsMarkdownCodeBlock,
} from "@assistant-ui/react-markdown";
import remarkGfm from "remark-gfm";
import {
  type AnchorHTMLAttributes,
  type FC,
  type KeyboardEvent,
  type ReactNode,
  isValidElement,
  memo,
  useState,
} from "react";
import { CheckIcon, CopyIcon } from "lucide-react";

import { TooltipIconButton } from "@/components/assistant-ui/tooltip-icon-button";
import { usePassageNavigation } from "@/components/editor/passage-navigation";
import { remarkQuotedPassages } from "@/lib/assistant/remark-quoted-passages";
import { parsePassageHref } from "@/lib/document/passage-match";
import { cn } from "@/lib/utils";

/**
 * Thin wrapper around assistant-ui's markdown renderer with Wale's preferred
 * plugins and component map.
 */
const MarkdownTextImpl = () => {
  return (
    <MarkdownTextPrimitive
      remarkPlugins={REMARK_PLUGINS}
      className="aui-md"
      components={defaultComponents}
    />
  );
};

export const MarkdownText = memo(MarkdownTextImpl);

// Stable array so the markdown primitive doesn't re-parse on every render.
const REMARK_PLUGINS = [remarkGfm, remarkQuotedPassages];

/** Flattens rendered link children back to their plain text. */
function getNodeText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(getNodeText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return getNodeText(node.props.children);
  }
  return "";
}

/**
 * Renders a `#passage` link from an assistant reply. If the quoted text exists
 * in the open document it becomes a jump link that scrolls the editor to it
 * and pulses it; otherwise (suggested rewrites, deleted text, no editor on
 * this page) it renders as plain text so there are no dead links.
 */
const PassageLink: FC<{
  blockId?: string;
  className?: string;
  children?: ReactNode;
}> = ({ blockId, className, children }) => {
  const navigation = usePassageNavigation();
  const quote = getNodeText(children);
  // Explicit citations carry a block id; auto-detected quotes don't and are
  // held to a stricter bar so quoted single words don't turn into links.
  const options = { blockId, strict: !blockId };
  const target = navigation?.resolve(quote, options) ?? null;
  // Remember which document version a failed jump happened at, so the
  // "missing" look clears as soon as the document changes (e.g. undo).
  const [missingAtVersion, setMissingAtVersion] = useState<number | null>(
    null,
  );
  const missing =
    navigation !== null && missingAtVersion === navigation.docVersion;

  if (!navigation || !target) return <>{children}</>;

  const activate = () => {
    const ok = navigation.navigate(quote, options);
    setMissingAtVersion(ok ? null : navigation.docVersion);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    activate();
  };

  // An inline span with button semantics rather than a <button>: browsers
  // lay buttons out as inline-block, which breaks a long quote out of the
  // sentence flow. No href, so nothing lands in browser history.
  return (
    <span
      role="button"
      tabIndex={0}
      data-passage-link={blockId ? "cited" : "quoted"}
      data-passage-missing={missing ? "true" : undefined}
      title={
        missing
          ? "This passage is no longer in the document"
          : "Show in document"
      }
      onClick={activate}
      onKeyDown={onKeyDown}
      className={cn(
        "aui-md-passage-link cursor-pointer rounded-sm underline decoration-primary/45 decoration-dotted underline-offset-[3px] transition-colors [box-decoration-break:clone] hover:bg-primary/10 hover:decoration-primary hover:decoration-solid focus-visible:outline-2 focus-visible:outline-primary/60",
        missing && "cursor-default no-underline opacity-70 hover:bg-transparent",
        className,
      )}
    >
      {children}
    </span>
  );
};

const INTERNAL_DOC_HREF_RE = /^\/d\/([a-zA-Z0-9_-]{4,64})(?:[?#].*)?$/;

const ArticleLink: FC<
  AnchorHTMLAttributes<HTMLAnchorElement> & { docId: string }
> = ({ docId, className, onClick, ...props }) => {
  const navigation = usePassageNavigation();
  return (
    <a
      className={cn(
        "aui-md-a text-primary underline underline-offset-2 hover:text-primary/80",
        className,
      )}
      onClick={(event) => {
        onClick?.(event);
        if (
          event.defaultPrevented ||
          !navigation?.navigateToDoc ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        ) {
          return;
        }
        event.preventDefault();
        navigation.navigateToDoc(docId);
      }}
      {...props}
    />
  );
};

/**
 * Adds a copy affordance above fenced code blocks rendered in assistant output.
 */
const CodeHeader: FC<CodeHeaderProps> = ({ language, code }) => {
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  const onCopy = () => {
    if (!code || isCopied) return;
    copyToClipboard(code);
  };

  return (
    <div className="aui-code-header-root mt-2.5 flex items-center justify-between rounded-t-lg border border-border/50 border-b-0 bg-muted/50 px-3 py-1.5 text-xs">
      <span className="aui-code-header-language font-medium text-muted-foreground lowercase">
        {language}
      </span>
      <TooltipIconButton tooltip="Copy" onClick={onCopy}>
        {!isCopied && <CopyIcon />}
        {isCopied && <CheckIcon />}
      </TooltipIconButton>
    </div>
  );
};

/**
 * Provides a tiny copied-state wrapper around the Clipboard API for code block
 * actions. The timeout is local to this hook so callers do not need to manage
 * reset state themselves.
 */
const useCopyToClipboard = ({
  copiedDuration = 3000,
}: {
  copiedDuration?: number;
} = {}) => {
  const [isCopied, setIsCopied] = useState<boolean>(false);

  const copyToClipboard = (value: string) => {
    if (!value) return;

    navigator.clipboard.writeText(value).then(() => {
      setIsCopied(true);
      setTimeout(() => setIsCopied(false), copiedDuration);
    });
  };

  return { isCopied, copyToClipboard };
};

// Shared markdown element styling lives here so assistant messages render
// consistently without scattering per-element class names through the thread UI.
const defaultComponents = memoizeMarkdownComponents({
  h1: ({ className, ...props }) => (
    <h1
      className={cn(
        "aui-md-h1 mb-2 scroll-m-20 font-semibold text-base first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h2: ({ className, ...props }) => (
    <h2
      className={cn(
        "aui-md-h2 mt-3 mb-1.5 scroll-m-20 font-semibold text-sm first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h3: ({ className, ...props }) => (
    <h3
      className={cn(
        "aui-md-h3 mt-2.5 mb-1 scroll-m-20 font-semibold text-sm first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h4: ({ className, ...props }) => (
    <h4
      className={cn(
        "aui-md-h4 mt-2 mb-1 scroll-m-20 font-medium text-sm first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h5: ({ className, ...props }) => (
    <h5
      className={cn(
        "aui-md-h5 mt-2 mb-1 font-medium text-sm first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h6: ({ className, ...props }) => (
    <h6
      className={cn(
        "aui-md-h6 mt-2 mb-1 font-medium text-sm first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  p: ({ className, ...props }) => (
    <p
      className={cn(
        "aui-md-p my-2.5 leading-normal first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  a: ({ className, href, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) => {
    const passage = parsePassageHref(href);
    if (passage) {
      return (
        <PassageLink blockId={passage.blockId} className={className}>
          {props.children}
        </PassageLink>
      );
    }
    const internalDocMatch = href ? INTERNAL_DOC_HREF_RE.exec(href) : null;
    if (internalDocMatch) {
      return (
        <ArticleLink
          docId={internalDocMatch[1]}
          href={href}
          className={className}
          {...props}
        />
      );
    }
    return (
      <a
        className={cn(
          "aui-md-a text-primary underline underline-offset-2 hover:text-primary/80",
          className,
        )}
        href={href}
        {...props}
      />
    );
  },
  blockquote: ({ className, ...props }) => (
    <blockquote
      className={cn(
        "aui-md-blockquote my-2.5 border-muted-foreground/30 border-l-2 pl-3 text-muted-foreground italic",
        className,
      )}
      {...props}
    />
  ),
  ul: ({ className, ...props }) => (
    <ul
      className={cn(
        "aui-md-ul my-2 ml-4 list-disc marker:text-muted-foreground [&>li]:mt-1",
        className,
      )}
      {...props}
    />
  ),
  ol: ({ className, ...props }) => (
    <ol
      className={cn(
        "aui-md-ol my-2 ml-4 list-decimal marker:text-muted-foreground [&>li]:mt-1",
        className,
      )}
      {...props}
    />
  ),
  hr: ({ className, ...props }) => (
    <hr
      className={cn("aui-md-hr my-2 border-muted-foreground/20", className)}
      {...props}
    />
  ),
  table: ({ className, ...props }) => (
    <table
      className={cn(
        "aui-md-table my-2 w-full border-separate border-spacing-0 overflow-y-auto",
        className,
      )}
      {...props}
    />
  ),
  th: ({ className, ...props }) => (
    <th
      className={cn(
        "aui-md-th bg-muted px-2 py-1 text-left font-medium first:rounded-tl-lg last:rounded-tr-lg [[align=center]]:text-center [[align=right]]:text-right",
        className,
      )}
      {...props}
    />
  ),
  td: ({ className, ...props }) => (
    <td
      className={cn(
        "aui-md-td border-muted-foreground/20 border-b border-l px-2 py-1 text-left last:border-r [[align=center]]:text-center [[align=right]]:text-right",
        className,
      )}
      {...props}
    />
  ),
  tr: ({ className, ...props }) => (
    <tr
      className={cn(
        "aui-md-tr m-0 border-b p-0 first:border-t [&:last-child>td:first-child]:rounded-bl-lg [&:last-child>td:last-child]:rounded-br-lg",
        className,
      )}
      {...props}
    />
  ),
  li: ({ className, ...props }) => (
    <li className={cn("aui-md-li leading-normal", className)} {...props} />
  ),
  sup: ({ className, ...props }) => (
    <sup
      className={cn("aui-md-sup [&>a]:text-xs [&>a]:no-underline", className)}
      {...props}
    />
  ),
  pre: ({ className, ...props }) => (
    <pre
      className={cn(
        "aui-md-pre overflow-x-auto rounded-t-none rounded-b-lg border border-border/50 border-t-0 bg-muted/30 p-3 text-xs leading-relaxed",
        className,
      )}
      {...props}
    />
  ),
  code: function Code({ className, ...props }) {
    const isCodeBlock = useIsMarkdownCodeBlock();
    return (
      <code
        className={cn(
          !isCodeBlock &&
            "aui-md-inline-code rounded-md border border-border/50 bg-muted/50 px-1.5 py-0.5 font-mono text-[0.85em]",
          className,
        )}
        {...props}
      />
    );
  },
  CodeHeader,
});
