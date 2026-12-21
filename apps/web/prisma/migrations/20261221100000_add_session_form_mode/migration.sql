-- CreateEnum
CREATE TYPE "session_form_mode" AS ENUM ('sameAsOverall', 'own');

-- AlterTable
ALTER TABLE "level" ADD COLUMN "sessionFormMode" "session_form_mode" NOT NULL DEFAULT 'sameAsOverall',
ADD COLUMN "sessionVerdictName" TEXT,
ADD COLUMN "sessionVerdictScale" JSONB;

-- Hand-written: a Session Verdict has both a name and a scale or neither, and
-- a Level with its own Session form always has one.
ALTER TABLE "level" ADD CONSTRAINT "level_session_verdict_check" CHECK (
  ("sessionVerdictName" IS NULL) = ("sessionVerdictScale" IS NULL)
  AND ("sessionFormMode" <> 'own' OR "sessionVerdictName" IS NOT NULL)
);
