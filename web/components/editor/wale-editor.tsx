"use client";

import type { Value } from "platejs";
import { Plate, PlateContent, type PlateEditor } from "platejs/react";
import { FloatingToolbar } from "./floating-toolbar";

export function WaleEditor({
  editor,
  onChange,
  onSelectionChange,
}: {
  editor: PlateEditor;
  onChange: (value: Value) => void;
  onSelectionChange?: () => void;
}) {
  return (
    <Plate
      editor={editor}
      onChange={({ value }) => onChange(value)}
      onSelectionChange={onSelectionChange}
    >
      <FloatingToolbar />
      <PlateContent
        data-testid="plate-editor"
        autoFocus
        placeholder="Start writing..."
        className="wale-editor min-h-[calc(100vh-12rem)] outline-none"
      />
    </Plate>
  );
}
