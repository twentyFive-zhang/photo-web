-- 照片视差参数：两列（parallaxStrength / parallaxFocusDepth）合并为稀疏 JSONB `parallax`
ALTER TABLE "Photo" ADD COLUMN "parallax" JSONB;
UPDATE "Photo" SET "parallax" = jsonb_strip_nulls(jsonb_build_object('strength', "parallaxStrength", 'focusDepth', "parallaxFocusDepth"))
  WHERE "parallaxStrength" IS NOT NULL OR "parallaxFocusDepth" IS NOT NULL;
ALTER TABLE "Photo" DROP COLUMN "parallaxStrength", DROP COLUMN "parallaxFocusDepth";
