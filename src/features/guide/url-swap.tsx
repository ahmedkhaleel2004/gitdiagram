import { ArrowRight, CornerDownRight } from "lucide-react";
import Link from "next/link";

import { editorial } from "~/components/e6/editorial";

import styles from "./url-swap.module.css";

/** Text that may wrap only after its slashes, never inside a name. */
function AtSlashes({ text }: { text: string }) {
  return text
    .split("/")
    .flatMap((part, index) =>
      index ? [<wbr key={`b${index}`} />, `/${part}`] : [part],
    );
}

/** "github.com/…" with its "hub" marked, or "gitdiagram.com/…" with its
 *  "diagram" marked: the one change between the two addresses. */
function Address({ value, mark }: { value: string; mark: string }) {
  const at = value.indexOf(mark);
  if (at === -1) return <AtSlashes text={value} />;
  return (
    <>
      {value.slice(0, at)}
      <mark>{mark}</mark>
      <AtSlashes text={value.slice(at + mark.length)} />
    </>
  );
}

/**
 * The one-step answer made concrete: a repository's GitHub address over
 * its GitDiagram address, the changed word marked in each, and a key that
 * opens it.
 */
export function UrlSwap({
  from,
  to,
  repo,
  name,
}: {
  from: string;
  to: string;
  /** owner/repo */
  repo: string;
  /** What to call it on the key ("FastAPI"). */
  name: string;
}) {
  return (
    <div className={styles.swap}>
      <p className={styles.addresses}>
        <span className={styles.from}>
          <span>
            <span className="sr-only">The address </span>
            <Address value={from} mark="hub" />
          </span>
        </span>
        <span className={styles.to}>
          <CornerDownRight aria-hidden="true" />
          <span>
            <span className="sr-only"> becomes </span>
            <Address value={to} mark="diagram" />
          </span>
        </span>
      </p>
      <Link href={`/${repo}`} className={`e6-key ${editorial.openKey}`}>
        Open {name}
        <ArrowRight aria-hidden="true" />
      </Link>
    </div>
  );
}
