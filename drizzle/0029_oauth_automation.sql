ALTER TABLE "oauth_grants" ADD COLUMN "serviceExpiresAt" timestamp;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_service_scope" CHECK (
      "oauth_grants"."serviceExpiresAt" is null or (
        "oauth_grants"."codeHash" is null and "oauth_grants"."refreshTokenHash" is not null
        and "oauth_grants"."spaceIds" is not null and jsonb_typeof("oauth_grants"."spaceIds") = 'array'
        and jsonb_array_length("oauth_grants"."spaceIds") = 1
        and jsonb_typeof("oauth_grants"."spaceIds"->0) = 'string' and "oauth_grants"."spaceIds"->>0 not in ('', 'private')
      ));