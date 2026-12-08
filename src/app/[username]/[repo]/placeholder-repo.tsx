import type { Metadata } from "next";
import Link from "next/link";

import MainCard from "~/components/main-card";

import styles from "./placeholder-repo.module.css";

export const placeholderRepoMetadata: Metadata = {
  title: "Replace user/repo with a repository | GitDiagram",
  description:
    "Swap the example user/repo in the address for any GitHub repository to see its architecture diagram.",
  robots: { index: false, follow: true },
};

/**
 * Shown for a copied example address such as /user/repo: explains the URL and
 * offers the home page's form. It never reads storage, GitHub or a model.
 */
export function PlaceholderRepo({
  username,
  repo,
}: {
  username: string;
  repo: string;
}) {
  const typed = `${username}/${repo}`;
  return (
    <main className={styles.page}>
      <section className={`e6-slab ${styles.slab}`}>
        <p className={`e6-kicker ${styles.kicker}`}>
          <span className="e6-led" data-on="true" aria-hidden="true" />
          An example address
        </p>
        <h1 className={`e6-display ${styles.title}`}>
          Swap <span className="e6-accent">{typed}</span> for a real repository
        </h1>
        <div className={styles.lede}>
          <p>
            <span className={styles.typed}>{typed}</span> is the example
            address, not a repository. Put any GitHub repository in its place.
          </p>
          <p className={styles.example}>
            For example,{" "}
            <span className={styles.url}>github.com/fastapi/fastapi</span>{" "}
            becomes{" "}
            <Link href="/fastapi/fastapi" className={styles.link}>
              gitdiagram.com/fastapi/fastapi
            </Link>
          </p>
        </div>
        <div className={styles.form}>
          <MainCard sponsor={false} />
        </div>
      </section>
    </main>
  );
}
