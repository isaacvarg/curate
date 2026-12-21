-- CreateTable
CREATE TABLE "session_participant" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "userId" TEXT,
    "position" INTEGER NOT NULL,
    "verdictNumber" DOUBLE PRECISION,
    "verdictLabel" TEXT,
    "notes" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "session_participant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "session_participant_value" (
    "participantId" TEXT NOT NULL,
    "fieldId" TEXT NOT NULL,
    "value" JSONB NOT NULL,

    CONSTRAINT "session_participant_value_pkey" PRIMARY KEY ("participantId","fieldId")
);

-- CreateIndex
CREATE INDEX "session_participant_userId_idx" ON "session_participant"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "session_participant_sessionId_userId_key" ON "session_participant"("sessionId", "userId");

-- CreateIndex
CREATE INDEX "session_participant_value_fieldId_idx" ON "session_participant_value"("fieldId");

-- AddForeignKey
ALTER TABLE "session_participant" ADD CONSTRAINT "session_participant_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "item_session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session_participant" ADD CONSTRAINT "session_participant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session_participant_value" ADD CONSTRAINT "session_participant_value_participantId_fkey" FOREIGN KEY ("participantId") REFERENCES "session_participant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session_participant_value" ADD CONSTRAINT "session_participant_value_fieldId_fkey" FOREIGN KEY ("fieldId") REFERENCES "field"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Hand-written: a Participant is a User (Guests arrive with their own column,
-- and this becomes "exactly one of them").
ALTER TABLE "session_participant" ADD CONSTRAINT "session_participant_person_check" CHECK ("userId" IS NOT NULL);

-- Hand-written: a Verdict is a number or a label, never both.
ALTER TABLE "session_participant" ADD CONSTRAINT "session_participant_verdict_check" CHECK (num_nonnulls("verdictNumber", "verdictLabel") <= 1);
