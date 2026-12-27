import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useApi } from "../api/context.ts";
import { ErrorMessage, Loading } from "../components/ui.tsx";

/** Presigned URLs last five minutes; anything still on screen is refreshed before that. */
const REFRESH_MS = 4 * 60 * 1000;

/** A link to a stored file that keeps working however long the page stays open. */
export function ArtifactLink({
  objectKey,
  disposition,
  className = "link",
  children,
}: {
  objectKey: string;
  disposition: "inline" | "attachment";
  className?: string;
  children: ReactNode;
}) {
  const api = useApi();
  const url = useQuery({
    queryKey: ["artifact-link", objectKey, disposition],
    queryFn: () => api.artifactUrl(objectKey, disposition),
    staleTime: REFRESH_MS,
    refetchInterval: REFRESH_MS,
    refetchOnWindowFocus: "always",
  });
  if (url.data === undefined) {
    return (
      <span className={className} aria-disabled="true">
        {url.isError ? "File unavailable" : children}
      </span>
    );
  }
  return (
    <a
      href={url.data.url}
      className={className}
      {...(disposition === "inline" ? { target: "_blank", rel: "noopener noreferrer" } : {})}
    >
      {children}
    </a>
  );
}

/** The PDF in a frame. Its URL is not refreshed: that would reload the frame while you read. */
export function PdfPreview({ objectKey, title }: { objectKey: string; title: string }) {
  const api = useApi();
  const url = useQuery({
    queryKey: ["artifact", objectKey],
    queryFn: () => api.artifactUrl(objectKey),
    staleTime: Infinity,
    gcTime: 0,
  });
  const frame = "h-[70vh] w-full rounded-lg border border-line sm:h-[44rem]";
  if (url.isPending) {
    return (
      <div className={`${frame} grid place-items-center bg-surface-muted`}>
        <Loading inline label="Loading the PDF…" />
      </div>
    );
  }
  if (url.isError) return <ErrorMessage error={url.error} prefix="Could not load the PDF" />;
  return <iframe src={url.data.url} title={title} className={`${frame} bg-white`} />;
}
