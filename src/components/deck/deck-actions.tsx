"use client";

import Link from "next/link";
import { Check, ExternalLink, MoreHorizontal } from "lucide-react";
import { Button, buttonClassName, Menu } from "@/components/ui";
import { cn } from "@/lib/utils";

/**
 * Deck header actions: the frequent ones stay visible, the rest live in "⋯".
 */
export function DeckActions({
  deckId,
  archidektId,
  ready,
  disabled,
  onToggleReady,
  onCopyArchidekt,
  onOpenArchidekt,
  onRename,
  onCompare,
  onExport,
  onReanalyze,
  onDelete,
}: {
  deckId: string;
  /** Set for decks pulled in by the Archidekt sync. */
  archidektId?: number | null;
  ready: boolean;
  disabled: boolean;
  onToggleReady: () => void;
  onCopyArchidekt: () => void;
  onOpenArchidekt: () => void;
  onRename: () => void;
  onCompare: () => void;
  onExport: () => void;
  onReanalyze: () => void;
  onDelete: () => void;
}) {
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={onToggleReady}
        aria-pressed={ready}
        className={cn(
          buttonClassName(ready ? "primary" : "secondary"),
          ready &&
            "border-emerald-600 bg-emerald-600 hover:bg-emerald-700 dark:border-emerald-500 dark:bg-emerald-600 dark:text-white dark:hover:bg-emerald-500",
        )}
      >
        {ready ? <Check className="h-4 w-4" aria-hidden /> : null}
        {ready ? "Ready to play" : "Mark as ready"}
      </button>
      <Link href={`/decks/new?replace=${deckId}`} className={buttonClassName("secondary")}>
        Replace list
      </Link>
      <Button
        variant="secondary"
        onClick={onOpenArchidekt}
        disabled={disabled}
        title="Opens this list in a new Archidekt deck. Sign in there to save it."
      >
        <ExternalLink className="h-4 w-4" aria-hidden />
        Open in Archidekt
      </Button>
      <Menu
        items={[
          ...(archidektId
            ? [
                {
                  label: "Open the synced original",
                  onSelect: () =>
                    window.open(`https://archidekt.com/decks/${archidektId}`, "_blank", "noopener"),
                },
              ]
            : []),
          { label: "Copy for Archidekt", onSelect: onCopyArchidekt, disabled },
          { label: "Rename", onSelect: onRename, disabled },
          { label: "Compare with…", onSelect: onCompare },
          { label: "Export JSON", onSelect: onExport, disabled },
          { label: "Re-analyze", onSelect: onReanalyze, disabled },
          { label: "Delete deck", onSelect: onDelete, disabled, danger: true },
        ]}
        trigger={(props) => (
          <button
            type="button"
            className={buttonClassName("secondary", "px-3")}
            aria-label="More deck actions"
            {...props}
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden />
          </button>
        )}
      />
    </>
  );
}
