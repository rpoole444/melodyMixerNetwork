import Header from "@/components/Header";
import ShowSequencePlayer from "@/components/ShowSequencePlayer";
import { useUser } from "@/contexts/UserContext";
import { api, AzuraCastDiscovery, DeliveryTestReport, PlaylistRecord } from "@/lib/api";
import { safeStorage } from "@/lib/safeStorage";
import { buildShowPlayout } from "@/lib/showPlayout";
import { formatStationDateTime, stationInputToIso, STATION_TIME_LABEL } from "@/lib/stationTime";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

const statusLabels: Record<PlaylistRecord["status"], string> = {
  draft: "Draft",
  submitted: "Submitted",
  needs_edits: "Needs Edits",
  rejected: "Rejected",
  ready: "Ready",
  scheduled: "Scheduled",
  aired: "Aired",
};

const streamTargets = [
  { value: "local_stream", label: "Provider-ready export" },
  { value: "icecast", label: "Icecast / Liquidsoap" },
  { value: "azuracast", label: "AzuraCast AutoDJ" },
  { value: "live365", label: "Live365 handoff" },
  { value: "radio_co", label: "Radio.co handoff" },
];

const formatDuration = (seconds = 0) => {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  if (hours === 0) return `${minutes} min`;
  return `${hours} hr ${minutes} min`;
};

const formatTrackDuration = (seconds = 0) => {
  if (seconds <= 0) return "Missing duration";
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
};

const showDurationSeconds = (show: PlaylistRecord) => show.songs.reduce((total, song) => total + (song.duration || 0), 0);

const deliveryStepClass = (status?: string) => {
  if (status === "succeeded") return "border-emerald-300/30 bg-emerald-950/30 text-emerald-100";
  if (status === "failed") return "border-red-300/30 bg-red-950/30 text-red-100";
  if (status === "skipped" || status === "needs_configuration") return "border-signal/35 bg-signal/10 text-[#ffd5c9]";
  if (status === "running") return "border-blue-200/30 bg-cobalt/10 text-blue-100";
  return "border-white/10 bg-ink text-paper/60";
};

const renderHealth = (show: PlaylistRecord) => {
  const report = show.delivery_manifest?.render_quality_report;
  if (show.render_status === "failed" || (report?.ffmpeg_errors?.length || 0) > 0) return "error";
  if ((report?.clipping_warnings?.length || 0) > 0 || report?.normalization_mode === "one-pass") return "warning";
  if (show.render_status === "ready") return "healthy";
  return "missing";
};

const showReadinessIssues = (show: PlaylistRecord) => {
  if (show.full_show_audio_file?.url) return [];

  const issues: string[] = [];
  if (show.songs.length === 0) {
    issues.push("Add a full-show file or at least one lineup track.");
    return issues;
  }

  const missingAudioCount = show.songs.filter((song) => !song.file_url && !song.audio_file?.url).length;
  const missingDurationCount = show.songs.filter((song) => !song.duration || song.duration <= 0).length;

  if (missingAudioCount > 0) issues.push(`${missingAudioCount} lineup item${missingAudioCount === 1 ? "" : "s"} missing audio.`);
  if (missingDurationCount > 0) issues.push(`${missingDurationCount} lineup item${missingDurationCount === 1 ? "" : "s"} missing duration.`);

  return issues;
};

const StationReview = () => {
  const { user } = useUser();
  const [shows, setShows] = useState<PlaylistRecord[]>([]);
  const [message, setMessage] = useState("");
  const [selectedStatus, setSelectedStatus] = useState(() => safeStorage.get("station-review:selected-status", "all"));
  const [streamTarget, setStreamTarget] = useState(() => safeStorage.get("station-review:stream-target", "local_stream"));
  const [scheduleById, setScheduleById] = useState<Record<number, string>>({});
  const [reviewNotesById, setReviewNotesById] = useState<Record<number, string>>({});
  const [busyId, setBusyId] = useState<number | null>(null);
  const [azuraDiscovery, setAzuraDiscovery] = useState<AzuraCastDiscovery | null>(null);
  const [azuraBusy, setAzuraBusy] = useState(false);
  const [deliveryTestById, setDeliveryTestById] = useState<Record<number, DeliveryTestReport>>({});

  useEffect(() => {
    if (user?.role !== "admin") return;

    loadShows();
  }, [user?.role]);

  useEffect(() => {
    safeStorage.set("station-review:selected-status", selectedStatus);
  }, [selectedStatus]);

  useEffect(() => {
    safeStorage.set("station-review:stream-target", streamTarget);
  }, [streamTarget]);

  const filteredShows = useMemo(() => {
    if (selectedStatus === "all") return shows;
    return shows.filter((show) => show.status === selectedStatus);
  }, [shows, selectedStatus]);

  const loadShows = async () => {
    setMessage("Loading submitted shows...");

    try {
      const nextShows = await api.listStationShows();
      setShows(nextShows);
      setMessage("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not load station review queue.");
    }
  };

  const updateShow = (nextShow: PlaylistRecord) => {
    setShows((current) => current.map((show) => (show.id === nextShow.id ? nextShow : show)));
  };

  const deleteShow = async (show: PlaylistRecord) => {
    const confirmed = window.confirm(
      `Delete "${show.name}" from the station queue? This removes the show record, schedule, stream package, and generated master. Reusable library tracks are kept.`,
    );
    if (!confirmed) return;

    setBusyId(show.id);
    try {
      await api.deleteShow(show.id);
      setShows((current) => current.filter((item) => item.id !== show.id));
      setMessage(`${show.name} was deleted from the station queue.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not delete this show.");
    } finally {
      setBusyId(null);
    }
  };

  const markReady = async (show: PlaylistRecord) => {
    const issues = showReadinessIssues(show);
    if (issues.length > 0) {
      setMessage(`Send ${show.name} back for edits before marking ready: ${issues.join(" ")}`);
      return;
    }

    setBusyId(show.id);
    try {
      updateShow(await api.markShowReady(show.id));
      setMessage(`${show.name} is ready for scheduling.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not mark show ready.");
    } finally {
      setBusyId(null);
    }
  };

  const requestChanges = async (show: PlaylistRecord) => {
    const reviewNotes = reviewNotesById[show.id]?.trim();
    if (!reviewNotes) {
      setMessage("Add review notes before sending a show back for edits.");
      return;
    }

    setBusyId(show.id);
    try {
      updateShow(await api.requestShowChanges(show.id, reviewNotes));
      setMessage(`${show.name} was returned to the host for edits.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not request changes.");
    } finally {
      setBusyId(null);
    }
  };

  const reopenForEdits = async (show: PlaylistRecord) => {
    const reviewNotes = reviewNotesById[show.id]?.trim();
    if (!reviewNotes) {
      setMessage("Add review notes before reopening a scheduled or queued show.");
      return;
    }

    setBusyId(show.id);
    try {
      updateShow(await api.reopenShowForEdits(show.id, reviewNotes));
      setMessage(`${show.name} was reopened for host edits. Its schedule and stream package were cleared.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not reopen show for edits.");
    } finally {
      setBusyId(null);
    }
  };

  const rejectShow = async (show: PlaylistRecord) => {
    const reviewNotes = reviewNotesById[show.id]?.trim();
    if (!reviewNotes) {
      setMessage("Add review notes before rejecting a show.");
      return;
    }

    setBusyId(show.id);
    try {
      updateShow(await api.rejectShow(show.id, reviewNotes));
      setMessage(`${show.name} was rejected.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not reject show.");
    } finally {
      setBusyId(null);
    }
  };

  const scheduleShow = async (show: PlaylistRecord) => {
    const issues = showReadinessIssues(show);
    if (issues.length > 0) {
      setMessage(`Resolve show readiness issues before scheduling: ${issues.join(" ")}`);
      return;
    }

    const scheduledAt = scheduleById[show.id];
    if (!scheduledAt) {
      setMessage("Choose an air date and time before scheduling.");
      return;
    }

    setBusyId(show.id);
    try {
      updateShow(await api.scheduleShow(show.id, stationInputToIso(scheduledAt)));
      setMessage(`${show.name} is scheduled.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not schedule show.");
    } finally {
      setBusyId(null);
    }
  };

  const deliverShow = async (show: PlaylistRecord) => {
    const issues = showReadinessIssues(show);
    if (issues.length > 0) {
      setMessage(`Resolve show readiness issues before queueing a stream package: ${issues.join(" ")}`);
      return;
    }

    setBusyId(show.id);
    try {
      const nextShow = await api.deliverShow(show.id, streamTarget);
      updateShow(nextShow);
      setMessage(`${show.name} stream package is ready: ${nextShow.delivery_reference}.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not queue show for delivery.");
    } finally {
      setBusyId(null);
    }
  };

  const renderBroadcastMaster = async (show: PlaylistRecord) => {
    const issues = showReadinessIssues(show);
    if (issues.length > 0) {
      setMessage(`Resolve show readiness issues before rendering: ${issues.join(" ")}`);
      return;
    }

    setBusyId(show.id);
    try {
      const nextShow = await api.renderBroadcastMaster(show.id);
      updateShow(nextShow);
      setMessage(`${show.name} is rendering in the background. Refresh shortly to hear the finished broadcast master.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not start broadcast master rendering.");
    } finally {
      setBusyId(null);
    }
  };

  const uploadMasterToAzuraCast = async (show: PlaylistRecord) => {
    if (show.status !== "scheduled") {
      setMessage("Schedule the show before uploading it to AzuraCast.");
      return;
    }
    if (show.render_status !== "ready" || !show.rendered_master_audio_file?.url) {
      setMessage("Build and approve the broadcast master before uploading it to AzuraCast.");
      return;
    }

    setBusyId(show.id);
    try {
      const nextShow = await api.deliverShowToAzuraCast(show.id);
      updateShow(nextShow);
      setMessage(`${show.name} was uploaded to AzuraCast and assigned to the configured playlist.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not upload this show to AzuraCast.");
    } finally {
      setBusyId(null);
    }
  };

  const loadAzuraDiscovery = async (show?: PlaylistRecord) => {
    setAzuraBusy(true);
    try {
      const discovery = await api.getAzuraCastDiscovery({
        recommendedPlaylist: show?.delivery_manifest?.provider?.recommended_playlist,
        recommendedMediaFolder: show?.delivery_manifest?.provider?.recommended_media_folder,
      });
      setAzuraDiscovery(discovery);
      setMessage(show ? `Checked AzuraCast target for "${show.name}".` : "Checked AzuraCast API connection.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not check AzuraCast discovery.");
    } finally {
      setAzuraBusy(false);
    }
  };

  const runDeliveryTest = async (show: PlaylistRecord) => {
    if (show.status !== "scheduled") {
      setMessage("Schedule the show before running the AzuraCast delivery test.");
      return;
    }

    setBusyId(show.id);
    setMessage(`Running AzuraCast delivery test for ${show.name}...`);
    try {
      const response = await api.runAzuraCastDeliveryTest(show.id);
      updateShow(response.playlist);
      setDeliveryTestById((current) => ({ ...current, [show.id]: response.report }));
      setMessage(`${show.name} delivery test finished with status: ${response.report.status || "completed"}.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "AzuraCast delivery test failed.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <main className="min-h-screen bg-ink text-white">
      <Header title="Station Review" />

      <section className="mx-auto w-full max-w-7xl px-4 py-10 sm:px-6">
        {user?.role !== "admin" ? (
          <div className="rounded-xl border border-signal/40 bg-signal/30 p-6">
            <p className="text-sm font-semibold uppercase tracking-[0.3em] text-signal">Admin Area</p>
            <h1 className="mt-3 text-3xl font-semibold">Station Review is for admins only.</h1>
            <p className="mt-3 max-w-2xl text-paper/70">
              Hosts can create and submit shows. Admins review submitted shows, schedule airtime, and queue shows for streaming.
            </p>
          </div>
        ) : (
        <>
        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="hf-kicker">Station queue</p>
            <h1 className="mt-3 text-5xl">Shape what Human Frequency sends out.</h1>
            <p className="mt-3 max-w-2xl text-paper/60">Listen closely, leave useful notes, and move finished shows onto the schedule.</p>
            <p className="mt-3 max-w-3xl text-paper/70">
              Artists submit shows from the show builder. Station operators review the lineup, mark the show ready, schedule an air time, and queue it for a streaming target.
            </p>
          </div>
          <button type="button" onClick={loadShows} className="w-fit rounded-xl border border-white/15 px-4 py-3 font-semibold text-white hover:border-signal">
            Refresh Queue
          </button>
          <Link href="/ProgrammingClock" className="w-fit rounded-xl bg-signal px-4 py-3 font-semibold text-ink hover:bg-[#ff7658]">
            Programming Clock
          </Link>
        </div>

        <section className="mt-8 grid gap-4 rounded-xl border border-white/10 bg-ink-soft p-5 md:grid-cols-2">
          <label className="block text-sm font-medium text-paper/80" htmlFor="statusFilter">
            Filter Queue
            <select
              id="statusFilter"
              value={selectedStatus}
              onChange={(event) => setSelectedStatus(event.target.value)}
              className="mt-2 w-full rounded-xl border border-paper/15 bg-ink px-3 py-3 text-white outline-none focus:border-signal"
            >
              <option value="all">All station shows</option>
              <option value="submitted">Submitted</option>
              <option value="needs_edits">Needs Edits</option>
              <option value="rejected">Rejected</option>
              <option value="ready">Ready</option>
              <option value="scheduled">Scheduled</option>
              <option value="aired">Aired</option>
            </select>
          </label>

          <label className="block text-sm font-medium text-paper/80" htmlFor="streamTarget">
            Stream Target
            <select
              id="streamTarget"
              value={streamTarget}
              onChange={(event) => setStreamTarget(event.target.value)}
              className="mt-2 w-full rounded-xl border border-paper/15 bg-ink px-3 py-3 text-white outline-none focus:border-signal"
            >
              {streamTargets.map((target) => (
                <option key={target.value} value={target.value}>{target.label}</option>
              ))}
            </select>
          </label>
        </section>

        <section className="mt-6 rounded-xl border border-cobalt/30 bg-cobalt/10 p-5">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div>
              <p className="hf-kicker text-blue-200">AzuraCast discovery</p>
              <h2 className="mt-2 text-2xl font-semibold">Read-only API check</h2>
              <p className="mt-2 max-w-3xl text-sm text-paper/65">
                Use this before upload automation. It confirms the station, playlists, folders, and recent media that AzuraCast reports without changing anything.
              </p>
            </div>
            <button
              type="button"
              onClick={() => loadAzuraDiscovery()}
              disabled={azuraBusy}
              className="w-fit rounded-xl border border-blue-200/40 px-4 py-3 font-semibold text-blue-100 hover:border-blue-200 disabled:cursor-wait disabled:opacity-50"
            >
              {azuraBusy ? "Checking..." : "Check AzuraCast"}
            </button>
          </div>

          {azuraDiscovery ? (
            <div className="mt-5 grid gap-4">
              <div className="grid gap-3 md:grid-cols-4">
                <div className="rounded-xl border border-white/10 bg-ink p-4">
                  <p className="text-xs uppercase tracking-[0.2em] text-paper/45">Connected</p>
                  <p className={`mt-1 font-semibold ${azuraDiscovery.connected ? "text-emerald-200" : "text-red-200"}`}>
                    {azuraDiscovery.connected ? "Yes" : "No"}
                  </p>
                </div>
                <div className="rounded-xl border border-white/10 bg-ink p-4">
                  <p className="text-xs uppercase tracking-[0.2em] text-paper/45">API Key</p>
                  <p className={`mt-1 font-semibold ${azuraDiscovery.apiKeyConfigured ? "text-emerald-200" : "text-red-200"}`}>
                    {azuraDiscovery.apiKeyConfigured ? "Configured" : "Missing"}
                  </p>
                </div>
                <div className="rounded-xl border border-white/10 bg-ink p-4">
                  <p className="text-xs uppercase tracking-[0.2em] text-paper/45">Station</p>
                  <p className="mt-1 font-semibold">{azuraDiscovery.station?.name || azuraDiscovery.stationShortcode || "Unknown"}</p>
                  <p className="mt-1 text-xs text-paper/45">ID {azuraDiscovery.stationId || "not set"}</p>
                </div>
                <div className="rounded-xl border border-white/10 bg-ink p-4">
                  <p className="text-xs uppercase tracking-[0.2em] text-paper/45">Last Check</p>
                  <p className="mt-1 font-semibold">
                    {azuraDiscovery.lastDiscoveryAt ? new Date(azuraDiscovery.lastDiscoveryAt).toLocaleString() : "Not checked"}
                  </p>
                </div>
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-white/10 bg-ink p-4">
                  <h3 className="font-semibold">Playlists</h3>
                  {azuraDiscovery.playlists.length === 0 ? (
                    <p className="mt-2 text-sm text-paper/45">No playlists returned.</p>
                  ) : (
                    <div className="mt-3 grid gap-2">
                      {azuraDiscovery.playlists.map((playlist) => (
                        <p key={`${playlist.id}-${playlist.name}`} className="rounded-lg bg-white/5 px-3 py-2 text-sm">
                          <span className="font-semibold">{playlist.name || "Unnamed playlist"}</span>
                          <span className="ml-2 text-paper/45">ID {playlist.id || "unknown"}</span>
                        </p>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-white/10 bg-ink p-4">
                  <h3 className="font-semibold">Media Folders</h3>
                  {azuraDiscovery.mediaFolders.length === 0 ? (
                    <p className="mt-2 text-sm text-paper/45">No folder list returned. Some AzuraCast hosts do not expose this endpoint.</p>
                  ) : (
                    <div className="mt-3 grid gap-2">
                      {azuraDiscovery.mediaFolders.map((folder) => (
                        <p key={`${folder.id}-${folder.path}`} className="rounded-lg bg-white/5 px-3 py-2 text-sm">
                          <span className="font-semibold">{folder.name || folder.path || "Unnamed folder"}</span>
                          <span className="ml-2 text-paper/45">{folder.path || folder.id}</span>
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-white/10 bg-ink p-4">
                <h3 className="font-semibold">Recent Media Examples</h3>
                {azuraDiscovery.recentMedia.length === 0 ? (
                  <p className="mt-2 text-sm text-paper/45">No media files returned.</p>
                ) : (
                  <div className="mt-3 grid gap-2">
                    {azuraDiscovery.recentMedia.map((media) => (
                      <p key={`${media.id}-${media.path}`} className="rounded-lg bg-white/5 px-3 py-2 text-sm">
                        <span className="font-semibold">{media.title || media.name || "Untitled media"}</span>
                        {media.artist && <span className="ml-2 text-paper/60">{media.artist}</span>}
                        <span className="ml-2 text-paper/35">{media.path || media.id}</span>
                      </p>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-white/10 bg-ink p-4">
                  <p className="text-sm text-paper/50">Recommended Playlist From Manifest</p>
                  <p className="mt-1 font-semibold">{azuraDiscovery.recommendedPlaylist.name || "No manifest playlist checked"}</p>
                  <p className={`mt-1 text-sm ${azuraDiscovery.recommendedPlaylist.found ? "text-emerald-200" : "text-paper/45"}`}>
                    {azuraDiscovery.recommendedPlaylist.found ? "Matched in AzuraCast" : "No matching playlist yet"}
                  </p>
                </div>
                <div className="rounded-xl border border-white/10 bg-ink p-4">
                  <p className="text-sm text-paper/50">Recommended Folder From Manifest</p>
                  <p className="mt-1 font-semibold">{azuraDiscovery.recommendedMediaFolder.name || "No manifest folder checked"}</p>
                  <p className={`mt-1 text-sm ${azuraDiscovery.recommendedMediaFolder.found ? "text-emerald-200" : "text-paper/45"}`}>
                    {azuraDiscovery.recommendedMediaFolder.found ? "Matched in AzuraCast" : "No matching folder yet"}
                  </p>
                </div>
              </div>

              {azuraDiscovery.errors.length > 0 && (
                <div className="rounded-xl border border-red-300/30 bg-red-950/30 p-4 text-sm text-red-100">
                  <p className="font-semibold">Discovery warnings</p>
                  <ul className="mt-2 list-disc pl-5">
                    {azuraDiscovery.errors.map((error, index) => (
                      <li key={`${error.source}-${index}`}>{error.source}: {error.message}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ) : (
            <p className="mt-4 text-sm text-paper/50">No discovery check has been run in this browser session.</p>
          )}
        </section>

        {message && <p className="mt-6 rounded-xl border border-signal/40 bg-signal/10 p-3 text-sm text-[#ffd5c9]">{message}</p>}

        <section className="mt-6 grid gap-5">
          {filteredShows.length === 0 && !message && (
            <p className="rounded-xl border border-white/10 bg-ink-soft p-5 text-paper/50">No shows are in this queue yet.</p>
          )}

          {filteredShows.map((show) => (
            <article key={show.id} className="rounded-xl border border-white/10 bg-ink-soft">
              <div className="grid gap-5 border-b border-white/10 p-5 lg:grid-cols-[1fr_auto]">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.25em] text-signal">{statusLabels[show.status]} - {show.delivery_status}</p>
                  <h2 className="mt-2 text-2xl font-semibold">{show.name}</h2>
                  <p className="mt-2 text-paper/70">{show.description}</p>
                  <p className="mt-2 text-sm text-paper/50">Host: {show.host_name}</p>
                  {show.review_notes && (
                    <p className="mt-3 rounded-xl border border-signal/30 bg-signal/30 px-3 py-2 text-sm text-[#ffd5c9]">
                      Review note: {show.review_notes}
                    </p>
                  )}
                  {show.delivery_reference && (
                    <p className="mt-3 rounded-xl border border-emerald-400/30 bg-emerald-950/30 px-3 py-2 text-sm text-emerald-100">
                      Stream package: {show.delivery_reference}
                    </p>
                  )}
                  {showReadinessIssues(show).length > 0 && (
                    <div className="mt-3 rounded-xl border border-red-300/30 bg-red-950/30 px-3 py-2 text-sm text-red-100">
                      <p className="font-semibold">Not ready to schedule or stream yet.</p>
                      <ul className="mt-1 list-disc pl-5">
                        {showReadinessIssues(show).map((issue) => (
                          <li key={issue}>{issue}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
                <div className="flex flex-col gap-3 sm:flex-row lg:flex-col">
                  <button
                    type="button"
                    onClick={() => markReady(show)}
                    disabled={busyId === show.id || show.status !== "submitted" || showReadinessIssues(show).length > 0}
                    className="rounded-xl bg-signal px-4 py-3 font-semibold text-ink hover:bg-[#ff7658] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Mark Ready
                  </button>
                  <button
                    type="button"
                    onClick={() => requestChanges(show)}
                    disabled={busyId === show.id || show.status !== "submitted"}
                    className="rounded-xl border border-white/15 px-4 py-3 font-semibold text-white hover:border-signal disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Needs Edits
                  </button>
                  <button
                    type="button"
                    onClick={() => reopenForEdits(show)}
                    disabled={busyId === show.id || !(["ready", "scheduled", "aired"].includes(show.status) || show.delivery_status === "queued")}
                    className="rounded-xl border border-white/15 px-4 py-3 font-semibold text-white hover:border-signal disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Reopen for Edits
                  </button>
                  <button
                    type="button"
                    onClick={() => rejectShow(show)}
                    disabled={busyId === show.id || show.status !== "submitted"}
                    className="rounded-xl border border-red-300/40 px-4 py-3 font-semibold text-red-100 hover:border-red-300 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    onClick={() => scheduleShow(show)}
                    disabled={busyId === show.id || !["ready", "scheduled"].includes(show.status) || showReadinessIssues(show).length > 0}
                    className="rounded-xl border border-white/15 px-4 py-3 font-semibold text-white hover:border-signal disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Schedule
                  </button>
                  <button
                    type="button"
                    onClick={() => renderBroadcastMaster(show)}
                    disabled={busyId === show.id || !["ready", "scheduled"].includes(show.status) || show.render_status === "rendering" || showReadinessIssues(show).length > 0}
                    className="rounded-xl bg-cobalt px-4 py-3 font-semibold text-white hover:bg-cobalt/80 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {show.render_status === "rendering" ? "Rendering Master..." : show.render_status === "ready" ? "Rebuild Broadcast Master" : "Build Broadcast Master"}
                  </button>
                  <button
                    type="button"
                    onClick={() => deliverShow(show)}
                    disabled={busyId === show.id || show.status !== "scheduled" || showReadinessIssues(show).length > 0}
                    className="rounded-xl border border-white/15 px-4 py-3 font-semibold text-white hover:border-signal disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Queue Stream Package
                  </button>
                  <button
                    type="button"
                    onClick={() => uploadMasterToAzuraCast(show)}
                    disabled={busyId === show.id || show.status !== "scheduled" || show.render_status !== "ready" || !show.rendered_master_audio_file?.url}
                    className="rounded-xl bg-emerald-400 px-4 py-3 font-semibold text-ink hover:bg-emerald-300 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Upload Master to AzuraCast
                  </button>
                  <button
                    type="button"
                    onClick={() => runDeliveryTest(show)}
                    disabled={busyId === show.id || show.status !== "scheduled" || showReadinessIssues(show).length > 0}
                    className="rounded-xl border border-emerald-300/40 px-4 py-3 font-semibold text-emerald-100 hover:border-emerald-300 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Run Delivery Test
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteShow(show)}
                    disabled={busyId === show.id}
                    className="rounded-xl border border-red-300/40 px-4 py-3 font-semibold text-red-100 hover:border-red-300 disabled:cursor-wait disabled:opacity-50"
                  >
                    Delete Show
                  </button>
                </div>
              </div>

              {(show.render_status && show.render_status !== "not_rendered") && (
                <section className="border-b border-white/10 p-5">
                  <div className="rounded-xl border border-cobalt/40 bg-cobalt/10 p-4">
                    <p className="text-xs font-semibold uppercase tracking-[0.25em] text-blue-200">
                      Broadcast Master: {show.render_status.replace("_", " ")}
                    </p>
                    {show.render_status === "rendering" && (
                      <p className="mt-2 text-sm text-paper/70">Tracks and host breaks are being joined, normalized to broadcast loudness, and encoded as one MP3.</p>
                    )}
                    {show.render_status === "failed" && (
                      <p className="mt-2 text-sm text-red-200">{show.render_error || "Rendering failed. Try rebuilding the master."}</p>
                    )}
                    {show.render_status === "ready" && show.rendered_master_audio_file?.url && (
                      <div className="mt-3">
                        <audio controls preload="metadata" className="w-full" src={show.rendered_master_audio_file.url}>
                          Your browser does not support audio playback.
                        </audio>
                        <a
                          href={show.rendered_master_audio_file.url}
                          target="_blank"
                          rel="noreferrer"
                          className="mt-3 inline-block text-sm font-semibold text-blue-200 underline underline-offset-4"
                        >
                          Open Broadcast Master
                        </a>
                      </div>
	                    )}
	                  </div>
                    {show.delivery_manifest?.render_quality_report && (
                      <details className="mt-4 rounded-xl border border-white/10 bg-ink p-4">
                        <summary className="cursor-pointer font-semibold">
                          Render Quality: {renderHealth(show)}
                        </summary>
                        <div className="mt-4 grid gap-3 md:grid-cols-3">
                          <div className="rounded-xl border border-white/10 bg-ink-soft p-3">
                            <p className="text-xs uppercase tracking-[0.2em] text-paper/45">Normalization</p>
                            <p className="mt-1 font-semibold">{show.delivery_manifest.render_quality_report.normalization_mode || "not measured"}</p>
                          </div>
                          <div className="rounded-xl border border-white/10 bg-ink-soft p-3">
                            <p className="text-xs uppercase tracking-[0.2em] text-paper/45">Target LUFS</p>
                            <p className="mt-1 font-semibold">{show.delivery_manifest.render_quality_report.target_loudness?.integrated_lufs || "not set"}</p>
                          </div>
                          <div className="rounded-xl border border-white/10 bg-ink-soft p-3">
                            <p className="text-xs uppercase tracking-[0.2em] text-paper/45">True Peak Target</p>
                            <p className="mt-1 font-semibold">{show.delivery_manifest.render_quality_report.target_loudness?.true_peak_db || "not set"}</p>
                          </div>
                        </div>
                        {(show.delivery_manifest.render_quality_report.clipping_warnings?.length || 0) > 0 && (
                          <div className="mt-4 rounded-xl border border-signal/35 bg-signal/10 p-3 text-sm text-[#ffd5c9]">
                            <p className="font-semibold">Clipping / peak warnings</p>
                            <ul className="mt-2 list-disc pl-5">
                              {show.delivery_manifest.render_quality_report.clipping_warnings?.map((warning, index) => (
                                <li key={index}>{String(warning.message || JSON.stringify(warning))}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {(show.delivery_manifest.render_quality_report.ffmpeg_errors?.length || 0) > 0 && (
                          <div className="mt-4 rounded-xl border border-red-300/30 bg-red-950/30 p-3 text-sm text-red-100">
                            <p className="font-semibold">Render errors</p>
                            <ul className="mt-2 list-disc pl-5">
                              {show.delivery_manifest.render_quality_report.ffmpeg_errors?.map((error, index) => (
                                <li key={index}>{String(error.message || JSON.stringify(error))}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                        <div className="mt-4 grid gap-3 md:grid-cols-2">
                          <div className="rounded-xl border border-white/10 bg-ink-soft p-3">
                            <p className="text-xs uppercase tracking-[0.2em] text-paper/45">Rendered At</p>
                            <p className="mt-1 text-sm">{show.delivery_manifest.render_quality_report.rendered_at ? new Date(show.delivery_manifest.render_quality_report.rendered_at).toLocaleString() : "not available"}</p>
                          </div>
                          <div className="rounded-xl border border-white/10 bg-ink-soft p-3">
                            <p className="text-xs uppercase tracking-[0.2em] text-paper/45">Output</p>
                            <p className="mt-1 break-words text-sm">{String(show.delivery_manifest.render_quality_report.output_file?.name || show.delivery_manifest.render_quality_report.output_file?.s3_key || "not available")}</p>
                          </div>
                        </div>
                        <details className="mt-4 rounded-xl border border-white/10 bg-ink-soft p-3">
                          <summary className="cursor-pointer text-sm font-semibold text-[#ffd5c9]">Full render report</summary>
                          <pre className="mt-3 max-h-72 overflow-auto text-xs text-paper/70">
                            {JSON.stringify(show.delivery_manifest.render_quality_report, null, 2)}
                          </pre>
                        </details>
                      </details>
                    )}
	                </section>
	              )}

              {show.delivery_manifest?.reference && (
                <section className="border-b border-white/10 p-5">
                  <div className="grid gap-4 md:grid-cols-3">
                    <div className="rounded-xl border border-white/10 bg-ink p-4">
                      <p className="text-sm text-paper/50">Target</p>
                      <p className="mt-1 font-semibold">{show.delivery_manifest.target}</p>
                    </div>
                    <div className="rounded-xl border border-white/10 bg-ink p-4">
                      <p className="text-sm text-paper/50">Assets</p>
                      <p className="mt-1 font-semibold">{show.delivery_manifest.assets?.length || 0}</p>
                    </div>
                    <div className="rounded-xl border border-white/10 bg-ink p-4">
                      <p className="text-sm text-paper/50">Duration</p>
                      <p className="mt-1 font-semibold">{formatDuration(show.delivery_manifest.show?.total_duration_seconds || 0)}</p>
                    </div>
                  </div>
                  {show.delivery_manifest.provider?.name && (
                    <div className="mt-4 grid gap-4 md:grid-cols-3">
                      <div className="rounded-xl border border-white/10 bg-ink p-4">
                        <p className="text-sm text-paper/50">Provider</p>
                        <p className="mt-1 font-semibold">{show.delivery_manifest.provider.name}</p>
                      </div>
                      <div className="rounded-xl border border-white/10 bg-ink p-4">
                        <p className="text-sm text-paper/50">Handoff Mode</p>
                        <p className="mt-1 font-semibold">{show.delivery_manifest.provider.mode?.replace("_", " ")}</p>
                      </div>
                      <div className="rounded-xl border border-white/10 bg-ink p-4">
                        <p className="text-sm text-paper/50">AzuraCast Playlist</p>
                        <p className="mt-1 font-semibold">{show.delivery_manifest.provider.recommended_playlist || "Not set"}</p>
                      </div>
                    </div>
                  )}
                  {show.delivery_manifest.azuracast && (
                    <div className="mt-4 grid gap-4 md:grid-cols-3">
                      <div className="rounded-xl border border-emerald-300/20 bg-emerald-950/30 p-4">
                        <p className="text-sm text-paper/50">AzuraCast Media ID</p>
                        <p className="mt-1 font-semibold text-emerald-100">{show.delivery_manifest.azuracast.media_id || "Not set"}</p>
                      </div>
                      <div className="rounded-xl border border-emerald-300/20 bg-emerald-950/30 p-4">
                        <p className="text-sm text-paper/50">AzuraCast Playlist</p>
                        <p className="mt-1 font-semibold text-emerald-100">{show.delivery_manifest.azuracast.playlist_name || show.delivery_manifest.azuracast.playlist_id || "Not set"}</p>
                      </div>
                      <div className="rounded-xl border border-emerald-300/20 bg-emerald-950/30 p-4">
                        <p className="text-sm text-paper/50">Remote Path</p>
                        <p className="mt-1 break-words font-semibold text-emerald-100">{show.delivery_manifest.azuracast.remote_path || "Not set"}</p>
                      </div>
                    </div>
                  )}
	                  <button
	                    type="button"
	                    onClick={() => loadAzuraDiscovery(show)}
	                    disabled={azuraBusy}
	                    className="mt-4 rounded-xl border border-blue-200/40 px-4 py-3 text-sm font-semibold text-blue-100 hover:border-blue-200 disabled:cursor-wait disabled:opacity-50"
	                  >
	                    Check AzuraCast Target for This Show
	                  </button>
                  {(deliveryTestById[show.id] || show.delivery_manifest.azuracast_delivery_test) && (
                    <details className="mt-4 rounded-xl border border-emerald-300/20 bg-emerald-950/20 p-4">
                      <summary className="cursor-pointer font-semibold">AzuraCast Delivery Test</summary>
                      <div className="mt-4 space-y-3">
                        <p className="text-sm text-paper/60">
                          Status: {(deliveryTestById[show.id] || show.delivery_manifest.azuracast_delivery_test)?.status || "unknown"}
                        </p>
                        {(deliveryTestById[show.id] || show.delivery_manifest.azuracast_delivery_test)?.steps?.map((step) => (
                          <div key={step.key} className={`rounded-xl border p-3 text-sm ${deliveryStepClass(step.status)}`}>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="font-semibold">{step.label}</p>
                              <span className="rounded-full bg-black/20 px-2 py-1 text-xs">{step.status}</span>
                            </div>
                            {step.message && <p className="mt-2">{step.message}</p>}
                            {step.finished_at && <p className="mt-1 text-xs opacity-70">{new Date(step.finished_at).toLocaleString()}</p>}
                            {step.details && Object.keys(step.details).length > 0 && (
                              <pre className="mt-2 max-h-40 overflow-auto rounded-lg bg-black/20 p-2 text-xs">
                                {JSON.stringify(step.details, null, 2)}
                              </pre>
                            )}
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
	                  <details className="mt-4 rounded-xl border border-white/10 bg-ink p-4">
	                    <summary className="cursor-pointer font-semibold">Stream Export Manifest</summary>
                    <pre className="mt-4 max-h-72 overflow-auto text-xs text-paper/70">
                      {JSON.stringify(show.delivery_manifest, null, 2)}
                    </pre>
                  </details>
                </section>
              )}

              <div className="grid gap-5 p-5 lg:grid-cols-[1fr_0.8fr]">
	                <div>
                  <h3 className="text-lg font-semibold">Show Lineup</h3>
                  <p className="mt-1 text-sm text-paper/50">Estimated length: {formatDuration(showDurationSeconds(show))}</p>
                  <div className="mt-3 flex flex-wrap gap-2 text-xs">
                    <span className={`rounded-full px-2 py-1 ${show.contains_explicit_content ? "bg-red-400/15 text-red-200" : "bg-emerald-400/15 text-emerald-200"}`}>
                      {show.contains_explicit_content ? "Explicit content" : "No explicit content reported"}
                    </span>
                    {show.confirmations_recorded_at && <span className="rounded-full bg-signal/15 px-2 py-1 text-[#ffd5c9]">Host confirmations recorded</span>}
                  </div>
                  <ShowSequencePlayer items={buildShowPlayout(show)} />
                  <div className="mt-4 grid gap-3">
                    {show.songs.length === 0 ? (
                      <p className="rounded-xl border border-white/10 bg-ink p-4 text-sm text-paper/50">No lineup items. This may be a full-show upload.</p>
                    ) : (
                      show.songs.map((song) => {
                        const audioUrl = song.audio_file?.url || song.file_url;
                        return (
                        <article key={song.id} className="rounded-xl border border-white/10 bg-ink p-4">
                          <div className="grid grid-cols-[42px_1fr_auto] items-start gap-3">
                            <span className="font-mono text-sm text-paper/35">#{song.position}</span>
                            <div className="min-w-0">
                              <p className="font-semibold text-white">{song.name}</p>
                              <p className="mt-1 text-sm text-paper/50">{song.artist} · {song.album}</p>
                              {song.file_name && <p className="mt-1 truncate text-xs text-paper/45">{song.file_name}</p>}
                            </div>
                            <div className="text-right">
                              <p className={`font-mono text-sm ${song.duration > 0 ? "text-[#ff9a82]" : "text-red-200"}`}>{formatTrackDuration(song.duration)}</p>
                              {!audioUrl && <p className="mt-1 text-xs text-red-200">Missing audio</p>}
                            </div>
                          </div>
                          {audioUrl && (
                            <details className="mt-3 rounded-xl border border-white/10 bg-ink-soft p-3">
                              <summary className="cursor-pointer text-sm font-semibold text-[#ffd5c9]">Listen to this item</summary>
                              <audio controls preload="none" src={audioUrl} className="mt-3 w-full" />
                            </details>
                          )}
                        </article>
                        );
                      })
                    )}
                  </div>
	                </div>

	                <div>
                    {show.timeline_events && show.timeline_events.length > 0 && (
                      <details className="mb-5 rounded-xl border border-white/10 bg-ink p-4">
                        <summary className="cursor-pointer font-semibold">Workflow Timeline</summary>
                        <div className="mt-4 space-y-3">
                          {show.timeline_events.slice().reverse().map((event) => (
                            <div key={event.id} className="rounded-xl border border-white/10 bg-ink-soft p-3 text-sm">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="font-semibold text-white">{event.event_type.replace(/_/g, " ")}</p>
                                <p className="text-xs text-paper/45">{event.occurred_at ? formatStationDateTime(event.occurred_at) : "No timestamp"}</p>
                              </div>
                              {event.message && <p className="mt-1 text-paper/60">{event.message}</p>}
                              {event.actor_name && <p className="mt-1 text-xs text-paper/40">By {event.actor_name}</p>}
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
	                  <label className="mb-5 block text-sm font-medium text-paper/80" htmlFor={`review-${show.id}`}>
                    Admin Review Notes
                    <textarea
                      id={`review-${show.id}`}
                      value={reviewNotesById[show.id] || ""}
                      onChange={(event) => setReviewNotesById((current) => ({ ...current, [show.id]: event.target.value }))}
                      rows={4}
                      placeholder="Notes for the host if this needs edits or is rejected."
                      className="mt-2 w-full rounded-xl border border-paper/15 bg-ink px-3 py-3 text-white outline-none focus:border-signal"
                    />
                  </label>
                  <label className="block text-sm font-medium text-paper/80" htmlFor={`schedule-${show.id}`}>
                    Air Date and Time ({STATION_TIME_LABEL})
                    <input
                      id={`schedule-${show.id}`}
                      type="datetime-local"
                      value={scheduleById[show.id] || ""}
                      onChange={(event) => setScheduleById((current) => ({ ...current, [show.id]: event.target.value }))}
                      className="mt-2 w-full rounded-xl border border-paper/15 bg-ink px-3 py-3 text-white outline-none focus:border-signal"
                    />
                  </label>
                  {show.scheduled_at && <p className="mt-3 text-sm text-paper/50">Scheduled: {formatStationDateTime(show.scheduled_at)}</p>}
                  {show.full_show_audio_file?.url && (
                    <div className="mt-5">
                      <p className="mb-2 text-sm font-medium text-paper/80">Full Show Audio</p>
                      <audio controls src={show.full_show_audio_file.url} className="w-full" />
                    </div>
                  )}
                  {show.delivery_target && <p className="mt-3 text-sm text-paper/50">Delivery target: {show.delivery_target}</p>}
                  {show.delivered_at && <p className="mt-2 text-sm text-paper/50">Queued: {new Date(show.delivered_at).toLocaleString()}</p>}
                </div>
              </div>
            </article>
          ))}
        </section>
        </>
        )}
      </section>
    </main>
  );
};

export default StationReview;
