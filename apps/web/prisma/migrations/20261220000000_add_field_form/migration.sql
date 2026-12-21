-- AlterEnum
ALTER TYPE "field_kind" ADD VALUE 'observation';

-- CreateEnum
CREATE TYPE "field_form" AS ENUM ('overall', 'session');

-- AlterTable
ALTER TABLE "field" ADD COLUMN "form" "field_form";

-- Hand-written: every Rating field so far is on the overall form.
UPDATE "field" SET "form" = 'overall' WHERE "kind" = 'rating';

-- Hand-written: Attributes have no form; Rating fields have one; Observations
-- are on the session form only. The kind is compared as text because the new
-- enum value can't be used in the transaction that adds it.
ALTER TABLE "field" ADD CONSTRAINT "field_form_check" CHECK (
  CASE "kind"::text
    WHEN 'attribute' THEN "form" IS NULL
    WHEN 'observation' THEN "form" IS NOT NULL AND "form" = 'session'
    ELSE "form" IS NOT NULL
  END
);
