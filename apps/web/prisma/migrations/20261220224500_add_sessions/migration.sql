-- CreateTable
CREATE TABLE "item_session" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "loggedById" TEXT NOT NULL,
    "occurredOn" DATE NOT NULL,
    "occurredAt" TIME(0),
    "notes" TEXT NOT NULL DEFAULT '',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "item_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "session_used_item" (
    "sessionId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "parentId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "session_used_item_pkey" PRIMARY KEY ("sessionId","itemId")
);

-- CreateIndex
CREATE INDEX "item_session_itemId_occurredOn_idx" ON "item_session"("itemId", "occurredOn");

-- CreateIndex
CREATE INDEX "item_session_loggedById_idx" ON "item_session"("loggedById");

-- CreateIndex
CREATE UNIQUE INDEX "item_session_id_itemId_key" ON "item_session"("id", "itemId");

-- CreateIndex
CREATE INDEX "session_used_item_itemId_idx" ON "session_used_item"("itemId");

-- CreateIndex
CREATE UNIQUE INDEX "item_id_parentId_key" ON "item"("id", "parentId");

-- AddForeignKey
ALTER TABLE "item_session" ADD CONSTRAINT "item_session_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "item"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "item_session" ADD CONSTRAINT "item_session_loggedById_fkey" FOREIGN KEY ("loggedById") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session_used_item" ADD CONSTRAINT "session_used_item_sessionId_parentId_fkey" FOREIGN KEY ("sessionId", "parentId") REFERENCES "item_session"("id", "itemId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session_used_item" ADD CONSTRAINT "session_used_item_itemId_parentId_fkey" FOREIGN KEY ("itemId", "parentId") REFERENCES "item"("id", "parentId") ON DELETE CASCADE ON UPDATE CASCADE;

