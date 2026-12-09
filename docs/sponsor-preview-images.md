# Sponsor placement screenshots

The images in `public/sponsor-previews` show each sponsor slot in place, as the
advertise page's cards and lightbox show them. Every placement has four
pictures, all at 2x pixel density:

| Image                   | What it shows                                              |
| ----------------------- | ---------------------------------------------------------- |
| `<name>.png`            | The whole page at 1440 x 900 (light), the slot outlined    |
| `<name>-dark.png`       | The same in dark mode (shown when the site is dark)        |
| `<name>-phone.png`      | A 402 px wide phone crop around the slot (shown on phones) |
| `<name>-phone-dark.png` | The same in dark mode                                      |

| Placement | Source                                                                | Framing                                                   |
| --------- | --------------------------------------------------------------------- | --------------------------------------------------------- |
| `home`    | `/` on the site                                                       | Homepage hero, lookup panel and the sponsor tile          |
| `diagram` | `/fastapi/fastapi` on the site                                        | Lower part of the diagram and the sponsor slot beneath it |
| `browse`  | `/browse?sort=stars_desc` on the site                                 | Catalog controls, first listings and the sponsor row      |
| `readme`  | GitHub's README view at commit `0bc19a7` (when Sent's block was live) | README introduction, the sponsor block, and Features      |

The site pictures show whichever sponsor the rotation served at capture time.
No branding or page content was substituted. The README pictures are GitHub's
own rendering of that commit, in GitHub's light and dark themes.

Refresh these when a placement or the page around it changes. Keep personal
browser chrome and development controls out of the crop. Each picture's
`highlight` rectangle in `src/app/advertise/sponsor-content.ts` is in that
picture's own pixels (light and dark share one; the phone crop has its own).
Update the dimensions and rectangles when replacing a capture.

These are static placement illustrations. The sponsor page gets its audience
and placement metrics separately from the live stats source.
