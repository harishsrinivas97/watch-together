import { useRef, useState, useEffect } from 'react';
import {
  Play,
  Pause,
  Volume2,
  VolumeX,
  Maximize,
  Minimize,
  RotateCcw,
  RotateCw,
  PictureInPicture2,
  Subtitles,
  Loader2,
  Film,
  AlertTriangle,
  Copy,
  Check,
  Upload,
  Languages,
  Monitor,
  RefreshCw,
  SlidersHorizontal
} from 'lucide-react';
import { formatTime } from '../utils/api';

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

export default function VideoPlayer({
  videoRef,
  isHost,
  movieMeta,
  isPlaying,
  currentTime,
  duration,
  playbackRate,
  volume = 1,
  muted = false,
  isBuffering,
  peerBuffering,
  pausedForPartner = false,
  onResumeFromBufferWait,
  videoError,
  transcodeStatus = null,
  reactions = [],
  audioTracks = [],
  selectedAudioTrack = 0,
  audioError = '',
  subtitleTracks = [],
  selectedSubtitleTrack = null,
  subtitleUrl = null,
  subtitleLoading = false,
  theaterMode = false,
  isCrossOriginStream = false,
  driftSeconds = 0,
  partnerConnected = false,
  audioDelayMs = 0,
  onChangeAudioDelay,
  onSyncToPartner,
  onPullPartnerToMe,
  onToggleTheaterMode,
  onSelectAudioTrack,
  onSelectEmbeddedSubtitle,
  onUploadSubtitleFile,
  onClearSubtitles,
  onSendReaction,
  onPlayPause,
  onSeek,
  onSkip,
  onRateChange,
  onVolumeChange,
  onToggleMute,
  onLocalTimeUpdate,
  onLoadedMetadata,
  onCanPlay,
  onBufferingChange,
  onVideoError,
  onFileSelect
}) {
  const containerRef = useRef(null);
  const controlsRef = useRef(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);
  const [showAudioMenu, setShowAudioMenu] = useState(false);
  const [showSubMenu, setShowSubMenu] = useState(false);
  const [showLipSyncMenu, setShowLipSyncMenu] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [isSeeking, setIsSeeking] = useState(false);
  const [seekPreviewTime, setSeekPreviewTime] = useState(0);
  const hideTimerRef = useRef(null);

  // Keep latest callbacks in ref so keyboard listener binds once and never leaks/churns
  const keyHandlersRef = useRef({});
  keyHandlersRef.current = {
    movieMeta,
    volume,
    onPlayPause,
    onSkip,
    onVolumeChange,
    onToggleMute,
    onToggleTheaterMode
  };

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Close open control popovers on outside click
  useEffect(() => {
    const onDocClick = (e) => {
      if (controlsRef.current && !controlsRef.current.contains(e.target)) {
        setShowSpeedMenu(false);
        setShowAudioMenu(false);
        setShowSubMenu(false);
        setShowLipSyncMenu(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const toggleFullscreen = async () => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      await containerRef.current.requestFullscreen().catch(() => {});
    } else {
      await document.exitFullscreen().catch(() => {});
    }
  };

  // Keyboard shortcuts (bound once)
  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'Escape') {
        setShowSpeedMenu(false);
        setShowAudioMenu(false);
        setShowSubMenu(false);
        setShowLipSyncMenu(false);
        return;
      }

      const h = keyHandlersRef.current;
      if (!h.movieMeta) return;

      if (e.code === 'Space' || e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        h.onPlayPause?.();
      } else if (e.key === 'ArrowLeft' || e.key === 'j' || e.key === 'J') {
        e.preventDefault();
        h.onSkip?.(-10);
      } else if (e.key === 'ArrowRight' || e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        h.onSkip?.(10);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        h.onVolumeChange?.(Math.min(1, Math.round((h.volume + 0.1) * 20) / 20));
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        h.onVolumeChange?.(Math.max(0, Math.round((h.volume - 0.1) * 20) / 20));
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        h.onToggleMute?.();
      } else if (e.key === 't' || e.key === 'T') {
        e.preventDefault();
        h.onToggleTheaterMode?.();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleMouseMove = () => {
    setShowControls(true);
    clearTimeout(hideTimerRef.current);
    if (isPlaying) {
      hideTimerRef.current = setTimeout(() => setShowControls(false), 3000);
    }
  };

  const togglePiP = async () => {
    if (!videoRef.current) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled) {
        await videoRef.current.requestPictureInPicture();
      }
    } catch (err) {
      console.warn('PiP not available:', err.message);
    }
  };

  const effectiveDuration = Math.max(duration || 0, movieMeta?.duration || 0);
  const displayedTime = isSeeking ? seekPreviewTime : currentTime;
  const progressPercent = effectiveDuration > 0 ? Math.min(100, (displayedTime / effectiveDuration) * 100) : 0;

  const commitSeek = (val) => {
    if (!isSeeking) return;
    setIsSeeking(false);
    onSeek?.(val);
  };

  return (
    <div
      ref={containerRef}
      onMouseMove={handleMouseMove}
      onMouseLeave={() => isPlaying && setShowControls(false)}
      className="group relative aspect-video w-full overflow-hidden rounded-2xl border border-white/10 bg-black shadow-2xl shadow-purple-950/30"
    >
      <video
        ref={videoRef}
        className="h-full w-full object-contain"
        crossOrigin={isCrossOriginStream ? 'anonymous' : undefined}
        playsInline
        preload="auto"
        onClick={onPlayPause}
        onDoubleClick={toggleFullscreen}
        onTimeUpdate={(e) => {
          onLocalTimeUpdate?.(e);
          if (isBuffering) onBufferingChange?.(false);
        }}
        onLoadedMetadata={onLoadedMetadata}
        onWaiting={() => onBufferingChange?.(true)}
        onPlaying={() => onBufferingChange?.(false)}
        onCanPlay={() => {
          onCanPlay?.();
          onBufferingChange?.(false);
        }}
        onError={onVideoError}
      >
        {subtitleUrl && <track kind="subtitles" src={subtitleUrl} srcLang="en" label="Subtitles" default />}
      </video>

      {/* Zero-Disk Probe / Stream Preparation Overlay */}
      {transcodeStatus && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-[#09090f]/92 p-6 text-center backdrop-blur-xs">
          <Loader2 className="h-10 w-10 animate-spin text-purple-400" />
          <p className="mt-3 text-sm font-semibold text-white">{transcodeStatus}</p>
          <p className="mt-1.5 text-xs text-zinc-400">
            Streaming directly from your computer — zero server movie storage used.
          </p>
        </div>
      )}

      {/* Video codec/format error overlay */}
      {videoError && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-[#09090f]/95 p-6 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-500/30 bg-amber-500/15 text-amber-400">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <p className="text-base font-semibold text-white">Playback Error</p>
          <p className="mt-1.5 max-w-lg text-xs leading-relaxed text-zinc-300">{videoError}</p>

          {isHost && (
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
              <label className="cursor-pointer rounded-xl gradient-accent px-4 py-2 text-xs font-semibold text-white shadow transition hover:opacity-95">
                <span className="inline-flex items-center gap-1.5">
                  <Upload className="h-3.5 w-3.5" /> Choose Another Movie
                </span>
                <input
                  type="file"
                  accept="video/*,.mkv,.avi,.mov,.flv,.wmv,.ts,.m4v"
                  className="hidden"
                  onChange={onFileSelect}
                />
              </label>

              <button
                type="button"
                onClick={() => {
                  const name = movieMeta?.title || 'movie';
                  const cmd = `ffmpeg -i "${name}.mkv" -c:v libx264 -c:a aac -movflags +faststart "${name}_web.mp4"`;
                  navigator.clipboard.writeText(cmd);
                  setCopiedCmd(true);
                  setTimeout(() => setCopiedCmd(false), 2500);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/10"
              >
                {copiedCmd ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedCmd ? 'Copied FFmpeg Command!' : 'Copy FFmpeg Convert Command'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Center Play Button Overlay when paused with a loaded movie */}
      {movieMeta && !isPlaying && !isBuffering && !pausedForPartner && !videoError && !transcodeStatus && (
        <button
          type="button"
          onClick={onPlayPause}
          className="absolute inset-0 z-10 flex items-center justify-center bg-black/25 transition hover:bg-black/35"
          title="Play Movie"
        >
          <div className="flex h-16 w-16 items-center justify-center rounded-full gradient-accent text-white shadow-2xl shadow-purple-600/50 transition transform hover:scale-105">
            <Play className="h-7 w-7 translate-x-0.5 fill-current" />
          </div>
        </button>
      )}

      {/* Empty state before movie is loaded */}
      {!movieMeta && !transcodeStatus && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-br from-[#10101c] via-[#09090f] to-[#130f26] p-6 text-center">
          <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl border border-purple-500/30 bg-purple-600/15">
            <Film className="h-8 w-8 text-purple-400" />
          </div>
          <h3 className="text-lg font-semibold text-white">
            {isHost ? 'Select a local movie to start streaming' : 'Waiting for host to select a movie...'}
          </h3>
          <p className="mt-1.5 max-w-md text-sm text-zinc-400">
            {isHost
              ? 'Supports MP4, MKV, WebM, MOV & AVI. Streams peer-to-peer without saving movies on the server.'
              : 'Once the host picks a movie and starts playback, the live stream will appear here automatically.'}
          </p>
        </div>
      )}

      {/* Floating Out-of-Sync Banner (shows whenever Host and Friend are > 3s apart) */}
      {movieMeta && partnerConnected && Math.abs(driftSeconds) > 3 && (
        <div className="absolute left-4 top-4 z-30 flex flex-wrap items-center gap-2 rounded-full border border-amber-500/50 bg-black/85 px-3.5 py-1.5 text-xs font-medium text-amber-200 shadow-xl backdrop-blur-md">
          <span>
            {driftSeconds < 0
              ? `${formatTime(Math.abs(driftSeconds))} behind ${isHost ? 'friend' : 'host'}`
              : `${formatTime(Math.abs(driftSeconds))} ahead of ${isHost ? 'friend' : 'host'}`}
          </span>
          {onSyncToPartner && (
            <button
              type="button"
              onClick={onSyncToPartner}
              className="inline-flex items-center gap-1 rounded-full bg-purple-600 px-2.5 py-0.5 text-[11px] font-semibold text-white transition hover:bg-purple-500"
            >
              <RefreshCw className="h-3 w-3" />
              {isHost ? 'Sync to Friend' : 'Sync to Host'}
            </button>
          )}
          {isHost && onPullPartnerToMe && (
            <button
              type="button"
              onClick={onPullPartnerToMe}
              className="inline-flex items-center gap-1 rounded-full border border-white/20 bg-white/10 px-2.5 py-0.5 text-[11px] font-semibold text-white transition hover:bg-white/20"
            >
              Pull Friend
            </button>
          )}
        </div>
      )}

      {/* Click to Unmute Pill when browser autoplay muted the stream */}
      {isPlaying && muted && movieMeta && (
        <button
          type="button"
          onClick={onToggleMute}
          className="absolute right-4 top-4 z-30 inline-flex items-center gap-1.5 rounded-full border border-purple-500/50 bg-black/80 px-3.5 py-1.5 text-xs font-semibold text-white shadow-lg backdrop-blur-md transition hover:bg-purple-600"
        >
          <VolumeX className="h-3.5 w-3.5 text-red-400" /> Tap to Unmute
        </button>
      )}

      {/* Auto-Wait / Buffering overlay */}
      {((isBuffering || peerBuffering) && isPlaying || pausedForPartner) && movieMeta && !transcodeStatus && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-black/60 backdrop-blur-xs">
          <Loader2 className="h-10 w-10 animate-spin text-purple-400" />
          <p className="mt-2.5 text-sm font-medium text-white">
            {pausedForPartner
              ? 'Waiting for partner to finish buffering...'
              : peerBuffering
              ? 'Partner is buffering — adapting stream...'
              : 'Buffering stream...'}
          </p>
          {pausedForPartner && isHost && onResumeFromBufferWait && (
            <button
              type="button"
              onClick={onResumeFromBufferWait}
              className="mt-3 rounded-xl border border-white/20 bg-white/10 px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-white/20"
            >
              Resume Anyway
            </button>
          )}
        </div>
      )}

      {/* Floating Live Emoji Reactions */}
      <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
        {reactions.map((r) => (
          <div
            key={r.id}
            style={{ left: `${r.left}%` }}
            className="animate-bounce absolute bottom-20 flex flex-col items-center opacity-95 drop-shadow-lg"
          >
            <span className="text-3xl">{r.emoji}</span>
            <span className="rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-zinc-200">
              {r.senderName}
            </span>
          </div>
        ))}
      </div>

      {/* Controls Bar */}
      <div
        ref={controlsRef}
        className={`absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/95 via-black/70 to-transparent px-4 pb-3 pt-10 transition-opacity duration-300 ${
          showControls || !isPlaying ? 'opacity-100' : 'opacity-0'
        }`}
      >
        {/* Progress Bar */}
        <div className="mb-3 flex items-center gap-3">
          <span className="w-12 text-right font-mono text-xs text-zinc-300">{formatTime(displayedTime)}</span>
          <div className="relative flex-1">
            <input
              type="range"
              min={0}
              max={effectiveDuration || 100}
              step={0.5}
              value={Math.min(displayedTime, effectiveDuration || 100)}
              onPointerDown={() => setIsSeeking(true)}
              onChange={(e) => {
                const val = parseFloat(e.target.value);
                if (isSeeking) {
                  setSeekPreviewTime(val);
                } else {
                  onSeek?.(val);
                }
              }}
              onPointerUp={(e) => commitSeek(parseFloat(e.currentTarget.value))}
              onPointerCancel={() => setIsSeeking(false)}
              onBlur={() => setIsSeeking(false)}
              className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/20 accent-purple-500"
              style={{
                background: `linear-gradient(to right, #8b5cf6 ${progressPercent}%, rgba(255,255,255,0.2) ${progressPercent}%)`
              }}
            />
          </div>
          <span className="w-12 font-mono text-xs text-zinc-400">{formatTime(effectiveDuration)}</span>
        </div>

        <div className="flex items-center justify-between gap-2">
          {/* Left controls */}
          <div className="flex items-center gap-1.5 sm:gap-2.5">
            <button
              onClick={onPlayPause}
              className="flex h-9 w-9 items-center justify-center rounded-lg bg-purple-600 text-white transition hover:bg-purple-500"
              title={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 translate-x-0.5" />}
            </button>

            <button
              onClick={() => onSkip(-10)}
              className="rounded-lg p-2 text-zinc-300 transition hover:bg-white/10 hover:text-white"
              title="Back 10s (J / ←)"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
            <button
              onClick={() => onSkip(10)}
              className="rounded-lg p-2 text-zinc-300 transition hover:bg-white/10 hover:text-white"
              title="Forward 10s (L / →)"
            >
              <RotateCw className="h-4 w-4" />
            </button>

            <div className="hidden items-center gap-1.5 sm:flex">
              <button
                onClick={onToggleMute}
                className="rounded-lg p-2 text-zinc-300 transition hover:bg-white/10 hover:text-white"
                title={muted ? 'Unmute (M)' : 'Mute (M)'}
              >
                {muted || volume === 0 ? <VolumeX className="h-4 w-4 text-red-400" /> : <Volume2 className="h-4 w-4" />}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(e) => onVolumeChange?.(parseFloat(e.target.value))}
                className="h-1 w-20 cursor-pointer accent-purple-500"
              />
            </div>
          </div>

          {/* Right controls */}
          <div className="flex items-center gap-1.5 sm:gap-2">
            {/* Quick Floating Reactions */}
            {movieMeta && onSendReaction && (
              <div className="hidden items-center gap-0.5 rounded-lg border border-white/10 bg-white/5 px-1.5 py-1 md:flex">
                {['❤️', '😂', '😮', '🔥', '🍿'].map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => onSendReaction(em)}
                    className="rounded px-1 text-sm transition hover:scale-125 hover:bg-white/10"
                    title={`React ${em}`}
                  >
                    {em}
                  </button>
                ))}
              </div>
            )}

            {/* Quick Sync Button inside Player Bar (works in fullscreen too) */}
            {movieMeta && partnerConnected && onSyncToPartner && (
              <button
                type="button"
                onClick={onSyncToPartner}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                  Math.abs(driftSeconds) > 3
                    ? 'border-amber-400/60 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
                    : 'border-white/10 bg-white/5 text-zinc-200 hover:bg-white/15'
                }`}
                title={isHost ? 'Jump to Friend timestamp' : 'Sync with Host timestamp'}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{isHost ? 'Sync' : 'Sync'}</span>
              </button>
            )}

            {/* Lip-Sync Audio Offset Calibrator */}
            {movieMeta && onChangeAudioDelay && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setShowLipSyncMenu((s) => !s);
                    setShowAudioMenu(false);
                    setShowSpeedMenu(false);
                    setShowSubMenu(false);
                  }}
                  className={`rounded-lg p-2 transition hover:bg-white/10 ${
                    audioDelayMs > 0 ? 'text-purple-400' : 'text-zinc-300 hover:text-white'
                  }`}
                  title="Audio Lip-Sync Delay"
                >
                  <SlidersHorizontal className="h-4 w-4" />
                </button>
                {showLipSyncMenu && (
                  <div className="absolute bottom-10 right-0 z-30 w-56 rounded-xl border border-white/10 bg-[#141422] p-3 shadow-xl">
                    <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-zinc-300">
                      <span>Audio Lip-Sync Delay</span>
                      <span className="font-mono text-purple-300">{audioDelayMs} ms</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1000}
                      step={50}
                      value={audioDelayMs}
                      onChange={(e) => onChangeAudioDelay(Number(e.target.value))}
                      className="w-full cursor-pointer accent-purple-500"
                    />
                    <div className="mt-1.5 flex items-center justify-between text-[10px] text-zinc-400">
                      <span>0 ms (Default)</span>
                      {audioDelayMs > 0 && (
                        <button
                          type="button"
                          onClick={() => onChangeAudioDelay(0)}
                          className="text-purple-300 hover:underline"
                        >
                          Reset
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Audio Language Selector */}
            {movieMeta && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setShowAudioMenu((s) => !s);
                    setShowSpeedMenu(false);
                    setShowSubMenu(false);
                    setShowLipSyncMenu(false);
                  }}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                    audioTracks.length > 0
                      ? 'border-purple-500/40 bg-purple-600/20 text-purple-200 hover:bg-purple-600/30'
                      : 'border-white/10 bg-white/5 text-zinc-400 hover:bg-white/10'
                  }`}
                  title="Audio Language"
                >
                  <Languages className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">
                    {audioTracks.find((t) => t.index === selectedAudioTrack)?.language || 'Audio'}
                  </span>
                </button>
                {showAudioMenu && (
                  <div className="absolute bottom-10 right-0 z-30 w-56 rounded-xl border border-white/10 bg-[#141422] p-1.5 shadow-xl">
                    <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                      Audio Language
                    </div>
                    {audioTracks.length === 0 ? (
                      <div className="px-2.5 py-2 text-xs text-zinc-400">
                        {audioError || 'Single default audio track'}
                      </div>
                    ) : (
                      audioTracks.map((track) => (
                        <button
                          key={track.index}
                          type="button"
                          onClick={() => {
                            onSelectAudioTrack?.(track.index);
                            setShowAudioMenu(false);
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                            selectedAudioTrack === track.index
                              ? 'bg-purple-600 text-white'
                              : 'text-zinc-300 hover:bg-white/10'
                          }`}
                        >
                          <span className="truncate font-medium">{track.language}</span>
                          <span className="shrink-0 text-[10px] opacity-75">
                            {track.codec?.toUpperCase()}
                            {track.channels ? ` • ${track.channels}` : ''}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Playback Speed */}
            <div className="relative">
              <button
                onClick={() => {
                  setShowSpeedMenu((s) => !s);
                  setShowAudioMenu(false);
                  setShowSubMenu(false);
                  setShowLipSyncMenu(false);
                }}
                className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs font-semibold text-zinc-200 transition hover:bg-white/15"
                title="Playback Speed"
              >
                {playbackRate}x
              </button>
              {showSpeedMenu && (
                <div className="absolute bottom-10 right-0 z-30 w-24 rounded-xl border border-white/10 bg-[#141422] p-1 shadow-xl">
                  {SPEEDS.map((spd) => (
                    <button
                      key={spd}
                      onClick={() => {
                        onRateChange(spd);
                        setShowSpeedMenu(false);
                      }}
                      className={`block w-full rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                        playbackRate === spd ? 'bg-purple-600 text-white' : 'text-zinc-300 hover:bg-white/10'
                      }`}
                    >
                      {spd}x
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Subtitles Menu (Embedded + External .vtt/.srt) */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setShowSubMenu((s) => !s);
                  setShowAudioMenu(false);
                  setShowSpeedMenu(false);
                  setShowLipSyncMenu(false);
                }}
                className={`rounded-lg p-2 transition hover:bg-white/10 ${
                  subtitleUrl ? 'text-purple-400' : 'text-zinc-300 hover:text-white'
                }`}
                title="Subtitles (.vtt / .srt / embedded)"
              >
                {subtitleLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Subtitles className="h-4 w-4" />}
              </button>
              {showSubMenu && (
                <div className="absolute bottom-10 right-0 z-30 w-56 rounded-xl border border-white/10 bg-[#141422] p-1.5 shadow-xl">
                  <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                    Subtitles
                  </div>

                  {subtitleUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        onClearSubtitles?.();
                        setShowSubMenu(false);
                      }}
                      className="block w-full rounded-lg px-2.5 py-1.5 text-left text-xs text-red-300 hover:bg-red-500/10"
                    >
                      Turn Off Subtitles
                    </button>
                  )}

                  {subtitleTracks.map((sub) => {
                    const active =
                      selectedSubtitleTrack?.type === 'embedded' && selectedSubtitleTrack.index === sub.index;
                    return (
                      <button
                        key={sub.index}
                        type="button"
                        onClick={() => {
                          onSelectEmbeddedSubtitle?.(sub);
                          setShowSubMenu(false);
                        }}
                        className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                          active ? 'bg-purple-600 text-white' : 'text-zinc-300 hover:bg-white/10'
                        }`}
                      >
                        <span className="truncate">{sub.language}</span>
                        <span className="text-[10px] opacity-75">{sub.codec?.toUpperCase()}</span>
                      </button>
                    );
                  })}

                  <label className="mt-1 flex w-full cursor-pointer items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-white/10">
                    <Upload className="h-3.5 w-3.5 text-purple-400" />
                    Load .srt / .vtt File
                    <input
                      type="file"
                      accept=".vtt,.srt"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) {
                          onUploadSubtitleFile?.(file);
                          setShowSubMenu(false);
                        }
                      }}
                    />
                  </label>
                </div>
              )}
            </div>

            {/* Theater Mode */}
            {onToggleTheaterMode && (
              <button
                type="button"
                onClick={onToggleTheaterMode}
                className={`hidden rounded-lg p-2 transition hover:bg-white/10 lg:inline-flex ${
                  theaterMode ? 'text-purple-400' : 'text-zinc-300 hover:text-white'
                }`}
                title="Theater Mode (T)"
              >
                <Monitor className="h-4 w-4" />
              </button>
            )}

            {/* Picture in Picture */}
            {document.pictureInPictureEnabled && (
              <button
                onClick={togglePiP}
                className="rounded-lg p-2 text-zinc-300 transition hover:bg-white/10 hover:text-white"
                title="Picture-in-Picture"
              >
                <PictureInPicture2 className="h-4 w-4" />
              </button>
            )}

            {/* Fullscreen */}
            <button
              onClick={toggleFullscreen}
              className="rounded-lg p-2 text-zinc-300 transition hover:bg-white/10 hover:text-white"
              title={isFullscreen ? 'Exit Fullscreen (F)' : 'Fullscreen (F)'}
            >
              {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
