CREATE TABLE "page_guides" (
	"key" text PRIMARY KEY NOT NULL,
	"guide" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
