import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { DataStatus } from "@/components/ui/data-status";
import { RecordSkeleton } from "@/components/ui/loading-skeletons";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { queryPath, segment } from "@/lib/api";
import {
  display,
  ErrorNotice,
  useResource,
  verificationLabel,
} from "../shared";
import { statusLabels, type Rider } from "./model";

export function RiderDetails({
  rider,
  onClose,
  restoreFocus,
}: {
  rider: Rider | undefined;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const id = rider ? segment(rider.riderId) : null;
  const resource = useResource(
    id ? queryPath(`/v1/admin/users/${id}`, { type: "riders" }) : null,
  );
  const profile = resource.data?.uid === rider?.riderId ? resource.data : null;
  const fields = profile
    ? [
        ["Phone number", profile.phoneNumber],
        ["Email", profile.email],
        ["Verification", verificationLabel(profile.verificationStatus)],
        [
          "Vehicle",
          [profile.vehicle?.make, profile.vehicle?.model]
            .filter(Boolean)
            .join(" "),
        ],
        ["Plate number", profile.vehicle?.plateNumber],
      ]
    : [];

  return (
    <Sheet
      open={!!rider}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        side="right"
        className="w-full gap-0 overflow-hidden motion-reduce:animate-none sm:max-w-md"
        overlayClassName="motion-reduce:animate-none"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <SheetHeader className="border-b p-5 pr-12">
          <SheetTitle className="break-words text-xl">
            {profile?.username || rider?.displayName || "Rider details"}
          </SheetTitle>
          <SheetDescription className="break-all">
            {rider
              ? `Rider ID ${rider.riderId}`
              : "Rider profile and GPS information"}
          </SheetDescription>
        </SheetHeader>
        {rider && (
          <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-5">
            <section
              aria-labelledby="rider-location-heading"
              className="space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3
                  id="rider-location-heading"
                  className="text-sm font-semibold"
                >
                  Last known location
                </h3>
                <DataStatus
                  value={rider.status}
                  label={statusLabels[rider.status]}
                  tone={
                    rider.status === "online"
                      ? "positive"
                      : rider.status === "stale_gps"
                        ? "attention"
                        : "neutral"
                  }
                />
              </div>
              <dl className="space-y-3 rounded-lg border bg-card p-4 text-sm">
                <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
                  <dt className="text-muted-foreground">Last GPS fix</dt>
                  <dd>
                    <time dateTime={rider.observedAt}>
                      {display(rider.observedAt)}
                    </time>
                  </dd>
                </div>
                <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
                  <dt className="text-muted-foreground">GPS accuracy</dt>
                  <dd>{rider.accuracyMeters.toLocaleString()} m</dd>
                </div>
              </dl>
            </section>
            <section
              aria-labelledby="rider-profile-heading"
              className="space-y-3"
            >
              <h3 id="rider-profile-heading" className="text-sm font-semibold">
                Rider profile
              </h3>
              {resource.loading && (
                <RecordSkeleton label="Loading rider profile…" fields={4} />
              )}
              {resource.error != null && (
                <ErrorNotice error={resource.error} retry={resource.reload} />
              )}
              {resource.data && !profile && (
                <ErrorNotice
                  error="The profile response did not match this rider."
                  retry={resource.reload}
                />
              )}
              {profile && (
                <dl className="divide-y rounded-lg border bg-card px-4 text-sm">
                  {fields.map(([label, value]) => (
                    <div
                      key={label}
                      className="flex flex-wrap justify-between gap-x-3 gap-y-1 py-3"
                    >
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="break-all">{display(value || null)}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </section>
          </div>
        )}
        {profile && id && (
          <div className="border-t bg-card p-5">
            <Button variant="outline" asChild className="w-full">
              <Link to={`/riders/${id}`}>Open rider profile</Link>
            </Button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
