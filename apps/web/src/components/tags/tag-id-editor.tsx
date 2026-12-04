"use client";

import { useState, useTransition } from "react";
import { renameTag } from "@/app/actions/tags";
import { TAG_LABEL_MAX } from "@identipet/domain";

/**
 * A tag's ID, and a way to change it by hand.
 *
 * The register generates the ID so it can never already be taken. Staff can
 * still replace it — a collar pre-printed with another number, a desk with its
 * own numbering — and the server holds a typed ID to the same rules: the same
 * format, and no ID another tag already has. The chip is not involved; the ID
 * was never written to it.
 */
export function TagIdEditor({
  tagId,
  label,
  size = "large",
  testId = "tag-id",
  onLabelChange,
}: {
  tagId: string;
  label: string;
  size?: "large" | "small";
  testId?: string;
  onLabelChange?: (label: string) => void;
}) {
  const [current, setCurrent] = useState(label);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(label);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  function save() {
    startTransition(async () => {
      const result = await renameTag(tagId, draft);
      if (result.status === "success" && result.label) {
        setCurrent(result.label);
        onLabelChange?.(result.label);
        setEditing(false);
        setNotice({ ok: true, text: result.message });
      } else {
        setNotice({ ok: false, text: result.message });
      }
    });
  }

  if (!editing) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span
          data-testid={testId}
          className={
            size === "large"
              ? "font-mono text-2xl font-semibold tracking-wide"
              : "font-mono text-sm font-semibold"
          }
        >
          {current}
        </span>
        <button
          type="button"
          onClick={() => {
            setDraft(current);
            setNotice(null);
            setEditing(true);
          }}
          className="text-primary min-h-11 text-sm hover:underline"
        >
          Change ID
          {/* Spoken with the tag: every row of storage has this button. */}
          <span className="sr-only"> of {current}</span>
        </button>
        {notice ? (
          <p role="status" className="text-success w-full text-xs">
            {notice.text}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <label htmlFor={`tag-id-${tagId}`} className="block text-sm font-medium">
        New ID
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id={`tag-id-${tagId}`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              save();
            }
          }}
          maxLength={TAG_LABEL_MAX}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          className="border-border-strong bg-surface-raised min-h-11 min-w-0 flex-1 rounded-lg border px-3 font-mono text-sm uppercase sm:max-w-xs"
        />
        <button
          type="button"
          onClick={save}
          disabled={pending || !draft.trim()}
          className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 items-center rounded-lg px-3.5 text-sm font-medium disabled:opacity-60"
        >
          {pending ? "Saving…" : "Save ID"}
        </button>
        <button
          type="button"
          onClick={() => {
            setEditing(false);
            setNotice(null);
          }}
          className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-3.5 text-sm font-medium"
        >
          Cancel
        </button>
      </div>
      {notice && !notice.ok ? (
        <p role="alert" className="text-danger text-xs">
          {notice.text}
        </p>
      ) : null}
    </div>
  );
}
