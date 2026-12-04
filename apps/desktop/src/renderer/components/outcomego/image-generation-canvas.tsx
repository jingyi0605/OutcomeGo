import { lazy, Suspense } from "react";

const ImageGenerationActivity = lazy(() => import("./image-generation-activity"));

export function ImageGenerationCanvas(props: {
  overlay?: boolean;
  ready?: boolean;
}) {
  return (
    <Suspense fallback={null}>
      <ImageGenerationActivity {...props} />
    </Suspense>
  );
}
