-- Google Business Profile, signed in with Google through Composio.
ALTER TYPE "public"."connection_type" ADD VALUE IF NOT EXISTS 'googlebusiness' BEFORE 'mcp';
