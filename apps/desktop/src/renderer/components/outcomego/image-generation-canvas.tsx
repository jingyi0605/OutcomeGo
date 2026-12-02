import "./image-generation-activity.css";

export function ImageGenerationCanvas({ overlay = false, ready = false }: {
  overlay?: boolean;
  ready?: boolean;
}) {
  return (
    <div
      aria-hidden="true"
      className="image-generation-activity"
      data-overlay={overlay || undefined}
      data-ready={ready || undefined}
    >
      <div className="image-generation-activity-light" />
      <div className="image-generation-activity-dots" />
    </div>
  );
}
