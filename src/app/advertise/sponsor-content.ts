import {
  lastBookedSponsorCampaign,
  scheduledSponsorCampaigns,
  type BookedSponsorCampaign,
  type SponsorPackage,
} from "~/lib/sponsor-campaign";
import { sponsorCreatives } from "~/lib/sponsor-creative";
import type { SponsorStats } from "~/server/sponsor-stats";

export const SPONSOR_EMAIL_ADDRESS = "ahmed@gitdiagram.com";
export const SPONSOR_EMAIL = `mailto:${SPONSOR_EMAIL_ADDRESS}?subject=Advertising%20on%20GitDiagram`;
export const SPONSOR_PRICE = "$1,499";
export const SPONSOR_EXCLUSIVE_PRICE = "$3,499";
export const sponsorFits = [
  "AI coding tools and repo agents",
  "Code review, security, and dependency tools",
  "Observability, logging, and API monitoring",
  "Cloud hosting, databases, CI, and developer infrastructure",
];
// Every scheduled campaign is a booked advertiser; list each sponsor once,
// except those whose creative leaves them out of the logo grid.
export const advertisers = [
  ...new Map(
    scheduledSponsorCampaigns.flatMap(({ id, sponsor, destination }) => {
      const { logo, advertiserRow } = sponsorCreatives[id];
      if (advertiserRow === false) return [];
      // One ink for the whole wall: a logo whose light version is in
      // colour shows its own white monochrome mark, drawn dark on a light
      // page (inverted) and as it is on a dark one.
      const mono = !advertiserRow && Boolean(logo.colorDarkSrc && logo.darkSrc);
      const row = advertiserRow ?? {
        src: mono ? logo.darkSrc! : logo.src,
        darkSrc: mono ? undefined : logo.darkSrc,
        scale: 1,
      };
      // Same area for every logo, so wide wordmarks don't dominate.
      const width = Math.round(
        Math.sqrt((3000 * row.scale * logo.width) / logo.height),
      );
      return [
        [
          sponsor,
          {
            name: sponsor,
            href: destination,
            src: row.src,
            darkSrc: row.darkSrc,
            mono,
            width,
            height: Math.round((width * logo.height) / logo.width),
          },
        ] as const,
      ];
    }),
  ).values(),
];
export type SponsorMetric = { label: string; value: string; detail: string };
export type SponsorSurface = {
  name: string;
  metric: { value: string; label: string } | null;
  description: string;
  preview: PlacementPicture & {
    /** The same view in dark mode. */
    darkSrc: string;
    /** The same views, small, for the card's picture (the full-size ones
     *  are for the lightbox). */
    card: { src: string; darkSrc: string };
    /** A phone-width crop around the slot, readable on a phone. */
    phone: PlacementPicture & { darkSrc: string };
    alt: string;
    caption: string;
  };
};
type PlacementPicture = {
  src: string;
  width: number;
  height: number;
  /** The slot, in the picture's own pixels. */
  highlight: { x: number; y: number; width: number; height: number };
};

const numberFormatter = new Intl.NumberFormat("en-US");
const dateOptions: Intl.DateTimeFormatOptions = {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "America/Toronto",
};
const dateFormatter = new Intl.DateTimeFormat("en-US", dateOptions);
const updatedAtFormatter = new Intl.DateTimeFormat("en-US", {
  ...dateOptions,
  hour: "numeric",
  minute: "2-digit",
});
const shortDayFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "America/Toronto",
});
const shortDateFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "America/Toronto",
});
const bookingDateFormatter = new Intl.DateTimeFormat("en-US", {
  month: "long",
  day: "numeric",
  year: "numeric",
  timeZone: "America/Toronto",
});
const format = (value: number) => numberFormatter.format(value);
const date = (value: string, includeTime = false) =>
  (includeTime ? updatedAtFormatter : dateFormatter).format(new Date(value));

const RUN_MS = 30 * 24 * 60 * 60 * 1000;

// The first moment (now, or when a booked campaign ends) from which a 30-day
// run of the given package fits the schedule: an exclusive run needs nothing
// else booked, a shared run at most one other shared campaign.
function openFrom(
  now: number,
  sponsorPackage: SponsorPackage,
  campaigns: readonly BookedSponsorCampaign[],
) {
  const booked = campaigns.filter(({ endsAt }) => Date.parse(endsAt) > now);
  const starts = [now, ...booked.map(({ endsAt }) => Date.parse(endsAt))].sort(
    (a, b) => a - b,
  );
  return starts.find((start) => {
    const overlapping = booked.filter(
      ({ startsAt, endsAt }) =>
        Date.parse(startsAt) < start + RUN_MS && Date.parse(endsAt) > start,
    );
    return sponsorPackage === "exclusive"
      ? overlapping.length === 0
      : overlapping.length < 2 &&
          overlapping.every((campaign) => campaign.package === "shared");
  })!;
}

// Availability and the booking note follow the campaign schedule, so they
// never outlive a booking.
export function createSponsorBooking(
  now = Date.now(),
  campaigns: readonly BookedSponsorCampaign[] = scheduledSponsorCampaigns,
) {
  const campaign = lastBookedSponsorCampaign(now, campaigns);
  if (!campaign)
    return {
      availability: "Campaigns can start now.",
      offerTiming: "New campaigns can start right away.",
      bookedBy: null,
    };
  const creative = sponsorCreatives[campaign.id];
  const nextStart = bookingDateFormatter.format(new Date(campaign.endsAt));
  const sharedFrom = openFrom(now, "shared", campaigns);
  const sharedStart = bookingDateFormatter.format(new Date(sharedFrom));
  const bookedFrom = campaign.bookedFrom ?? campaign.startsAt;
  const sharedSooner = sharedFrom < Date.parse(campaign.endsAt);
  return {
    availability: sharedSooner
      ? `Shared spot ${sharedFrom <= now ? "available now" : `from ${sharedStart}`}. Exclusive from ${nextStart}.`
      : `Next start date: ${nextStart}.`,
    offerTiming: sharedSooner
      ? `A shared spot can start ${sharedFrom <= now ? "right away" : `from ${sharedStart}`}. Exclusive campaigns start from ${nextStart}, after ${creative.name}’s run.`
      : `New campaigns start from ${nextStart}, after ${creative.name}’s run.`,
    bookedBy: {
      // The paid run's first and last days ("Jan 18 – Feb 16, 2027"): a run
      // ends at the start of its `endsAt` day in Toronto.
      label: `${shortDayFormatter.format(new Date(bookedFrom))} – ${shortDateFormatter.format(
        new Date(Date.parse(campaign.endsAt) - 1),
      )} booked by`,
      name: creative.name,
      logo: creative.logo,
    },
  };
}

export function createSponsorContent(
  stats: SponsorStats | null,
  now = Date.now(),
) {
  const booking = createSponsorBooking(now);
  if (!stats) {
    return {
      ...booking,
      audience: null,
      surfaces: sponsorSurfaces(null),
    };
  }
  const monthly: SponsorMetric[] = [
    {
      label: "Unique visitors",
      value: format(stats.monthlyVisitors),
      detail: "Unique, across GitDiagram",
    },
    {
      label: "Pageviews",
      value: format(stats.monthlyPageviews),
      detail: "Across GitDiagram",
    },
    {
      label: "Repo page visitors",
      value: format(stats.repoVisitors),
      detail: "Unique visitors to repository pages",
    },
  ];
  const lifetime: SponsorMetric[] = [
    {
      label: "Unique visitors",
      value: format(stats.lifetimeVisitors),
      detail: `Since ${date(stats.trackedSince)}`,
    },
    {
      label: "Pageviews",
      value: format(stats.lifetimePageviews),
      detail: "Across GitDiagram",
    },
    {
      label: "GitHub stars",
      value: format(stats.githubStars),
      detail: "Open-source developer reach",
    },
  ];
  return {
    ...booking,
    audience: {
      monthlyVisitors: format(stats.monthlyVisitors),
      monthly,
      lifetime,
      asOf: stats.asOf,
      updatedAt: `${date(stats.asOf, true)} ET`,
    },
    surfaces: sponsorSurfaces(stats),
  };
}
function sponsorSurfaces(stats: SponsorStats | null): SponsorSurface[] {
  const metric = (value: number | undefined, label: string) =>
    value === undefined ? null : { value: format(value), label };
  return [
    {
      name: "Repo diagram pages",
      metric: metric(stats?.repoPageviews, "pageviews"),
      description:
        "An ad placement beneath generated architecture diagrams, with your logo, product description, and a link to your site.",
      preview: {
        src: "/sponsor-previews/diagram.webp",
        darkSrc: "/sponsor-previews/diagram-dark.webp",
        card: {
          src: "/sponsor-previews/diagram-card.webp",
          darkSrc: "/sponsor-previews/diagram-dark-card.webp",
        },
        width: 2880,
        height: 1800,
        highlight: { x: 36, y: 1508, width: 2808, height: 184 },
        phone: {
          src: "/sponsor-previews/diagram-phone.webp",
          darkSrc: "/sponsor-previews/diagram-phone-dark.webp",
          width: 804,
          height: 644,
          highlight: { x: 12, y: 209, width: 780, height: 226 },
        },
        alt: "The FastAPI architecture diagram with the full-width ad space directly beneath it.",
        caption: "A full-width placement beneath the generated diagram.",
      },
    },
    {
      name: "Homepage",
      metric: metric(stats?.homePageviews, "pageviews"),
      description:
        "Your product appears below the repository lookup controls, where developers start turning codebases into diagrams.",
      preview: {
        src: "/sponsor-previews/home.webp",
        darkSrc: "/sponsor-previews/home-dark.webp",
        card: {
          src: "/sponsor-previews/home-card.webp",
          darkSrc: "/sponsor-previews/home-dark-card.webp",
        },
        width: 2880,
        height: 1800,
        highlight: { x: 164, y: 1303, width: 1176, height: 171 },
        phone: {
          src: "/sponsor-previews/home-phone.webp",
          darkSrc: "/sponsor-previews/home-phone-dark.webp",
          width: 804,
          height: 676,
          highlight: { x: 48, y: 209, width: 708, height: 259 },
        },
        alt: "GitDiagram’s homepage with the ad space below the repository input and example repositories.",
        caption: "A tile under the repository field and the examples.",
      },
    },
    {
      name: "Browse catalog",
      metric: metric(stats?.browsePageviews, "pageviews"),
      description:
        "A dedicated ad row among the public repository listings, with your logo, description, and link.",
      preview: {
        src: "/sponsor-previews/browse.webp",
        darkSrc: "/sponsor-previews/browse-dark.webp",
        card: {
          src: "/sponsor-previews/browse-card.webp",
          darkSrc: "/sponsor-previews/browse-dark-card.webp",
        },
        width: 2880,
        height: 1800,
        highlight: { x: 280, y: 1178, width: 2320, height: 154 },
        phone: {
          src: "/sponsor-previews/browse-phone.webp",
          darkSrc: "/sponsor-previews/browse-phone-dark.webp",
          width: 804,
          height: 584,
          highlight: { x: 60, y: 209, width: 684, height: 168 },
        },
        alt: "GitDiagram’s browse catalog with a dedicated ad row between the first two repository listings.",
        caption: "A dedicated row immediately after the first repository.",
      },
    },
    {
      name: "GitHub README",
      metric: metric(stats?.githubStars, "GitHub stars"),
      description:
        "Included in the exclusive package: an ad near the top of GitDiagram’s GitHub README, linking directly to your product.",
      preview: {
        src: "/sponsor-previews/readme.webp",
        darkSrc: "/sponsor-previews/readme-dark.webp",
        card: {
          src: "/sponsor-previews/readme-card.webp",
          darkSrc: "/sponsor-previews/readme-dark-card.webp",
        },
        width: 1818,
        height: 1136,
        highlight: { x: 36, y: 338, width: 1746, height: 170 },
        phone: {
          src: "/sponsor-previews/readme-phone.webp",
          darkSrc: "/sponsor-previews/readme-phone-dark.webp",
          width: 736,
          height: 586,
          highlight: { x: 20, y: 184, width: 696, height: 218 },
        },
        alt: "GitDiagram’s README on GitHub with the ad between the introduction and Features section.",
        caption: "Below the introduction, before the Features section.",
      },
    },
  ];
}

export type SponsorContent = ReturnType<typeof createSponsorContent>;
