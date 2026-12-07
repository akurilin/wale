"use client";

import { useState } from "react";
import { Trash2, Type } from "lucide-react";
import {
  PlateElement,
  type PlateElementProps,
  useFocused,
  useReadOnly,
  useSelected,
} from "platejs/react";
import { isValidAssetId } from "@/lib/assets/types";
import { cn } from "@/lib/utils";
import { useAssetUrlResolver } from "./asset-url-context";
import { useIsFeedbackSnapshot } from "./feedback-highlight-context";

type ImagePlateElement = {
  id?: string;
  type: "img";
  assetId?: string;
  alt?: string;
  caption?: string;
  width?: number;
  height?: number;
};

/**
 * Shared void image block renderer used across the main editor, read-only
 * feedback view, and public reviewer share links. Reserves intrinsic aspect
 * ratio (`width`/`height`) so comment rails and synced scroll stay stable
 * while images load.
 */
export function ImageElement(props: PlateElementProps) {
  const element = props.element as unknown as ImagePlateElement;
  const readOnly = useReadOnly();
  const isSnapshot = useIsFeedbackSnapshot();
  const editable = !readOnly && !isSnapshot;
  const selected = useSelected();
  const focused = useFocused();
  const resolveAssetUrl = useAssetUrlResolver();

  const [altOpen, setAltOpen] = useState(false);

  const assetId = isValidAssetId(element.assetId) ? element.assetId : null;
  const src = assetId ? resolveAssetUrl(assetId) : null;
  const alt = typeof element.alt === "string" ? element.alt : "";
  const caption = typeof element.caption === "string" ? element.caption : "";
  const width =
    typeof element.width === "number" && element.width > 0
      ? element.width
      : undefined;
  const height =
    typeof element.height === "number" && element.height > 0
      ? element.height
      : undefined;

  const updateNodeProps = (patch: Partial<{ alt: string; caption: string }>) => {
    if (!editable) return;
    const path = props.editor.api.findPath(props.element);
    if (!path) return;
    props.editor.tf.setNodes(patch, { at: path });
  };

  const handleDelete = () => {
    if (!editable) return;
    const path = props.editor.api.findPath(props.element);
    if (!path) return;
    props.editor.tf.removeNodes({ at: path });
  };

  return (
    <PlateElement {...props} className="my-5">
      <figure
        contentEditable={false}
        data-testid="image-block"
        data-asset-id={assetId ?? undefined}
        className="group relative mx-auto my-0 select-none"
      >
        <div
          className={cn(
            "relative overflow-hidden rounded-lg border border-border/70 bg-muted/20 transition-shadow",
            editable &&
              selected &&
              focused &&
              "border-[#129472] ring-2 ring-[#129472]/25",
          )}
        >
          {src ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={src}
              alt={alt}
              width={width}
              height={height}
              loading="lazy"
              decoding="async"
              draggable={false}
              style={
                width && height
                  ? { aspectRatio: `${width} / ${height}` }
                  : undefined
              }
              className="block max-h-[640px] w-full object-contain"
            />
          ) : (
            <div className="flex h-36 items-center justify-center text-xs text-muted-foreground">
              Missing image asset
            </div>
          )}

          {editable && (
            <div
              className={cn(
                "absolute top-2 right-2 flex items-center gap-1 rounded-md border border-border/80 bg-background/90 p-1 shadow-sm backdrop-blur transition-opacity",
                selected || altOpen
                  ? "opacity-100"
                  : "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
              )}
            >
              <button
                type="button"
                data-testid="image-alt-toggle"
                onClick={() => setAltOpen((open) => !open)}
                title={alt ? `Alt text: ${alt}` : "Edit alt text"}
                aria-label="Edit alt text"
                className={cn(
                  "flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] font-medium transition-colors hover:bg-accent hover:text-foreground",
                  altOpen || alt ? "text-foreground" : "text-muted-foreground",
                )}
              >
                <Type className="size-3" aria-hidden="true" />
                <span>Alt</span>
              </button>
              <button
                type="button"
                data-testid="image-delete-button"
                onClick={handleDelete}
                title="Remove image"
                aria-label="Remove image"
                className="flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>

        {editable && altOpen && (
          <div className="mt-2 flex items-center gap-2 rounded-md border border-border bg-muted/30 px-2.5 py-1.5">
            <label
              htmlFor={`alt-${element.id ?? assetId ?? "img"}`}
              className="shrink-0 text-[11px] font-medium text-muted-foreground"
            >
              Alt text
            </label>
            <input
              id={`alt-${element.id ?? assetId ?? "img"}`}
              type="text"
              data-testid="image-alt-input"
              value={alt}
              placeholder="Describe the image for screen readers & Markdown…"
              onChange={(e) => updateNodeProps({ alt: e.target.value })}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter" || e.key === "Escape") {
                  e.preventDefault();
                  setAltOpen(false);
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground/60"
            />
          </div>
        )}

        {editable ? (
          <figcaption className="mt-1.5">
            <input
              type="text"
              data-testid="image-caption-input"
              value={caption}
              placeholder="Add a caption…"
              aria-label="Image caption"
              onChange={(e) => updateNodeProps({ caption: e.target.value })}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") {
                  e.preventDefault();
                  (e.currentTarget as HTMLInputElement).blur();
                }
              }}
              className="w-full bg-transparent text-center text-[0.875rem] text-[#516478] outline-none placeholder:text-muted-foreground/45 focus:placeholder:text-muted-foreground/65"
            />
          </figcaption>
        ) : (
          caption.trim().length > 0 && (
            <figcaption
              data-testid="image-caption"
              className="mt-2 text-center text-[0.875rem] text-[#516478]"
            >
              {caption}
            </figcaption>
          )
        )}
      </figure>
      {props.children}
    </PlateElement>
  );
}
