CREATE TABLE "automation_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"digest" text NOT NULL,
	"count" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "drawing_changes" (
	"id" text PRIMARY KEY NOT NULL,
	"requestId" text NOT NULL,
	"position" integer NOT NULL,
	"drawingId" text NOT NULL,
	"space" text NOT NULL,
	"userId" text NOT NULL,
	"credentialId" text,
	"client" text NOT NULL,
	"kind" text NOT NULL,
	"summary" text NOT NULL,
	"beforeRevision" text,
	"revision" text NOT NULL,
	"elements" integer NOT NULL,
	"images" integer NOT NULL,
	"rollbackOf" text,
	"undo" text,
	"createdAt" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "drawing_changes" ADD CONSTRAINT "drawing_changes_requestId_automation_requests_id_fk" FOREIGN KEY ("requestId") REFERENCES "public"."automation_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drawing_changes" ADD CONSTRAINT "drawing_changes_drawingId_drawings_id_fk" FOREIGN KEY ("drawingId") REFERENCES "public"."drawings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "changes_by_drawing" ON "drawing_changes" USING btree ("drawingId","createdAt" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "changes_by_request" ON "drawing_changes" USING btree ("requestId","position");