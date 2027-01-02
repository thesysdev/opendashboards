/**
 * The Build chat's own AG-UI events (CUSTOM events, by these names), carrying
 * OpenUI Cloud's responses to the open dashboard's renderer. The tools' own
 * results are for the model and say nothing of it.
 *
 * Started: a create or edit has its dashboard id, and the dashboard is
 * building. The tool call keeps running until the build is saved or fails;
 * finished then carries the last response.
 */
export const DASHBOARD_STARTED = "opendashboards.dashboard_started";
export const DASHBOARD_FINISHED = "opendashboards.dashboard_finished";

export type DashboardStarted = {
  toolCallId: string;
  tool: "create_dashboard" | "edit_dashboard";
  response: string;
};
export type DashboardFinished = { toolCallId: string; response: string };
