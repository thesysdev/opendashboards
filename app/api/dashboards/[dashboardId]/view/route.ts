import { z } from "zod";

import { reportDashboardView } from "@/lib/capabilities/dashboards";
import { HttpError, readJson, route } from "@/lib/http";

const reportSchema = z
  .object({
    filters: z.record(z.string().max(100), z.unknown()),
    errors: z.array(z.string().max(500)).max(10),
  })
  .strict();

type Ctx = { params: Promise<{ dashboardId: string }> };

/**
 * An open dashboard page tells which filters are picked on it and what failed
 * to draw, for this person only: an agent they ask about it then sees what
 * they see (`view_dashboard`).
 */
export const POST = route<Ctx>(async (request, user, { params }) => {
  const parsed = reportSchema.safeParse(await readJson(request));
  if (!parsed.success) throw new HttpError(400, "Invalid report");
  await reportDashboardView({ userId: user.id, email: user.email }, { dashboardId: (await params).dashboardId, ...parsed.data });
  return new Response(null, { status: 204 });
});
