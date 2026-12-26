import { after, type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  findSponsorCampaign,
  isSponsorCampaignActive,
  websiteSponsorPlacements,
} from "~/lib/sponsor-campaign";
import { getClientIp } from "~/server/http/client-ip";
import { parseSameOriginJsonRequest } from "~/server/http/same-origin-json";
import {
  claimSponsorEvent,
  impressionDropReason,
  isSponsorTestRequest,
  recordSponsorEvent,
  shouldRecordSponsorEvent,
  sponsorVisitor,
} from "~/server/sponsor-clicks";

export const dynamic = "force-dynamic";
const schema = z.strictObject({
  placement: z.enum(websiteSponsorPlacements),
  pageViewId: z.uuid(),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ campaign: string }> },
) {
  const { campaign: id } = await context.params;
  const campaign = findSponsorCampaign(id);
  if (!campaign) return new Response(null, { status: 404 });
  const parsed = await parseSameOriginJsonRequest(request, {
    schema,
    maxBytes: 512,
    crossOriginError: "Cross-origin capture is not allowed.",
  });
  if (!parsed.success) return parsed.response;
  const response = new NextResponse(null, {
    status: 204,
    headers: { "Cache-Control": "no-store" },
  });
  const isTest = await isSponsorTestRequest(request);
  if (
    !shouldRecordSponsorEvent(request) ||
    !process.env.NEXT_PUBLIC_POSTHOG_KEY ||
    (!isTest && !isSponsorCampaignActive(campaign.id))
  )
    return response;
  const visitorId = sponsorVisitor(request, response);
  const clientIp = getClientIp(request);
  const { placement, pageViewId } = parsed.data;
  const dropReason = isTest ? null : impressionDropReason(request);
  after(async () => {
    // Verification events are excluded from reports, so they skip dedupe.
    if (
      isTest ||
      (await claimSponsorEvent({
        event: "sponsor_impression",
        campaignId: campaign.id,
        placement,
        clientIp,
        pageViewId,
      }))
    )
      // A crawler's goes through the same checks and is kept under its own
      // name, so what the rule drops can be counted, and added back.
      await recordSponsorEvent({
        event: dropReason ? "sponsor_impression_dropped" : "sponsor_impression",
        campaign,
        placement,
        visitorId,
        isTest,
        ...(dropReason ? { dropReason } : {}),
      });
  });
  return response;
}
