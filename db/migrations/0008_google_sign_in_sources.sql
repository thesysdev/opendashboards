-- Google Analytics, Search Console and Google Business Profile, signed in with Google through Composio. The legacy ga4 and searchconsole stay.
-- IF NOT EXISTS: a database may have these values from this PR's earlier two migrations.
ALTER TYPE "public"."connection_type" ADD VALUE IF NOT EXISTS 'ga4v2' BEFORE 'mcp';--> statement-breakpoint
ALTER TYPE "public"."connection_type" ADD VALUE IF NOT EXISTS 'searchconsolev2' BEFORE 'mcp';--> statement-breakpoint
ALTER TYPE "public"."connection_type" ADD VALUE IF NOT EXISTS 'googlebusiness' BEFORE 'mcp';
