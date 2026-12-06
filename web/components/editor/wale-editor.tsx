"use client";

import type { Value } from "platejs";
import { Plate, PlateContent, type PlateEditor } from "platejs/react";
import { FloatingToolbar } from "./floating-toolbar";
import { LinkPopoverProvider } from "./link-popover";

export function WaleEditor({
  editor,
  readOnly,
  onChange,
  onSelectionChange,
}: {
  editor: PlateEditor;
  readOnly: boolean;
  onChange: (value: Value) => void;
  onSelectionChange?: () => void;
}) {
  const content = (
    <PlateContent
      data-testid="plate-editor"
      placeholder="Start writing..."
      autoCorrect="off"
      autoCapitalize="off"
      className="wale-editor min-h-[calc(100vh-12rem)] outline-none"
    />
  );

  return (
    <Plate
      editor={editor}
      readOnly={readOnly}
      onValueChange={({ value }) => onChange(value)}
      onSelectionChange={onSelectionChange}
    >
      {readOnly ? (
        content
      ) : (
        <LinkPopoverProvider>
          <FloatingToolbar />
          {content}
        </LinkPopoverProvider>
      )}
    </Plate>
  );
}
