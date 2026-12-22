-- CreateEnum
CREATE TYPE "item_value_source" AS ENUM ('overallThenSessionAverage', 'overall', 'sessionAverage', 'latestSession', 'participantAverage', 'childAverage');

-- AlterTable
ALTER TABLE "collection" ADD COLUMN "itemValueSource" "item_value_source" NOT NULL DEFAULT 'overallThenSessionAverage';
