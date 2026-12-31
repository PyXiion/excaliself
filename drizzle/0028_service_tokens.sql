ALTER TABLE "access_tokens" ADD COLUMN "serviceRole" text;--> statement-breakpoint
ALTER TABLE "access_tokens" ADD COLUMN "expiresAt" timestamp;--> statement-breakpoint
ALTER TABLE "access_tokens" ADD CONSTRAINT "service_scope" CHECK (
      ("access_tokens"."serviceRole" is null and "access_tokens"."expiresAt" is null) or (
        "access_tokens"."serviceRole" is not null and "access_tokens"."serviceRole" in ('import','edit')
        and "access_tokens"."expiresAt" is not null and "access_tokens"."spaceIds" is not null
        and jsonb_typeof("access_tokens"."spaceIds") = 'array' and jsonb_array_length("access_tokens"."spaceIds") = 1
        and jsonb_typeof("access_tokens"."spaceIds"->0) = 'string' and "access_tokens"."spaceIds"->>0 not in ('', 'private')
      ));