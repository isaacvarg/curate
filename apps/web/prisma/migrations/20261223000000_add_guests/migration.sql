-- AlterTable
ALTER TABLE "session_participant" ADD COLUMN     "guestId" TEXT;

-- CreateTable
CREATE TABLE "guest" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "guest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "guest_ownerId_nameKey_key" ON "guest"("ownerId", "nameKey");

-- CreateIndex
CREATE INDEX "session_participant_guestId_idx" ON "session_participant"("guestId");

-- CreateIndex
CREATE UNIQUE INDEX "session_participant_sessionId_guestId_key" ON "session_participant"("sessionId", "guestId");

-- AddForeignKey
ALTER TABLE "guest" ADD CONSTRAINT "guest_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session_participant" ADD CONSTRAINT "session_participant_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "guest"("id") ON DELETE NO ACTION ON UPDATE CASCADE;


-- Hand-written: a Participant is exactly one of a User or a Guest.
ALTER TABLE "session_participant" DROP CONSTRAINT "session_participant_person_check";
ALTER TABLE "session_participant" ADD CONSTRAINT "session_participant_person_check" CHECK (num_nonnulls("userId", "guestId") = 1);
