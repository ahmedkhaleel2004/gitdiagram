import { useId, useRef, useState } from "react";
import { Check, ChevronDown, History } from "lucide-react";
import type { DiagramVersion } from "./use-diagram-presentation";
import styles from "./version-picker.module.css";

const dateFormat = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function VersionPicker({
  versions,
  selected,
  onSelect,
}: {
  versions: DiagramVersion[];
  selected?: number;
  onSelect: (number: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <div
      className={styles.picker}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        type="button"
        ref={trigger}
        aria-expanded={open}
        aria-controls={id}
        className={styles.trigger}
        onClick={() => setOpen(!open)}
      >
        <History size={16} aria-hidden />
        {open ? "Versions" : `Version ${selected}`}
        {!open && selected === versions[0]?.number && <span>Latest</span>}
        <ChevronDown size={15} aria-hidden />
      </button>
      <div
        id={id}
        role="group"
        aria-label="Diagram versions"
        hidden={!open}
        className={styles.list}
      >
        {versions.map(({ number, lastGenerated }, index) => (
          <button
            type="button"
            key={number}
            aria-pressed={number === selected}
            onClick={() => onSelect(number)}
          >
            <Check size={15} aria-hidden />
            <span>
              Version {number}
              {index === 0 && " · Latest"}
            </span>
            {lastGenerated && (
              <time dateTime={lastGenerated.toISOString()}>
                {dateFormat.format(lastGenerated)}
              </time>
            )}
          </button>
        ))}
        <p>Earlier versions are available until you leave or reload.</p>
      </div>
    </div>
  );
}
