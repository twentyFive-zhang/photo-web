-- CreateEnum
CREATE TYPE "DepthStatus" AS ENUM ('QUEUED', 'PROCESSING', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "PhotoDepth" (
    "id" TEXT NOT NULL,
    "photoId" TEXT NOT NULL,
    "status" "DepthStatus" NOT NULL DEFAULT 'QUEUED',
    "key" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "bytes" INTEGER,
    "model" TEXT,
    "levels" INTEGER NOT NULL DEFAULT 128,
    "resolution" INTEGER NOT NULL DEFAULT 518,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PhotoDepth_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PhotoDepth_photoId_key" ON "PhotoDepth"("photoId");

-- AddForeignKey
ALTER TABLE "PhotoDepth" ADD CONSTRAINT "PhotoDepth_photoId_fkey" FOREIGN KEY ("photoId") REFERENCES "Photo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
