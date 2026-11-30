-- Google Analytics and Search Console, signed in with Google through Composio. The legacy ga4 and searchconsole stay.
ALTER TYPE "public"."connection_type" ADD VALUE IF NOT EXISTS 'ga4v2' BEFORE 'mcp';--> statement-breakpoint
ALTER TYPE "public"."connection_type" ADD VALUE IF NOT EXISTS 'searchconsolev2' BEFORE 'mcp';
