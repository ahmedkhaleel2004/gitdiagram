"use client";

import { Skeleton } from "~/components/ui/skeleton";
import {
  BrowseCatalogControls,
  type BrowseCatalogControlsProps,
} from "~/components/browse-catalog-controls";
import styles from "./browse-catalog.module.css";

const browseSkeletonRows = Array.from({ length: 6 }, (_, index) => index);

export function BrowseCatalogLoadingState(props: BrowseCatalogControlsProps) {
  return (
    <div aria-busy="true" aria-live="polite">
      <BrowseCatalogControls {...props} />

      <div className={styles.count}>
        <Skeleton className={styles.switchSkeleton} />
        <Skeleton className={styles.skeletonWhen} />
      </div>

      <div className={`e6-pocket ${styles.tray}`}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th className="e6-kicker">Repository</th>
              <th className="e6-kicker">Language</th>
              <th className={`e6-kicker ${styles.num}`}>Stars</th>
              <th className="e6-kicker">Generated</th>
              <th>
                <span className="sr-only">Links</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {browseSkeletonRows.map((row) => (
              <tr key={row} className={styles.row}>
                <td className={styles.nameCell}>
                  <div className={styles.nameLink}>
                    <Skeleton
                      className={styles.skeletonName}
                      style={{ width: `${[62, 48, 70, 40, 56, 66][row]}%` }}
                    />
                  </div>
                </td>
                <td className={styles.languageCell}>
                  <Skeleton className={styles.skeletonLanguage} />
                </td>
                <td className={styles.starsCell}>
                  <Skeleton className={styles.skeletonShort} />
                </td>
                <td className={styles.whenCell}>
                  <Skeleton className={styles.skeletonWhen} />
                </td>
                <td className={styles.linksCell}>
                  <Skeleton className={styles.skeletonIcon} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className={styles.pager}>
        <Skeleton className={styles.skeletonWhen} />
        <div className={styles.pageKeys}>
          <Skeleton className={`${styles.skeletonKey} ${styles.pageKey}`} />
          <Skeleton className={`${styles.skeletonKey} ${styles.pageKey}`} />
        </div>
      </div>
    </div>
  );
}
