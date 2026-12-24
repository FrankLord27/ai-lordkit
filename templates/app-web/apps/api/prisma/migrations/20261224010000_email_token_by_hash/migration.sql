-- Un enlace nuevo convive con los anteriores hasta que su correo sale.

-- DropIndex
DROP INDEX "EmailToken_tokenHash_key";

-- AlterTable
ALTER TABLE "EmailToken" DROP CONSTRAINT "EmailToken_pkey",
ADD CONSTRAINT "EmailToken_pkey" PRIMARY KEY ("tokenHash");

-- CreateIndex
CREATE INDEX "EmailToken_userId_purpose_idx" ON "EmailToken"("userId", "purpose");
