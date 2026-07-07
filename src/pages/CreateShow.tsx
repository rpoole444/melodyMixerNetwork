"use client";

import Header from "@/components/Header";
import { useUser } from "@/contexts/UserContext";
import { api, AudioFileRecord, PlaylistRecord, ShowInput, TrackInput } from "@/lib/api";
import { audioFileToTrack, formatAudioDuration } from "@/lib/audioLibrary";
import { formatFileSize, validateAudioFile } from "@/lib/audioValidation";
import { safeStorage } from "@/lib/safeStorage";
import Link from "next/link";
import { useRouter } from "next/router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type DraftTrack = Omit<TrackInput, "id" | "kind"> & {
  album: string;
};

type SafeShowBuilderState = {
  editingShowId: number | null;
  existingFullShowName: string;
  tracks: TrackInput[];
  draftTrack: DraftTrack;
  showTitle: string;
  showDescription: string;
  status: ShowInput["status"];
  scheduledAt: string;
  fullShowDuration?: number;
  audioAuthorized: boolean;
  metadataConfirmed: boolean;
  explicitContentConfirmed: boolean;
  containsExplicitContent: boolean;
  librarySearch: string;
  libraryKind: string;
  libraryVisibility: string;
};

const emptyTrack: DraftTrack = {
  title: "",
  artist: "",
  album: "",
  length: "",
  details: "",
  fileName: "",
  fileUrl: "",
};

const audioAccept = "audio/*,.mp3,.m4a,.wav,.aiff,.aif,.flac,.ogg,.webm";

const secondsToInput = (seconds?: number) => (seconds && seconds > 0 ? String(Math.round(seconds)) : "");

const sanitizeTrackForStorage = (track: TrackInput): TrackInput => ({
  ...track,
  fileUrl: "",
});

const sanitizeDraftTrackForStorage = (track: DraftTrack): DraftTrack => ({
  ...track,
  fileUrl: "",
});

const inferMetadataFromFilename = (fileName: string) => {
  const baseName = fileName.replace(/\.[^/.]+$/, "").replace(/[_]+/g, " ").trim();
  const [artist, ...titleParts] = baseName.split(/\s+-\s+/);

  if (titleParts.length > 0) {
    return {
      title: titleParts.join(" - ").trim(),
      artist: artist.trim(),
    };
  }

  return { title: baseName, artist: "" };
};

const readAudioDuration = (file: File) => {
  return new Promise<number | undefined>((resolve) => {
    const audio = document.createElement("audio");
    const objectUrl = URL.createObjectURL(file);

    audio.preload = "metadata";
    audio.src = objectUrl;
    audio.onloadedmetadata = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(Number.isFinite(audio.duration) ? Math.round(audio.duration) : undefined);
    };
    audio.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(undefined);
    };
  });
};

const CreateShow = () => {
  const { user } = useUser();
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fullShowInputRef = useRef<HTMLInputElement>(null);
  const audioChunks = useRef<Blob[]>([]);
  const librarySelectionHandledRef = useRef("");

  const [editingShowId, setEditingShowId] = useState<number | null>(null);
  const [existingFullShowName, setExistingFullShowName] = useState("");
  const [tracks, setTracks] = useState<TrackInput[]>([]);
  const [libraryTracks, setLibraryTracks] = useState<AudioFileRecord[]>([]);
  const [draftTrack, setDraftTrack] = useState<DraftTrack>(emptyTrack);
  const [trackFile, setTrackFile] = useState<File | null>(null);
  const [fullShowFile, setFullShowFile] = useState<File | null>(null);
  const [fullShowDuration, setFullShowDuration] = useState<number | undefined>();
  const [showTitle, setShowTitle] = useState("");
  const [showDescription, setShowDescription] = useState("");
  const [status, setStatus] = useState<ShowInput["status"]>("draft");
  const [scheduledAt, setScheduledAt] = useState("");
  const [message, setMessage] = useState("");
  const [isUploadingTrack, setIsUploadingTrack] = useState(false);
  const [isSavingShow, setIsSavingShow] = useState(false);
  const [expandedTrackId, setExpandedTrackId] = useState<string | null>(null);
  const [libraryStatus, setLibraryStatus] = useState("");
  const [librarySearch, setLibrarySearch] = useState("");
  const [libraryKind, setLibraryKind] = useState("all");
  const [libraryVisibility, setLibraryVisibility] = useState("shared");
  const [isRecording, setIsRecording] = useState(false);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [mediaRecorder, setMediaRecorder] = useState<MediaRecorder | null>(null);
  const [recordedAudioURL, setRecordedAudioURL] = useState("");
  const [audioAuthorized, setAudioAuthorized] = useState(false);
  const [metadataConfirmed, setMetadataConfirmed] = useState(false);
  const [explicitContentConfirmed, setExplicitContentConfirmed] = useState(false);
  const [containsExplicitContent, setContainsExplicitContent] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadFailed, setUploadFailed] = useState(false);
  const [showTimeline, setShowTimeline] = useState<PlaylistRecord["timeline_events"]>([]);

  const safeBuilderState = useMemo<SafeShowBuilderState>(
    () => ({
      editingShowId,
      existingFullShowName,
      tracks: tracks.map(sanitizeTrackForStorage),
      draftTrack: sanitizeDraftTrackForStorage(draftTrack),
      showTitle,
      showDescription,
      status,
      scheduledAt,
      fullShowDuration,
      audioAuthorized,
      metadataConfirmed,
      explicitContentConfirmed,
      containsExplicitContent,
      librarySearch,
      libraryKind,
      libraryVisibility,
    }),
    [
      editingShowId,
      existingFullShowName,
      tracks,
      draftTrack,
      showTitle,
      showDescription,
      status,
      scheduledAt,
      fullShowDuration,
      audioAuthorized,
      metadataConfirmed,
      explicitContentConfirmed,
      containsExplicitContent,
      librarySearch,
      libraryKind,
      libraryVisibility,
    ],
  );

  useEffect(() => {
    if (!audioBlob) return;

    const url = URL.createObjectURL(audioBlob);
    setRecordedAudioURL(url);

    return () => URL.revokeObjectURL(url);
  }, [audioBlob]);

  useEffect(() => {
    loadLibraryTracks();
  }, []);

  useEffect(() => {
    if (!router.isReady || !user) return;
    if (router.query.showId) return;
    if (showTitle || showDescription || tracks.length > 0) return;

    const saved = safeStorage.get<SafeShowBuilderState | null>("create-show:draft", null);
    if (!saved) return;

    setEditingShowId(saved.editingShowId || null);
    setExistingFullShowName(saved.existingFullShowName || "");
    setTracks((saved.tracks || []).map(sanitizeTrackForStorage));
    setDraftTrack(saved.draftTrack ? sanitizeDraftTrackForStorage(saved.draftTrack) : emptyTrack);
    setShowTitle(saved.showTitle || "");
    setShowDescription(saved.showDescription || "");
    setStatus(saved.status || "draft");
    setScheduledAt(saved.scheduledAt || "");
    setFullShowDuration(saved.fullShowDuration);
    setAudioAuthorized(Boolean(saved.audioAuthorized));
    setMetadataConfirmed(Boolean(saved.metadataConfirmed));
    setExplicitContentConfirmed(Boolean(saved.explicitContentConfirmed));
    setContainsExplicitContent(Boolean(saved.containsExplicitContent));
    setLibrarySearch(saved.librarySearch || "");
    setLibraryKind(saved.libraryKind || "all");
    setLibraryVisibility(saved.libraryVisibility || "shared");
    setMessage("Recovered your in-progress show from this browser.");
  }, [router.isReady, router.query.showId, user, showTitle, showDescription, tracks.length]);

  useEffect(() => {
    if (!user) return;
    safeStorage.set("create-show:draft", safeBuilderState);
  }, [safeBuilderState, user]);

  const totalTracks = tracks.length;
  const readyTracks = tracks.filter((track) => track.title && track.artist).length;
  const hostName = user?.hostName || "";
  const lineupDurationSeconds = tracks.reduce((total, track) => total + (Number(track.length) || 0), 0);
  const hasFullShowAudio = Boolean(fullShowFile || existingFullShowName);
  const hasLineupAudio = tracks.length > 0 && tracks.every((track) => Boolean(track.audioFileId || track.fileUrl || track.fileName));
  const missingDurationCount = tracks.filter((track) => (Number(track.length) || 0) <= 0).length;
  const missingMetadataCount = tracks.filter((track) => !track.title.trim() || !track.artist.trim()).length;
  const expectedDurationSeconds = fullShowDuration || lineupDurationSeconds;
  const durationWarning = hasFullShowAudio && tracks.length > 0 && fullShowDuration && lineupDurationSeconds > 0 && Math.abs(fullShowDuration - lineupDurationSeconds) > 60;
  const submissionReady = Boolean(
    showTitle.trim() &&
    showDescription.trim() &&
    hostName &&
    (hasFullShowAudio || hasLineupAudio) &&
    expectedDurationSeconds > 0 &&
    missingDurationCount === 0 &&
    missingMetadataCount === 0 &&
    audioAuthorized &&
    metadataConfirmed &&
    explicitContentConfirmed,
  );

  const checklistItems = useMemo(
    () => [
      {
        label: "Show title",
        status: showTitle.trim() ? "complete" : "missing",
        detail: showTitle.trim() ? "Named and ready." : "Add a clear title for the admin queue and public schedule.",
      },
      {
        label: "Show notes",
        status: showDescription.trim() ? "complete" : "missing",
        detail: showDescription.trim() ? "Description is saved with the show." : "Describe the theme, guest, or musical direction.",
      },
      {
        label: "Host",
        status: hostName ? "complete" : "missing",
        detail: hostName ? hostName : "Sign in with a host profile.",
      },
      {
        label: "Playable audio",
        status: hasFullShowAudio || hasLineupAudio ? "complete" : "missing",
        detail: hasFullShowAudio ? "Complete-show audio is attached." : hasLineupAudio ? "Every lineup item has audio." : "Upload a complete show or attach/select audio for the lineup.",
      },
      {
        label: "Audio duration",
        status: expectedDurationSeconds > 0 && missingDurationCount === 0 ? "complete" : "missing",
        detail: missingDurationCount > 0 ? `${missingDurationCount} lineup item(s) need a duration.` : expectedDurationSeconds > 0 ? `Expected length: ${formatAudioDuration(Math.round(expectedDurationSeconds))}.` : "Add audio with a readable duration.",
      },
      {
        label: "Duration check",
        status: durationWarning ? "warning" : "complete",
        detail: durationWarning ? "Full-show length and lineup total differ by more than a minute. This is allowed, but review it before submitting." : "No duration mismatch warning.",
      },
      {
        label: "Required metadata",
        status: missingMetadataCount === 0 && (tracks.length > 0 || hasFullShowAudio) ? "complete" : "missing",
        detail: missingMetadataCount > 0 ? `${missingMetadataCount} lineup item(s) need title and artist/speaker.` : "Lineup metadata is usable for review.",
      },
      {
        label: "Permissions",
        status: audioAuthorized && metadataConfirmed && explicitContentConfirmed ? "complete" : "missing",
        detail: "Confirm audio rights, accurate metadata, and explicit-content status before submitting.",
      },
      {
        label: "Submit readiness",
        status: submissionReady ? "complete" : "missing",
        detail: submissionReady ? "Ready to submit for station review." : "Save a draft any time; finish missing items before submitting.",
      },
    ],
    [
      audioAuthorized,
      durationWarning,
      expectedDurationSeconds,
      explicitContentConfirmed,
      hasFullShowAudio,
      hasLineupAudio,
      hostName,
      metadataConfirmed,
      missingDurationCount,
      missingMetadataCount,
      showDescription,
      showTitle,
      submissionReady,
      tracks.length,
    ],
  );

  const showPayload: ShowInput = useMemo(
    () => ({
      title: showTitle,
      description: showDescription,
      hostName,
      status,
      scheduledAt,
      fullShowFile,
      fullShowDuration,
      audioAuthorized,
      metadataConfirmed,
      explicitContentConfirmed,
      containsExplicitContent,
      tracks,
    }),
    [showTitle, showDescription, hostName, status, scheduledAt, fullShowFile, fullShowDuration, audioAuthorized, metadataConfirmed, explicitContentConfirmed, containsExplicitContent, tracks],
  );

  const backendPreview = useMemo(
    () => ({
      playlist: {
        name: showTitle,
        description: showDescription,
        host_name: hostName,
        status,
        scheduled_at: scheduledAt,
        full_show_file: fullShowFile?.name,
        songs: tracks.map((track) => ({
          name: track.title,
          artist: track.artist,
          album: track.album || track.details || "Single",
          duration: track.length || "0",
          file_url: track.fileUrl,
          file_name: track.fileName,
          audio_file_id: track.audioFileId,
        })),
      },
    }),
    [showTitle, showDescription, hostName, status, scheduledAt, fullShowFile, tracks],
  );

  const filteredLibraryTracks = useMemo(() => {
    const search = librarySearch.trim().toLowerCase();

    return libraryTracks
      .filter((audioFile) => {
        if (libraryKind !== "all" && audioFile.kind !== libraryKind) return false;
        if (libraryVisibility !== "all" && audioFile.visibility !== libraryVisibility) return false;
        if (!search) return true;

        return [audioFile.title, audioFile.name, audioFile.artist, audioFile.album, audioFile.genre]
          .filter(Boolean)
          .some((value) => value?.toLowerCase().includes(search));
      })
      .sort((a, b) => {
        const artistCompare = (a.artist || "").localeCompare(b.artist || "");
        if (artistCompare !== 0) return artistCompare;
        return (a.title || a.name || "").localeCompare(b.title || b.name || "");
      });
  }, [libraryTracks, libraryKind, librarySearch, libraryVisibility]);

  const loadLibraryTracks = async () => {
    setLibraryStatus("Loading station library...");

    try {
      const audioFiles = await api.listAudioFiles();
      setLibraryTracks(audioFiles);
      setLibraryStatus("");
    } catch (error) {
      setLibraryStatus(
        error instanceof Error && error.message === "Not Authorized"
          ? "Sign in with a real Rails account, not demo mode, to browse and upload station library audio."
          : "The Rails backend is not reachable. Make sure it is running on port 3001.",
      );
    }
  };

  const hydrateShow = useCallback((show: PlaylistRecord) => {
    setEditingShowId(show.id);
    setShowTitle(show.name || "");
    setShowDescription(show.description || "");
    setStatus(["draft", "submitted", "ready", "scheduled"].includes(show.status) ? (show.status as ShowInput["status"]) : "draft");
    setScheduledAt(show.scheduled_at ? show.scheduled_at.slice(0, 16) : "");
    setFullShowFile(null);
    setFullShowDuration(show.full_show_audio_file?.duration);
    setExistingFullShowName(show.full_show_audio_file?.name || "");
    setAudioAuthorized(Boolean(show.audio_authorized));
    setMetadataConfirmed(Boolean(show.metadata_confirmed));
    setExplicitContentConfirmed(Boolean(show.explicit_content_confirmed));
    setContainsExplicitContent(Boolean(show.contains_explicit_content));
    setShowTimeline(show.timeline_events || []);
    setTracks(
      [...show.songs]
        .sort((a, b) => (a.position || 0) - (b.position || 0))
        .map((song) => ({
          id: String(song.id || crypto.randomUUID()),
          audioFileId: song.audio_file_id,
          title: song.name || "",
          artist: song.artist || "",
          album: song.album || "",
          length: song.duration ? String(song.duration) : secondsToInput(song.audio_file?.duration),
          fileName: song.file_name || song.audio_file?.name,
          fileUrl: song.audio_file?.url || song.file_url,
          kind: song.audio_file_id ? "upload" : "metadata",
        })),
    );
  }, []);

  const loadShowDraft = useCallback(
    async (showId: number) => {
      setMessage("Loading saved show draft...");

      try {
        const show = await api.getShow(showId);
        hydrateShow(show);
        setMessage(show.status === "draft" ? "Draft loaded. Make your changes, then save again." : "Show loaded. Submitted shows can be reviewed here, but changes should stay in draft flow.");
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Could not load this show.");
      }
    },
    [hydrateShow],
  );

  useEffect(() => {
    if (!router.isReady) return;

    const showId = Number(router.query.showId);
    if (!showId || showId === editingShowId) return;

    loadShowDraft(showId);
  }, [router.isReady, router.query.showId, editingShowId, loadShowDraft]);

  const handleDraftChange = (field: keyof DraftTrack, value: string) => {
    setDraftTrack((current) => ({ ...current, [field]: value }));
  };

  const openTrackPicker = () => {
    if (fileInputRef.current) fileInputRef.current.value = "";
    fileInputRef.current?.click();
  };

  const openFullShowPicker = () => {
    if (fullShowInputRef.current) fullShowInputRef.current.value = "";
    fullShowInputRef.current?.click();
  };

  const handleFileChange = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    const validationMessage = validateAudioFile(file);
    if (validationMessage) {
      setMessage(validationMessage);
      return;
    }

    setTrackFile(file);
    const inferred = inferMetadataFromFilename(file.name);
    const duration = await readAudioDuration(file);
    if (!duration) {
      setMessage("We could not read this audio file. It may be damaged or use an unsupported codec. Re-export it as MP3 or WAV and try again.");
      return;
    }

    setDraftTrack((current) => ({
      ...current,
      title: current.title || inferred.title,
      artist: current.artist || inferred.artist,
      length: current.length || secondsToInput(duration),
      fileName: file.name,
      fileUrl: URL.createObjectURL(file),
    }));
  };

  const handleFullShowFileChange = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    const validationMessage = validateAudioFile(file);
    if (validationMessage) {
      setMessage(validationMessage);
      return;
    }

    const duration = await readAudioDuration(file);
    if (!duration) {
      setMessage("We could not read the length of that audio file. Try exporting it as MP3 or WAV.");
      return;
    }
    setFullShowFile(file);
    setFullShowDuration(duration);
    setExistingFullShowName("");
    setMessage(`Full show ready: ${file.name} · ${formatFileSize(file.size)} · ${secondsToInput(duration)}`);
  };

  const startRecording = async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream);
    setMediaRecorder(recorder);
    audioChunks.current = [];
    recorder.start();
    setIsRecording(true);

    recorder.ondataavailable = (event) => {
      audioChunks.current.push(event.data);
    };

    recorder.onstop = () => {
      const blob = new Blob(audioChunks.current, { type: "audio/webm" });
      setAudioBlob(blob);
      stream.getTracks().forEach((track) => track.stop());
      setIsRecording(false);
    };
  };

  const stopRecording = () => {
    mediaRecorder?.stop();
  };

  const addTrack = async () => {
    if (!draftTrack.title.trim() || !draftTrack.artist.trim()) {
      setMessage("Track title and artist are required.");
      return;
    }

    const kind: TrackInput["kind"] = audioBlob ? "recording" : trackFile ? "upload" : "metadata";
    let audioFile: AudioFileRecord | null = null;
    let fileUrl = recordedAudioURL || draftTrack.fileUrl;
    let fileName = draftTrack.fileName || (audioBlob ? `${draftTrack.title}.webm` : undefined);

    if (trackFile || audioBlob) {
      setIsUploadingTrack(true);
      setUploadFailed(false);
      setUploadProgress(0);
      setMessage("Uploading audio...");

      try {
        const uploadFile = trackFile || new File([audioBlob as Blob], `${draftTrack.title || "host-break"}.webm`, { type: "audio/webm" });
        const duration = Number(draftTrack.length) || (await readAudioDuration(uploadFile)) || undefined;
        audioFile = await api.uploadAudioFile({
          title: draftTrack.title,
          artist: draftTrack.artist,
          album: draftTrack.album,
          duration,
          notes: draftTrack.details,
          kind: audioBlob ? "host_break" : "track",
          visibility: "shared",
          file: uploadFile,
        }, setUploadProgress);
        fileUrl = audioFile.url;
        fileName = audioFile.name;
        if (!draftTrack.length && audioFile.duration) {
          setDraftTrack((current) => ({ ...current, length: secondsToInput(audioFile?.duration) }));
        }
        setLibraryTracks((current) => [audioFile as AudioFileRecord, ...current]);
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Audio upload failed.");
        setUploadFailed(true);
        setIsUploadingTrack(false);
        return;
      } finally {
        setIsUploadingTrack(false);
        setUploadProgress(null);
      }
    }

    setTracks((current) => [
      ...current,
      {
        id: crypto.randomUUID(),
        audioFileId: audioFile?.id,
        title: draftTrack.title,
        artist: draftTrack.artist,
        album: draftTrack.album,
        length: draftTrack.length || secondsToInput(audioFile?.duration),
        details: draftTrack.details,
        fileName,
        fileUrl,
        kind,
      },
    ]);
    setDraftTrack(emptyTrack);
    setTrackFile(null);
    setUploadFailed(false);
    setAudioBlob(null);
    setRecordedAudioURL("");
    setMessage("");
  };

  const addLibraryTrack = (audioFile: AudioFileRecord) => {
    setTracks((current) => [...current, audioFileToTrack(audioFile)]);
    setMessage(`${audioFile.title || audioFile.name} added to the lineup.`);
  };

  useEffect(() => {
    if (!router.isReady || libraryTracks.length === 0) return;

    const audioFileId = Number(router.query.audioFileId);
    const requestedShowId = Number(router.query.showId);
    if (!audioFileId || (requestedShowId && editingShowId !== requestedShowId)) return;

    const selectionKey = `${requestedShowId || "new"}:${audioFileId}`;
    if (librarySelectionHandledRef.current === selectionKey) return;

    const audioFile = libraryTracks.find((item) => item.id === audioFileId);
    if (!audioFile) {
      setMessage("That library item is no longer available.");
      return;
    }

    librarySelectionHandledRef.current = selectionKey;
    setTracks((current) => [...current, audioFileToTrack(audioFile)]);
    setMessage(`${audioFile.title || audioFile.name} added to the lineup.`);
    const query = requestedShowId ? { showId: requestedShowId } : {};
    router.replace({ pathname: "/CreateShow", query }, undefined, { shallow: true });
  }, [editingShowId, libraryTracks, router]);

  const removeTrack = (id: string) => {
    setTracks((current) => current.filter((track) => track.id !== id));
  };

  const moveTrack = (id: string, direction: "up" | "down") => {
    setTracks((current) => {
      const index = current.findIndex((track) => track.id === id);
      if (index === -1) return current;

      const nextIndex = direction === "up" ? index - 1 : index + 1;
      if (nextIndex < 0 || nextIndex >= current.length) return current;

      const nextTracks = [...current];
      [nextTracks[index], nextTracks[nextIndex]] = [nextTracks[nextIndex], nextTracks[index]];
      return nextTracks;
    });
  };

  const updateLineupTrack = (id: string, updates: Partial<TrackInput>) => {
    setTracks((current) => current.map((track) => (track.id === id ? { ...track, ...updates } : track)));
  };

  const saveLineupTrackToLibrary = async (track: TrackInput) => {
    if (!track.audioFileId) return;

    setMessage("Updating library metadata from lineup...");

    try {
      const updatedAudioFile = await api.updateAudioFileMetadata(track.audioFileId, {
        title: track.title,
        artist: track.artist,
        album: track.album,
        duration: Number(track.length) || 0,
        notes: track.details,
      });

      setLibraryTracks((current) => current.map((audioFile) => (audioFile.id === track.audioFileId ? updatedAudioFile : audioFile)));
      setMessage("Library metadata updated from lineup.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not update library metadata.");
    }
  };

  const saveShow = async (nextStatus: ShowInput["status"] = "draft") => {
    if (!showTitle.trim()) {
      setMessage("Show title is required.");
      return;
    }

    if (tracks.length === 0 && !fullShowFile && !existingFullShowName) {
      setMessage("Add at least one track, voice segment, or full-show upload before saving.");
      return;
    }

    if (nextStatus === "submitted" && (!audioAuthorized || !metadataConfirmed || !explicitContentConfirmed)) {
      setMessage("Complete the three host confirmations before submitting. You can still save this as a draft.");
      return;
    }

    setIsSavingShow(true);
    setUploadProgress(fullShowFile ? 0 : null);
    const isEditing = Boolean(editingShowId);
    setMessage(nextStatus === "submitted" ? "Submitting show to Rails..." : isEditing ? "Updating show draft in Rails..." : "Saving show draft to Rails...");

    try {
      const savedShow = editingShowId
        ? await api.updateShow(editingShowId, { ...showPayload, status: nextStatus }, setUploadProgress)
        : await api.createShow({ ...showPayload, status: nextStatus }, setUploadProgress);
      hydrateShow(savedShow);
      if (!editingShowId) {
        router.replace(`/CreateShow?showId=${savedShow.id}`, undefined, { shallow: true });
      }
      setStatus(nextStatus);
      safeStorage.remove("create-show:draft");
      setMessage(nextStatus === "submitted" ? "Show submitted for station review. You can track it from Host Profile." : "Show draft saved to Rails. You can find it under Host Profile > My Shows.");
    } catch (error) {
      safeStorage.set("create-show:draft", { ...safeBuilderState, status: nextStatus });
      setMessage(error instanceof Error ? `${error.message} Draft saved locally.` : "Show save failed. Draft saved locally.");
    } finally {
      setIsSavingShow(false);
      setUploadProgress(null);
    }
  };

  return (
    <main className="min-h-screen bg-ink text-white">
      <Header title="Create Show" />
      <section className="mx-auto grid w-full max-w-7xl gap-6 px-4 py-10 sm:px-6 lg:grid-cols-[1.1fr_0.9fr]">
        {!user ? (
          <div className="rounded-xl border border-signal/40 bg-signal/30 p-6 lg:col-span-2">
            <p className="text-sm font-semibold uppercase tracking-[0.3em] text-signal">Host Access Required</p>
            <h1 className="mt-3 text-3xl font-semibold">Sign in before building a show.</h1>
            <p className="mt-3 max-w-2xl text-paper/70">Shows, uploads, drafts, and stream packages are now tied to Rails accounts.</p>
          </div>
        ) : (
        <>
        <div>
          <p className="hf-kicker">Human Frequency studio</p>
          <h1 className="mt-3 text-5xl">{editingShowId ? "Tune your saved show." : "Build something worth hearing."}</h1>
          <p className="mt-3 max-w-2xl text-paper/70">
            Start with the show title and notes. Then upload one complete show file, build the show from songs and host breaks, or do both.
          </p>

          <section className="mt-8 grid gap-3 sm:grid-cols-3">
            {[
              ["1", "Show Info", "Name the show and describe the vibe."],
              ["2", "Audio", "Upload a full show or add songs and breaks."],
              ["3", "Lineup", "Review the final order before saving."],
            ].map(([step, title, copy]) => (
              <div key={step} className="rounded-xl border border-white/10 bg-ink-soft p-4">
                <p className="text-xs font-semibold uppercase tracking-[0.25em] text-signal">Step {step}</p>
                <h2 className="mt-2 text-lg font-semibold">{title}</h2>
                <p className="mt-1 text-sm text-paper/50">{copy}</p>
              </div>
            ))}
          </section>

          <section className="mt-8 rounded-xl border border-white/10 bg-ink-soft p-5">
            <div className="mb-5">
              <p className="text-xs font-semibold uppercase tracking-[0.25em] text-signal">Step 1</p>
              <h2 className="mt-2 text-xl font-semibold">Show Info</h2>
              <p className="mt-1 text-sm text-paper/50">These details identify the show in your library and in the station schedule.</p>
            </div>
            <div className="mt-5 grid gap-4 md:grid-cols-2">
              <label className="block text-sm font-medium text-paper/80" htmlFor="hostName">
                Host
                <input id="hostName" value={hostName} disabled className="mt-2 w-full rounded-xl border border-paper/15 bg-ink px-3 py-3 text-paper/50" />
              </label>
              <label className="block text-sm font-medium text-paper/80" htmlFor="showTitle">
                Show Title
                <input id="showTitle" value={showTitle} onChange={(e) => setShowTitle(e.target.value)} className="mt-2 w-full rounded-xl border border-paper/15 bg-ink px-3 py-3 text-white outline-none focus:border-signal" />
              </label>
              <div className="rounded-xl border border-white/10 bg-ink p-4 text-sm text-paper/70">
                <p className="font-semibold text-white">You focus on the show.</p>
                <p className="mt-1">Save a draft while you work, then submit it. The station team handles approval and airtime.</p>
              </div>
              <label className="block text-sm font-medium text-paper/80 md:col-span-2" htmlFor="showDescription">
                Show Notes
                <textarea id="showDescription" value={showDescription} onChange={(e) => setShowDescription(e.target.value)} rows={4} className="mt-2 w-full rounded-xl border border-paper/15 bg-ink px-3 py-3 text-white outline-none focus:border-signal" />
              </label>
              <div className="md:col-span-2">
                <p className="text-sm font-medium text-paper/80">Option A: Upload Complete Show</p>
                <div className="mt-2 flex flex-col gap-3 rounded-xl border border-paper/15 bg-ink p-4 sm:flex-row sm:items-center sm:justify-between">
                  <span className="text-sm text-paper/70">{fullShowFile ? `${fullShowFile.name} · ${formatFileSize(fullShowFile.size)} · ${secondsToInput(fullShowDuration)}` : existingFullShowName ? `Current full show: ${existingFullShowName}` : "Use this when the show is already mixed into one audio file."}</span>
                  <input ref={fullShowInputRef} type="file" accept={audioAccept} className="hidden" onChange={(e) => handleFullShowFileChange(e.target.files)} />
                  <button type="button" onClick={openFullShowPicker} className="rounded-xl border border-white/15 px-4 py-3 font-semibold text-white hover:border-signal">
                    Select Full Show
                  </button>
                </div>
              </div>
            </div>
          </section>

          <section className="mt-6 rounded-xl border border-white/10 bg-ink-soft p-5">
            <div className="mb-5">
              <p className="text-xs font-semibold uppercase tracking-[0.25em] text-signal">Step 2</p>
              <h2 className="mt-2 text-xl font-semibold">Option B: Add Songs and Host Breaks</h2>
              <p className="mt-1 text-sm text-paper/50">Add a new song, a station ID, an intro, an interview clip, or a recorded voice break to the show lineup.</p>
            </div>
            <div className="mt-5 grid gap-4 md:grid-cols-2">
              {[
                ["title", "Song or Segment Title"],
                ["artist", "Artist, Band, or Speaker"],
                ["album", "Album, Project, or Segment Type"],
                ["length", "Length"],
              ].map(([field, label]) => (
                <label key={field} className="block text-sm font-medium text-paper/80" htmlFor={field}>
                  {label}
                  <input id={field} value={draftTrack[field as keyof DraftTrack] || ""} onChange={(e) => handleDraftChange(field as keyof DraftTrack, e.target.value)} className="mt-2 w-full rounded-xl border border-paper/15 bg-ink px-3 py-3 text-white outline-none focus:border-signal" />
                </label>
              ))}
              <label className="block text-sm font-medium text-paper/80 md:col-span-2" htmlFor="details">
                Notes
                <textarea id="details" value={draftTrack.details} onChange={(e) => handleDraftChange("details", e.target.value)} rows={3} className="mt-2 w-full rounded-xl border border-paper/15 bg-ink px-3 py-3 text-white outline-none focus:border-signal" />
              </label>
            </div>

            <div className="mt-5 grid gap-3 sm:grid-cols-3">
              <input ref={fileInputRef} type="file" accept={audioAccept} className="hidden" onChange={(e) => handleFileChange(e.target.files)} />
              <button type="button" onClick={openTrackPicker} className="rounded-xl border border-white/15 px-4 py-3 font-semibold text-white hover:border-signal">
                {trackFile ? trackFile.name : "Attach Audio"}
              </button>
              <button type="button" onClick={isRecording ? stopRecording : startRecording} className="rounded-xl border border-white/15 px-4 py-3 font-semibold text-white hover:border-red-300">
                {isRecording ? "Stop Recording" : "Record Break"}
              </button>
              <button type="button" onClick={addTrack} disabled={isUploadingTrack} className="rounded-xl bg-signal px-4 py-3 font-semibold text-ink hover:bg-[#ff7658] disabled:cursor-wait disabled:opacity-70">
                {isUploadingTrack ? `Uploading ${uploadProgress || 0}%` : uploadFailed ? "Retry Upload" : "Add to Lineup"}
              </button>
            </div>

            {recordedAudioURL && <audio controls src={recordedAudioURL} className="mt-4 w-full" />}
          </section>
        </div>

        <aside className="space-y-6">
          <section className="rounded-xl border border-white/10 bg-ink-soft p-5">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="text-sm text-paper/50">Lineup Items</p>
                <p className="mt-1 text-3xl font-semibold">{totalTracks}</p>
              </div>
              <div>
                <p className="text-sm text-paper/50">Named Items</p>
                <p className="mt-1 text-3xl font-semibold">{readyTracks}</p>
              </div>
            </div>
            {message && <p className="mt-5 rounded-xl border border-signal/40 bg-signal/10 p-3 text-sm text-[#ffd5c9]">{message}</p>}
            {uploadProgress !== null && (
              <div className="mt-5">
                <div className="flex justify-between text-xs text-paper/70"><span>Uploading audio</span><span>{uploadProgress}%</span></div>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-paper/10"><div className="h-full bg-signal transition-all" style={{ width: `${uploadProgress}%` }} /></div>
              </div>
            )}
            <div className="mt-5 rounded-xl border border-white/10 bg-ink p-4">
              <h2 className="font-semibold">Show checklist</h2>
              <p className="mt-1 text-sm text-paper/50">This updates as you build. Warnings are review notes; missing items block submission.</p>
              <div className="mt-4 space-y-2">
                {checklistItems.map((item) => (
                  <div key={item.label} className="rounded-xl border border-white/10 bg-ink-soft p-3">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="font-semibold text-white">{item.label}</p>
                        <p className="mt-1 text-xs text-paper/55">{item.detail}</p>
                      </div>
                      <span className={`shrink-0 rounded-full px-2 py-1 text-xs font-semibold ${
                        item.status === "complete" ? "bg-emerald-400/15 text-emerald-200" : item.status === "warning" ? "bg-signal/15 text-[#ffd5c9]" : "bg-red-400/15 text-red-200"
                      }`}>
                        {item.status}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            {showTimeline && showTimeline.length > 0 && (
              <details className="mt-5 rounded-xl border border-white/10 bg-ink p-4">
                <summary className="cursor-pointer font-semibold">Show Timeline</summary>
                <div className="mt-4 space-y-3">
                  {showTimeline.slice().reverse().map((event) => (
                    <div key={event.id} className="rounded-xl border border-white/10 bg-ink-soft p-3 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-semibold text-white">{event.event_type.replace(/_/g, " ")}</p>
                        <p className="text-xs text-paper/45">{event.occurred_at ? new Date(event.occurred_at).toLocaleString() : "No timestamp"}</p>
                      </div>
                      {event.message && <p className="mt-1 text-paper/60">{event.message}</p>}
                      {event.actor_name && <p className="mt-1 text-xs text-paper/40">By {event.actor_name}</p>}
                    </div>
                  ))}
                </div>
              </details>
            )}
            <div className="mt-5 rounded-xl border border-white/10 bg-ink p-4">
              <h2 className="font-semibold">Ready to submit?</h2>
              <p className="mt-1 text-sm text-paper/50">Confirm these when the lineup and audio are final.</p>
              <div className="mt-4 space-y-3 text-sm">
                <label className="flex items-start gap-3"><input type="checkbox" checked={audioAuthorized} onChange={(event) => setAudioAuthorized(event.target.checked)} className="mt-1 h-4 w-4 accent-signal" /><span>I have permission to provide this audio for station playback.</span></label>
                <label className="flex items-start gap-3"><input type="checkbox" checked={metadataConfirmed} onChange={(event) => setMetadataConfirmed(event.target.checked)} className="mt-1 h-4 w-4 accent-signal" /><span>The artist, title, and lineup information are accurate.</span></label>
                <fieldset className="rounded-xl border border-white/10 p-3">
                  <legend className="px-1 font-medium">Does this show contain explicit content?</legend>
                  <div className="mt-2 flex gap-5">
                    <label className="flex items-center gap-2"><input type="radio" name="explicit-content" checked={!containsExplicitContent} onChange={() => setContainsExplicitContent(false)} className="accent-signal" />No</label>
                    <label className="flex items-center gap-2"><input type="radio" name="explicit-content" checked={containsExplicitContent} onChange={() => setContainsExplicitContent(true)} className="accent-signal" />Yes</label>
                  </div>
                </fieldset>
                <label className="flex items-start gap-3"><input type="checkbox" checked={explicitContentConfirmed} onChange={(event) => setExplicitContentConfirmed(event.target.checked)} className="mt-1 h-4 w-4 accent-signal" /><span>I reviewed the full show and the explicit-content answer above is accurate.</span></label>
              </div>
              <p className="mt-3 text-xs leading-5 text-paper/35">These confirmations support station review. They do not replace the station’s broadcast licensing responsibilities.</p>
            </div>
            <button type="button" onClick={() => saveShow("draft")} disabled={isSavingShow} className="mt-5 w-full rounded-xl bg-signal px-4 py-3 font-semibold text-ink hover:bg-[#ff7658] disabled:cursor-wait disabled:opacity-70">
              {isSavingShow ? "Saving" : "Save Draft"}
            </button>
            <button type="button" onClick={() => saveShow("submitted")} disabled={isSavingShow} className="mt-3 w-full rounded-xl border border-signal px-4 py-3 font-semibold text-[#ffd5c9] hover:bg-signal hover:text-ink disabled:cursor-wait disabled:opacity-70">
              Submit Show
            </button>
          </section>

          <section className="rounded-xl border border-white/10 bg-ink-soft">
            <div className="flex items-center justify-between border-b border-white/10 p-5">
              <div>
                <h2 className="text-xl font-semibold">Quick Library Picks</h2>
                <p className="mt-1 text-sm text-paper/50">Search the shared crates without leaving your show.</p>
              </div>
              <Link href="/Library" className="rounded-xl border border-signal/40 px-3 py-2 text-sm font-semibold text-[#ffd5c9] hover:bg-signal hover:text-ink">Open Full Library</Link>
            </div>
            <div className="grid gap-3 border-b border-white/10 p-5">
              <input
                value={librarySearch}
                onChange={(e) => setLibrarySearch(e.target.value)}
                placeholder="Search title, artist, album, or genre"
                className="w-full rounded-xl border border-paper/15 bg-ink px-3 py-3 text-sm text-white outline-none focus:border-signal"
              />
              <div className="grid gap-3 sm:grid-cols-2">
                <select
                  value={libraryKind}
                  onChange={(e) => setLibraryKind(e.target.value)}
                  className="rounded-xl border border-paper/15 bg-ink px-3 py-3 text-sm text-white outline-none focus:border-signal"
                >
                  <option value="all">All audio types</option>
                  <option value="track">Tracks</option>
                  <option value="host_break">Host breaks</option>
                  <option value="full_show">Full shows</option>
                </select>
                <select
                  value={libraryVisibility}
                  onChange={(e) => setLibraryVisibility(e.target.value)}
                  className="rounded-xl border border-paper/15 bg-ink px-3 py-3 text-sm text-white outline-none focus:border-signal"
                >
                  <option value="shared">Shared station library</option>
                  <option value="all">Shared and my private audio</option>
                  <option value="private">My private uploads</option>
                  <option value="pending_review">Pending review</option>
                </select>
              </div>
            </div>
            {libraryStatus && <p className="p-5 text-sm text-[#ffd5c9]">{libraryStatus}</p>}
            {!libraryStatus && libraryTracks.length === 0 && <p className="p-5 text-sm text-paper/50">No library tracks yet.</p>}
            {!libraryStatus && libraryTracks.length > 0 && filteredLibraryTracks.length === 0 && <p className="p-5 text-sm text-paper/50">No audio matches these filters.</p>}
            <div className="divide-y divide-white/10">
              {filteredLibraryTracks.slice(0, 8).map((audioFile) => (
                <article key={audioFile.id} className="p-4">
                  <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-start">
                    <div className="min-w-0">
                      <h3 className="truncate font-semibold">{audioFile.title || audioFile.name}</h3>
                      <p className="truncate text-sm text-paper/50">{audioFile.artist || "Unknown Artist"}{audioFile.album ? ` · ${audioFile.album}` : ""}</p>
                      <p className="mt-1 text-xs text-paper/35">{audioFile.genre || "Uncategorized"} · {formatAudioDuration(audioFile.duration)} · {audioFile.owner_name || "Station host"}</p>
                    </div>
                    <button type="button" onClick={() => addLibraryTrack(audioFile)} className="rounded-xl bg-signal px-3 py-2 text-sm font-semibold text-ink hover:bg-[#ff7658]">
                      Add
                    </button>
                  </div>
                  <details className="mt-3 rounded-xl border border-white/10 bg-ink p-3">
                    <summary className="cursor-pointer text-sm font-semibold text-[#ffd5c9]">See more and listen</summary>
                    {audioFile.notes && <p className="mt-3 text-sm text-paper/70">{audioFile.notes}</p>}
                    {audioFile.url && <audio controls preload="none" src={audioFile.url} className="mt-3 w-full" />}
                  </details>
                </article>
              ))}
            </div>
            {filteredLibraryTracks.length > 8 && (
              <div className="border-t border-white/10 p-4 text-center">
                <Link href="/Library" className="text-sm font-semibold text-[#ff9a82] hover:text-[#ffd5c9]">See all {filteredLibraryTracks.length} matching library items</Link>
              </div>
            )}
          </section>

          <section className="rounded-xl border border-white/10 bg-ink-soft">
            <div className="border-b border-white/10 p-5">
              <p className="text-xs font-semibold uppercase tracking-[0.25em] text-signal">Step 3</p>
              <h2 className="mt-2 text-xl font-semibold">Show Lineup</h2>
              <p className="mt-1 text-sm text-paper/50">This is the order the show will be saved in.</p>
            </div>
            <div className="divide-y divide-white/10">
              {tracks.length === 0 ? (
                <p className="p-5 text-sm text-paper/50">No songs or breaks added yet.</p>
              ) : (
                tracks.map((track, index) => (
                  <article key={track.id} className="p-5">
                    <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                      <button
                        type="button"
                        onClick={() => setExpandedTrackId((current) => (current === track.id ? null : track.id))}
                        className="min-w-0 flex-1 text-left"
                      >
                        <p className="text-xs uppercase tracking-[0.2em] text-signal">#{index + 1} {track.kind}</p>
                        <h3 className="mt-1 truncate font-semibold">{track.title}</h3>
                        <p className="truncate text-sm text-paper/50">{track.artist} {track.length && `- ${track.length}`}</p>
                      </button>
                      <div className="grid grid-cols-3 gap-2 sm:flex sm:shrink-0 sm:items-center">
                        <button type="button" onClick={() => moveTrack(track.id, "up")} disabled={index === 0} className="rounded-xl border border-white/15 px-3 py-2 text-sm text-paper/80 hover:border-signal disabled:cursor-not-allowed disabled:opacity-40">
                          Up
                        </button>
                        <button type="button" onClick={() => moveTrack(track.id, "down")} disabled={index === tracks.length - 1} className="rounded-xl border border-white/15 px-3 py-2 text-sm text-paper/80 hover:border-signal disabled:cursor-not-allowed disabled:opacity-40">
                          Down
                        </button>
                        <button type="button" onClick={() => removeTrack(track.id)} className="rounded-xl border border-white/15 px-3 py-2 text-sm text-paper/80 hover:border-red-300">
                          Remove
                        </button>
                      </div>
                    </div>
                    {expandedTrackId === track.id && (
                      <div className="mt-4 rounded-xl border border-white/10 bg-ink p-4">
                        <div className="grid gap-3 text-sm sm:grid-cols-2">
                          {[
                            ["title", "Title"],
                            ["artist", "Artist"],
                            ["album", "Album / Segment"],
                            ["length", "Duration in seconds"],
                          ].map(([field, label]) => (
                            <label key={field} className="block font-medium text-paper/80" htmlFor={`lineup-${track.id}-${field}`}>
                              {label}
                              <input
                                id={`lineup-${track.id}-${field}`}
                                value={track[field as keyof TrackInput] || ""}
                                onChange={(event) => updateLineupTrack(track.id, { [field]: event.target.value })}
                                className="mt-2 w-full rounded-xl border border-paper/15 bg-ink px-3 py-2 text-white outline-none focus:border-signal"
                              />
                            </label>
                          ))}
                          <label className="block font-medium text-paper/80 sm:col-span-2" htmlFor={`lineup-${track.id}-details`}>
                            Notes
                            <textarea
                              id={`lineup-${track.id}-details`}
                              value={track.details || ""}
                              onChange={(event) => updateLineupTrack(track.id, { details: event.target.value })}
                              rows={2}
                              className="mt-2 w-full rounded-xl border border-paper/15 bg-ink px-3 py-2 text-white outline-none focus:border-signal"
                            />
                          </label>
                          <div className="sm:col-span-2">
                            <p className="text-paper/35">Audio File</p>
                            <p className="mt-1 text-paper/80">{track.fileName || "No file attached"}</p>
                          </div>
                        </div>
                        {track.audioFileId && libraryTracks.find((audioFile) => audioFile.id === track.audioFileId)?.owned_by_current_user && (
                          <button
                            type="button"
                            onClick={() => saveLineupTrackToLibrary(track)}
                            className="mt-3 rounded-xl border border-white/15 px-3 py-2 text-sm text-paper/80 hover:border-signal"
                          >
                            Save to Library Metadata
                          </button>
                        )}
                        {track.fileUrl && <audio controls src={track.fileUrl} className="mt-4 w-full" />}
                      </div>
                    )}
                  </article>
                ))
              )}
            </div>
          </section>

          <details className="hidden rounded-xl border border-white/10 bg-ink-soft p-5 lg:block">
            <summary className="cursor-pointer text-xl font-semibold">Developer Preview</summary>
            <pre className="mt-4 max-h-80 overflow-auto rounded-xl bg-ink p-4 text-xs text-paper/70">
              {JSON.stringify(backendPreview, null, 2)}
            </pre>
          </details>
        </aside>
        </>
        )}
      </section>
    </main>
  );
};

export default CreateShow;
