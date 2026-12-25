import { ArrowDown } from "lucide-react";
import Image from "next/image";
import type { CSSProperties } from "react";
import { SponsorEmailActions } from "./sponsor-email-actions";
import { SponsorPlacementPreview } from "./sponsor-placement-preview";
import { SponsorStickyBar } from "./sponsor-sticky-bar";
import {
  advertisers,
  SPONSOR_EMAIL,
  SPONSOR_EMAIL_ADDRESS,
  SPONSOR_PRICE,
  SPONSOR_EXCLUSIVE_PRICE,
  sponsorFits,
  type SponsorContent,
  type SponsorMetric,
} from "./sponsor-content";
import styles from "./sponsor-page.module.css";

const STICKY_WATCH = ["sponsor-hero-actions", "sponsor-offer-actions"];

function AudienceMetrics({
  title,
  metrics,
}: {
  title: string;
  metrics: SponsorMetric[];
}) {
  return (
    <div className={styles.metricGroup}>
      <h3 className="e6-kicker">{title}</h3>
      <dl className={styles.metrics}>
        {metrics.map((metric) => (
          <div key={metric.label} className="e6-card">
            <dt>{metric.label}</dt>
            <dd className={styles.metricValue}>{metric.value}</dd>
            <dd className={styles.metricDetail}>{metric.detail}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function SponsorPageContent({ content }: { content: SponsorContent }) {
  return (
    <main className={styles.page}>
      <div className={`e6-slab ${styles.slab}`}>
        <section className={styles.hero}>
          <h1 className="e6-display">
            <span>Bring developers</span> <span>to your product.</span>
          </h1>
          <p className={styles.introduction}>
            Reach developers as they explore GitHub repositories, with
            placements that link directly to your website.
          </p>
          {content.audience && (
            <p className={styles.heroStat}>
              <span className={styles.heroStatValue}>
                {content.audience.monthlyVisitors}
              </span>
              <span className={styles.heroStatLabel}>
                <span>unique visitors</span>{" "}
                <span className={styles.heroStatWindow}>
                  in the last 30 days
                </span>
              </span>
            </p>
          )}
          <div className={styles.offerRow}>
            <p className={styles.offerSummary}>
              <span>
                From <strong>{SPONSOR_PRICE}</strong>
                <span className={styles.offerCurrency}> USD</span> · 30 days
              </span>
              <a href="#sponsor-offer" className={styles.compareLink}>
                Compare packages
                <ArrowDown aria-hidden="true" />
              </a>
            </p>
            <p className={styles.availability}>
              <span className="e6-led" data-on="true" aria-hidden="true" />
              <span>{content.availability}</span>
            </p>
          </div>
          <div id="sponsor-hero-actions" className={styles.heroActions}>
            <SponsorEmailActions
              email={SPONSOR_EMAIL_ADDRESS}
              mailto={SPONSOR_EMAIL}
            />
            <a href="#sponsor-placements" className={styles.textLink}>
              See the placements
              <ArrowDown aria-hidden="true" />
            </a>
          </div>
          <div className={styles.advertisers}>
            <p id="advertisers-label" className="e6-kicker">
              GitDiagram has run campaigns for:
            </p>
            <ul aria-labelledby="advertisers-label">
              {advertisers.map(
                ({ name, href, src, darkSrc, mono, width, height }) => {
                  const size = {
                    width,
                    height,
                    style: { "--w": `${width}px` } as CSSProperties,
                  };
                  return (
                    <li key={name}>
                      <a
                        href={href}
                        target="_blank"
                        rel="sponsored noopener"
                        aria-label={name}
                      >
                        <Image
                          src={src}
                          alt=""
                          {...size}
                          className={
                            mono
                              ? styles.advertiserLogoMono
                              : darkSrc
                                ? styles.advertiserLogoLight
                                : undefined
                          }
                          loading="eager"
                          unoptimized
                        />
                        {darkSrc && (
                          <Image
                            src={darkSrc}
                            alt=""
                            {...size}
                            className={styles.advertiserLogoDark}
                            loading="eager"
                            unoptimized
                          />
                        )}
                      </a>
                    </li>
                  );
                },
              )}
            </ul>
          </div>
        </section>

        <section
          id="sponsor-audience"
          className={styles.audience}
          aria-labelledby="audience-title"
        >
          <h2 id="audience-title">Audience</h2>
          {content.audience ? (
            <div className={styles.audienceColumns}>
              <AudienceMetrics
                title="Last 30 days"
                metrics={content.audience.monthly}
              />
              <AudienceMetrics
                title="Lifetime"
                metrics={content.audience.lifetime}
              />
            </div>
          ) : (
            <p className={styles.statsError} role="status">
              <span className="e6-led" aria-hidden="true" />
              <span>
                The audience figures could not be loaded right now.{" "}
                <a href={SPONSOR_EMAIL} className="e6-link">
                  Email Ahmed
                </a>{" "}
                for the current numbers.
              </span>
            </p>
          )}
          {content.audience && (
            <div className={styles.note}>
              <p>
                Source: PostHog and GitHub.{" "}
                <time dateTime={content.audience.asOf}>
                  Updated {content.audience.updatedAt}.
                </time>
              </p>
              <p>
                Figures refresh about every hour, lifetime totals daily. The
                30-day window ends at the time shown. Visitors are unique within
                each window. Pageviews measure site traffic, not ad impressions;
                a search counts once, not once per letter.
              </p>
            </div>
          )}
        </section>

        <section
          className={styles.placementsSection}
          id="sponsor-placements"
          aria-labelledby="placements-title"
        >
          <div className={styles.sectionHead}>
            <h2 id="placements-title">Placements</h2>
            <p className={styles.sectionIntro}>
              Where your product appears. The homepage, repo diagram and browse
              spots come with both packages; the GitHub README comes with the
              exclusive one.
              {content.audience && (
                <>
                  {" "}
                  Pageviews are from the same{" "}
                  <span className={styles.nowrap}>30-day</span> window.
                </>
              )}
            </p>
          </div>
          <div className={styles.placements}>
            {content.surfaces.map((surface) => (
              <article key={surface.name} className="e6-card">
                <div className={styles.placementHeading}>
                  <h3>{surface.name}</h3>
                  {surface.metric && (
                    <p className={styles.placementFigure}>
                      <span className={styles.placementValue}>
                        {surface.metric.value}
                      </span>{" "}
                      <span className={styles.placementLabel}>
                        {surface.metric.label}
                      </span>
                    </p>
                  )}
                </div>
                <p>{surface.description}</p>
                <SponsorPlacementPreview
                  name={surface.name}
                  preview={surface.preview}
                />
              </article>
            ))}
          </div>
        </section>

        <section className={styles.detailSection} aria-labelledby="fit-title">
          <div>
            <h2 id="fit-title">Who it’s for</h2>
            <p className={styles.sectionIntro}>
              If your customers build software, GitDiagram is a relevant place
              to introduce your product.
            </p>
          </div>
          <div>
            <ul className={styles.fitList}>
              {sponsorFits.map((fit) => (
                <li key={fit}>{fit}</li>
              ))}
            </ul>
            <p className={styles.note}>
              Advertising is clearly labeled, with no third-party ad scripts,
              tracking pixels, or popups.
            </p>
          </div>
        </section>

        <section
          className={styles.offer}
          id="sponsor-offer"
          aria-labelledby="offer-title"
        >
          {content.bookedBy && (
            <p className={styles.bookingNote}>
              <span className="e6-led" data-on="true" aria-hidden="true" />
              <span>{content.bookedBy.label}</span>
              <Image
                src={content.bookedBy.logo.src}
                alt={content.bookedBy.name}
                width={content.bookedBy.logo.width}
                height={content.bookedBy.logo.height}
                className={
                  content.bookedBy.logo.darkSrc
                    ? styles.bookingLogoLight
                    : undefined
                }
                loading="eager"
                unoptimized
              />
              {content.bookedBy.logo.darkSrc && (
                <Image
                  src={content.bookedBy.logo.darkSrc}
                  alt={content.bookedBy.name}
                  width={content.bookedBy.logo.width}
                  height={content.bookedBy.logo.height}
                  className={styles.bookingLogoDark}
                  loading="eager"
                  unoptimized
                />
              )}
            </p>
          )}
          <div className={styles.offerHeading}>
            <div>
              <h2 id="offer-title">Advertise for 30 days</h2>
              <p className={styles.offerDescription}>
                {content.offerTiming} Choose a shared website spot or an
                exclusive campaign.
              </p>
            </div>
          </div>
          <dl className={styles.planList}>
            <div className="e6-card">
              <dt>Shared website spot</dt>
              <dd className={styles.planPrice}>
                {SPONSOR_PRICE} <span>USD / 30 days</span>
              </dd>
              <dd className={styles.planDescription}>
                Homepage, repo diagrams, and browse catalog. A 50/50 rotation
                with one other sponsor, with one ad shown at a time. Website
                only.
              </dd>
            </div>
            <div className={`e6-card ${styles.planExclusive}`}>
              <dt>Exclusive campaign</dt>
              <dd className={styles.planPrice}>
                {SPONSOR_EXCLUSIVE_PRICE} <span>USD / 30 days</span>
              </dd>
              <dd className={styles.planDescription}>
                Your brand is the only advertiser across the homepage, repo
                diagrams, browse catalog, and GitHub README.
              </dd>
            </div>
          </dl>
          <ul className={styles.terms}>
            <li>One-time payment before launch.</li>
            <li>No automatic renewal.</li>
            <li>Future bookings are priced separately.</li>
          </ul>
          <div id="sponsor-offer-actions" className={styles.offerActions}>
            <SponsorEmailActions
              email={SPONSOR_EMAIL_ADDRESS}
              mailto={SPONSOR_EMAIL}
            />
            <p className={styles.nextStep}>
              Email to book a date. You agree on the dates and the creative
              before paying.
            </p>
          </div>
        </section>
      </div>
      <SponsorStickyBar
        price={SPONSOR_PRICE}
        mailto={SPONSOR_EMAIL}
        watch={STICKY_WATCH}
      />
    </main>
  );
}
