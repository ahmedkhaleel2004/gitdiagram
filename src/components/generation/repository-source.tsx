import { useState, type RefObject } from "react";
import { ArrowUpRight, GitBranch, Square } from "lucide-react";
import { useRouter } from "next/navigation";
import { parseGitHubRepoUrl } from "~/features/diagram/github-url";
import styles from "./workspace.module.css";

export function RepositorySource({
  repository,
  active,
  stopRef,
  onCancel,
  onRetry,
  editable = false,
}: {
  repository: string;
  active: boolean;
  stopRef: RefObject<HTMLButtonElement | null>;
  onCancel: () => void;
  onRetry: () => void;
  editable?: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  if (editable && editing && !active) {
    return (
      <form
        className={styles.source}
        data-glide
        onSubmit={(event) => {
          event.preventDefault();
          const input = event.currentTarget.elements.namedItem(
            "repository",
          ) as HTMLInputElement;
          const parsed = parseGitHubRepoUrl(input.value);
          if (!parsed || parsed.repo === "." || parsed.repo === "..") {
            input.setCustomValidity(
              "Enter owner/repository or a GitHub repository URL.",
            );
            input.reportValidity();
            return;
          }
          const next = `${parsed.username}/${parsed.repo}`;
          setEditing(false);
          if (next.toLowerCase() === repository.toLowerCase()) onRetry();
          else router.push(`/${next}`);
        }}
      >
        <div className={styles.repositoryControl}>
          <GitBranch size={18} aria-hidden="true" />
          <input
            className={`${styles.repositoryName} ph-no-capture`}
            aria-label="GitHub repository URL or owner/repository"
            name="repository"
            autoFocus
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            defaultValue={repository}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => event.currentTarget.setCustomValidity("")}
            onKeyDown={(event) => {
              if (event.key === "Escape") setEditing(false);
            }}
          />
          <button type="submit" className={styles.primary}>
            Open <ArrowUpRight size={15} aria-hidden="true" />
          </button>
        </div>
      </form>
    );
  }
  const [owner, name] = repository.split("/");
  return (
    <div className={styles.source} data-glide>
      <div className={styles.repositoryControl}>
        <GitBranch size={18} aria-hidden="true" />
        <a
          className={styles.repositoryName}
          data-editable={editable || undefined}
          href={`https://github.com/${repository}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          <span>
            {owner}
            {editable ? "/" : " / "}
          </span>
          <strong>{name}</strong>
        </a>
        {/* The pour along the well's floor (.work:has(.feedback[data-pour])):
            alive from the press of Regenerate to the model's first words. */}
        <span className={styles.pour} aria-hidden="true">
          <i />
        </span>
        {/* One button to React, so focus stays on it from Stop to Try again.
            Its words are in a <span>: a page the browser translates has no
            bare text where React left it, and taking one out would throw. */}
        {active ? (
          <button
            ref={stopRef}
            type="button"
            className={styles.stop}
            aria-label="Stop generation"
            onClick={onCancel}
          >
            <Square size={12} fill="currentColor" aria-hidden="true" />
          </button>
        ) : editable ? (
          <button
            type="button"
            className={styles.primary}
            onClick={() => setEditing(true)}
          >
            <span>Edit URL</span>
          </button>
        ) : (
          <button type="button" className={styles.primary} onClick={onRetry}>
            <span>Try again</span> <ArrowUpRight size={15} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
