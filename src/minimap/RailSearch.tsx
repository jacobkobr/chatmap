import { useEffect, useRef } from "react";

interface Props {
  open: boolean;
  // rail is hovered/expanded — the button only shows then, like the arrows
  visible: boolean;
  query: string;
  matchCount: number;
  // 0-based position of the match last jumped to, -1 before the first jump
  cursor: number;
  onToggle: () => void;
  onQueryChange: (q: string) => void;
  onStep: (dir: 1 | -1) => void;
  onClose: () => void;
}

// lucide `search` / `x` (MIT), inlined like the bookmark star
const SearchIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.3-4.3" />
  </svg>
);

const CloseIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M18 6 6 18" />
    <path d="m6 6 12 12" />
  </svg>
);

export function RailSearch({
  open,
  visible,
  query,
  matchCount,
  cursor,
  onToggle,
  onQueryChange,
  onStep,
  onClose,
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const hasQuery = query.trim().length > 0;
  const count = !hasQuery
    ? ""
    : matchCount === 0
    ? "no matches"
    : cursor >= 0
    ? `${cursor + 1} / ${matchCount}`
    : `${matchCount}`;

  // keep keystrokes to ourselves — chatgpt focuses its composer on typing,
  // and our own keybinds (quick bookmark, etc.) live on the document too
  const swallow = (e: React.KeyboardEvent) => e.stopPropagation();

  return (
    <>
      <button
        className={`rail-search-btn${visible ? " rail-search-btn--visible" : ""}${open ? " rail-search-btn--active" : ""}`}
        onClick={onToggle}
        aria-label={open ? "close search" : "search conversation"}
        aria-expanded={open}
        title="Search conversation (chatmap)"
      >
        <SearchIcon />
      </button>

      {open && (
        <div className="rail-search" role="search">
          <SearchIcon />
          <input
            ref={inputRef}
            className="rail-search-input"
            type="text"
            value={query}
            placeholder="search this chat"
            spellCheck={false}
            aria-label="search messages"
            onChange={(e) => onQueryChange(e.target.value)}
            onKeyUp={swallow}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") {
                e.preventDefault();
                onStep(e.shiftKey ? -1 : 1);
              } else if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              }
            }}
          />
          {count && (
            <span
              className={`rail-search-count${matchCount === 0 ? " rail-search-count--none" : ""}`}
              aria-live="polite"
            >
              {count}
            </span>
          )}
          <button className="rail-search-close" onClick={onClose} aria-label="close search">
            <CloseIcon />
          </button>
        </div>
      )}
    </>
  );
}
