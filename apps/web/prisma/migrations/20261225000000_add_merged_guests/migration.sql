-- CreateTable
CREATE TABLE "merged_guest" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,

    CONSTRAINT "merged_guest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "merged_guest_targetId_idx" ON "merged_guest"("targetId");

-- AddForeignKey
ALTER TABLE "merged_guest" ADD CONSTRAINT "merged_guest_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "merged_guest" ADD CONSTRAINT "merged_guest_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "guest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
