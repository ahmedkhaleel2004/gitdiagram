# Sponsor placement screenshots

The images in `public/sponsor-previews` show each sponsor slot in place, as the
advertise page's cards and lightbox show them. Every placement has four
pictures, all at 2x pixel density, saved as WebP at quality 92 with sharp
YUV (colours within a shade of the PNG, about a sixth of lossless: the E6
grain made lossless phone crops ~300 KB each), plus the small `-card.webp` the cards show
on wider screens:

| Image                    | What it shows                                              |
| ------------------------ | ---------------------------------------------------------- |
| `<name>.webp`            | The whole page at 1440 x 900 (light), the slot outlined    |
| `<name>-dark.webp`       | The same in dark mode (shown when the site is dark)        |
| `<name>-phone.webp`      | A 402 px wide phone crop around the slot (shown on phones) |
| `<name>-phone-dark.webp` | The same in dark mode                                      |

| Placement | Source                                                                | Framing                                                   |
| --------- | --------------------------------------------------------------------- | --------------------------------------------------------- |
| `home`    | `/` on the site                                                       | Homepage hero, lookup panel and the sponsor tile          |
| `diagram` | `/fastapi/fastapi` on the site                                        | Lower part of the diagram and the sponsor slot beneath it |
| `browse`  | `/browse?sort=stars_desc` on the site                                 | Catalog controls, first listings and the sponsor row      |
| `readme`  | GitHub's README view at commit `0bc19a7` (when Sent's block was live) | README introduction, the sponsor block, and Features      |

The site pictures show whichever sponsor the rotation served at capture time.
No branding or page content was substituted. The README pictures are GitHub's
own rendering of that commit, in GitHub's light and dark themes.

Refresh these when a placement or the page around it changes. Capture as
PNG, then `cwebp -q 92 -sharp_yuv -m 6 in.png -o out.webp` (plain lossy WebP
without sharp YUV greys the lavender; compare the decoded picture with the
PNG). Keep personal
browser chrome and development controls out of the crop. Each picture's
`highlight` rectangle in `src/app/advertise/sponsor-content.ts` is in that
picture's own pixels (light and dark share one; the phone crop has its own).
Update the dimensions and rectangles when replacing a capture. Each
rectangle is the slot's box grown by 6 CSS px on every side (doubled for the
2x pixels), and a phone crop runs 110 CSS px above and below the slot.

These are static placement illustrations. The sponsor page gets its audience
and placement metrics separately from the live stats source.
