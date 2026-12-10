"use client";

import Link from "next/link";
import { useState } from "react";
import { Folder } from "lucide-react";
import type { Card, Deck, DeckFolder } from "@/domain/types";
import { cn } from "@/lib/utils";

/** Custom MIME type so only our deck tiles (not files or links) light up drop targets. */
const DECK_MIME = "application/x-mtg-deck-id";

export function setDraggedDeck(event: React.DragEvent, deckId: string): void {
  event.dataTransfer.setData(DECK_MIME, deckId);
  event.dataTransfer.effectAllowed = "move";
}

function isDeckDrag(event: React.DragEvent): boolean {
  return event.dataTransfer.types.includes(DECK_MIME);
}

/** Drop-target props plus a flag for highlighting while a deck hovers over it. */
export function useDeckDrop(onDrop: (deckId: string) => void) {
  const [over, setOver] = useState(false);
  return {
    over,
    props: {
      onDragOver(event: React.DragEvent) {
        if (!isDeckDrag(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        if (!over) setOver(true);
      },
      onDragLeave(event: React.DragEvent) {
        // Ignore leave events fired when moving onto a child element.
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setOver(false);
      },
      onDrop(event: React.DragEvent) {
        setOver(false);
        const deckId = event.dataTransfer.getData(DECK_MIME);
        if (!deckId) return;
        event.preventDefault();
        onDrop(deckId);
      },
    },
  };
}

export function FolderTile({
  folder,
  decks,
  cards,
  onDropDeck,
}: {
  folder: DeckFolder;
  /** Decks in this folder, already sorted; the first four make the mosaic. */
  decks: Deck[];
  cards: Map<string, Card>;
  onDropDeck: (deckId: string) => void;
}) {
  const { over, props } = useDeckDrop(onDropDeck);
  const art = decks
    .map((deck) => cards.get(deck.commanderOracleIds[0] ?? "")?.imageUri)
    .filter((uri): uri is string => Boolean(uri))
    .slice(0, 4);

  return (
    <li className="min-w-0" {...props}>
      <Link
        href={`/decks?folder=${encodeURIComponent(folder.id)}`}
        className={cn(
          "flex h-full items-center gap-3 rounded-2xl border bg-[var(--card)] p-2.5 transition",
          over
            ? "scale-[1.02] border-accent ring-2 ring-accent/60"
            : "border-[var(--border)] hover:border-accent/40",
        )}
      >
        <div className="grid h-16 w-16 shrink-0 grid-cols-2 gap-0.5 overflow-hidden rounded-xl bg-black/10 dark:bg-white/5">
          {art.length > 0 ? (
            art.map((uri, index) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={index}
                src={uri}
                alt=""
                aria-hidden
                loading="lazy"
                draggable={false}
                className={cn(
                  "h-full w-full object-cover object-[50%_20%]",
                  art.length === 1 && "col-span-2 row-span-2",
                  art.length === 3 && index === 0 && "row-span-2",
                )}
              />
            ))
          ) : (
            <Folder className="col-span-2 row-span-2 m-auto h-7 w-7 text-muted" aria-hidden />
          )}
        </div>
        <div className="min-w-0">
          <h3 className="truncate font-semibold text-ink">{folder.name}</h3>
          <p className="text-sm text-muted">
            {decks.length === 1 ? "1 deck" : `${decks.length} decks`}
          </p>
        </div>
      </Link>
    </li>
  );
}

/** "Decks" breadcrumb inside a folder; dropping a deck here takes it out of the folder. */
export function UnfiledDropLink({ onDropDeck }: { onDropDeck: (deckId: string) => void }) {
  const { over, props } = useDeckDrop(onDropDeck);
  return (
    <Link
      href="/decks"
      {...props}
      className={cn(
        "rounded-lg px-2 py-1 font-medium text-accent-strong transition hover:underline",
        over && "bg-accent/15 ring-2 ring-accent/60",
      )}
    >
      Decks
    </Link>
  );
}
